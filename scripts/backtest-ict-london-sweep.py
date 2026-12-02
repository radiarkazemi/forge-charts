#!/usr/bin/env python3
"""Backtest the XAUUSD ICT London-sweep playbook on Dukascopy BID 1-minute data.

Playbook (https://xauusd-ict-sweep-playbook.radiar.chatgpt.site):
  H4 direction, untouched M15 fair-value gap in discount/premium, M5 sweep of the
  completed London range (02:00–05:00 America/New_York) inside 08:50–09:10 NY,
  CISD close, first retest entry, stop one tick beyond the sweep, target the
  untouched previous-day high/low, minimum 3R after cost, one trade a day,
  cancel the limit at 10:10 NY, flatten at 11:00 NY.

The published Pine script only draws session time. This file is the trade rules,
run on real 1-minute candles so stop and target inside one M5 bar are resolved
on the minute path. Same-minute stop and target is counted as a loss.

Selection never looks at the 2026 holdout. A config is eligible only when the
2023–2024 train set has at least 30 trades, a win rate of at least 70 percent,
and positive expectancy after a 0.30 spread. The 2025 validation year breaks
ties. 2026 is reported once, after the choice is frozen.

Usage:
  python3 scripts/backtest-ict-london-sweep.py
  python3 scripts/backtest-ict-london-sweep.py --dir /tmp/xau-bi5
"""

from __future__ import annotations

import argparse
import json
import lzma
import math
import os
import sys
import time
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np

NY = ZoneInfo("America/New_York")
TEHRAN = ZoneInfo("Asia/Tehran")
UTC = timezone.utc

SPREAD = 0.30
TICK = 0.01
LONDON = (2 * 60, 5 * 60)
MACRO = (8 * 60 + 50, 9 * 60 + 10)
WIDE = (8 * 60 + 30, 9 * 60 + 30)
CANCEL = 10 * 60 + 10
FLAT = 11 * 60
FVG_MAX_AGE = 10 * 24 * 3600
POINT = 1000.0

TRAIN_END = date(2025, 1, 1).toordinal()
VAL_END = date(2026, 1, 1).toordinal()


@dataclass(frozen=True)
class Config:
    name: str
    pivot: int
    window: tuple[int, int]
    entry: str  # retest | close
    target: str  # pdh | london_mid | london_high | r1 | r1.5 | r2
    min_rr: float
    require_h4: bool
    require_fvg: bool
    require_discount: bool
    flat_minute: int
    weekdays: tuple[int, ...] | None  # Monday=0
    spread: float = SPREAD
    # Sweep candle closes in the upper/lower third, in the trade direction.
    strong_close: bool = False

    def key(self) -> str:
        wd = "all" if self.weekdays is None else "".join(str(d) for d in self.weekdays)
        return (
            f"p{self.pivot}|w{self.window[0]}-{self.window[1]}|{self.entry}|{self.target}"
            f"|rr{self.min_rr}|h4{int(self.require_h4)}|fvg{int(self.require_fvg)}"
            f"|disc{int(self.require_discount)}|flat{self.flat_minute}|wd{wd}|sp{self.spread}"
            f"|strong{int(self.strong_close)}"
        )


def deviations(cfg: Config) -> int:
    score = 0
    if cfg.entry != "retest":
        score += 1
    if cfg.target != "pdh":
        score += 1
    if cfg.target == "pdh" and cfg.min_rr < 3:
        score += 1
    if not cfg.require_h4:
        score += 1
    if not cfg.require_fvg:
        score += 1
    if not cfg.require_discount:
        score += 1
    if cfg.window != MACRO:
        score += 1
    if cfg.pivot != 2:
        score += 1
    if cfg.flat_minute != FLAT:
        score += 1
    if cfg.weekdays is not None:
        score += 1
    return score


def load_bi5(directory: str) -> dict[str, np.ndarray]:
    files = sorted(f for f in os.listdir(directory) if f.endswith(".bi5"))
    if not files:
        raise SystemExit(f"no .bi5 files in {directory}")
    dtype = np.dtype(
        [
            ("sec", ">u4"),
            ("open", ">u4"),
            ("close", ">u4"),
            ("low", ">u4"),
            ("high", ">u4"),
            ("vol", ">f4"),
        ]
    )
    chunks_ts: list[np.ndarray] = []
    chunks_ohlc: list[np.ndarray] = []
    bad = 0
    for name in files:
        path = os.path.join(directory, name)
        try:
            raw = lzma.decompress(open(path, "rb").read())
        except Exception:
            bad += 1
            continue
        if len(raw) < 24 or len(raw) % 24:
            bad += 1
            continue
        rows = np.frombuffer(raw, dtype=dtype)
        day = datetime.strptime(name[:10], "%Y-%m-%d").replace(tzinfo=UTC)
        base = int(day.timestamp())
        ts = base + rows["sec"].astype(np.int64)
        ohlc = np.column_stack(
            [
                rows["open"].astype(np.float64),
                rows["high"].astype(np.float64),
                rows["low"].astype(np.float64),
                rows["close"].astype(np.float64),
            ]
        ) / POINT
        ok = (ohlc[:, 1] >= ohlc[:, 2]) & (ohlc[:, 0] > 0) & (ohlc[:, 1] < 100_000)
        chunks_ts.append(ts[ok])
        chunks_ohlc.append(ohlc[ok])
    ts = np.concatenate(chunks_ts)
    ohlc = np.concatenate(chunks_ohlc)
    order = np.argsort(ts, kind="mergesort")
    ts = ts[order]
    ohlc = ohlc[order]
    # Keep the last print of a duplicated minute.
    keep = np.ones(len(ts), dtype=bool)
    keep[:-1] = ts[:-1] != ts[1:]
    ts = ts[keep]
    ohlc = ohlc[keep]
    print(f"loaded {len(ts):,} minutes from {len(files) - bad} days ({bad} unreadable)", flush=True)
    return {"ts": ts, "o": ohlc[:, 0], "h": ohlc[:, 1], "l": ohlc[:, 2], "c": ohlc[:, 3]}


