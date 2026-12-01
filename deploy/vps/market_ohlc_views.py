from __future__ import annotations

import time
from datetime import datetime
from zoneinfo import ZoneInfo

from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from apps.crypto.providers import fetch_binance_klines, normalize_symbol
from apps.core.http import http_get_json
from django.conf import settings

INTERVAL_ALIAS = {
    "1": "1m",
    "1m": "1m",
    "5": "5m",
    "5m": "5m",
    "15": "15m",
    "15m": "15m",
    "30": "30m",
    "30m": "30m",
    "60": "1h",
    "1h": "1h",
    "240": "4h",
    "4h": "4h",
    "1D": "1d",
    "D": "1d",
    "1d": "1d",
    "1W": "1w",
    "W": "1w",
    "1w": "1w",
    "1M": "1M",
}

GOLD_SYMBOLS = {"XAUUSD", "XAU", "GOLD", "PAXGUSDT", "GC=F"}
FX_YAHOO = {
    "EURUSD": "EURUSD=X",
    "GBPUSD": "GBPUSD=X",
    "USDJPY": "JPY=X",
    "USDCHF": "CHF=X",
    "AUDUSD": "AUDUSD=X",
    "NZDUSD": "NZDUSD=X",
    "USDCAD": "CAD=X",
    "EURGBP": "EURGBP=X",
    "EURJPY": "EURJPY=X",
    "GBPJPY": "GBPJPY=X",
    # Spot XAGUSD=X is not on Yahoo. SI=F is the silver future that does return candles.
    "XAGUSD": "SI=F",
    # Oil is a CFD on the same Sunday–Friday book. CL=F is the candle source.
    "USOIL": "CL=F",
}
NY = ZoneInfo("America/New_York")


def fx_session_open(ts: int) -> bool:
    """FX, metals, and oil: Sunday 18:00 New York through Friday 17:00. No 17:00–18:00 break."""
    local = datetime.fromtimestamp(int(ts), tz=NY)
    weekday = local.weekday()  # Monday 0 … Sunday 6
    hhmm = local.hour * 100 + local.minute
    if weekday == 5:
        return False
    if weekday == 4 and hhmm >= 1700:
        return False
    if weekday == 6 and hhmm < 1800:
        return False
    if 1700 <= hhmm < 1800:
        return False
    return True


def bar_time(bar: dict) -> int:
    return int(bar.get("time") or bar.get("open_time") or 0)


def has_intraday_hole(bars: list[dict], bucket: int) -> bool:
    """True when a traded stretch is missing, ignoring the weekend close."""
    return bool(traded_holes(bars, bucket))


