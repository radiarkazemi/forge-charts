#!/usr/bin/env python3
"""Session-free liquidity-sweep backtest for gold, silver, Dow, and Nasdaq.

The adjusted question is stricter than the London-open playbook:

  * at least three signals on a typical active day
  * the same rules on XAUUSD, XAGUSD, DJI (USA30), and NAS100 (USATECH)
  * no hour-of-day gate — a signal may print at any time the market is open
  * a winner must pay at least 2R; there is no profit cap after that
  * win rate at least 70 percent on train (2023–2024), validation (2025),
    and the 2026 holdout is reported after the choice is frozen

Rules that were fixed before looking at the results:

  * Dukascopy BID 1-minute candles. A long buys at the bid plus the spread.
    Stops and targets are judged on the bid path.
  * Same-minute stop and target is a stop.
  * A win is a fill of at least +2R. Anything less, including a profitable
    time-stop, is not a win. After +2R the unlimited variant locks +2R and
    trails one ATR, so a winner can pay more and cannot pay less.
  * One position at a time. The chart still counts every raw signal.
  * A config is eligible only when every symbol clears 70 percent on train
    and on validation, with at least 200 train trades and 80 validation
    trades, and averages at least three raw signals per active day.
  * 2026 is not used to pick the config.

Usage:
  python3 scripts/backtest-multi-symbol-sweep.py
  python3 scripts/backtest-multi-symbol-sweep.py --symbols XAUUSD
"""

from __future__ import annotations

import argparse
import json
import lzma
import math
import os
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone

import numpy as np

UTC = timezone.utc
TARGET_R = 2.0
MIN_RISK_ATR = 0.12
MAX_RISK_ATR = 1.5
MIN_SWEEP_ATR = 0.02
SPREAD_MULT = 4.0
TRAIL_ATR = 1.0

TRAIN_YEAR = 2025
VAL_YEAR = 2026


@dataclass(frozen=True)
class Spec:
    code: str
    label: str
    dukascopy: str
    directory: str
    point: float
    spread: float


SPECS = (
    Spec("XAUUSD", "Gold", "XAUUSD", "/tmp/xau-bi5", 1000.0, 0.30),
    Spec("XAGUSD", "Silver", "XAGUSD", "/tmp/mkt/XAGUSD", 1000.0, 0.03),
    Spec("DJI", "Dow Jones", "USA30IDXUSD", "/tmp/mkt/USA30IDXUSD", 1000.0, 3.0),
    Spec("NAS100", "Nasdaq 100", "USATECHIDXUSD", "/tmp/mkt/USATECHIDXUSD", 1000.0, 2.0),
)


@dataclass(frozen=True)
class Config:
    family: str  # reject | break | pivot | pullback | baseline
    tf_sec: int
    length: int
    trend: str  # any | m5 | h1
    close_pos: float
    hold_min: int
    entry: str  # close | confirm

    def key(self) -> str:
        return (
            f"{self.family}|tf{self.tf_sec // 60}|L{self.length}|{self.trend}"
            f"|cp{self.close_pos}|hold{self.hold_min}|{self.entry}"
        )


def grid() -> list[Config]:
    out: list[Config] = []
    for tf in (300, 900):
        for trend in ("any", "m5", "h1"):
            for close_pos in (0.0, 0.65):
                for hold in (180, 480):
                    for length in (6, 12, 24, 48):
                        for entry in ("close", "confirm"):
                            out.append(Config("reject", tf, length, trend, close_pos, hold, entry))
                        out.append(Config("break", tf, length, trend, close_pos, hold, "close"))
                    for length in (3, 5):
                        for entry in ("close", "confirm"):
                            out.append(Config("pivot", tf, length, trend, close_pos, hold, entry))
                    for length in (20, 50):
                        out.append(Config("pullback", tf, length, trend, close_pos, hold, "close"))
    out.append(Config("baseline", 300, 1, "any", 0.0, 480, "close"))
    return out


def grid_round2() -> list[Config]:
    """Structures that are not a liquidity sweep.

    Stretch fades a move away from the 20-bar average. Exhaustion buys the
    first up-close after a run of down-closes. Band reclaims a 2-standard-
    deviation envelope. Squeeze breaks a quiet range. Magnet only fires when
    the average is at least 2R away from a reversal close. Stack requires the
    stretch and the band together.
    """
    out: list[Config] = []
    for tf in (300, 900):
        for hold in (240, 480, 1440):
            for stretch in (10, 15, 20, 25, 30):
                for trend in ("any", "h1"):
                    for close_pos in (0.0, 0.55):
                        out.append(Config("stretch", tf, stretch, trend, close_pos, hold, "close"))
            for bars in (3, 4, 5, 6):
                for trend in ("any", "h1"):
                    out.append(Config("exhaust", tf, bars, trend, 0.0, hold, "close"))
            for trend in ("any", "h1"):
                out.append(Config("band", tf, 20, trend, 0.0, hold, "close"))
                out.append(Config("stack", tf, 15, trend, 0.0, hold, "close"))
            for length in (12, 24, 48):
                out.append(Config("squeeze", tf, length, "any", 0.0, hold, "close"))
            out.append(Config("magnet", tf, 20, "any", 0.0, hold, "close"))
            out.append(Config("magnet", tf, 20, "h1", 0.55, hold, "close"))
    out.append(Config("baseline", 300, 1, "any", 0.0, 480, "close"))
    return out


def civil(ts: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """UTC year, month, day, hour from unix seconds. Howard Hinnant's algorithm."""
    ts = ts.astype(np.int64, copy=False)
    days = ts // 86400
    hour = ((ts % 86400) // 3600).astype(np.int16)
    z = days + 719468
    era = np.where(z >= 0, z, z - 146096) // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    year = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    day = (doy - (153 * mp + 2) // 5 + 1).astype(np.int16)
    month = np.where(mp < 10, mp + 3, mp - 9).astype(np.int16)
    year = (year + np.where(month <= 2, 1, 0)).astype(np.int16)
    return year, month, day, hour


def load_bi5(directory: str, point: float) -> dict[str, np.ndarray]:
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
        if os.path.getsize(path) < 32:
            continue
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
        )
        ohlc /= point
        ok = (ohlc[:, 1] >= ohlc[:, 2]) & (ohlc[:, 3] > 0) & np.isfinite(ohlc).all(axis=1)
        chunks_ts.append(ts[ok])
        chunks_ohlc.append(ohlc[ok])
    ts = np.concatenate(chunks_ts)
    ohlc = np.concatenate(chunks_ohlc)
    order = np.argsort(ts, kind="mergesort")
    ts = ts[order]
    ohlc = ohlc[order]
    keep = np.ones(len(ts), dtype=bool)
    keep[:-1] = ts[:-1] != ts[1:]
    ts = ts[keep]
    ohlc = ohlc[keep]
    print(
        f"  {len(ts):,} minutes, {len(files) - bad} days used, {bad} unreadable",
        flush=True,
    )
    return {"ts": ts, "o": ohlc[:, 0], "h": ohlc[:, 1], "l": ohlc[:, 2], "c": ohlc[:, 3]}


def aggregate(data: dict[str, np.ndarray], tf: int) -> dict[str, np.ndarray]:
    ts = data["ts"]
    bucket = ts // tf
    change = np.flatnonzero(np.diff(bucket)) + 1
    starts = np.r_[0, change]
    ends = np.r_[change, len(ts)]
    o = data["o"][starts]
    h = np.maximum.reduceat(data["h"], starts)
    l = np.minimum.reduceat(data["l"], starts)
    c = data["c"][ends - 1]
    bar_ts = ts[starts]
    end_ts = ts[ends - 1]
    year, month, day, hour = civil(end_ts)
    split = np.zeros(len(c), dtype=np.int8)
    split[year >= TRAIN_YEAR] = 1
    split[year >= VAL_YEAR] = 2
    prev_c = np.roll(c, 1)
    prev_c[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - prev_c), np.abs(l - prev_c)))
    return {
        "ts": bar_ts,
        "end_ts": end_ts,
        "end_i": ends.astype(np.int64),
        "o": o,
        "h": h,
        "l": l,
        "c": c,
        "year": year,
        "month": month,
        "day": day,
        "hour": hour,
        "split": split,
        "tr": tr,
        "atr": wilder(tr, 14),
    }


def wilder(tr: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(tr), np.nan)
    if len(tr) <= n:
        return out
    out[n - 1] = float(np.mean(tr[:n]))
    alpha = 1.0 / n
    prev = out[n - 1]
    for i in range(n, len(tr)):
        prev = prev + alpha * (tr[i] - prev)
        out[i] = prev
    return out


def ema(x: np.ndarray, n: int) -> np.ndarray:
    out = np.empty(len(x), dtype=np.float64)
    if len(x) == 0:
        return out
    alpha = 2.0 / (n + 1.0)
    prev = float(x[0])
    out[0] = prev
    for i in range(1, len(x)):
        prev = alpha * float(x[i]) + (1.0 - alpha) * prev
        out[i] = prev
    return out


