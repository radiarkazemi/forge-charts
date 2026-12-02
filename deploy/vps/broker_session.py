"""New York session buckets for broker 2H/3H/4H/6H/8H/12H candles.

TradingView does not roll these on UTC midnight. Measured against TV
resolution 240/120 (December 2026, America/New_York):

- FOREXCOM, FXPRO, PEPPERSTONE, CAPITALCOM metals (XAUUSD, XAGUSD): 18:00
- OANDA metals: 17:00
- FX majors on every broker checked (FOREXCOM, OANDA, PEPPERSTONE, CAPITALCOM): 17:00
- FOREXCOM USOIL stays on UTC. Do not shift it.

Hourly bars are already clock hours, so a 1H series rolled on the broker's
open hour reproduces that broker's higher-timeframe OHLC.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")

# Mongo / Iran spot book is FOREXCOM. Metals on that book open at 18:00 NY.
_METAL = {"xauusd", "xau", "gold", "xagusd", "xag"}
_FX_17 = {
    "eurusd",
    "gbpusd",
    "usdjpy",
    "audusd",
    "usdchf",
    "usdcad",
    "nzdusd",
    "eurgbp",
    "eurjpy",
    "gbpjpy",
}


def _sym(symbol: str) -> str:
    return "".join(ch for ch in str(symbol).lower() if ch.isalnum())


def default_intraday_session(symbol: str, exchange: str = "") -> int | None:
    """NY open hour for the stored FX/metal book. None keeps UTC buckets."""
    base = _sym(symbol)
    ex = str(exchange or "").upper()
    if base in _METAL or base.startswith("xau") or base.startswith("xag"):
        return 17 if ex == "OANDA" else 18
    if base in _FX_17:
        return 17
    return None


def resolve_session(raw: object, symbol: str, exchange: str = "") -> int | None:
    """Query value wins. ``utc`` forces clock buckets. Empty uses the book default."""
    if raw is not None and str(raw).strip() != "":
        text = str(raw).strip().lower()
        if text in {"utc", "none"}:
            return None
        try:
            hour = int(text)
        except ValueError:
            return default_intraday_session(symbol, exchange)
        if 0 <= hour <= 23:
            return hour
        return default_intraday_session(symbol, exchange)
    return default_intraday_session(symbol, exchange)


def ny_session_bucket(ts: int, step: int, open_hour: int) -> int:
    """Open time of the NY session candle that contains ``ts`` (DST-aware)."""
    if step <= 0:
        return int(ts)
    local = datetime.fromtimestamp(int(ts), tz=NY)
    day = local.date()
    if local.hour < int(open_hour):
        day = day - timedelta(days=1)
    start = datetime(day.year, day.month, day.day, int(open_hour), tzinfo=NY)
    origin = int(start.timestamp())
    elapsed = int(ts) - origin
    if elapsed < 0:
        day = day - timedelta(days=1)
        start = datetime(day.year, day.month, day.day, int(open_hour), tzinfo=NY)
        origin = int(start.timestamp())
        elapsed = int(ts) - origin
    if elapsed < 0:
        return origin
    return origin + (elapsed // int(step)) * int(step)


def session_applies(step: int, open_hour: int | None) -> bool:
    """2H–12H only. 1H is already a clock hour; daily uses the 17:00 FX day."""
    return (
        open_hour is not None
        and step >= 3600
        and step < 86_400
        and step % 3600 == 0
    )