def traded_holes(bars: list[dict], bucket: int) -> list[tuple[int, int]]:
    """Gaps the session should have printed. The 17:00 New York pause stays empty."""
    times = sorted(t for t in (bar_time(b) for b in bars) if t)
    holes: list[tuple[int, int]] = []
    for left, right in zip(times, times[1:]):
        gap = right - left
        if gap <= bucket or gap > 20 * 3600:
            continue
        if gap <= 90 * 60:
            mid = datetime.fromtimestamp(left + gap // 2, tz=NY)
            hhmm = mid.hour * 100 + mid.minute
            if 1700 <= hhmm < 1800:
                continue
        holes.append((left, right))
    return holes


def fetch_paxg_minutes(start: int, end: int) -> list[dict]:
    """One-minute PAXG inside (start, end). The latest page is too short to reach an older hole."""
    found: dict[int, dict] = {}
    cursor = int(end)
    for _ in range(8):
        chunk = [normalize_bar(b) for b in fetch_binance_klines("PAXGUSDT", "1m", 1000, cursor)]
        if not chunk:
            break
        oldest = min(bar_time(b) for b in chunk)
        for bar in chunk:
            stamp = bar_time(bar)
            if start < stamp < end:
                found[stamp] = bar
        if oldest <= start or len(chunk) < 900:
            break
        cursor = oldest
    return [found[stamp] for stamp in sorted(found)]


_PAXG_HOLES: dict[tuple[int, int], tuple[float, list[dict]]] = {}
# Every uncached hole costs a Binance round trip. A page full of small holes
# made one request take 10s+, and the chart gave up on that page.
_PAXG_FETCHES_PER_REQUEST = 12


def paxg_hole_minutes(left: int, right: int, budget: list[int]) -> list[dict]:
    key = (int(left), int(right))
    hit = _PAXG_HOLES.get(key)
    settled = right < time.time() - 3600
    if hit and (settled or time.time() - hit[0] < 60):
        return hit[1]
    if budget[0] <= 0:
        return hit[1] if hit else []
    budget[0] -= 1
    try:
        minutes = fetch_paxg_minutes(left, right)
    except Exception:
        minutes = []
    if len(_PAXG_HOLES) > 2048:
        _PAXG_HOLES.clear()
    _PAXG_HOLES[key] = (time.time(), minutes)
    return minutes


def fill_gold_holes(bars: list[dict], bucket: int) -> tuple[list[dict], bool]:
    """Put the missing session minutes back. A hole was being drawn as a flat line."""
    holes = traded_holes(bars, bucket)
    if not holes or bucket <= 0:
        return bars, False
    budget = [_PAXG_FETCHES_PER_REQUEST]
    hole_fill = []
    for left, right in holes:
        minutes = [dict(b) for b in paxg_hole_minutes(left, right, budget)]
        if not minutes:
            continue
        extra = resample_bars(minutes, bucket) if bucket > 60 else minutes
        # Only the missing window. Do not paste a whole extra day onto the series.
        hole_fill.extend(b for b in extra if left < bar_time(b) < right)
    if not hole_fill:
        return bars, False
    merged = merge_missing(bars, hole_fill)
    return merged, len(merged) > len(bars)


def merge_missing(primary: list[dict], secondary: list[dict]) -> list[dict]:
    """Keep every primary candle. Fill only timestamps the primary feed skipped."""
    have = {bar_time(b) for b in primary}
    extra = [b for b in secondary if bar_time(b) and bar_time(b) not in have]
    if not extra:
        return primary
    return sorted(primary + extra, key=bar_time)


def _shift_bar(bar: dict, delta: float) -> None:
    for key in ("open", "high", "low", "close"):
        bar[key] = float(bar[key]) + delta
    o, h, l, c = (float(bar[key]) for key in ("open", "high", "low", "close"))
    bar["high"] = max(o, h, l, c)
    bar["low"] = min(o, h, l, c)


def join_hole_fills(primary: list[dict], merged: list[dict]) -> list[dict]:
    """Keep the spot prices. Slide a fill so it meets the candles on both sides."""
    have = {bar_time(b) for b in primary}
    out: list[dict] = []
    i = 0
    while i < len(merged):
        if bar_time(merged[i]) in have:
            out.append(merged[i])
            i += 1
            continue
        j = i
        while j < len(merged) and bar_time(merged[j]) not in have:
            j += 1
        segment = merged[i:j]
        prev = out[-1] if out else None
        if prev and segment:
            # One offset keeps every wick. Forcing the last close onto the
            # next open crushed this afternoon into a flat line.
            delta = float(prev["close"]) - float(segment[0]["open"])
            for bar in segment:
                _shift_bar(bar, delta)
        out.extend(segment)
        i = j
    return out


def keep_session_bars(bars: list[dict]) -> list[dict]:
    kept = []
    for bar in bars:
        stamp = int(bar.get("time") or bar.get("open_time") or 0)
        if stamp and fx_session_open(stamp):
            kept.append(bar)
    return kept

INTERVAL_SECONDS = {
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
}


def normalize_bar(bar: dict) -> dict:
    """Ensure Forge/Danora-friendly keys: time (+ open_time alias)."""
    t = bar.get("time", bar.get("open_time"))
    o = float(bar["open"])
    h = float(bar["high"])
    l = float(bar["low"])
    c = float(bar["close"])
    # Yahoo sometimes prints the close a fraction outside the wick.
    h = max(o, h, l, c)
    l = min(o, h, l, c)
    return {
        "time": int(t),
        "open_time": int(t),
        "open": o,
        "high": h,
        "low": l,
        "close": c,
        "volume": float(bar.get("volume") or 0),
    }


def _parse_compact_bars(raw) -> list[dict]:
    """Accept Iran chart history shapes: {bars:[[t,o,h,l,c,v],...]} or list."""
    rows = raw
    if isinstance(raw, dict):
        rows = raw.get("bars") or raw.get("results") or raw.get("data") or []
    out: list[dict] = []
    for row in rows or []:
        try:
            if isinstance(row, (list, tuple)) and len(row) >= 5:
                t, o, h, l, c = row[0], row[1], row[2], row[3], row[4]
                v = row[5] if len(row) > 5 else 0
            elif isinstance(row, dict):
                t = row.get("time") or row.get("open_time") or row.get("t")
                o = row.get("open") or row.get("o")
                h = row.get("high") or row.get("h")
                l = row.get("low") or row.get("l")
                c = row.get("close") or row.get("c")
                v = row.get("volume") or row.get("v") or 0
            else:
                continue
            t = int(t)
            if t > 10_000_000_000:  # ms → sec
                t //= 1000
            o, h, l, c = float(o), float(h), float(l), float(c)
            # Some prints put the close a fraction past the wick. Clamp so the
            # bar stays a valid candle instead of dropping the whole day.
            h = max(o, h, l, c)
            l = min(o, h, l, c)
            if min(o, h, l, c) <= 0:
                continue
            out.append(
                {
                    "time": t,
                    "open": o,
                    "high": h,
                    "low": l,
                    "close": c,
                    "volume": float(v or 0),
                }
            )
        except (TypeError, ValueError):
            continue
    out.sort(key=lambda b: b["time"])
    return out


def resample_bars(bars: list[dict], bucket_sec: int) -> list[dict]:
    if not bars or bucket_sec <= 60:
        return bars
    buckets: dict[int, list[dict]] = {}
    for bar in bars:
        key = (int(bar["time"]) // bucket_sec) * bucket_sec
        buckets.setdefault(key, []).append(bar)
    out: list[dict] = []
    for key in sorted(buckets):
        chunk = buckets[key]
        out.append(
            {
                "time": key,
                "open": chunk[0]["open"],
                "high": max(b["high"] for b in chunk),
                "low": min(b["low"] for b in chunk),
                "close": chunk[-1]["close"],
                "volume": sum(b.get("volume") or 0 for b in chunk),
            }
        )
    return out


_IRAN_DOWN_UNTIL = 0.0
_IRAN_PAGES: dict[tuple, tuple[float, list[dict]]] = {}


def fetch_iran_chart(parent: str, group: int, limit: int, before: int | None = None) -> list[dict]:
    """FOREXCOM XAUUSD from the Iran candle store.

    One-minute history is only a few days deep. Hourly history goes back
    months and daily history goes back years, so 1h, 4h, daily, and higher
    are read from those series. Building a daily candle out of a short
    one-minute page keeps only a slice of that day's range.
    """
    global _IRAN_DOWN_UNTIL
    need = min(8000 if parent == "1m" else 3000, max(10, limit))
    key = (parent, int(group), need, int(before or 0))
    hit = _IRAN_PAGES.get(key)
    # Older pages do not change. The newest page is shared by every pane's poll.
    ttl = 300 if before else 8
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    # Product history is sometimes unreachable. Skip it briefly after a miss
    # so a timeframe switch is not stuck behind a long timeout.
    if time.time() < _IRAN_DOWN_UNTIL:
        return hit[1] if hit else []
    base = getattr(settings, "IRAN_VPS_BASE_URL", "").rstrip("/")
    if not base:
        return []
    older = f"&before={int(before)}" if before else ""
    urls = [
        f"{base}:8088/crypto-chart/history?symbol=xauusd&timeframe={parent}&group={group}&limit={need}{older}",
        f"{base}/crypto-chart/history?symbol=xauusd&timeframe={parent}&group={group}&limit={need}{older}",
    ]
    last_err: Exception | None = None
    for url in urls:
        try:
            raw = http_get_json(url, timeout=5, provider="iran-xau-ohlc")
            bars = _parse_compact_bars(raw)
            if len(bars) < 3:
                continue
            if len(bars) > limit:
                bars = bars[-limit:]
            if bars:
                if len(_IRAN_PAGES) > 512:
                    _IRAN_PAGES.clear()
                _IRAN_PAGES[key] = (time.time(), bars)
                return bars
        except Exception as exc:  # try next mirror
            last_err = exc
            continue
    _IRAN_DOWN_UNTIL = time.time() + 20
    return hit[1] if hit else []



def yahoo_candles(symbol: str, interval: str, limit: int, end: int | None = None) -> list[dict]:
    # Prefer spot-ish FX symbol over COMEX futures when used as last resort.
    y_symbol = FX_YAHOO.get(symbol.upper()) or ("XAUUSD=X" if symbol.upper() in GOLD_SYMBOLS else symbol)
    if symbol.upper() == "GC=F":
        y_symbol = "GC=F"
    y_interval = {
        "1m": "1m",
        "5m": "5m",
        "15m": "15m",
        "30m": "15m",
        "1h": "60m",
        "4h": "60m",
        "1d": "1d",
    }.get(interval, "15m")
    span = {
        "1m": 7 * 86400,
        "5m": 60 * 86400,
        "15m": 60 * 86400,
        "30m": 60 * 86400,
        "1h": 730 * 86400,
        "4h": 180 * 86400,
        "1d": 10 * 365 * 86400,
    }.get(interval, 60 * 86400)
    period2 = int(end) if end and int(end) > 0 else int(time.time())

    def pull(window: int) -> list[dict]:
        try:
            data = http_get_json(
                f"{settings.YAHOO_BASE_URL}/v8/finance/chart/{y_symbol}",
                params={"interval": y_interval, "period1": max(0, period2 - window), "period2": period2},
                headers={"User-Agent": "Mozilla/5.0 MarketPriceAPI/1.0"},
                timeout=12,
                provider="yahoo-ohlc",
            )
        except Exception:
            return []
        result = ((data or {}).get("chart") or {}).get("result") or []
        if not result:
            return []
        result = result[0]
        ts = result.get("timestamp") or []
        q = (result.get("indicators") or {}).get("quote", [{}])[0]
        found = []
        for i, t in enumerate(ts):
            o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
            if None in (o, h, l, c):
                continue
            found.append(
                {
                    "time": int(t),
                    "open": float(o),
                    "high": float(h),
                    "low": float(l),
                    "close": float(c),
                    "volume": float((q.get("volume") or [0])[i] or 0),
                }
            )
        return found

    bars = pull(span)
    # A 60-day 15-minute download often times out and used to return no candles.
    if len(bars) < 8 and span > 5 * 86400:
        bars = pull(5 * 86400)
    if not bars:
        return []
    bucket = INTERVAL_SECONDS.get(interval, 0)
    yahoo_step = {"1m": 60, "5m": 300, "15m": 900, "30m": 900, "1h": 3600, "4h": 3600, "1d": 86400}.get(interval, bucket)
    if bucket > yahoo_step > 0:
        bars = resample_bars(bars, bucket)
    if len(bars) > limit:
        bars = bars[-limit:]
    return bars


class OhlcThrottle(AnonRateThrottle):
    """History has its own budget. The live price poll used up the shared
    120/min, and the chart lost whole pages of candles to 429."""

    scope = "ohlc"
    rate = "900/min"


class OhlcView(APIView):
    """Forge-compatible OHLC endpoint.

    Query:
      symbol=BTCUSDT|XAUUSD
      interval=1|5|15|60|1D
      limit=300
      compat=forge|default

    Note: do NOT use ?format= — that query key is reserved by DRF content negotiation.
    """

    throttle_classes = [OhlcThrottle]

    def get(self, request):
        symbol = (request.query_params.get("symbol") or "").strip()
        if not symbol:
            return Response({"detail": "symbol required", "bars": []}, status=400)
        interval = INTERVAL_ALIAS.get(request.query_params.get("interval") or "15", "15m")
        try:
            limit = min(2000, max(10, int(request.query_params.get("limit") or 300)))
        except ValueError:
            return Response({"detail": "limit must be int"}, status=400)
        end = None
        end_raw = request.query_params.get("end") or request.query_params.get("to")
        if end_raw:
            try:
                end = int(float(end_raw))
                if end > 10_000_000_000:
                    end //= 1000
            except ValueError:
                end = None
        fmt = (
            request.query_params.get("compat")
            or request.query_params.get("layout")
            or request.query_params.get("as")
            or "default"
        ).lower()

        sym_u = normalize_symbol(symbol)
        sym_key = sym_u.upper()
        source = "offline"
        bars: list[dict] = []
        spot_times: set[int] = set()
        gold_roll = 0
        session_book = sym_key in GOLD_SYMBOLS or symbol.upper() in GOLD_SYMBOLS or sym_key in FX_YAHOO
        try:
            if sym_key in GOLD_SYMBOLS or symbol.upper() in GOLD_SYMBOLS:
                # Prefer Iran FOREXCOM spot (~real XAU). Yahoo GC=F futures print ~$40–60 higher.
                # Daily and higher stay on the Iran daily series. 4h is the Iran
                # hourly series, with only the missing hours taken from PAXG.
                try:
                    if interval in ("1d", "1w", "1M"):
                        group = {"1d": 1, "1w": 7, "1M": 30}[interval]
                        bars = fetch_iran_chart("1d", group, max(limit, 300), end)
                        source = "iran-forexcom"
                    elif interval in ("1h", "4h"):
                        bars = fetch_iran_chart("1h", 1, min(3000, max(limit * (4 if interval == "4h" else 1), 400)), end)
                        source = "iran-forexcom"
                        if interval == "4h":
                            gold_roll = 4 * 3600
                    else:
                        group = {"1m": 1, "5m": 5, "15m": 15, "30m": 30}.get(interval, 1)
                        bars = fetch_iran_chart("1m", group, max(limit, 200), end)
                        source = "iran-forexcom"
                except Exception:
                    bars = []
                if end:
                    bars = [b for b in bars if int(b.get("time") or 0) < end]
                # FOREXCOM dropped the Nov 26 afternoon. The one-minute market
                # still printed it. Fill only that hole, and keep the wicks.
                bucket = INTERVAL_SECONDS.get(interval, 900)
                intraday = interval not in ("1d", "1w", "1M")
                fill_bucket = 3600 if gold_roll else bucket
                if intraday and bars and fill_bucket:
                    try:
                        spot_times = {bar_time(b) for b in bars}
                        filled, added = fill_gold_holes(bars, fill_bucket)
                        if added:
                            bars = filled
                            source = "binance-paxg" if source == "offline" else f"{source}+binance-paxg"
                    except Exception:
                        pass
                if len(bars) < 8:
                    bars = yahoo_candles("XAUUSD", interval, limit, end)
                    source = "yahoo-xauusd"
            elif sym_key in FX_YAHOO:
                bars = yahoo_candles(sym_key, interval, limit, end)
                source = "yahoo-fx"
            else:
                bars = fetch_binance_klines(sym_u, interval, limit, end)
                source = "binance"
        except Exception as exc:
            return Response({"detail": str(exc), "bars": [], "source": "offline"}, status=502)

        bars = [normalize_bar(b) for b in bars]
        if end:
            bars = [b for b in bars if int(b["time"]) < end]
        if session_book and interval not in ("1d", "1w", "1M"):
            bars = keep_session_bars(bars)
            if spot_times:
                spot = [b for b in bars if bar_time(b) in spot_times]
                bars = join_hole_fills(spot, bars)
            if gold_roll:
                bars = resample_bars(bars, gold_roll)
            if len(bars) > limit:
                bars = bars[-limit:]
        live = bool(bars) and source != "offline"
        payload = {
            "symbol": sym_u,
            "interval": interval,
            "source": source,
            "live": live,
            "count": len(bars),
            "bars": bars,
            "candles": bars,
        }
        if fmt == "forge":
            payload["bars"] = [
                [b["time"], b["open"], b["high"], b["low"], b["close"], b.get("volume", 0)]
                for b in bars
            ]
        return Response(payload)
