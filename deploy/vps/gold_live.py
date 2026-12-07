"""Bring a delayed gold print forward without inventing a candle.

Yahoo's GC=F chart runs several minutes behind the clock. The missing
minutes are the same move the gold token just traded. Shift that move
onto the last gold close and append those candles. Bars Yahoo already
printed stay as they were. A gap longer than this delay, the weekend,
and the 17:00 New York break stay empty.
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request

MAX_LAG_SEC = 20 * 60
MIN_LAG_SEC = 30
MAX_MOVE = 40.0
MAX_MINUTE_RANGE = 25.0

_CACHE: dict[str, float | list] = {"at": 0.0, "rows": []}


def align_intraday_bars(bars: list[dict], step: int) -> list[dict]:
    """Move a print that is off the period onto that period's open.

    Two prints in one period become one candle: first open, highest high,
    lowest low, last close. No period is created.
    """
    if step <= 0:
        return [dict(bar) for bar in bars]
    buckets: dict[int, dict] = {}
    order: list[int] = []
    for bar in bars:
        stamp = int(bar["time"])
        key = (stamp // step) * step
        high = float(bar["high"])
        low = float(bar["low"])
        close = float(bar["close"])
        if key not in buckets:
            order.append(key)
            buckets[key] = {
                "time": key,
                "open": float(bar["open"]),
                "high": high,
                "low": low,
                "close": close,
                "volume": float(bar.get("volume") or 0),
            }
            continue
        prev = buckets[key]
        prev["high"] = max(prev["high"], high)
        prev["low"] = min(prev["low"], low)
        prev["close"] = close
        prev["volume"] = max(prev["volume"], float(bar.get("volume") or 0))
    return [buckets[key] for key in order]


def _close_at(bars: list[dict], ts: int) -> float | None:
    found = None
    for bar in bars:
        if int(bar["time"]) <= ts:
            found = float(bar["close"])
        else:
            break
    return found


def delayed_price(
    price: float,
    market_time: int,
    paxg: list[dict],
    now: int,
    max_move: float = MAX_MOVE,
) -> float:
    """Add the token's change since the gold print. A broken print is ignored."""
    if not paxg or market_time <= 0 or price <= 0:
        return price
    then = _close_at(paxg, market_time)
    latest = _close_at(paxg, now)
    if then is None or latest is None or then <= 0:
        return price
    move = latest - then
    if abs(move) > max_move:
        return price
    return price + move


def extend_gold_delay(
    bars: list[dict],
    paxg: list[dict],
    step: int,
    now: int,
    session_open,
    max_lag: int = MAX_LAG_SEC,
) -> list[dict]:
    """Append candles for the minutes after the last gold print.

    `session_open` is the FX week. Minutes it rejects are not created.
    """
    aligned = align_intraday_bars(bars, step)
    if not aligned or not paxg or step <= 0:
        return aligned
    now = int(now)
    if not session_open(now):
        return aligned
    raw_last = max(int(bar["time"]) for bar in bars)
    lag = now - raw_last
    if lag < MIN_LAG_SEC or lag > max_lag:
        return aligned
    then = _close_at(paxg, raw_last)
    if then is None or then <= 0:
        return aligned
    basis = float(aligned[-1]["close"]) - then
    last_bucket = int(aligned[-1]["time"])
    current_bucket = (now // step) * step
    shifted: list[dict] = []
    for bar in paxg:
        stamp = int(bar["time"])
        if stamp <= raw_last or stamp > now or not session_open(stamp):
            continue
        high = float(bar["high"]) + basis
        low = float(bar["low"]) + basis
        if high - low > MAX_MINUTE_RANGE:
            continue
        shifted.append(
            {
                "time": stamp,
                "open": float(bar["open"]) + basis,
                "high": high,
                "low": low,
                "close": float(bar["close"]) + basis,
                "volume": float(bar.get("volume") or 0),
            }
        )
    if not shifted:
        return aligned
    out = list(aligned)
    for bar in align_intraday_bars(shifted, step):
        if bar["time"] > current_bucket or bar["time"] < last_bucket:
            continue
        if bar["time"] == last_bucket:
            if last_bucket != current_bucket:
                continue
            prev = out[-1]
            out[-1] = {
                "time": last_bucket,
                "open": prev["open"],
                "high": max(prev["high"], bar["high"]),
                "low": min(prev["low"], bar["low"]),
                "close": bar["close"],
                "volume": prev["volume"],
            }
            continue
        opened = bar["open"]
        prev_close = float(out[-1]["close"])
        if abs(opened - prev_close) <= 1.5:
            opened = prev_close
        out.append(
            {
                "time": bar["time"],
                "open": opened,
                "high": max(bar["high"], opened),
                "low": min(bar["low"], opened),
                "close": bar["close"],
                "volume": bar["volume"],
            }
        )
    return out


def _binance_base() -> str:
    try:
        from django.conf import settings

        base = getattr(settings, "BINANCE_BASE_URL", "") or ""
        if base:
            return str(base).rstrip("/")
    except Exception:
        pass
    return "https://api.binance.com"


def fetch_paxg_minutes(start_sec: int, end_sec: int) -> list[dict]:
    now = time.time()
    cached = _CACHE["rows"]
    if isinstance(cached, list) and cached and now - float(_CACHE["at"]) < 5:
        return [
            row
            for row in cached
            if int(start_sec) - 120 <= int(row["time"]) <= int(end_sec) + 120
        ]
    query = urllib.parse.urlencode(
        {
            "symbol": "PAXGUSDT",
            "interval": "1m",
            "startTime": int(start_sec) * 1000,
            "endTime": int(end_sec) * 1000,
            "limit": 30,
        }
    )
    url = f"{_binance_base()}/api/v3/klines?{query}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 ForgeCharts"})
        with urllib.request.urlopen(req, timeout=4) as resp:
            rows = json.loads(resp.read().decode())
    except Exception:
        return []
    if not isinstance(rows, list):
        return []
    out: list[dict] = []
    for row in rows:
        try:
            out.append(
                {
                    "time": int(row[0]) // 1000,
                    "open": float(row[1]),
                    "high": float(row[2]),
                    "low": float(row[3]),
                    "close": float(row[4]),
                    "volume": float(row[5] or 0),
                }
            )
        except (TypeError, ValueError, IndexError):
            continue
    out.sort(key=lambda bar: int(bar["time"]))
    _CACHE["at"] = now
    _CACHE["rows"] = out
    return out


def catch_up_price(price: float, market_time: int, now: int | None = None) -> float:
    clock = int(time.time() if now is None else now)
    if market_time <= 0 or clock - int(market_time) < MIN_LAG_SEC or clock - int(market_time) > MAX_LAG_SEC:
        return float(price)
    paxg = fetch_paxg_minutes(int(market_time) - 180, clock + 30)
    return delayed_price(float(price), int(market_time), paxg, clock)
