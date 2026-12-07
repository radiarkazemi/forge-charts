from __future__ import annotations

import os
import sqlite3
import sys
import time
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
from broker_session import fx_week_open, gold_series_stale, ny_session_bucket, resolve_session, session_applies
from candle_repair import repair_reverted_closes
from gold_live import align_intraday_bars, extend_gold_delay, fetch_paxg_minutes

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


def fx_session_open(ts: int) -> bool:
    """FX, metals, and oil: Sunday 18:00 New York through Friday 17:00."""
    return fx_week_open(ts)


def bar_time(bar: dict) -> int:
    return int(bar.get("time") or bar.get("open_time") or 0)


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


def catch_up_gold_bars(bars: list[dict], step: int) -> list[dict]:
    """Yahoo's last gold print is minutes behind the clock.

    The minutes after it follow the gold token, shifted onto that print.
    Older candles are not rewritten. A long gap stays empty.
    """
    if not bars or step not in (60, 300, 900, 1800, 3600):
        return bars
    # A last-trade stamp a few seconds past the open was a second candle.
    aligned = align_intraday_bars(bars, step)
    now = int(time.time())
    raw_last = max(int(bar.get("time") or 0) for bar in bars)
    if now - raw_last < 30 or now - raw_last > 20 * 60 or not fx_session_open(now):
        return aligned
    paxg = fetch_paxg_minutes(raw_last - 180, now + 30)
    if not paxg:
        return aligned
    return extend_gold_delay(bars, paxg, step, now, fx_session_open)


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