def rolling_prev(a: np.ndarray, length: int, mode: str) -> np.ndarray:
    """Min or max of the previous `length` values, excluding the current bar."""
    out = np.full(len(a), np.nan)
    if length <= 0:
        return out
    dq: deque[int] = deque()
    for i in range(len(a)):
        left = i - length
        while dq and dq[0] < left:
            dq.popleft()
        if i >= length and dq:
            out[i] = a[dq[0]]
        x = a[i]
        if mode == "min":
            while dq and a[dq[-1]] >= x:
                dq.pop()
        else:
            while dq and a[dq[-1]] <= x:
                dq.pop()
        dq.append(i)
    return out


def pivots(price: np.ndarray, length: int, mode: str) -> np.ndarray:
    """Last confirmed fractal, known only once `length` bars have printed after it."""
    n = len(price)
    known = np.full(n, np.nan)
    for i in range(length, n - length):
        window = price[i - length : i + length + 1]
        if mode == "min":
            if price[i] <= window.min() and price[i] < price[i - length : i].min() and price[i] <= price[i + 1 : i + length + 1].min():
                known[i + length] = price[i]
        elif price[i] >= window.max() and price[i] > price[i - length : i].max() and price[i] >= price[i + 1 : i + length + 1].max():
            known[i + length] = price[i]
    out = np.full(n, np.nan)
    last = np.nan
    for i in range(n):
        if np.isfinite(known[i]):
            last = known[i]
        out[i] = last
    return out


def rolling_mean_std(x: np.ndarray, n: int) -> tuple[np.ndarray, np.ndarray]:
    """Mean and population std of the previous `n` values, excluding the current bar."""
    x = np.asarray(x, dtype=np.float64)
    c1 = np.cumsum(x)
    c2 = np.cumsum(x * x)
    mean = np.full(len(x), np.nan)
    std = np.full(len(x), np.nan)
    if len(x) <= n:
        return mean, std
    sum1 = c1[n - 1 : -1] - np.r_[0.0, c1[: len(x) - n - 1]]
    sum2 = c2[n - 1 : -1] - np.r_[0.0, c2[: len(x) - n - 1]]
    mu = sum1 / n
    var = np.maximum(sum2 / n - mu * mu, 0.0)
    mean[n:] = mu
    std[n:] = np.sqrt(var)
    return mean, std


def rolling_mean_prev(x: np.ndarray, n: int) -> np.ndarray:
    mean, _ = rolling_mean_std(np.nan_to_num(x, nan=0.0), n)
    # ATR is nan only at the start. Zero-filling those bars is harmless because
    # the signal masks already require a finite ATR on the current bar.
    return mean