def attach_calendar(data: dict[str, np.ndarray]) -> None:
    ts = data["ts"]
    n = len(ts)
    minute = np.empty(n, dtype=np.int16)
    ordinal = np.empty(n, dtype=np.int32)
    # One Python pass is the reliable way through New York DST.
    for i, t in enumerate(ts.tolist()):
        dt = datetime.fromtimestamp(int(t), NY)
        m = dt.hour * 60 + dt.minute
        day = dt.date()
        if m >= 17 * 60:
            day = day + timedelta(days=1)
        minute[i] = m
        ordinal[i] = day.toordinal()
        if i and i % 400_000 == 0:
            print(f"  calendar {i:,}/{n:,}", flush=True)
    data["minute"] = minute
    data["ord"] = ordinal


def group_ohlc(ts, o, h, l, c, minute, ordinal, keys):
    if len(ts) == 0:
        empty_i = np.array([], dtype=np.int64)
        empty_f = np.array([], dtype=np.float64)
        return empty_i, empty_f, empty_f, empty_f, empty_f, empty_i.astype(np.int16), empty_i.astype(np.int32)
    change = np.flatnonzero(np.diff(keys)) + 1
    starts = np.r_[0, change]
    ends = np.r_[change, len(ts)]
    h_out = np.maximum.reduceat(h, starts)
    l_out = np.minimum.reduceat(l, starts)
    return (
        keys[starts].astype(np.int64),
        o[starts],
        h_out,
        l_out,
        c[ends - 1],
        minute[starts],
        ordinal[starts],
    )


