from __future__ import annotations
from typing import Any
from django.conf import settings
from apps.core.http import http_get_json

INTERVAL_MAP = {"1m": "1m", "1h": "1h", "1d": "1d", "15m": "15m", "5m": "5m", "4h": "4h"}

def normalize_symbol(symbol: str) -> str:
    s = symbol.strip().upper().replace(":", "").replace("/", "")
    if s.endswith("USD") and not s.endswith("USDT") and len(s) > 3:
        # leave XAUUSD alone for forex app
        pass
    return s

def fetch_binance_ticker(symbol: str) -> dict[str, Any] | None:
    base = settings.BINANCE_BASE_URL
    sym = normalize_symbol(symbol)
    try:
        data = http_get_json(
            f"{base}/api/v3/ticker/24hr",
            params={"symbol": sym},
            timeout=10,
            provider="binance",
        )
    except Exception:
        return None
    if not isinstance(data, dict) or "lastPrice" not in data:
        return None
    return {
        "symbol": sym.lower(),
        "exchange": "binance",
        "price": float(data["lastPrice"]),
        "open": float(data.get("openPrice") or 0),
        "high": float(data.get("highPrice") or 0),
        "low": float(data.get("lowPrice") or 0),
        "volume": float(data.get("volume") or 0),
        "price_change": float(data.get("priceChangePercent") or 0),
        "bar_close_time": int(data.get("closeTime") or 0) // 1000,
    }

def fetch_binance_klines(symbol: str, interval: str = "1m", limit: int = 200, end_time: int | None = None) -> list[dict]:
    base = settings.BINANCE_BASE_URL
    sym = normalize_symbol(symbol)
    iv = INTERVAL_MAP.get(interval, interval)
    limit = max(1, min(1000, limit))
    params = {"symbol": sym, "interval": iv, "limit": limit}
    if end_time and int(end_time) > 0:
        params["endTime"] = int(end_time) * 1000 - 1
    data = http_get_json(
        f"{base}/api/v3/klines",
        params=params,
        timeout=15,
        provider="binance",
    )
    out = []
    for row in data or []:
        out.append({
            "open_time": int(row[0]) // 1000,
            "open": float(row[1]),
            "high": float(row[2]),
            "low": float(row[3]),
            "close": float(row[4]),
            "volume": float(row[5]),
        })
    return out

def fetch_binance_book_tickers(symbols: list[str]) -> list[dict]:
    base = settings.BINANCE_BASE_URL
    # Prefer batch 24hr without symbol filter then filter
    data = http_get_json(f"{base}/api/v3/ticker/24hr", timeout=20, provider="binance")
    wanted = {normalize_symbol(s) for s in symbols}
    out = []
    for row in data or []:
        sym = row.get("symbol")
        if sym not in wanted:
            continue
        out.append({
            "symbol": sym.lower(),
            "exchange": "binance",
            "price": float(row["lastPrice"]),
            "open": float(row.get("openPrice") or 0),
            "high": float(row.get("highPrice") or 0),
            "low": float(row.get("lowPrice") or 0),
            "volume": float(row.get("volume") or 0),
            "price_change": float(row.get("priceChangePercent") or 0),
            "bar_close_time": int(row.get("closeTime") or 0) // 1000,
        })
    return out