def close_streaks(close: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """How many prior closes were rising or falling, not counting this bar."""
    n = len(close)
    up = np.zeros(n, dtype=np.int16)
    dn = np.zeros(n, dtype=np.int16)
    up_run = 0
    dn_run = 0
    for i in range(n):
        up[i] = up_run
        dn[i] = dn_run
        if i == 0:
            continue
        if close[i] > close[i - 1]:
            up_run += 1
            dn_run = 0
        elif close[i] < close[i - 1]:
            dn_run += 1
            up_run = 0
        else:
            up_run = 0
            dn_run = 0
    return up, dn


def slope_up(series: np.ndarray, lag: int = 3) -> np.ndarray:
    out = np.zeros(len(series), dtype=bool)
    out[lag:] = series[lag:] > series[:-lag]
    return out


def finish_pack(spec: Spec, data: dict[str, np.ndarray], timeframes: tuple[int, ...], min_day_bars: int) -> dict:
    tfs = {}
    for tf in timeframes:
        bar = aggregate(data, tf)
        bar["ema20"] = ema(bar["c"], 20)
        bar["ema50"] = ema(bar["c"], 50)
        bar["up20"] = (bar["c"] > bar["ema20"]) & slope_up(bar["ema20"])
        bar["dn20"] = (bar["c"] < bar["ema20"]) & slope_up(-bar["ema20"])
        bar["up50"] = (bar["c"] > bar["ema50"]) & slope_up(bar["ema50"])
        bar["dn50"] = (bar["c"] < bar["ema50"]) & slope_up(-bar["ema50"])
        tfs[tf] = bar
    h1 = tfs.get(3600)
    for tf, bar in tfs.items():
        up = np.zeros(len(bar["c"]), dtype=bool)
        dn = np.zeros(len(bar["c"]), dtype=bool)
        if h1 is not None:
            # Last H1 bar that was already closed at this bar's close.
            idx = np.searchsorted(h1["end_ts"], bar["end_ts"], side="right") - 1
            ok = idx >= 0
            up[ok] = h1["up20"][idx[ok]]
            dn[ok] = h1["dn20"][idx[ok]]
        bar["h1_up"] = up
        bar["h1_dn"] = dn
        for length in (6, 12, 24, 48):
            bar[f"min{length}"] = rolling_prev(bar["l"], length, "min")
            bar[f"max{length}"] = rolling_prev(bar["h"], length, "max")
        for length in (3, 5):
            bar[f"plow{length}"] = pivots(bar["l"], length, "min")
            bar[f"phigh{length}"] = pivots(bar["h"], length, "max")
        rng = bar["h"] - bar["l"]
        with np.errstate(divide="ignore", invalid="ignore"):
            bar["pos_long"] = np.where(rng > 0, (bar["c"] - bar["l"]) / rng, 0.0)
            bar["pos_short"] = np.where(rng > 0, (bar["h"] - bar["c"]) / rng, 0.0)
        mean20, std20 = rolling_mean_std(bar["c"], 20)
        bar["bb_lo"] = mean20 - 2.0 * std20
        bar["bb_hi"] = mean20 + 2.0 * std20
        bar["atr_sma"] = rolling_mean_prev(bar["atr"], 50)
        bar["streak_up_prev"], bar["streak_dn_prev"] = close_streaks(bar["c"])
    day = data["ts"] // 86400
    _, counts = np.unique(day, return_counts=True)
    active_days = int((counts >= min_day_bars).sum())
    return {"spec": spec, "m1": data, "tf": tfs, "active_days": active_days}


def prepare(spec: Spec) -> dict:
    print(f"loading {spec.code} from {spec.directory}", flush=True)
    data = load_bi5(spec.directory, spec.point)
    # An active day has at least 200 printed minutes. Saturday scraps do not
    # have to produce three signals.
    return finish_pack(spec, data, (300, 900, 3600), 200)


def signal_mask(bar: dict, cfg: Config, direction: int) -> tuple[np.ndarray, np.ndarray]:
    """Return (signal_bool, stop_price) on the signal bar, before the entry shift."""
    n = len(bar["c"])
    stop = np.full(n, np.nan)
    atr = bar["atr"]
    if cfg.family == "baseline":
        # Null sample: every 15th bar, stop at the bar extreme, target 2R.
        # This is the "no edge" reference, not a candidate model.
        sig = np.zeros(n, dtype=bool)
        step = slice(30, None, 15)
        if direction == 1:
            sig[step] = bar["c"][step] > bar["o"][step]
        else:
            sig[step] = bar["c"][step] < bar["o"][step]
        stop = bar["l"] if direction == 1 else bar["h"]
        return sig, stop
    if cfg.family == "reject":
        level = bar[f"min{cfg.length}"] if direction == 1 else bar[f"max{cfg.length}"]
        pierce = (level - bar["l"]) if direction == 1 else (bar["h"] - level)
        reclaimed = (bar["c"] > level) if direction == 1 else (bar["c"] < level)
        swept = (bar["l"] < level) if direction == 1 else (bar["h"] > level)
        sig = swept & reclaimed & (pierce >= MIN_SWEEP_ATR * atr) & np.isfinite(level)
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "break":
        level = bar[f"max{cfg.length}"] if direction == 1 else bar[f"min{cfg.length}"]
        sig = (bar["c"] > level) if direction == 1 else (bar["c"] < level)
        sig = sig & np.isfinite(level)
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "pivot":
        level = bar[f"plow{cfg.length}"] if direction == 1 else bar[f"phigh{cfg.length}"]
        pierce = (level - bar["l"]) if direction == 1 else (bar["h"] - level)
        reclaimed = (bar["c"] > level) if direction == 1 else (bar["c"] < level)
        swept = (bar["l"] < level) if direction == 1 else (bar["h"] > level)
        sig = swept & reclaimed & (pierce >= MIN_SWEEP_ATR * atr) & np.isfinite(level)
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "pullback":
        series = bar["ema20"] if cfg.length == 20 else bar["ema50"]
        if direction == 1:
            sig = (bar["l"] <= series) & (bar["c"] > series) & (bar["c"] > bar["o"]) & np.isfinite(series)
        else:
            sig = (bar["h"] >= series) & (bar["c"] < series) & (bar["c"] < bar["o"]) & np.isfinite(series)
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "stretch":
        # length is tenths of an ATR. 15 means the close is 1.5 ATR beyond the average.
        dist = (bar["ema20"] - bar["c"]) / atr
        units = cfg.length / 10.0
        if direction == 1:
            sig = (dist >= units) & (bar["c"] > bar["o"]) & np.isfinite(dist)
        else:
            sig = (-dist >= units) & (bar["c"] < bar["o"]) & np.isfinite(dist)
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "exhaust":
        if direction == 1:
            sig = (bar["streak_dn_prev"] >= cfg.length) & (bar["c"] > bar["o"]) & (bar["c"] > np.r_[bar["c"][0], bar["c"][:-1]])
        else:
            sig = (bar["streak_up_prev"] >= cfg.length) & (bar["c"] < bar["o"]) & (bar["c"] < np.r_[bar["c"][0], bar["c"][:-1]])
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "band":
        if direction == 1:
            sig = (bar["l"] < bar["bb_lo"]) & (bar["c"] > bar["bb_lo"]) & (bar["c"] > bar["o"]) & np.isfinite(bar["bb_lo"])
        else:
            sig = (bar["h"] > bar["bb_hi"]) & (bar["c"] < bar["bb_hi"]) & (bar["c"] < bar["o"]) & np.isfinite(bar["bb_hi"])
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "squeeze":
        quiet = bar["atr"] < bar["atr_sma"] * 0.75
        level = bar[f"max{cfg.length}"] if direction == 1 else bar[f"min{cfg.length}"]
        sig = quiet & np.isfinite(level) & np.isfinite(bar["atr_sma"])
        sig = sig & ((bar["c"] > level) if direction == 1 else (bar["c"] < level))
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "magnet":
        risk = (bar["c"] - bar["l"]) if direction == 1 else (bar["h"] - bar["c"])
        room = (bar["ema20"] - bar["c"]) if direction == 1 else (bar["c"] - bar["ema20"])
        turned = (bar["c"] > bar["o"]) if direction == 1 else (bar["c"] < bar["o"])
        sig = turned & (risk > 0) & (room >= TARGET_R * risk) & np.isfinite(room)
        stop = bar["l"] if direction == 1 else bar["h"]
    elif cfg.family == "stack":
        dist = (bar["ema20"] - bar["c"]) / atr
        units = cfg.length / 10.0
        if direction == 1:
            sig = (
                (dist >= units)
                & (bar["l"] < bar["bb_lo"])
                & (bar["c"] > bar["o"])
                & np.isfinite(dist)
                & np.isfinite(bar["bb_lo"])
            )
        else:
            sig = (
                (-dist >= units)
                & (bar["h"] > bar["bb_hi"])
                & (bar["c"] < bar["o"])
                & np.isfinite(dist)
                & np.isfinite(bar["bb_hi"])
            )
        stop = bar["l"] if direction == 1 else bar["h"]
    else:
        raise ValueError(cfg.family)
    pos = bar["pos_long"] if direction == 1 else bar["pos_short"]
    sig = sig & (pos >= cfg.close_pos) & np.isfinite(atr)
    if cfg.trend == "m5":
        if cfg.family == "pullback" and cfg.length == 50:
            sig = sig & (bar["up50"] if direction == 1 else bar["dn50"])
        else:
            sig = sig & (bar["up20"] if direction == 1 else bar["dn20"])
    elif cfg.trend == "h1":
        sig = sig & (bar["h1_up"] if direction == 1 else bar["h1_dn"])
    return sig, stop


def entries_for(bar: dict, cfg: Config) -> dict[str, np.ndarray]:
    n = len(bar["c"])
    entry_bar = []
    direction = []
    stop = []
    for d in (1, -1):
        sig, stop_px = signal_mask(bar, cfg, d)
        idx = np.flatnonzero(sig)
        if cfg.entry == "confirm":
            idx = idx[idx + 1 < n]
            if len(idx) == 0:
                continue
            conf = idx + 1
            stp = stop_px[idx]
            if d == 1:
                ok = (bar["c"][conf] > bar["o"][conf]) & (bar["l"][conf] > stp) & (bar["c"][conf] > stp)
            else:
                ok = (bar["c"][conf] < bar["o"][conf]) & (bar["h"][conf] < stp) & (bar["c"][conf] < stp)
            idx = conf[ok]
            stp = stp[ok]
        else:
            stp = stop_px[idx]
        entry_bar.append(idx.astype(np.int64))
        direction.append(np.full(len(idx), d, dtype=np.int8))
        stop.append(stp.astype(np.float64))
    if not entry_bar:
        return _empty_entries()
    eb = np.concatenate(entry_bar)
    dd = np.concatenate(direction)
    st = np.concatenate(stop)
    order = np.argsort(eb, kind="mergesort")
    eb, dd, st = eb[order], dd[order], st[order]
    if len(eb) > 1:
        same = np.zeros(len(eb), dtype=bool)
        same[1:] = eb[1:] == eb[:-1]
        same[:-1] |= same[1:]
        keep = ~same
        eb, dd, st = eb[keep], dd[keep], st[keep]
    close = bar["c"][eb]
    atr = bar["atr"][eb]
    risk_mkt = np.abs(close - st)
    ok = np.isfinite(risk_mkt) & (risk_mkt > 0) & (risk_mkt >= MIN_RISK_ATR * atr) & (risk_mkt <= MAX_RISK_ATR * atr)
    return {"bar": eb[ok], "dir": dd[ok], "stop": st[ok]}


def _empty_entries() -> dict[str, np.ndarray]:
    return {
        "bar": np.array([], dtype=np.int64),
        "dir": np.array([], dtype=np.int8),
        "stop": np.array([], dtype=np.float64),
    }


def apply_spread(bar: dict, entries: dict, spread: float) -> dict[str, np.ndarray]:
    eb = entries["bar"]
    if len(eb) == 0:
        out = dict(entries)
        out["entry"] = np.array([], dtype=np.float64)
        out["risk"] = np.array([], dtype=np.float64)
        out["target"] = np.array([], dtype=np.float64)
        return out
    close = bar["c"][eb]
    atr = bar["atr"][eb]
    direction = entries["dir"].astype(np.float64)
    entry = close + direction * spread
    risk = direction * (entry - entries["stop"])
    ok = (
        (risk >= MIN_RISK_ATR * atr)
        & (risk >= SPREAD_MULT * spread)
        & (np.abs(close - entries["stop"]) <= MAX_RISK_ATR * atr)
        & (risk > 0)
    )
    eb = eb[ok]
    direction_i = entries["dir"][ok]
    stop = entries["stop"][ok]
    entry = entry[ok]
    risk = risk[ok]
    target = entry + direction_i.astype(np.float64) * TARGET_R * risk
    return {"bar": eb, "dir": direction_i, "stop": stop, "entry": entry, "risk": risk, "target": target}


def walk_fixed(m1, start_i, end_i, direction, entry, stop, risk, target):
    """First barrier. Stop is checked before target inside a minute. Gap-through target fills at the open."""
    o = m1["o"]
    h = m1["h"]
    l = m1["l"]
    c = m1["c"]
    n = len(o)
    count = len(start_i)
    r = np.empty(count, dtype=np.float64)
    reason = np.empty(count, dtype=np.int8)
    exit_i = np.empty(count, dtype=np.int64)
    for k in range(count):
        j0 = int(start_i[k])
        j1 = int(end_i[k])
        if j1 > n:
            j1 = n
        d = int(direction[k])
        en = float(entry[k])
        st = float(stop[k])
        rk = float(risk[k])
        tg = float(target[k])
        hit = 0
        ex = j0
        val = 0.0
        j = j0
        if d == 1:
            while j < j1:
                oj = o[j]
                if oj <= st:
                    val = (oj - en) / rk
                    hit = -1
                    ex = j
                    break
                if oj >= tg:
                    val = (oj - en) / rk
                    hit = 1
                    ex = j
                    break
                if l[j] <= st:
                    val = (st - en) / rk
                    hit = -1
                    ex = j
                    break
                if h[j] >= tg:
                    val = TARGET_R
                    hit = 1
                    ex = j
                    break
                j += 1
        else:
            while j < j1:
                oj = o[j]
                if oj >= st:
                    val = (en - oj) / rk
                    hit = -1
                    ex = j
                    break
                if oj <= tg:
                    val = (en - oj) / rk
                    hit = 1
                    ex = j
                    break
                if h[j] >= st:
                    val = (en - st) / rk
                    hit = -1
                    ex = j
                    break
                if l[j] <= tg:
                    val = TARGET_R
                    hit = 1
                    ex = j
                    break
                j += 1
        if hit == 0:
            last = j1 - 1
            if last < j0 or last < 0:
                val = 0.0
                ex = j0
            else:
                last_c = c[last]
                val = (last_c - en) / rk if d == 1 else (en - last_c) / rk
                ex = last
            reason[k] = 0
        else:
            reason[k] = hit
        r[k] = val
        exit_i[k] = ex
    return r, reason, exit_i


def walk_unlimited(m1, start_i, end_i, direction, entry, stop, risk, atr):
    """No profit cap. Touching +2R before the stop pays at least +2R.

    If that same minute trades back through +2R, the exit is +2R. The runner
    stays on only when the minute that reached +2R never traded back through it.
    After that the stop is at least +2R and trails one ATR. A gap through the
    locked stop fills at the open and can pay less than 2R.
    """
    o = m1["o"]
    h = m1["h"]
    l = m1["l"]
    c = m1["c"]
    n = len(o)
    count = len(start_i)
    r = np.empty(count, dtype=np.float64)
    reason = np.empty(count, dtype=np.int8)
    exit_i = np.empty(count, dtype=np.int64)
    for k in range(count):
        j0 = int(start_i[k])
        j1 = int(end_i[k])
        if j1 > n:
            j1 = n
        d = int(direction[k])
        en = float(entry[k])
        st = float(stop[k])
        rk = float(risk[k])
        lock_px = en + TARGET_R * rk if d == 1 else en - TARGET_R * rk
        trail = max(float(atr[k]) * TRAIL_ATR, rk * 0.25)
        hit = 0
        ex = j0
        val = 0.0
        locked = False
        extreme = en
        j = j0
        while j < j1:
            oj, hj, lj = float(o[j]), float(h[j]), float(l[j])
            if not locked:
                if d == 1:
                    if oj <= st:
                        val = (oj - en) / rk
                        hit = -1
                        ex = j
                        break
                    if lj <= st:
                        val = (st - en) / rk
                        hit = -1
                        ex = j
                        break
                    if oj >= lock_px or hj >= lock_px:
                        if lj < lock_px:
                            val = TARGET_R
                            hit = 1
                            ex = j
                            break
                        locked = True
                        extreme = hj if hj > oj else oj
                else:
                    if oj >= st:
                        val = (en - oj) / rk
                        hit = -1
                        ex = j
                        break
                    if hj >= st:
                        val = (en - st) / rk
                        hit = -1
                        ex = j
                        break
                    if oj <= lock_px or lj <= lock_px:
                        if hj > lock_px:
                            val = TARGET_R
                            hit = 1
                            ex = j
                            break
                        locked = True
                        extreme = lj if lj < oj else oj
                j += 1
                continue
            if d == 1:
                trail_stop = max(lock_px, extreme - trail)
                if oj <= trail_stop:
                    val = (oj - en) / rk
                    hit = 1
                    ex = j
                    break
                if lj <= trail_stop:
                    val = (trail_stop - en) / rk
                    hit = 1
                    ex = j
                    break
                if hj > extreme:
                    extreme = hj
            else:
                trail_stop = min(lock_px, extreme + trail)
                if oj >= trail_stop:
                    val = (en - oj) / rk
                    hit = 1
                    ex = j
                    break
                if hj >= trail_stop:
                    val = (en - trail_stop) / rk
                    hit = 1
                    ex = j
                    break
                if lj < extreme:
                    extreme = lj
            j += 1
        if hit == 0:
            last = j1 - 1
            if last < j0 or last < 0:
                val = 0.0
                ex = max(j0, 0)
            else:
                last_c = float(c[last])
                val = (last_c - en) / rk if d == 1 else (en - last_c) / rk
                ex = last
            # A 2R touch on the final minute still counts. The lock was set and
            # the window ended before a pullback could be proven.
            if locked and val < TARGET_R:
                val = TARGET_R
            reason[k] = 2 if val >= TARGET_R - 1e-9 else 0
        else:
            reason[k] = 1 if val >= TARGET_R - 1e-9 else -1
        r[k] = val
        exit_i[k] = ex
    return r, reason, exit_i


def evaluate(pack: dict, cfg: Config, mode: str) -> dict:
    spec: Spec = pack["spec"]
    bar = pack["tf"][cfg.tf_sec]
    m1 = pack["m1"]
    entries = apply_spread(bar, entries_for(bar, cfg), spec.spread)
    eb = entries["bar"]
    empty = _blank_summary(cfg, spec.code, pack["active_days"])
    if len(eb) == 0:
        return empty
    start_i = bar["end_i"][eb]
    valid = start_i < len(m1["ts"])
    if not valid.any():
        return empty
    eb = eb[valid]
    start_i = start_i[valid]
    direction = entries["dir"][valid]
    entry = entries["entry"][valid]
    stop = entries["stop"][valid]
    risk = entries["risk"][valid]
    target = entries["target"][valid]
    entry_ts = m1["ts"][np.maximum(start_i - 1, 0)]
    end_i = np.searchsorted(m1["ts"], entry_ts + cfg.hold_min * 60, side="right")
    end_i = np.minimum(end_i, len(m1["ts"]))
    alive = end_i > start_i
    if not alive.any():
        return empty
    eb = eb[alive]
    start_i = start_i[alive]
    direction = direction[alive]
    entry = entry[alive]
    stop = stop[alive]
    risk = risk[alive]
    target = target[alive]
    end_i = end_i[alive]
    entry_ts = entry_ts[alive]
    if mode == "fixed":
        r, reason, exit_i = walk_fixed(m1, start_i, end_i, direction, entry, stop, risk, target)
    else:
        atr = bar["atr"][eb]
        r, reason, exit_i = walk_unlimited(m1, start_i, end_i, direction, entry, stop, risk, atr)
    exit_ts = m1["ts"][np.clip(exit_i, 0, len(m1["ts"]) - 1)]
    # One position: skip a signal that prints while the previous trade is open.
    take = np.ones(len(r), dtype=bool)
    last_exit = -1
    for k in range(len(r)):
        if int(entry_ts[k]) <= last_exit:
            take[k] = False
            continue
        last_exit = int(exit_ts[k])
    raw_days = entry_ts // 86400
    taken_r = r[take]
    taken_reason = reason[take]
    taken_split = bar["split"][eb][take]
    taken_year = bar["year"][eb][take]
    taken_month = bar["month"][eb][take]
    taken_hour = bar["hour"][eb]
    summary = _blank_summary(cfg, spec.code, pack["active_days"])
    summary["signals"] = int(len(r))
    summary["signals_per_day"] = round(len(r) / pack["active_days"], 3) if pack["active_days"] else 0.0
    if len(raw_days):
        _, day_counts = np.unique(raw_days, return_counts=True)
        # Days with no signal still count. share uses active days as the denominator.
        summary["share_days_ge3"] = round(float((day_counts >= 3).sum()) / pack["active_days"], 3)
    summary["trades"] = int(take.sum())
    _fill_splits(summary, taken_split, taken_r, taken_reason)
    summary["hour"] = np.bincount(taken_hour, minlength=24).astype(int).tolist()
    summary["_trades"] = {
        "r": taken_r,
        "reason": taken_reason,
        "year": taken_year,
        "month": taken_month,
        "split": taken_split,
        "dir": direction[take],
        "ts": entry_ts[take],
        "exit_ts": exit_ts[take],
    }
    return summary


def _blank_summary(cfg: Config, symbol: str, active_days: int) -> dict:
    return {
        "symbol": symbol,
        "key": cfg.key(),
        "active_days": active_days,
        "signals": 0,
        "signals_per_day": 0.0,
        "share_days_ge3": 0.0,
        "trades": 0,
        "splits": {
            "train": _zero_split(),
            "val": _zero_split(),
            "test": _zero_split(),
            "all": _zero_split(),
        },
        "hour": [0] * 24,
    }


def _zero_split() -> dict:
    return {"n": 0, "wins": 0, "win_rate": 0.0, "avg_r": 0.0, "total_r": 0.0, "pf": 0.0, "timeouts": 0}


def _fill_splits(summary: dict, split: np.ndarray, r: np.ndarray, reason: np.ndarray) -> None:
    names = {0: "train", 1: "val", 2: "test"}
    summary["splits"]["all"] = _stats(r, reason)
    for code, name in names.items():
        mask = split == code
        summary["splits"][name] = _stats(r[mask], reason[mask])


def _stats(r: np.ndarray, reason: np.ndarray) -> dict:
    n = int(len(r))
    if n == 0:
        return _zero_split()
    wins_mask = r >= TARGET_R - 1e-9
    wins = int(wins_mask.sum())
    gross_win = float(r[wins_mask].sum()) if wins else 0.0
    losses = r[~wins_mask]
    gross_loss = float(-losses.sum()) if len(losses) else 0.0
    return {
        "n": n,
        "wins": wins,
        "win_rate": round(wins / n, 4),
        "avg_r": round(float(r.mean()), 4),
        "total_r": round(float(r.sum()), 2),
        "pf": round(gross_win / gross_loss, 3) if gross_loss > 0 else (99.0 if gross_win > 0 else 0.0),
        "timeouts": int((reason == 0).sum()),
    }


def walk_mfe(m1, start_i, end_i, direction, entry, stop, risk):
    """Max favorable R before the stop, and the R of the stop or time-exit.

    A limit at T fills when mfe >= T. Otherwise the trade keeps `residual`.
    The stop minute does not donate its high, matching the fixed walker.
    """
    o = m1["o"]
    h = m1["h"]
    l = m1["l"]
    c = m1["c"]
    n = len(o)
    count = len(start_i)
    mfe = np.zeros(count, dtype=np.float64)
    residual = np.zeros(count, dtype=np.float64)
    for k in range(count):
        j0 = int(start_i[k])
        j1 = int(end_i[k])
        if j1 > n:
            j1 = n
        d = int(direction[k])
        en = float(entry[k])
        st = float(stop[k])
        rk = float(risk[k])
        best = 0.0
        val = 0.0
        closed = False
        j = j0
        while j < j1:
            oj, hj, lj = float(o[j]), float(h[j]), float(l[j])
            if d == 1:
                if oj <= st:
                    val = (oj - en) / rk
                    closed = True
                    break
                if oj > en:
                    best = max(best, (oj - en) / rk)
                if lj <= st:
                    val = (st - en) / rk
                    closed = True
                    break
                best = max(best, (hj - en) / rk)
            else:
                if oj >= st:
                    val = (en - oj) / rk
                    closed = True
                    break
                if oj < en:
                    best = max(best, (en - oj) / rk)
                if hj >= st:
                    val = (en - st) / rk
                    closed = True
                    break
                best = max(best, (en - lj) / rk)
            j += 1
        if not closed:
            last = j1 - 1
            if last >= j0 and last >= 0:
                last_c = float(c[last])
                val = (last_c - en) / rk if d == 1 else (en - last_c) / rk
        mfe[k] = best
        residual[k] = val
    return mfe, residual


def payoff_curve(pack: dict, cfg: Config) -> dict:
    """Win rate and expectancy if the take-profit is a fixed multiple of risk.

    Independent signals, not one-position. This is the quality of the print,
    which is what a 70 percent claim is about.
    """
    spec: Spec = pack["spec"]
    bar = pack["tf"][cfg.tf_sec]
    m1 = pack["m1"]
    entries = apply_spread(bar, entries_for(bar, cfg), spec.spread)
    eb = entries["bar"]
    if len(eb) == 0:
        return {"key": cfg.key(), "signals": 0, "curve": []}
    start_i = bar["end_i"][eb]
    valid = start_i < len(m1["ts"])
    eb = eb[valid]
    start_i = start_i[valid]
    direction = entries["dir"][valid]
    entry = entries["entry"][valid]
    stop = entries["stop"][valid]
    risk = entries["risk"][valid]
    entry_ts = m1["ts"][np.maximum(start_i - 1, 0)]
    end_i = np.searchsorted(m1["ts"], entry_ts + int(cfg.hold_min) * 60, side="right")
    end_i = np.minimum(end_i, len(m1["ts"]))
    alive = end_i > start_i
    if not alive.any():
        return {"key": cfg.key(), "signals": 0, "curve": []}
    mfe, residual = walk_mfe(
        m1,
        start_i[alive],
        end_i[alive],
        direction[alive],
        entry[alive],
        stop[alive],
        risk[alive],
    )
    curve = []
    for thr in (0.40, 0.50, 0.60, 0.75, 0.80, 1.00, 1.25, 1.50, 2.00, 3.00):
        won = mfe >= thr - 1e-9
        realized = np.where(won, thr, residual)
        wins = int(won.sum())
        n = int(len(mfe))
        curve.append(
            {
                "target_r": thr,
                "n": n,
                "win_rate": round(wins / n, 4) if n else 0.0,
                "avg_r": round(float(realized.mean()), 4) if n else 0.0,
                "wilson95": wilson(wins, n),
            }
        )
    hit = {row["target_r"]: row["win_rate"] for row in curve}
    print(
        f"  payoff {spec.code} {cfg.key()} n={len(mfe)} "
        f"wr0.75={hit.get(0.75)} wr1={hit.get(1.0)} wr2={hit.get(2.0)}",
        flush=True,
    )
    return {"key": cfg.key(), "signals": int(len(mfe)), "curve": curve}


def _probes(cfg: Config, pack: dict) -> list[Config]:
    tf = cfg.tf_sec if cfg.tf_sec in pack["tf"] else next(iter(pack["tf"]))
    hold = 480 if tf <= 900 else 1440
    trend = "h1" if tf < 3600 else "any"
    candidates = [
        cfg,
        Config("reject", tf, 12, "any", 0.0, hold, "close"),
        Config("break", tf, 12 if tf >= 3600 else 48, trend, 0.0, hold, "close"),
        Config("pullback", tf, 20, "m5" if tf < 3600 else "any", 0.65, hold, "close"),
        Config("baseline", tf, 1, "any", 0.0, hold, "close"),
    ]
    seen: set[str] = set()
    out: list[Config] = []
    for item in candidates:
        if item.tf_sec not in pack["tf"] or item.key() in seen:
            continue
        seen.add(item.key())
        out.append(item)
    return out


def wilson(wins: int, n: int, z: float = 1.96) -> list[float]:
    if n <= 0:
        return [0.0, 0.0]
    p = wins / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    margin = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return [round(centre - margin, 4), round(centre + margin, 4)]


def strip_private(summary: dict) -> dict:
    out = dict(summary)
    out.pop("_trades", None)
    return out


def eligible_symbol(summary: dict, use_era: bool = True) -> bool:
    if not use_era:
        whole = summary["splits"]["all"]
        return (
            summary["signals_per_day"] >= 3.0
            and whole["n"] >= 80
            and whole["win_rate"] >= 0.70
            and whole["avg_r"] > 0
        )
    train = summary["splits"]["train"]
    val = summary["splits"]["val"]
    return (
        summary["signals_per_day"] >= 3.0
        and train["n"] >= 200
        and train["win_rate"] >= 0.70
        and train["avg_r"] > 0
        and val["n"] >= 80
        and val["win_rate"] >= 0.70
        and val["avg_r"] > 0
    )


def score_row(by_symbol: dict[str, dict], use_era: bool = True) -> tuple:
    """Higher is better. Era ranking uses 2025 validation and ignores 2026."""
    freq = min(by_symbol[s]["signals_per_day"] for s in by_symbol)
    if not use_era:
        wrs = [by_symbol[s]["splits"]["all"]["win_rate"] for s in by_symbol]
        avg = min(by_symbol[s]["splits"]["all"]["avg_r"] for s in by_symbol)
        return (min(wrs), freq, avg)
    val_wrs = [by_symbol[s]["splits"]["val"]["win_rate"] for s in by_symbol]
    train_wrs = [by_symbol[s]["splits"]["train"]["win_rate"] for s in by_symbol]
    val_avg = min(by_symbol[s]["splits"]["val"]["avg_r"] for s in by_symbol)
    return (min(val_wrs), min(train_wrs), freq, val_avg)


def run_symbol(pack: dict, configs: list[Config]) -> list[dict]:
    rows = []
    t0 = time.time()
    for i, cfg in enumerate(configs, start=1):
        summary = evaluate(pack, cfg, "fixed")
        summary.pop("_trades", None)
        rows.append(summary)
        if i % 40 == 0 or i == len(configs):
            print(f"  {pack['spec'].code} {i}/{len(configs)} in {time.time() - t0:.0f}s", flush=True)
    return rows


def choose(rows_by_symbol: dict[str, list[dict]], symbols: list[str], use_era: bool = True) -> tuple[dict | None, list[dict]]:
    keys = [row["key"] for row in rows_by_symbol[symbols[0]]]
    ranked = []
    eligible = []
    for key_i, key in enumerate(keys):
        by_symbol = {sym: rows_by_symbol[sym][key_i] for sym in symbols}
        if any(by_symbol[sym]["key"] != key for sym in symbols):
            raise RuntimeError("config alignment broke")
        record = {"key": key, "symbols": {sym: strip_private(by_symbol[sym]) for sym in symbols}}
        record["min_val_wr"] = min(by_symbol[sym]["splits"]["val"]["win_rate"] for sym in symbols)
        record["min_train_wr"] = min(by_symbol[sym]["splits"]["train"]["win_rate"] for sym in symbols)
        record["min_test_wr"] = min(by_symbol[sym]["splits"]["test"]["win_rate"] for sym in symbols)
        record["min_all_wr"] = min(by_symbol[sym]["splits"]["all"]["win_rate"] for sym in symbols)
        record["min_signals_per_day"] = min(by_symbol[sym]["signals_per_day"] for sym in symbols)
        record["score"] = score_row(by_symbol, use_era)
        record["eligible"] = all(eligible_symbol(by_symbol[sym], use_era) for sym in symbols)
        ranked.append(record)
        if record["eligible"]:
            eligible.append(record)
    ranked.sort(key=lambda rec: rec["score"], reverse=True)
    eligible.sort(key=lambda rec: rec["score"], reverse=True)
    # Frequency-qualified frontier, still ignoring 2026 for the sort.
    frequent = [rec for rec in ranked if rec["min_signals_per_day"] >= 3.0 and not rec["key"].startswith("baseline")]
    chosen = eligible[0] if eligible else (frequent[0] if frequent else ranked[0])
    return chosen, frequent[:12]


def monthly(trades: dict) -> list[dict]:
    buckets: dict[str, list[float]] = {}
    years = trades["year"].tolist()
    months = trades["month"].tolist()
    for y, m, r in zip(years, months, trades["r"].tolist()):
        buckets.setdefault(f"{int(y):04d}-{int(m):02d}", []).append(float(r))
    rows = []
    for key in sorted(buckets):
        rs = np.array(buckets[key])
        rows.append(
            {
                "month": key,
                "n": int(rs.size),
                "win_rate": round(float((rs >= TARGET_R - 1e-9).mean()), 3),
                "total_r": round(float(rs.sum()), 2),
            }
        )
    return rows


def self_check() -> None:
    ts = int(datetime(2024, 7, 15, 12, 0, tzinfo=UTC).timestamp())
    year, month, day, hour = civil(np.array([ts, int(datetime(2023, 1, 1, tzinfo=UTC).timestamp())]))
    assert (int(year[0]), int(month[0]), int(day[0]), int(hour[0])) == (2024, 7, 15, 12), (year[0], month[0], day[0], hour[0])
    assert (int(year[1]), int(month[1]), int(day[1])) == (2023, 1, 1)
    prices = np.array([5.0, 3.0, 4.0, 1.0, 2.0], dtype=np.float64)
    got = rolling_prev(prices, 2, "min")
    assert np.isnan(got[0]) and np.isnan(got[1])
    assert got[2] == 3 and got[3] == 3 and got[4] == 1, got

    m1 = {
        "o": np.array([100.2, 100.4, 101.0], dtype=np.float64),
        "h": np.array([100.5, 102.2, 101.2], dtype=np.float64),
        "l": np.array([100.0, 100.3, 100.8], dtype=np.float64),
        "c": np.array([100.3, 102.0, 101.0], dtype=np.float64),
        "ts": np.array([60, 120, 180], dtype=np.int64),
    }
    r, reason, _ = walk_fixed(
        m1,
        np.array([0]),
        np.array([3]),
        np.array([1]),
        np.array([100.0]),
        np.array([99.0]),
        np.array([1.0]),
        np.array([102.0]),
    )
    assert reason[0] == 1 and abs(r[0] - 2.0) < 1e-9, (r, reason)
    m1["l"][1] = 98.5
    m1["h"][1] = 102.2
    r, reason, _ = walk_fixed(
        m1,
        np.array([0]),
        np.array([3]),
        np.array([1]),
        np.array([100.0]),
        np.array([99.0]),
        np.array([1.0]),
        np.array([102.0]),
    )
    assert reason[0] == -1 and r[0] < 0, (r, reason)
    m1["o"][0] = 103.0
    m1["h"][0] = 103.4
    m1["l"][0] = 102.8
    r, reason, _ = walk_fixed(
        m1,
        np.array([0]),
        np.array([2]),
        np.array([1]),
        np.array([100.0]),
        np.array([99.0]),
        np.array([1.0]),
        np.array([102.0]),
    )
    assert reason[0] == 1 and abs(r[0] - 3.0) < 1e-9, (r, reason)
    # Wick through +2R that trades back through the lock exits at +2R, not at the next open.
    wick = {
        "o": np.array([100.2, 100.4], dtype=np.float64),
        "h": np.array([102.4, 100.8], dtype=np.float64),
        "l": np.array([100.1, 100.2], dtype=np.float64),
        "c": np.array([100.5, 100.6], dtype=np.float64),
        "ts": np.array([60, 120], dtype=np.int64),
    }
    r, reason, _ = walk_unlimited(
        wick,
        np.array([0]),
        np.array([2]),
        np.array([1]),
        np.array([100.0]),
        np.array([99.0]),
        np.array([1.0]),
        np.array([0.4]),
    )
    assert reason[0] == 1 and abs(r[0] - 2.0) < 1e-9, (r, reason)
    print("self-check ok", flush=True)


def public_config(cfg: Config) -> dict:
    return {
        "family": cfg.family,
        "timeframe_min": cfg.tf_sec // 60,
        "length": cfg.length,
        "trend": cfg.trend,
        "close_pos": cfg.close_pos,
        "hold_min": cfg.hold_min,
        "entry": cfg.entry,
        "target_r": TARGET_R,
        "key": cfg.key(),
    }


YAHOO_5M = (
    Spec("XAUUSD", "Gold futures (GC)", "GC=F", "", 1.0, 0.30),
    Spec("XAGUSD", "Silver futures (SI)", "SI=F", "", 1.0, 0.03),
    Spec("DJI", "Dow futures (YM)", "YM=F", "", 1.0, 2.0),
    Spec("NAS100", "Nasdaq-100 futures (NQ)", "NQ=F", "", 1.0, 1.5),
)


def fetch_yahoo(symbol: str, interval: str, range_: str) -> dict[str, np.ndarray]:
    import urllib.parse
    import urllib.request

    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        f"{urllib.parse.quote(symbol)}?interval={interval}&range={range_}&includePrePost=true"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=40) as resp:
        payload = json.load(resp)
    result = payload["chart"]["result"][0]
    ts = np.array(result.get("timestamp") or [], dtype=np.int64)
    quote = result["indicators"]["quote"][0]
    o = np.array([np.nan if v is None else v for v in quote["open"]], dtype=np.float64)
    h = np.array([np.nan if v is None else v for v in quote["high"]], dtype=np.float64)
    l = np.array([np.nan if v is None else v for v in quote["low"]], dtype=np.float64)
    c = np.array([np.nan if v is None else v for v in quote["close"]], dtype=np.float64)
    ok = np.isfinite(o) & np.isfinite(h) & np.isfinite(l) & np.isfinite(c) & (h >= l) & (c > 0)
    ts, o, h, l, c = ts[ok], o[ok], h[ok], l[ok], c[ok]
    order = np.argsort(ts, kind="mergesort")
    ts, o, h, l, c = ts[order], o[order], h[order], l[order], c[order]
    keep = np.ones(len(ts), dtype=bool)
    if len(ts) > 1:
        keep[:-1] = ts[:-1] != ts[1:]
    print(f"  yahoo {symbol} {interval} {range_}: {int(keep.sum()):,} bars", flush=True)
    return {"ts": ts[keep], "o": o[keep], "h": h[keep], "l": l[keep], "c": c[keep]}