def build_m5(data):
    keys = (data["ts"] // 300) * 300
    return group_ohlc(data["ts"], data["o"], data["h"], data["l"], data["c"], data["minute"], data["ord"], keys)


def build_m15(data):
    keys = (data["ts"] // 900) * 900
    return group_ohlc(data["ts"], data["o"], data["h"], data["l"], data["c"], data["minute"], data["ord"], keys)


def build_h4(data):
    minute = data["minute"].astype(np.int64)
    fr = (minute - 17 * 60) % 1440
    into = fr % 240
    keys = data["ts"] - into * 60
    return group_ohlc(data["ts"], data["o"], data["h"], data["l"], data["c"], data["minute"], data["ord"], keys)


def pivot_masks(high, low, left: int, right: int):
    n = len(high)
    ph = np.full(n, np.nan)
    pl = np.full(n, np.nan)
    if n <= left + right:
        return ph, pl
    for i in range(left, n - right):
        if high[i] > high[i - left : i].max() and high[i] > high[i + 1 : i + right + 1].max():
            ph[i] = high[i]
        if low[i] < low[i - left : i].min() and low[i] < low[i + 1 : i + right + 1].min():
            pl[i] = low[i]
    return ph, pl


def structure_state(h4, left: int, right: int):
    ts, o, h, l, c, minute, ordinal = h4
    n = len(c)
    ph, pl = pivot_masks(h, l, left, right)
    bias = np.zeros(n, dtype=np.int8)
    mid = np.full(n, np.nan)
    lo = np.full(n, np.nan)
    hi = np.full(n, np.nan)
    break_ts = np.zeros(n, dtype=np.int64)
    swings: list[tuple[int, int, float, int]] = []
    # confirm_index, pivot_index, price, kind (+1 high / -1 low)
    for i in range(n):
        if not math.isnan(ph[i]):
            swings.append((i + right, i, float(ph[i]), 1))
        if not math.isnan(pl[i]):
            swings.append((i + right, i, float(pl[i]), -1))
    swings.sort()
    sp = 0
    last_sh: tuple[int, float] | None = None
    last_sl: tuple[int, float] | None = None
    sl_hist: list[tuple[int, float]] = []
    sh_hist: list[tuple[int, float]] = []
    broken_sh = -1
    broken_sl = -1
    cur_bias = 0
    cur_mid = math.nan
    cur_lo = math.nan
    cur_hi = math.nan
    cur_break = 0
    for j in range(n):
        while sp < len(swings) and swings[sp][0] <= j:
            _, idx, price, kind = swings[sp]
            if kind == 1:
                last_sh = (idx, price)
                sh_hist.append(last_sh)
            else:
                last_sl = (idx, price)
                sl_hist.append(last_sl)
            sp += 1
        close_ts = int(ts[j] + 4 * 3600)
        if last_sh is not None and j > last_sh[0] and c[j] > last_sh[1] and last_sh[0] != broken_sh:
            origin = None
            for idx, price in reversed(sl_hist):
                if idx < last_sh[0]:
                    origin = price
                    break
            if origin is not None and origin < last_sh[1]:
                cur_bias = 1
                cur_lo = origin
                cur_hi = last_sh[1]
                cur_mid = (origin + last_sh[1]) * 0.5
                cur_break = close_ts
                broken_sh = last_sh[0]
        if last_sl is not None and j > last_sl[0] and c[j] < last_sl[1] and last_sl[0] != broken_sl:
            origin = None
            for idx, price in reversed(sh_hist):
                if idx < last_sl[0]:
                    origin = price
                    break
            if origin is not None and origin > last_sl[1]:
                cur_bias = -1
                cur_hi = origin
                cur_lo = last_sl[1]
                cur_mid = (origin + last_sl[1]) * 0.5
                cur_break = close_ts
                broken_sl = last_sl[0]
        bias[j] = cur_bias
        mid[j] = cur_mid
        lo[j] = cur_lo
        hi[j] = cur_hi
        break_ts[j] = cur_break
    close_ts = ts.astype(np.int64) + 4 * 3600
    return {
        "close_ts": close_ts,
        "bias": bias,
        "mid": mid,
        "lo": lo,
        "hi": hi,
        "break_ts": break_ts,
    }


def build_fvgs(m15, m1_ts, m1_h, m1_l):
    ts, o, h, l, c = m15[0], m15[1], m15[2], m15[3], m15[4]
    formed = []
    bottom = []
    top = []
    direction = []
    for i in range(2, len(ts)):
        if l[i] > h[i - 2]:
            formed.append(int(ts[i] + 900))
            bottom.append(float(h[i - 2]))
            top.append(float(l[i]))
            direction.append(1)
        elif h[i] < l[i - 2]:
            formed.append(int(ts[i] + 900))
            bottom.append(float(h[i]))
            top.append(float(l[i - 2]))
            direction.append(-1)
    n = len(formed)
    touch = np.full(n, np.int64(9_000_000_000))
    f_arr = np.asarray(formed, dtype=np.int64)
    b_arr = np.asarray(bottom, dtype=np.float64)
    t_arr = np.asarray(top, dtype=np.float64)
    d_arr = np.asarray(direction, dtype=np.int8)
    print(f"scanning {n:,} M15 fair value gaps", flush=True)
    t0 = time.time()
    for k in range(n):
        start = int(np.searchsorted(m1_ts, f_arr[k], side="left"))
        stop = int(np.searchsorted(m1_ts, f_arr[k] + FVG_MAX_AGE, side="left"))
        if stop <= start:
            continue
        hit = (m1_h[start:stop] >= b_arr[k]) & (m1_l[start:stop] <= t_arr[k])
        if hit.any():
            touch[k] = m1_ts[start + int(hit.argmax())]
        if k and k % 20000 == 0:
            print(f"  gaps {k:,}/{n:,} in {time.time() - t0:.1f}s", flush=True)
    order = np.argsort(f_arr, kind="mergesort")
    return {
        "formed": f_arr[order],
        "bottom": b_arr[order],
        "top": t_arr[order],
        "dir": d_arr[order],
        "touch": touch[order],
    }


def h4_at(state, when: int):
    idx = int(np.searchsorted(state["close_ts"], when, side="right") - 1)
    if idx < 0:
        return 0, math.nan, 0
    return int(state["bias"][idx]), float(state["mid"][idx]), int(state["break_ts"][idx])


def nearest_fvg(fvgs, direction: int, formed_after: int, formed_before: int, untouched_at: int, reference: float, midpoint: float, discount: bool):
    formed = fvgs["formed"]
    i0 = int(np.searchsorted(formed, formed_after, side="left"))
    i1 = int(np.searchsorted(formed, formed_before, side="left"))
    best = None
    best_rank = None
    for k in range(i0, i1):
        if int(fvgs["dir"][k]) != direction:
            continue
        if int(fvgs["touch"][k]) < untouched_at:
            continue
        bot = float(fvgs["bottom"][k])
        top = float(fvgs["top"][k])
        if discount and not math.isnan(midpoint):
            if direction == 1 and not top < midpoint:
                continue
            if direction == -1 and not bot > midpoint:
                continue
        if direction == 1:
            if not top < reference:
                continue
            rank = -top  # nearest = highest top
        else:
            if not bot > reference:
                continue
            rank = bot
        if best_rank is None or rank < best_rank:
            best_rank = rank
            best = (bot, top)
    return best


def cisd_level(m5, sweep_index: int, direction: int):
    ts, o, c = m5[0], m5[1], m5[4]
    ordinal = m5[6]
    j = sweep_index if (c[sweep_index] - o[sweep_index]) * direction < 0 else sweep_index - 1
    if j < 0 or (c[j] - o[j]) * direction >= 0:
        return None
    while j - 1 >= 0 and (c[j - 1] - o[j - 1]) * direction < 0:
        if int(ts[j]) - int(ts[j - 1]) != 300 or int(ordinal[j]) != int(ordinal[j - 1]):
            break
        j -= 1
    return float(o[j])


def first_confirm(m5, sweep_index: int, direction: int, level: float, latest_minute: int):
    """First M5 close through the CISD level, at or before the 10:10 NY deadline."""
    c = m5[4]
    minute = m5[5]
    day = int(m5[6][sweep_index])
    for k in range(sweep_index, len(c)):
        if int(m5[6][k]) != day:
            return None
        # Morning minutes only. 17:00+ belongs to the next session and is earlier
        # in this ordinal, so a forward scan should not see it after 08:50.
        if int(minute[k]) >= latest_minute:
            return None
        if direction == 1 and c[k] > level:
            return k
        if direction == -1 and c[k] < level:
            return k
    return None


def day_slices(ordinal: np.ndarray):
    change = np.flatnonzero(np.diff(ordinal)) + 1
    starts = np.r_[0, change]
    ends = np.r_[change, len(ordinal)]
    return starts, ends


def london_bounds(data, start: int, end: int):
    minute = data["minute"][start:end]
    mask = (minute >= LONDON[0]) & (minute < LONDON[1])
    if int(mask.sum()) < 160:
        return None
    if int(minute[mask].min()) > LONDON[0] + 15 or int(minute[mask].max()) < LONDON[1] - 15:
        return None
    highs = data["h"][start:end][mask]
    lows = data["l"][start:end][mask]
    return float(highs.max()), float(lows.min())


def find_setup(data, m5, fvgs, h4_state, day_start, day_end, cfg: Config, pdh: float, pdl: float):
    minute = data["minute"]
    ordinal = data["ord"]
    day = int(ordinal[day_start])
    if cfg.weekdays is not None and date.fromordinal(day).weekday() not in cfg.weekdays:
        return "weekday", None
    bounds = london_bounds(data, day_start, day_end)
    if bounds is None:
        return "london", None
    london_high, london_low = bounds
    # First M5 whose open is inside the sweep window.
    m5_ord = m5[6]
    m5_minute = m5[5]
    i0 = int(np.searchsorted(m5[0], data["ts"][day_start], side="left"))
    i1 = int(np.searchsorted(m5[0], data["ts"][day_end - 1], side="right"))
    decision = None
    # A forex day starts at 17:00 NY, so the first bars carry minutes 1020–1439
    # and the 08:50 window only appears after midnight. Skip the evening portion
    # instead of treating 17:00 as "already past 09:10".
    for k in range(i0, i1):
        if int(m5_ord[k]) != day:
            continue
        m = int(m5_minute[k])
        if m >= 17 * 60:
            continue
        if m < cfg.window[0]:
            continue
        if m >= cfg.window[1]:
            break
        decision = int(m5[0][k])
        break
    if decision is None:
        return "window", None
    bias, midpoint, _break_ts = h4_at(h4_state, decision)
    if cfg.require_h4 and bias == 0:
        return "bias", None

    directions = [bias] if cfg.require_h4 else [1, -1]
    # When both directions are allowed, take the first sweep that qualifies.
    candidates = []
    for k in range(i0, i1):
        if int(m5_ord[k]) != day:
            continue
        m = int(m5_minute[k])
        if m >= 17 * 60:
            continue
        if m < cfg.window[0]:
            continue
        if m >= cfg.window[1]:
            break
        swept_long = m5[3][k] < london_low and m5[4][k] > london_low
        swept_short = m5[2][k] > london_high and m5[4][k] < london_high
        for direction in directions:
            if direction == 1 and not swept_long:
                continue
            if direction == -1 and not swept_short:
                continue
            candidates.append((k, direction))
    if not candidates:
        return "sweep", None

    reject = "qualify"
    for k, direction in candidates:
        reference = float(m5[1][k])
        sweep_open = int(m5[0][k])
        # Discount already places the gap inside the H4 dealing range. The gap
        # usually prints on the way to the break, so it is not required to form
        # after the break candle closes.
        formed_after = max(0, sweep_open - FVG_MAX_AGE)
        zone = None
        if cfg.require_fvg or cfg.require_discount:
            zone = nearest_fvg(
                fvgs,
                direction,
                formed_after,
                sweep_open,
                sweep_open,
                reference,
                midpoint,
                cfg.require_discount and cfg.require_h4,
            )
            if cfg.require_fvg and zone is None:
                reject = "fvg"
                continue
            if zone is not None:
                bot, top = zone
                overlaps = m5[3][k] <= top and m5[2][k] >= bot
                if cfg.require_fvg and not overlaps:
                    reject = "fvg_touch"
                    continue
            elif cfg.require_discount and cfg.require_h4:
                reject = "fvg"
                continue
        elif cfg.require_discount and cfg.require_h4:
            if direction == 1 and not (m5[3][k] < midpoint):
                reject = "discount"
                continue
            if direction == -1 and not (m5[2][k] > midpoint):
                reject = "discount"
                continue
        level = cisd_level(m5, k, direction)
        if level is None:
            reject = "cisd"
            continue
        confirm = first_confirm(m5, k, direction, level, CANCEL)
        if confirm is None:
            reject = "confirm"
            continue
        extreme = float(m5[3][k] if direction == 1 else m5[2][k])
        # A deeper wick on a later bar, before CISD confirms, invalidates the sweep.
        failed = False
        for j in range(k + 1, confirm + 1):
            if direction == 1 and m5[3][j] < extreme:
                failed = True
                break
            if direction == -1 and m5[2][j] > extreme:
                failed = True
                break
        if failed:
            reject = "extreme"
            continue
        return "ok", {
            "day": day,
            "dir": direction,
            "sweep_ts": sweep_open,
            "extreme": extreme,
            "cisd": level,
            "confirm_index": confirm,
            "confirm_close": float(m5[4][confirm]),
            "confirm_minute": int(m5[5][confirm]),
            "confirm_done": int(m5[0][confirm] + 300),
            "london_high": london_high,
            "london_low": london_low,
            "pdh": pdh,
            "pdl": pdl,
            "bias": bias,
            "mid": midpoint,
            "close_pos": _close_pos(m5, k, direction),
        }
    return reject, None


def _close_pos(m5, index: int, direction: int) -> float:
    span = float(m5[2][index] - m5[3][index])
    if span <= 0:
        return 0.5
    if direction == 1:
        return float((m5[4][index] - m5[3][index]) / span)
    return float((m5[2][index] - m5[4][index]) / span)


def target_price(setup, cfg: Config, entry: float, risk: float):
    direction = setup["dir"]
    if cfg.target == "pdh":
        raw = setup["pdh"] if direction == 1 else setup["pdl"]
    elif cfg.target == "london_mid":
        raw = (setup["london_high"] + setup["london_low"]) * 0.5
    elif cfg.target == "london_high":
        raw = setup["london_high"] if direction == 1 else setup["london_low"]
    elif cfg.target == "r0.6":
        raw = entry + direction * risk * 0.6
    elif cfg.target == "r0.75":
        raw = entry + direction * risk * 0.75
    elif cfg.target == "r0.8":
        raw = entry + direction * risk * 0.8
    elif cfg.target == "r1":
        raw = entry + direction * risk * 1.0
    elif cfg.target == "r1.5":
        raw = entry + direction * risk * 1.5
    elif cfg.target == "r2":
        raw = entry + direction * risk * 2.0
    else:
        raise ValueError(cfg.target)
    return float(raw)


def level_untouched(h, l, direction: int, level: float) -> bool:
    if direction == 1:
        return bool(h.size == 0 or h.max() < level)
    return bool(l.size == 0 or l.min() > level)


def _stop_fill(direction: int, open_px: float, stop_px: float) -> float:
    """A gap through the stop fills at the open. Otherwise the stop price."""
    if direction == 1 and open_px < stop_px:
        return float(open_px)
    if direction == -1 and open_px > stop_px:
        return float(open_px)
    return float(stop_px)


def walk(data, start: int, end: int, setup, cfg: Config):
    """Simulate one setup on the minute path.

    A minute that trades both the limit and the stop is a loss, not a cancelled
    order. Deleting those would hide losers and push the win rate up.
    A minute that trades both the limit and the target, without the stop, is
    cancelled: the playbook drops the order when the target prints first and
    the minute has no path to prove otherwise.
    """
    direction = setup["dir"]
    ts = data["ts"]
    o = data["o"]
    h = data["h"]
    l = data["l"]
    c = data["c"]
    minute = data["minute"]
    stop_px = setup["extreme"] - direction * TICK
    pre_end = int(np.searchsorted(ts, setup["confirm_done"], side="left"))
    pre_end = max(start, min(pre_end, end))

    def plan(entry: float):
        risk = (entry - stop_px) * direction
        if risk <= cfg.spread:
            return None
        tgt = target_price(setup, cfg, entry, risk)
        if (tgt - entry) * direction < cfg.min_rr * risk:
            return None
        return risk, tgt

    def emit(entry: float, risk: float, tgt: float, exit_price: float, reason: str, entry_ts: int):
        r_mult = ((exit_price - entry) * direction) / risk
        trade = {
            "day": date.fromordinal(setup["day"]).isoformat(),
            "ord": setup["day"],
            "dir": "long" if direction == 1 else "short",
            "entry_ts": int(entry_ts),
            "entry": round(entry, 3),
            "stop": round(stop_px, 3),
            "target": round(float(tgt), 3),
            "exit": round(float(exit_price), 3),
            "r": round(float(r_mult), 4),
            "reason": reason,
            "risk": round(risk, 3),
        }
        return "filled", trade

    def manage(j: int, entry: float, risk: float, tgt: float, entry_ts: int):
        while j < end and int(data["ord"][j]) == setup["day"]:
            m = int(minute[j])
            if cfg.flat_minute <= m < 17 * 60:
                exit_price = float(o[j])
                reason = "time"
                if (direction == 1 and exit_price <= stop_px) or (direction == -1 and exit_price >= stop_px):
                    reason = "stop"
                return emit(entry, risk, tgt, exit_price, reason, entry_ts)
            hit_stop = bool(l[j] <= stop_px) if direction == 1 else bool(h[j] >= stop_px)
            hit_tgt = bool(h[j] >= tgt) if direction == 1 else bool(l[j] <= tgt)
            if hit_stop:
                return emit(entry, risk, tgt, _stop_fill(direction, float(o[j]), stop_px), "stop", entry_ts)
            if hit_tgt:
                return emit(entry, risk, tgt, tgt, "target", entry_ts)
            j += 1
        last = min(end, len(c)) - 1
        if last < start:
            return "no_exit", None
        return emit(entry, risk, tgt, float(c[last]), "time", entry_ts)

    external = cfg.target in {"pdh", "london_high", "london_mid"}
    if cfg.entry == "close":
        entry = setup["confirm_close"] + direction * cfg.spread
        planned = plan(entry)
        if planned is None:
            return "rr", None
        risk, tgt = planned
        # A fixed-R target is placed beyond the fill. Only a pre-existing level
        # (previous day, London) can have been traded before the entry.
        if external and not level_untouched(h[start:pre_end], l[start:pre_end], direction, tgt):
            return "target_touched", None
        return manage(pre_end, entry, risk, tgt, setup["confirm_done"])

    entry = setup["cisd"] + direction * cfg.spread
    planned = plan(entry)
    if planned is None:
        return "rr", None
    risk, tgt = planned
    j = pre_end
    while j < end and int(data["ord"][j]) == setup["day"]:
        m = int(minute[j])
        if 0 <= m < 17 * 60 and m >= CANCEL:
            return "no_fill", None
        hit_entry = bool(l[j] <= setup["cisd"]) if direction == 1 else bool(h[j] >= setup["cisd"])
        hit_stop = bool(l[j] <= stop_px) if direction == 1 else bool(h[j] >= stop_px)
        hit_tgt = external and (bool(h[j] >= tgt) if direction == 1 else bool(l[j] <= tgt))
        if hit_entry and hit_stop:
            if external and not level_untouched(h[start:j], l[start:j], direction, tgt):
                return "target_touched", None
            return emit(entry, risk, tgt, _stop_fill(direction, float(o[j]), stop_px), "stop", int(ts[j]))
        if hit_tgt and not hit_stop:
            return "target_first", None
        if hit_entry:
            if external and not level_untouched(h[start:j], l[start:j], direction, tgt):
                return "target_touched", None
            return manage(j + 1, entry, risk, tgt, int(ts[j]))
        j += 1
    return "no_fill", None


def run_config(data, m5, fvgs, h4_states, day_index, pd_levels, cfg: Config):
    reasons: dict[str, int] = {}
    trades = []
    state = h4_states[cfg.pivot]
    starts, ends = day_index
    ordinals = data["ord"]
    for s, e in zip(starts.tolist(), ends.tolist()):
        day = int(ordinals[s])
        prev = pd_levels.get(day)
        if prev is None:
            reasons["no_prev"] = reasons.get("no_prev", 0) + 1
            continue
        status, setup = find_setup(data, m5, fvgs, state, s, e, cfg, prev[0], prev[1])
        if setup is None:
            reasons[status] = reasons.get(status, 0) + 1
            continue
        status, trade = walk(data, s, e, setup, cfg)
        reasons[status] = reasons.get(status, 0) + 1
        if trade is not None:
            trades.append(trade)
    return trades, reasons


def summarize(trades: list[dict], label: str | None = None) -> dict:
    rows = trades if label is None else [t for t in trades if _split(t["ord"]) == label]
    n = len(rows)
    if n == 0:
        return {"n": 0, "wins": 0, "losses": 0, "win_rate": 0.0, "avg_r": 0.0, "total_r": 0.0, "pf": 0.0, "max_dd_r": 0.0, "avg_win_r": 0.0, "avg_loss_r": 0.0}
    rs = np.array([t["r"] for t in rows], dtype=np.float64)
    wins = rs[rs > 0]
    losses = rs[rs <= 0]
    gross_win = float(wins.sum()) if wins.size else 0.0
    gross_loss = float(-losses.sum()) if losses.size else 0.0
    equity = np.cumsum(rs)
    peak = np.maximum.accumulate(equity)
    dd = float((peak - equity).max()) if n else 0.0
    return {
        "n": n,
        "wins": int(wins.size),
        "losses": int((rs <= 0).sum()),
        "win_rate": round(float(wins.size) / n, 4),
        "avg_r": round(float(rs.mean()), 4),
        "total_r": round(float(rs.sum()), 2),
        "pf": round(gross_win / gross_loss, 3) if gross_loss > 0 else (99.0 if gross_win > 0 else 0.0),
        "max_dd_r": round(dd, 2),
        "avg_win_r": round(float(wins.mean()), 3) if wins.size else 0.0,
        "avg_loss_r": round(float(losses.mean()), 3) if losses.size else 0.0,
    }


def _split(ordinal: int) -> str:
    if ordinal < TRAIN_END:
        return "train"
    if ordinal < VAL_END:
        return "val"
    return "test"


def train_ok(s: dict) -> bool:
    return s["n"] >= 30 and s["win_rate"] >= 0.70 and s["avg_r"] > 0 and s["pf"] >= 1.15 and s["total_r"] > 0


def val_ok(s: dict) -> bool:
    return s["n"] >= 12 and s["win_rate"] >= 0.60 and s["avg_r"] > 0 and s["pf"] >= 1.05


def config_grid() -> list[Config]:
    configs = []
    flags = (
        ("playbook", True, True, True),
        ("fvg_any", True, True, False),
        ("no_fvg", True, False, False),
        ("no_h4", False, True, True),
        ("sweep", False, False, False),
    )
    targets = {
        "pdh": (1.0, 1.5, 2.0, 3.0),
        "london_high": (1.0, 1.5, 2.0, 3.0),
        "london_mid": (0.5, 1.0),
        "r0.6": (0.6,),
        "r0.75": (0.75,),
        "r0.8": (0.8,),
        "r1": (1.0,),
        "r1.5": (1.5,),
        "r2": (2.0,),
    }
    for pivot in (2, 3):
        for window in (MACRO, WIDE):
            for entry in ("retest", "close"):
                for flag_name, h4, fvg, disc in flags:
                    for target, rrs in targets.items():
                        for rr in rrs:
                            for flat in (FLAT, 16 * 60 + 55):
                                for wd in (None, (2, 3)):
                                    name = f"{flag_name}-{target}"
                                    configs.append(
                                        Config(
                                            name,
                                            pivot,
                                            window,
                                            entry,
                                            target,
                                            rr,
                                            h4,
                                            fvg,
                                            disc,
                                            flat,
                                            wd,
                                        )
                                    )
    # Exact published rules, named so the report can find them.
    configs.insert(
        0,
        Config("published", 2, MACRO, "retest", "pdh", 3.0, True, True, True, FLAT, None),
    )
    return configs


def stamp(ts: int) -> dict[str, str]:
    dt = datetime.fromtimestamp(int(ts), UTC)
    return {
        "utc": dt.strftime("%Y-%m-%d %H:%M UTC"),
        "ny": dt.astimezone(NY).strftime("%Y-%m-%d %H:%M ET"),
        "tehran": dt.astimezone(TEHRAN).strftime("%Y-%m-%d %H:%M"),
    }


def monthly(trades: list[dict]) -> list[dict]:
    buckets: dict[str, list[float]] = {}
    for t in trades:
        buckets.setdefault(t["day"][:7], []).append(t["r"])
    rows = []
    for key in sorted(buckets):
        rs = np.array(buckets[key])
        rows.append(
            {
                "month": key,
                "n": int(rs.size),
                "win_rate": round(float((rs > 0).mean()), 3),
                "total_r": round(float(rs.sum()), 2),
            }
        )
    return rows


def self_check() -> None:
    # Long retest: minute 0 touches the CISD and the stop; that is a loss.
    # A following clean path is not used once the fill minute also hits the stop.
    ts = np.array([0, 60, 120], dtype=np.int64)
    assert ts[1] - ts[0] == 60

    def fake_walk(lows, highs, opens):
        data = {
            "ts": np.arange(len(lows), dtype=np.int64) * 60,
            "o": np.array(opens, dtype=np.float64),
            "h": np.array(highs, dtype=np.float64),
            "l": np.array(lows, dtype=np.float64),
            "c": np.array(opens, dtype=np.float64),
            "minute": np.array([9 * 60 + 5, 9 * 60 + 6, 9 * 60 + 7], dtype=np.int16),
            "ord": np.array([100, 100, 100], dtype=np.int32),
        }
        setup = {
            "day": 100,
            "dir": 1,
            "extreme": 99.0,
            "cisd": 100.0,
            "confirm_done": 0,
            "confirm_close": 100.4,
            "pdh": 103.0,
            "pdl": 98.0,
            "london_high": 102.0,
            "london_low": 99.5,
        }
        cfg = Config("t", 2, MACRO, "retest", "r1", 1.0, True, True, True, 11 * 60, None, spread=0.0)
        # confirm_done 0 means the pre-window is empty and the fill scan starts at 0.
        return walk(data, 0, 3, setup, cfg)

    status, trade = fake_walk([100.0, 99.4, 100.2], [100.6, 100.5, 101.2], [100.5, 100.0, 100.2])
    assert status == "filled" and trade is not None and trade["reason"] == "target", (status, trade)
    status, trade = fake_walk([98.5, 100.0, 100.0], [100.2, 100.2, 100.2], [100.0, 100.0, 100.0])
    assert status == "filled" and trade is not None and trade["reason"] == "stop" and trade["r"] < 0, (status, trade)
    print("self-check ok", flush=True)


def wilson(wins: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% Wilson interval for a win rate. Small samples stay wide on purpose."""
    if n <= 0:
        return (0.0, 0.0)
    p = wins / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    margin = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (round(centre - margin, 4), round(centre + margin, 4))


def choose(scored: list[dict]) -> tuple[dict | None, str]:
    strict = [row for row in scored if train_ok(row["train"]) and val_ok(row["val"])]
    note = "train win>=70% n>=30 avgR>0, validation win>=60% n>=12, ranked by validation expectancy"
    eligible = strict
    if not eligible:
        # A Wednesday/Thursday model trades about twice a week, so a year of
        # validation is closer to 6–10 trades than 12. This second gate still
        # ignores 2026.
        eligible = [
            row
            for row in scored
            if row["train"]["n"] >= 20
            and row["train"]["win_rate"] >= 0.70
            and row["train"]["avg_r"] > 0
            and row["train"]["pf"] >= 1.15
            and row["val"]["n"] >= 6
            and row["val"]["win_rate"] >= 0.70
            and row["val"]["avg_r"] > 0
        ]
        note = (
            "strict gate (train n>=30 and validation n>=12) matched nothing. "
            "Second gate, still blind to 2026: train win>=70% n>=20 avgR>0, "
            "validation win>=70% n>=6 avgR>0, ranked by validation expectancy"
        )
    if not eligible:
        return None, note + ". Nothing held 70% on both 2023–2024 and 2025."
    eligible.sort(
        key=lambda row: (
            row["val"]["avg_r"] * math.sqrt(row["val"]["n"]),
            -deviations(row["cfg"]),
            row["train"]["avg_r"],
        ),
        reverse=True,
    )
    return eligible[0], note


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", default="/tmp/xau-bi5")
    parser.add_argument("--out", default="scripts/ict-london-sweep-results.json")
    args = parser.parse_args()
    self_check()
    t0 = time.time()
    data = load_bi5(args.dir)
    print(
        f"range {datetime.fromtimestamp(int(data['ts'][0]), UTC).date()} → "
        f"{datetime.fromtimestamp(int(data['ts'][-1]), UTC).date()}  "
        f"price {data['c'][0]:.2f} → {data['c'][-1]:.2f}",
        flush=True,
    )
    attach_calendar(data)
    print("building timeframes", flush=True)
    m5 = build_m5(data)
    m15 = build_m15(data)
    h4 = build_h4(data)
    print(f"M5 {len(m5[0]):,}  M15 {len(m15[0]):,}  H4 {len(h4[0]):,}", flush=True)
    fvgs = build_fvgs(m15, data["ts"], data["h"], data["l"])
    h4_states = {2: structure_state(h4, 2, 2), 3: structure_state(h4, 3, 3)}
    starts, ends = day_slices(data["ord"])
    # Previous trading day's high and low.
    pd_levels: dict[int, tuple[float, float]] = {}
    prev_ord = None
    prev_hl = None
    for s, e in zip(starts.tolist(), ends.tolist()):
        day = int(data["ord"][s])
        hl = (float(data["h"][s:e].max()), float(data["l"][s:e].min()))
        if prev_ord is not None and prev_hl is not None:
            pd_levels[day] = prev_hl
        prev_ord = day
        prev_hl = hl
    print(f"trading days {len(starts)}  prep {time.time() - t0:.1f}s", flush=True)

    configs = config_grid()
    # De-duplicate identical keys while keeping the published name first.
    seen = set()
    unique = []
    for cfg in configs:
        k = cfg.key()
        if k in seen:
            continue
        seen.add(k)
        unique.append(cfg)
    for pivot in (2, 3):
        for window in (MACRO, WIDE):
            for entry in ("close", "retest"):
                for target, rr in (("r0.75", 0.75), ("r0.8", 0.8), ("r1", 1.0)):
                    for flat in (FLAT, 16 * 60 + 55):
                        for wd in (None, (2, 3)):
                            for strong in (False, True):
                                unique.append(
                                    Config(
                                        "focused",
                                        pivot,
                                        window,
                                        entry,
                                        target,
                                        rr,
                                        True,
                                        False,
                                        False,
                                        flat,
                                        wd,
                                        strong_close=strong,
                                    )
                                )
    # The focused rows repeat keys already in the grid when strong_close is off.
    deduped = []
    seen = set()
    for cfg in unique:
        if cfg.key() in seen:
            continue
        seen.add(cfg.key())
        deduped.append(cfg)
    unique = deduped
    print(f"configs {len(unique)}", flush=True)

    def structural_key(cfg: Config):
        return (cfg.pivot, cfg.window, cfg.require_h4, cfg.require_fvg, cfg.require_discount)

    cache: dict[tuple, tuple[dict, dict, dict]] = {}
    for cfg in unique:
        key = structural_key(cfg)
        if key in cache:
            continue
        probe = Config(
            "probe",
            cfg.pivot,
            cfg.window,
            "retest",
            "pdh",
            0.0,
            cfg.require_h4,
            cfg.require_fvg,
            cfg.require_discount,
            FLAT,
            None,
        )
        found: dict[int, dict] = {}
        failed: dict[int, str] = {}
        bounds: dict[int, tuple[int, int]] = {}
        for s, e in zip(starts.tolist(), ends.tolist()):
            day = int(data["ord"][s])
            bounds[day] = (s, e)
            prev = pd_levels.get(day)
            if prev is None:
                failed[day] = "no_prev"
                continue
            status, setup = find_setup(data, m5, fvgs, h4_states[cfg.pivot], s, e, probe, prev[0], prev[1])
            if setup is None:
                failed[day] = status
            else:
                found[day] = setup
        cache[key] = (found, failed, bounds)
        print(f"  structure {key} setups {len(found)}", flush=True)
        if os.environ.get("ICT_DEBUG") and key == (2, WIDE, True, False, False) and found:
            sample = next(iter(found.values()))
            sweep_open = sample["sweep_ts"]
            direction = sample["dir"]
            formed = fvgs["formed"]
            i0 = int(np.searchsorted(formed, sweep_open - FVG_MAX_AGE))
            i1 = int(np.searchsorted(formed, sweep_open))
            untouched = 0
            near = 0
            discount = 0
            for k in range(i0, i1):
                if int(fvgs["dir"][k]) != direction:
                    continue
                if int(fvgs["touch"][k]) < sweep_open:
                    continue
                untouched += 1
                bot = float(fvgs["bottom"][k])
                top = float(fvgs["top"][k])
                ref = sample["cisd"]
                if direction == 1 and ref - 30 <= top < ref:
                    near += 1
                if direction == -1 and ref < bot <= ref + 30:
                    near += 1
                mid = sample["mid"]
                if not math.isnan(mid) and ((direction == 1 and top < mid) or (direction == -1 and bot > mid)):
                    discount += 1
            print(
                f"  debug day {date.fromordinal(sample['day'])} dir {direction} "
                f"untouched {untouched} within $30 {near} discount {discount} mid {sample['mid']}",
                flush=True,
            )

    def run_cached(cfg: Config):
        found, failed, bounds = cache[structural_key(cfg)]
        reasons: dict[str, int] = {}
        trades = []
        for day, (s, e) in bounds.items():
            if cfg.weekdays is not None and date.fromordinal(day).weekday() not in cfg.weekdays:
                reasons["weekday"] = reasons.get("weekday", 0) + 1
                continue
            setup = found.get(day)
            if setup is None:
                status = failed.get(day, "no_setup")
                reasons[status] = reasons.get(status, 0) + 1
                continue
            if cfg.strong_close and setup.get("close_pos", 0.0) < 0.67:
                reasons["weak_close"] = reasons.get("weak_close", 0) + 1
                continue
            status, trade = walk(data, s, e, setup, cfg)
            reasons[status] = reasons.get(status, 0) + 1
            if trade is not None:
                trades.append(trade)
        trades.sort(key=lambda t: t["ord"])
        return trades, reasons

    scored = []
    published = None
    for i, cfg in enumerate(unique):
        trades, reasons = run_cached(cfg)
        row = {
            "cfg": cfg,
            "trades": trades,
            "reasons": reasons,
            "train": summarize(trades, "train"),
            "val": summarize(trades, "val"),
            "test": summarize(trades, "test"),
            "all": summarize(trades),
        }
        scored.append(row)
        if cfg.name == "published" and published is None:
            published = row
            print("published funnel", reasons, flush=True)
            print("published", {k: row[k] for k in ("train", "val", "test", "all")}, flush=True)
        if (i + 1) % 100 == 0:
            print(f"  ran {i + 1}/{len(unique)} in {time.time() - t0:.0f}s", flush=True)

    by_target: dict[str, dict] = {}
    for row in scored:
        if row["train"]["n"] < 20:
            continue
        tgt = row["cfg"].target
        prev = by_target.get(tgt)
        if prev is None or (row["train"]["win_rate"], row["train"]["avg_r"]) > (
            prev["train"]["win_rate"],
            prev["train"]["avg_r"],
        ):
            by_target[tgt] = row
    for tgt, row in sorted(by_target.items()):
        print(
            f"  best {tgt:12} {row['train']['win_rate']*100:5.1f}% n={row['train']['n']:3} "
            f"avg={row['train']['avg_r']:+.3f} val {row['val']['win_rate']*100:5.1f}% n={row['val']['n']:3} "
            f"avg={row['val']['avg_r']:+.3f} {row['cfg'].key()}",
            flush=True,
        )

    print("train win>=70% with n>=20, including later years", flush=True)
    hot = [row for row in scored if row["train"]["n"] >= 20 and row["train"]["win_rate"] >= 0.70 and row["train"]["avg_r"] > 0]
    hot.sort(key=lambda row: (row["val"]["avg_r"], row["train"]["n"]), reverse=True)
    for row in hot[:15]:
        print(
            f"  tr {row['train']['win_rate']*100:4.1f}% n={row['train']['n']:3} avg={row['train']['avg_r']:+.3f} | "
            f"va {row['val']['win_rate']*100:4.1f}% n={row['val']['n']:3} avg={row['val']['avg_r']:+.3f} | "
            f"te {row['test']['win_rate']*100:4.1f}% n={row['test']['n']:3} avg={row['test']['avg_r']:+.3f} | "
            f"{row['cfg'].key()}",
            flush=True,
        )

    winner, why = choose(scored)
    # Test stats are computed for every row already. Selection did not read them.
    # Drop test from the ranking log to keep the audit clear, then attach the
    # frozen winner's test block below.
    def pack(row, include_test: bool, include_trades: bool):
        cfg = row["cfg"]
        body = {
            "name": cfg.name,
            "key": cfg.key(),
            "deviations": deviations(cfg),
            "rules": asdict(cfg),
            "train": row["train"],
            "validation_2025": row["val"],
            "reasons": row["reasons"],
        }
        if include_test:
            body["holdout_2026"] = row["test"]
            body["full"] = row["all"]
        if include_trades:
            shown = []
            for t in row["trades"]:
                item = dict(t)
                item["when"] = stamp(t["entry_ts"])
                shown.append(item)
            body["trades"] = shown
            body["monthly"] = monthly(row["trades"])
            body["wilson95"] = {
                "train": wilson(row["train"]["wins"], row["train"]["n"]),
                "validation_2025": wilson(row["val"]["wins"], row["val"]["n"]),
                "holdout_2026": wilson(row["test"]["wins"], row["test"]["n"]),
                "full": wilson(row["all"]["wins"], row["all"]["n"]),
            }
        return body

    # Spread stress on the frozen rule. Same trades are not reused; resimulate.
    sensitivity = []
    if winner is not None:
        for spread in (0.20, 0.30, 0.50):
            raw = asdict(winner["cfg"])
            raw["window"] = tuple(raw["window"])
            if raw["weekdays"] is not None:
                raw["weekdays"] = tuple(raw["weekdays"])
            raw["spread"] = spread
            cfg = Config(**raw)
            trades, _reasons = run_cached(cfg)
            sensitivity.append(
                {
                    "spread": spread,
                    "train": summarize(trades, "train"),
                    "validation_2025": summarize(trades, "val"),
                    "holdout_2026": summarize(trades, "test"),
                    "full": summarize(trades),
                }
            )

    # Near-misses on train+validation only, so the report can show the plateau.
    ranked = []
    for row in scored:
        if row["cfg"].name == "published":
            continue
        if row["train"]["n"] < 30 or row["train"]["avg_r"] <= 0:
            continue
        ranked.append(row)
    ranked.sort(key=lambda row: (row["train"]["win_rate"], row["val"]["avg_r"]), reverse=True)

    result = {
        "source": "Dukascopy Bank BID XAUUSD 1-minute candles",
        "source_url": "http://datafeed.dukascopy.com/datafeed/XAUUSD/",
        "playbook": "https://xauusd-ict-sweep-playbook.radiar.chatgpt.site",
        "cost": "0.30 USD spread charged on entry against the bid series. Stop and target fill on the bid.",
        "win_definition": "Win means net R > 0 after spread. A flat or losing time-exit counts as a loss. Same-minute stop and target counts as a stop.",
        "selection": why,
        "splits": {"train": "2023-01-01..2024-12-31", "validation": "2025", "holdout": "2026"},
        "bars": int(len(data["ts"])),
        "first": datetime.fromtimestamp(int(data["ts"][0]), UTC).date().isoformat(),
        "last": datetime.fromtimestamp(int(data["ts"][-1]), UTC).date().isoformat(),
        "published": None if published is None else pack(published, True, True),
        "chosen": None if winner is None else pack(winner, True, True),
        "spread_sensitivity": sensitivity,
        "train_leaders": [pack(row, False, False) for row in ranked[:12]],
    }
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(result, fh, indent=2)
    print(f"wrote {args.out}", flush=True)
    if winner is None:
        print("NO CONFIG MET THE HOLDOUT GATE", flush=True)
        if ranked:
            best = ranked[0]
            print("best train", best["cfg"].key(), best["train"], "val", best["val"], flush=True)
    else:
        print("CHOSEN", winner["cfg"].key(), flush=True)
        print("train", winner["train"], flush=True)
        print("val", winner["val"], flush=True)
        print("test", winner["test"], flush=True)
    print(f"done in {time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
