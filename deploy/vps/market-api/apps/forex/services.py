from __future__ import annotations
import time
from django.core.cache import cache
from django.utils import timezone
from .models import ForexQuote
from .providers import fetch_binance_paxg, fetch_faraz_xauusd, fetch_iran_mirror_xauusd, fetch_yahoo_xauusd

CACHE_KEY = "forex:xauusd"
# Yahoo does not need a hit on every chart poll. The chart itself drops a
# quote whose timestamp is older than a couple of seconds, so each read
# stamps "now" while the price stays the last real print.
QUOTE_REFRESH_SEC = 12

def to_dict(q: ForexQuote) -> dict:
    return {
        "symbol": q.symbol,
        "source": q.source,
        "price": q.price,
        "open": q.open,
        "high": q.high,
        "low": q.low,
        "change_pct": q.change_pct,
        "updated_at": q.updated_at.isoformat(),
    }

def refresh_xauusd() -> dict | None:
    # PAXG trades tens of dollars away from FOREXCOM. Use it only when every
    # gold book, including Yahoo, is silent.
    payload = fetch_iran_mirror_xauusd() or fetch_faraz_xauusd() or fetch_yahoo_xauusd() or fetch_binance_paxg()
    if not payload:
        cached = cache.get(CACHE_KEY)
        return _for_chart(cached) if cached else None
    q, _ = ForexQuote.objects.update_or_create(
        symbol="xauusd",
        source=payload["source"],
        defaults={
            "price": payload["price"],
            "open": payload["open"],
            "high": payload["high"],
            "low": payload["low"],
            "change_pct": payload["change_pct"],
            "raw": payload.get("raw") or {},
            "updated_at": timezone.now(),
        },
    )
    data = to_dict(q)
    data["_stored_at"] = time.time()
    cache.set(CACHE_KEY, data, QUOTE_REFRESH_SEC + 5)
    return _for_chart(data)

def _for_chart(data: dict) -> dict:
    out = dict(data)
    out.pop("_stored_at", None)
    out["updated_at"] = timezone.now().isoformat()
    return out

def get_xauusd(*, auto_refresh: bool = True) -> dict | None:
    cached = cache.get(CACHE_KEY)
    if cached and time.time() - float(cached.get("_stored_at") or 0) < QUOTE_REFRESH_SEC:
        return _for_chart(cached)
    if auto_refresh:
        fresh = refresh_xauusd()
        if fresh:
            return fresh
    if cached:
        return _for_chart(cached)
    q = ForexQuote.objects.filter(symbol="xauusd").order_by("-updated_at").first()
    return _for_chart(to_dict(q)) if q else None