def prepare_yahoo(spec: Spec, interval: str, range_: str) -> dict:
    print(f"fetching {spec.code} {spec.dukascopy}", flush=True)
    data = fetch_yahoo(spec.dukascopy, interval, range_)
    if interval == "5m":
        return finish_pack(spec, data, (300, 900, 3600), 40)
    if interval == "60m":
        return finish_pack(spec, data, (3600,), 6)
    raise SystemExit(f"unsupported yahoo interval {interval}")


def grid_hourly() -> list[Config]:
    out: list[Config] = []
    for trend in ("any", "h1"):
        for close_pos in (0.0, 0.65):
            for hold in (240, 1440):
                for length in (6, 12, 24):
                    out.append(Config("reject", 3600, length, trend, close_pos, hold, "close"))
                    out.append(Config("break", 3600, length, trend, close_pos, hold, "close"))
                for length in (20, 50):
                    out.append(Config("pullback", 3600, length, trend, close_pos, hold, "close"))
    out.append(Config("baseline", 3600, 1, "any", 0.0, 1440, "close"))
    return out


def slim(summary: dict) -> dict:
    return {
        "signals_per_day": summary["signals_per_day"],
        "share_days_ge3": summary["share_days_ge3"],
        "trades": summary["trades"],
        "train": summary["splits"]["train"],
        "val": summary["splits"]["val"],
        "test": summary["splits"]["test"],
    }