def resample_bars(bars: list[dict], bucket_sec: int, session_open: int | None = None) -> list[dict]:
    if not bars or bucket_sec <= 60:
        return bars
    use_session = session_applies(bucket_sec, session_open)
    buckets: dict[int, list[dict]] = {}
    for bar in bars:
        stamp = int(bar["time"])
        key = (
            ny_session_bucket(stamp, bucket_sec, int(session_open))
            if use_session and session_open is not None
            else (stamp // bucket_sec) * bucket_sec
        )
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

# Every candle we were sent, on disk. Both gunicorn workers read it, it
# survives a restart, and it still answers while the Iran feed is unreachable.
ARCHIVE_PATH = os.environ.get("MARKET_GOLD_ARCHIVE", "/var/lib/market-api/gold-archive.db")


def _archive() -> sqlite3.Connection:
    os.makedirs(os.path.dirname(ARCHIVE_PATH), exist_ok=True)
    conn = sqlite3.connect(ARCHIVE_PATH, timeout=5)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS bars (series TEXT NOT NULL, t INTEGER NOT NULL,"
        " o REAL, h REAL, l REAL, c REAL, v REAL, PRIMARY KEY (series, t))"
    )
    return conn


def archive_put(series: str, bars: list[dict]) -> None:
    if not bars:
        return
    rows = [
        (series, bar_time(b), float(b["open"]), float(b["high"]), float(b["low"]), float(b["close"]), float(b.get("volume") or 0))
        for b in bars
        if bar_time(b)
    ]
    try:
        conn = _archive()
        try:
            with conn:
                conn.executemany("INSERT OR REPLACE INTO bars VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        finally:
            conn.close()
    except sqlite3.Error:
        pass


def archive_get(series: str, start: int, end: int, limit: int | None = None) -> list[dict]:
    """Bars with start <= t < end. With a limit, the newest `limit` of them."""
    try:
        conn = _archive()
        try:
            if limit:
                rows = conn.execute(
                    "SELECT t, o, h, l, c, v FROM bars WHERE series = ? AND t >= ? AND t < ? ORDER BY t DESC LIMIT ?",
                    (series, int(start), int(end), int(limit)),
                ).fetchall()
                rows.reverse()
            else:
                rows = conn.execute(
                    "SELECT t, o, h, l, c, v FROM bars WHERE series = ? AND t >= ? AND t < ? ORDER BY t",
                    (series, int(start), int(end)),
                ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return []
    return [{"time": t, "open": o, "high": h, "low": l, "close": c, "volume": v} for t, o, h, l, c, v in rows]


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
    series = f"iran:{parent}:{int(group)}"

    def from_archive() -> list[dict]:
        return archive_get(series, 0, int(before) if before else 2**40, limit)

    archived = from_archive()
    # A fresh local copy answers immediately. A dead Iran host must not add
    # another multi-second timeout on top of that.
    if time.time() < _IRAN_DOWN_UNTIL:
        return hit[1] if hit else archived
    if archived and not before and not gold_series_stale(int(archived[-1]["time"]), int(time.time())):
        return archived
    base = getattr(settings, "IRAN_VPS_BASE_URL", "").rstrip("/")
    if not base:
        return archived
    older = f"&before={int(before)}" if before else ""
    urls = [
        f"{base}:8088/crypto-chart/history?symbol=xauusd&timeframe={parent}&group={group}&limit={need}{older}",
        f"{base}/crypto-chart/history?symbol=xauusd&timeframe={parent}&group={group}&limit={need}{older}",
    ]
    for url in urls:
        try:
            raw = http_get_json(url, timeout=2, provider="iran-xau-ohlc")
            bars = _parse_compact_bars(raw)
            if len(bars) < 3:
                continue
            if len(bars) > limit:
                bars = bars[-limit:]
            if bars:
                if len(_IRAN_PAGES) > 512:
                    _IRAN_PAGES.clear()
                _IRAN_PAGES[key] = (time.time(), bars)
                archive_put(series, bars)
                return bars
        except Exception:  # try next mirror
            continue
    _IRAN_DOWN_UNTIL = time.time() + 45
    return hit[1] if hit else archived


_FOREXCOM_PAGES: dict[int, tuple[float, list[dict]]] = {}


def _forexcom_page(before: int | None) -> list[dict]:
    """2000 FOREX.com XAUUSD one-minute prints before `before` (newest when None).

    Same feed as the Iran store, but it keeps minutes the store sometimes
    drops. It has no prints in a holiday, an early close, or the 17:00 pause.
    Older pages do not change, so each is fetched once and read from disk after.
    """
    key = int(before or 0) // 3600
    hit = _FOREXCOM_PAGES.get(key)
    if hit and time.time() - hit[0] < (6 * 3600 if before else 20):
        return hit[1] if not before else archive_get("forexcom:1m", 0, int(before), 2000)
    if before:
        # Workers do not share memory; the disk archive already holds older pages.
        stored = archive_get("forexcom:1m", 0, int(before), 2000)
        if len(stored) == 2000 and int(before) - int(stored[-1]["time"]) <= 300:
            _FOREXCOM_PAGES[key] = (time.time(), stored)
            return stored
    base = getattr(settings, "IRAN_VPS_BASE_URL", "").rstrip("/")
    bars: list[dict] = []
    if base:
        older = f"&before={int(before)}" if before else ""
        try:
            raw = http_get_json(
                f"{base}/tv-history?symbol=FOREXCOM:XAUUSD&resolution=1&count=2000{older}",
                timeout=2,
                provider="forexcom-xau-1m",
            )
            bars = _parse_compact_bars(raw)
        except Exception:
            bars = []
    if bars:
        archive_put("forexcom:1m", bars)
    else:
        bars = archive_get("forexcom:1m", 0, int(before) if before else 2**40, 2000)
    if len(_FOREXCOM_PAGES) > 512:
        _FOREXCOM_PAGES.clear()
    _FOREXCOM_PAGES[key] = (time.time(), bars)
    return bars


# The FOREX.com feed keeps about ten days. Asking it for older minutes returns
# nothing after ~6s, which made every older chart page time out.
_FOREXCOM_DEPTH = 12 * 86400


def fetch_forexcom_minutes(lo: int, hi: int) -> list[dict]:
    """FOREX.com one-minute prints with lo <= time < hi, newest 8000 at most."""
    if hi <= time.time() - _FOREXCOM_DEPTH:
        return archive_get("forexcom:1m", lo, hi, 8000)
    seen: dict[int, dict] = {}
    cursor: int | None = hi if hi < time.time() - 60 else None
    for _ in range(4):
        page = _forexcom_page(cursor)
        if not page:
            break
        for m in page:
            seen[int(m["time"])] = m
        oldest = int(page[0]["time"])
        if oldest <= lo or (cursor is not None and oldest >= cursor):
            break
        cursor = oldest
        if cursor <= time.time() - _FOREXCOM_DEPTH:
            for m in archive_get("forexcom:1m", lo, cursor, 8000):
                seen.setdefault(int(m["time"]), m)
            break
    return [seen[t] for t in sorted(seen) if lo <= t < hi]


def patch_store_holes(bars: list[dict], step: int, end: int | None) -> list[dict]:
    """Rebuild slots that miss minutes the Iran store dropped and FOREX.com printed.

    Only real FOREX.com minutes are used. A slot with no print in either
    series stays empty.
    """
    if not bars:
        return bars
    lo = int(bars[0]["time"])
    hi = int(bars[-1]["time"]) + step
    try:
        mine = fetch_iran_chart("1m", 1, 8000, end)
        if not mine:
            return bars
        theirs = fetch_forexcom_minutes(max(lo, int(mine[0]["time"])), hi)
    except Exception:
        return bars
    if not mine or not theirs:
        return bars
    first = int(mine[0]["time"])
    have = {int(m["time"]) for m in mine}
    extra = [
        m
        for m in theirs
        if lo <= int(m["time"]) < hi
        and int(m["time"]) not in have
        and int(m["time"]) - int(m["time"]) % step >= first
    ]
    if not extra:
        return bars
    touched = {int(m["time"]) - int(m["time"]) % step for m in extra}
    slots: dict[int, list[dict]] = {}
    for m in sorted(mine + extra, key=lambda m: int(m["time"])):
        slot = int(m["time"]) - int(m["time"]) % step
        if slot in touched:
            slots.setdefault(slot, []).append(m)
    out = {int(b["time"]): b for b in bars}
    for slot, rows in slots.items():
        out[slot] = {
            "time": slot,
            "open": float(rows[0]["open"]),
            "high": max(float(r["high"]) for r in rows),
            "low": min(float(r["low"]) for r in rows),
            "close": float(rows[-1]["close"]),
            "volume": sum(float(r.get("volume") or 0) for r in rows),
        }
    return [out[t] for t in sorted(out)]


def yahoo_symbol_choices(symbol: str) -> list[str]:
    upper = symbol.upper()
    if upper == "GC=F":
        return ["GC=F"]
    if upper in GOLD_SYMBOLS:
        # Spot first. When that symbol is missing, the COMEX future still
        # prints and stays within a few dollars of FOREXCOM.
        return ["XAUUSD=X", "GC=F"]
    mapped = FX_YAHOO.get(upper)
    return [mapped] if mapped else [upper]


def yahoo_candles(
    symbol: str,
    interval: str,
    limit: int,
    end: int | None = None,
    session_open: int | None = None,
) -> list[dict]:
    choices = yahoo_symbol_choices(symbol)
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

    def pull(y_symbol: str, window: int) -> list[dict]:
        try:
            data = http_get_json(
                f"{settings.YAHOO_BASE_URL}/v8/finance/chart/{y_symbol}",
                params={"interval": y_interval, "period1": max(0, period2 - window), "period2": period2},
                headers={"User-Agent": "Mozilla/5.0 MarketPriceAPI/1.0"},
                timeout=8,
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

    as_of = period2
    bars: list[dict] = []
    for y_symbol in choices:
        bars = pull(y_symbol, span)
        # A 60-day 15-minute download often times out and used to return no candles.
        if len(bars) < 8 and span > 5 * 86400:
            bars = pull(y_symbol, 5 * 86400)
        if bars and not gold_series_stale(int(bars[-1]["time"]), as_of):
            break
    if not bars:
        return []
    bucket = INTERVAL_SECONDS.get(interval, 0)
    yahoo_step = {"1m": 60, "5m": 300, "15m": 900, "30m": 900, "1h": 3600, "4h": 3600, "1d": 86400}.get(interval, bucket)
    if bucket > yahoo_step > 0:
        bars = resample_bars(bars, bucket, session_open)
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
        gold_roll = 0
        session_book = sym_key in GOLD_SYMBOLS or symbol.upper() in GOLD_SYMBOLS or sym_key in FX_YAHOO
        session_open = resolve_session(
            request.query_params.get("session"),
            sym_key,
            str(request.query_params.get("exchange") or ""),
        )
        try:
            if sym_key in GOLD_SYMBOLS or symbol.upper() in GOLD_SYMBOLS:
                # Prefer Iran FOREXCOM spot (~real XAU). Yahoo GC=F futures print ~$40–60 higher.
                # Daily and higher stay on the Iran daily series. 4h is rolled
                # from the Iran hourly series.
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
                as_of = int(end) if end else int(time.time())
                stale = not bars or gold_series_stale(int(bars[-1]["time"]), as_of)
                # Hole repair reads the same Iran host. Skip it when that host
                # is already down, so a timeframe switch is not stuck behind it.
                if not stale and interval not in ("1d", "1w", "1M") and time.time() >= _IRAN_DOWN_UNTIL:
                    step = 3600 if interval in ("1h", "4h") else 60 * {"1m": 1, "5m": 5, "15m": 15, "30m": 30}.get(interval, 1)
                    bars = patch_store_holes(bars, step, end)
                    stale = not bars or gold_series_stale(int(bars[-1]["time"]), as_of)
                # A holiday or an early close has no print, so it stays a gap.
                # A dead Iran feed is different: the session is open and the
                # last candle is from a previous day. Yahoo continues that book.
                if stale or len(bars) < 8:
                    fresh = yahoo_candles("XAUUSD", interval, limit, end, session_open)
                    if fresh:
                        bars = fresh
                        source = "yahoo-xauusd"
            elif sym_key in FX_YAHOO:
                bars = yahoo_candles(sym_key, interval, limit, end, session_open)
                source = "yahoo-fx"
            else:
                bars = fetch_binance_klines(sym_u, interval, limit, end)
                source = "binance"
        except Exception as exc:
            return Response({"detail": str(exc), "bars": [], "source": "offline"}, status=502)

        gold_book = sym_key in GOLD_SYMBOLS or symbol.upper() in GOLD_SYMBOLS
        if gold_book and bars and interval not in ("1d", "1w", "1M"):
            # Iran and Yahoo both print the last candle a few minutes late.
            # Catch the series up onto the clock before the chart draws it.
            latest = end is None or int(end) >= int(time.time()) - 90
            if latest:
                parent = 3600 if gold_roll else INTERVAL_SECONDS.get(interval, 0)
                bars = catch_up_gold_bars(bars, parent)
        bars = [normalize_bar(b) for b in bars]
        if end:
            bars = [b for b in bars if int(b["time"]) < end]
        if session_book and interval not in ("1d", "1w", "1M"):
            bars = keep_session_bars(bars)
            if gold_roll:
                bars = resample_bars(bars, gold_roll, session_open)
            # A close the surrounding candles reject is not a traded wick.
            bars = repair_reverted_closes(bars)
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