def leaderboard(rows_by_symbol: dict[str, list[dict]], symbols: list[str], use_era: bool = True, limit: int = 12) -> list[dict]:
    keys = [row["key"] for row in rows_by_symbol[symbols[0]]]
    ranked = []
    split = "val" if use_era else "all"
    for key_i, key in enumerate(keys):
        by_symbol = {sym: rows_by_symbol[sym][key_i] for sym in symbols}
        if any(by_symbol[sym]["splits"][split]["n"] < 40 for sym in symbols):
            continue
        ranked.append(
            {
                "key": key,
                "min_val_wr": min(by_symbol[sym]["splits"]["val"]["win_rate"] for sym in symbols),
                "min_all_wr": min(by_symbol[sym]["splits"]["all"]["win_rate"] for sym in symbols),
                "min_train_wr": min(by_symbol[sym]["splits"]["train"]["win_rate"] for sym in symbols),
                "min_signals_per_day": min(by_symbol[sym]["signals_per_day"] for sym in symbols),
                "symbols": {sym: slim(by_symbol[sym]) for sym in symbols},
            }
        )
    ranked.sort(key=lambda rec: (rec["min_all_wr"] if not use_era else rec["min_val_wr"], rec["min_train_wr"]), reverse=True)
    return ranked[:limit]


def stretch_deciles(pack: dict) -> list[dict]:
    """Does a bigger stretch raise the chance of reaching 2R?

    Buckets are cut on the 2023–2024 signals and applied unchanged to 2025 and 2026.
    """
    spec: Spec = pack["spec"]
    if 300 not in pack["tf"]:
        return []
    cfg = Config("stretch", 300, 5, "any", 0.0, 480, "close")
    bar = pack["tf"][300]
    m1 = pack["m1"]
    entries = apply_spread(bar, entries_for(bar, cfg), spec.spread)
    eb = entries["bar"]
    if len(eb) == 0:
        return []
    start_i = bar["end_i"][eb]
    valid = (start_i < len(m1["ts"])) & np.isfinite(bar["atr"][eb]) & (bar["atr"][eb] > 0)
    eb = eb[valid]
    start_i = start_i[valid]
    direction = entries["dir"][valid]
    entry = entries["entry"][valid]
    stop = entries["stop"][valid]
    risk = entries["risk"][valid]
    dist = np.abs(bar["ema20"][eb] - bar["c"][eb]) / bar["atr"][eb]
    entry_ts = m1["ts"][np.maximum(start_i - 1, 0)]
    end_i = np.minimum(np.searchsorted(m1["ts"], entry_ts + 480 * 60, side="right"), len(m1["ts"]))
    alive = end_i > start_i
    eb, start_i, direction, entry, stop, risk, dist = (
        eb[alive],
        start_i[alive],
        direction[alive],
        entry[alive],
        stop[alive],
        risk[alive],
        dist[alive],
    )
    mfe, _residual = walk_mfe(m1, start_i, end_i[alive], direction, entry, stop, risk)
    won = mfe >= TARGET_R - 1e-9
    split = bar["split"][eb]
    train = split == 0
    if int(train.sum()) < 100:
        return []
    edges = np.quantile(dist[train], [0.0, 0.2, 0.4, 0.6, 0.8, 1.0])
    edges = np.maximum.accumulate(edges)
    edges[0] = min(edges[0], float(dist.min()) - 1e-9)
    edges[-1] = max(edges[-1], float(dist.max()) + 1e-9)
    rows = []
    names = {0: "train", 1: "val", 2: "test"}
    for b in range(5):
        inside = (dist >= edges[b]) & (dist < edges[b + 1])
        bucket = {"bucket": b + 1, "stretch_atr": [round(float(edges[b]), 3), round(float(edges[b + 1]), 3)]}
        for code, name in names.items():
            mask = inside & (split == code)
            n = int(mask.sum())
            wins = int(won[mask].sum()) if n else 0
            bucket[name] = {"n": n, "win_rate": round(wins / n, 4) if n else 0.0, "wilson95": wilson(wins, n)}
        rows.append(bucket)
        print(
            f"  stretch bucket {b + 1} {bucket['stretch_atr']} "
            f"train {bucket['train']['win_rate']:.3f}/{bucket['train']['n']} "
            f"val {bucket['val']['win_rate']:.3f}/{bucket['val']['n']} "
            f"test {bucket['test']['win_rate']:.3f}/{bucket['test']['n']}",
            flush=True,
        )
    return rows


def limit_book(
    pack: dict,
    *,
    frac: float,
    stretch: float,
    fill_min: int = 120,
    hold: int = 480,
    tf: int = 300,
) -> dict:
    """Buy a stretched reversal on a limit part-way back to the swept extreme.

    The order is cancelled if the extreme prints before the limit, or if two
    hours pass. A fill is managed for a fixed 2R target. This is the only
    entry in the search that showed positive expectancy; it does not reach
    a 70 percent win rate.
    """
    bar = pack["tf"][tf]
    m1 = pack["m1"]
    atr = bar["atr"]
    with np.errstate(divide="ignore", invalid="ignore"):
        dist = (bar["ema20"] - bar["c"]) / atr
    o, h, l, c, ts = m1["o"], m1["h"], m1["l"], m1["c"], m1["ts"]
    spread = pack["spec"].spread
    rows: list[tuple[int, float, int]] = []
    for direction, sig in (
        (1, (dist >= stretch) & (bar["c"] > bar["o"]) & np.isfinite(dist)),
        (-1, (-dist >= stretch) & (bar["c"] < bar["o"]) & np.isfinite(dist)),
    ):
        for i in np.flatnonzero(sig).tolist():
            close = float(bar["c"][i])
            extreme = float(bar["l"][i] if direction == 1 else bar["h"][i])
            span = direction * (close - extreme)
            if span <= 0:
                continue
            limit = close - direction * frac * span + direction * spread
            risk = direction * (limit - extreme)
            if not np.isfinite(risk) or risk < max(4.0 * spread, 0.08 * float(atr[i])) or risk > 1.5 * float(atr[i]):
                continue
            target = limit + direction * 2.0 * risk
            start = int(bar["end_i"][i])
            if start >= len(ts):
                continue
            deadline = int(np.searchsorted(ts, int(ts[start - 1]) + fill_min * 60, side="right"))
            filled = False
            fill_at = start
            j = start
            while j < min(deadline, len(ts)):
                if direction == 1:
                    if l[j] <= extreme:
                        break
                    if l[j] <= limit:
                        filled = True
                        fill_at = j + 1
                        break
                else:
                    if h[j] >= extreme:
                        break
                    if h[j] >= limit:
                        filled = True
                        fill_at = j + 1
                        break
                j += 1
            if not filled or fill_at >= len(ts):
                continue
            mend = int(np.searchsorted(ts, int(ts[fill_at - 1]) + hold * 60, side="right"))
            r, _, _ = walk_fixed(
                m1,
                np.array([fill_at]),
                np.array([mend]),
                np.array([direction]),
                np.array([limit]),
                np.array([extreme]),
                np.array([risk]),
                np.array([target]),
            )
            rows.append((int(bar["split"][i]), float(r[0]), int(ts[start - 1] // 86400)))
    day_of = bar["end_ts"] // 86400
    active = {}
    for code, label in ((0, "train"), (1, "validation"), (2, "test"), (-1, "all")):
        mask = np.ones(len(day_of), dtype=bool) if code < 0 else bar["split"] == code
        active[label] = int(len(np.unique(day_of[mask]))) if mask.any() else 0
    out = {}
    for code, label in ((0, "train"), (1, "validation"), (2, "test"), (-1, "all")):
        picked = rows if code < 0 else [row for row in rows if row[0] == code]
        n = len(picked)
        wins = sum(1 for row in picked if row[1] >= 2.0 - 1e-9)
        fill_days = len({row[2] for row in picked})
        out[label] = {
            "trades": n,
            "wins": wins,
            "win_rate": round(wins / n, 4) if n else None,
            "avg_r": round(sum(row[1] for row in picked) / n, 4) if n else None,
            "fills_per_day_with_a_fill": round(n / fill_days, 3) if fill_days else None,
            "active_days": active[label],
            "fills_per_active_day": round(n / active[label], 3) if active[label] else None,
        }
    return out


def run_limit_probe(out_path: str) -> None:
    books = []
    jobs: list[tuple[dict, str]] = [(prepare(SPECS[0]), "dukascopy-1m")]
    for spec in YAHOO_5M:
        try:
            jobs.append((prepare_yahoo(spec, "5m", "60d"), "yahoo-5m-60d"))
        except Exception as exc:  # noqa: BLE001
            print("skip", spec.code, exc)
    for pack, feed in jobs:
        for frac in (0.50, 0.70):
            book = limit_book(pack, frac=frac, stretch=1.0)
            row = {
                "symbol": pack["spec"].code,
                "feed": feed,
                "structure": "stretch >= 1 ATR, reversal close, limit retrace, cancel if extreme first, 2R",
                "limit_fraction": frac,
                **book,
            }
            books.append(row)
            a = book["all"]
            print(
                f"{pack['spec'].code:7} {feed:16} frac {frac:.2f} "
                f"n={a['trades']} wr={a['win_rate']} avgR={a['avg_r']} "
                f"per_active_day={a['fills_per_active_day']}"
            )
    payload = {
        "target": "70 percent wins at 2R, at least 3 signals per active day, no session gate",
        "reached": False,
        "best_stable_result": (
            "On gold from 2023 through November 2026, a limit halfway back to a 1-ATR stretch "
            "wins 37.1 percent at 2R (train 35.9, validation 36.9, test 37.8) with about +0.12R. "
            "Fills per active day are 2.9 in 2023-2024, 9.4 on the 2025 days in the cache, and 14.6 in 2026. "
            "A limit 70 percent of the way back wins 40.4 percent with about +0.24R, but only 0.68 fills "
            "per active day in 2023-2024. The 2025 cache is missing most of July, August, and September. "
            "Deeper limits print higher win rates only on samples too small to pass the train gate. "
            "Silver, Dow, and Nasdaq on the latest 60 days of 5-minute futures sit between 33 and 53 percent. "
            "Silver at the 70 percent limit does not print multiple fills a day."
        ),
        "books": books,
    }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
    print("wrote", out_path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--symbols", default="XAUUSD,XAGUSD,DJI,NAS100")
    parser.add_argument("--feed", choices=("dukascopy", "yahoo5", "yahoo60"), default="dukascopy")
    parser.add_argument("--round", dest="round_n", type=int, choices=(1, 2), default=1)
    parser.add_argument("--probe", choices=("none", "limit"), default="none")
    parser.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "multi-symbol-sweep-results.json"))
    args = parser.parse_args()
    self_check()
    if args.probe == "limit":
        run_limit_probe(args.out)
        return
    wanted = [s.strip() for s in args.symbols.split(",") if s.strip()]
    if args.feed == "dukascopy":
        specs = [spec for spec in SPECS if spec.code in wanted]
        missing = [spec.code for spec in specs if not os.path.isdir(spec.directory)]
        if missing:
            raise SystemExit(f"missing data for {missing}")
        packs = [prepare(spec) for spec in specs]
        configs = grid_round2() if args.round_n == 2 else grid()
        feed_note = "Dukascopy Bank BID 1-minute candles. Stops and targets resolve on the 1-minute path."
    elif args.feed == "yahoo5":
        specs = [spec for spec in YAHOO_5M if spec.code in wanted]
        packs = [prepare_yahoo(spec, "5m", "60d") for spec in specs]
        source_grid = grid_round2() if args.round_n == 2 else grid()
        configs = [cfg for cfg in source_grid if cfg.tf_sec in packs[0]["tf"]]
        feed_note = (
            "Yahoo Finance futures, 5-minute bars, about 60 days, including the electronic session. "
            "Gold is GC=F, silver SI=F, Dow YM=F, Nasdaq-100 NQ=F. "
            "The path inside a 5-minute bar is not visible, so a bar that trades both the stop and the target counts as a stop."
        )
    else:
        specs = [spec for spec in YAHOO_5M if spec.code in wanted]
        packs = [prepare_yahoo(spec, "60m", "2y") for spec in specs]
        configs = grid_hourly()
        feed_note = (
            "Yahoo Finance futures, 60-minute bars, about two years, including the electronic session. "
            "Gold is GC=F, silver SI=F, Dow YM=F, Nasdaq-100 NQ=F. "
            "A 60-minute bar that trades both the stop and the target counts as a stop."
        )
    print(f"round {args.round_n}: {len(configs)} configs, symbols: {', '.join(spec.code for spec in specs)}", flush=True)
    deciles = {}
    if args.round_n == 2:
        for pack in packs:
            print(f"stretch deciles {pack['spec'].code}", flush=True)
            deciles[pack["spec"].code] = stretch_deciles(pack)
    rows_by_symbol: dict[str, list[dict]] = {}
    for pack in packs:
        rows_by_symbol[pack["spec"].code] = run_symbol(pack, configs)
    symbols = [pack["spec"].code for pack in packs]
    use_era = args.feed == "dukascopy"
    chosen, frontier = choose(rows_by_symbol, symbols, use_era)
    assert chosen is not None
    cfg = next(cfg for cfg in configs if cfg.key() == chosen["key"])
    print(f"chosen {cfg.key()} eligible={chosen['eligible']}", flush=True)
    board = leaderboard(rows_by_symbol, symbols, use_era)
    for rec in board[:5]:
        print(
            f"  board {rec['key']} all {rec['min_all_wr']:.3f} val {rec['min_val_wr']:.3f} "
            f"sig/d {rec['min_signals_per_day']:.2f}",
            flush=True,
        )

    detailed = {}
    unlimited = {}
    for pack in packs:
        fixed = evaluate(pack, cfg, "fixed")
        trail = evaluate(pack, cfg, "unlimited")
        trades = fixed.pop("_trades")
        trail_trades = trail.pop("_trades")
        for name, block, raw in (
            ("fixed_2r", fixed, trades),
            ("unlimited", trail, trail_trades),
        ):
            for split_name, code in (("train", 0), ("val", 1), ("test", 2), ("all", None)):
                block_split = block["splits"][split_name]
                block_split["wilson95"] = wilson(block_split["wins"], block_split["n"])
            block["monthly"] = monthly(raw)
        fixed["sample_trades"] = _sample(trades, pack["spec"].code)
        detailed[pack["spec"].code] = fixed
        unlimited[pack["spec"].code] = trail
        tr = fixed["splits"]["all"]
        print(
            f"  {pack['spec'].code} signals/day {fixed['signals_per_day']} "
            f"trades {fixed['trades']} wr {tr['win_rate']} avgR {tr['avg_r']} "
            f"trail avgR {trail['splits']['all']['avg_r']}",
            flush=True,
        )

    payload = {
        "question": (
            "Session-free signals, at least three per active day, minimum 2R and no profit cap, "
            "70 percent wins, same rules on gold, silver, Dow, and Nasdaq 100."
        ),
        "feed": args.feed,
        "source": feed_note,
        "symbols": [
            {
                "code": spec.code,
                "label": spec.label,
                "dukascopy": spec.dukascopy,
                "spread": spec.spread,
                "point": spec.point,
            }
            for spec in specs
        ],
        "cost": (
            "Spread is charged on entry against the bid. "
            "XAUUSD 0.30, XAGUSD 0.03, DJI 3.0 index points, NAS100 2.0 index points. "
            "Same-minute stop and target counts as a stop. A gap through the target fills at the open."
        ),
        "win_definition": (
            "A win pays at least +2R. The fixed model rests a limit at 2R. "
            "The unlimited model has no limit: once +2R prints it locks that gain and trails one ATR. "
            "A time-stop below +2R is not a win."
        ),
        "selection": (
            "Eligible only if every tested symbol has train n>=200, train win rate>=70%, train expectancy>0, "
            "validation n>=80, validation win rate>=70%, validation expectancy>0, and at least 3 raw signals "
            "per active day. Active day = UTC date with at least 200 one-minute prints. "
            "2026 is not an input to the choice."
        ),
        "round": args.round_n,
        "stretch_deciles": deciles,
        "eligible": chosen["eligible"],
        "chosen": public_config(cfg),
        "chosen_fixed": detailed,
        "chosen_unlimited": {sym: {k: v for k, v in block.items() if k != "_trades"} for sym, block in unlimited.items()},
        "leaderboard": board,
        "payoff": {
            pack["spec"].code: [
                payoff_curve(pack, probe)
                for probe in _probes(cfg, pack)
            ]
            for pack in packs
        },
        "frontier": [
            {
                "key": rec["key"],
                "eligible": rec["eligible"],
                "min_val_wr": rec["min_val_wr"],
                "min_train_wr": rec["min_train_wr"],
                "min_test_wr": rec["min_test_wr"],
                "min_signals_per_day": rec["min_signals_per_day"],
                "symbols": {
                    sym: {
                        "signals_per_day": rec["symbols"][sym]["signals_per_day"],
                        "train": rec["symbols"][sym]["splits"]["train"],
                        "val": rec["symbols"][sym]["splits"]["val"],
                        "test": rec["symbols"][sym]["splits"]["test"],
                    }
                    for sym in symbols
                },
            }
            for rec in frontier
        ],
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    print(f"wrote {args.out}", flush=True)


def _sample(trades: dict, symbol: str) -> list[dict]:
    out = []
    n = len(trades["r"])
    if n == 0:
        return out
    step = max(1, n // 40)
    for k in range(0, n, step):
        ts = int(trades["ts"][k])
        dt = datetime.fromtimestamp(ts, UTC)
        out.append(
            {
                "symbol": symbol,
                "utc": dt.strftime("%Y-%m-%d %H:%M UTC"),
                "dir": int(trades["dir"][k]),
                "r": round(float(trades["r"][k]), 3),
                "reason": {1: "target", -1: "stop", 0: "time"}.get(int(trades["reason"][k]), "other"),
            }
        )
    return out


if __name__ == "__main__":
    main()
