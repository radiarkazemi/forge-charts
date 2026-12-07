from __future__ import annotations

import json
from django.conf import settings
from apps.core.http import http_get_json


def fetch_faraz_xauusd() -> dict | None:
    """Same FOREXCOM_XAUUSD Faraz symbol Danora/Anil use."""
    base = getattr(settings, "FARAZ_BASE_URL", "https://faraz.io").rstrip("/")
    symbols = ["FOREXCOM_XAUUSD", "OANDA_XAUUSD", "XAUUSD"]
    for path in ("/api/public/market/get-data", "/api/public/market/getData"):
        try:
            raw = http_get_json(
                f"{base}{path}",
                params={"symbolNames": json.dumps(symbols), "cache": "false"},
                headers={"Origin": base, "Referer": f"{base}/markets/gold-currency"},
                timeout=2,
                provider="faraz-xau",
            )
        except Exception:
            continue
        if not isinstance(raw, dict):
            continue
        for sym in symbols:
            entry = raw.get(sym)
            if not entry:
                continue
            if isinstance(entry, dict):
                price = float(entry.get("price") or entry.get("close") or 0)
                change = float(entry.get("changePercent") or entry.get("changePct") or 0)
            else:
                price = float(entry or 0)
                change = 0.0
            if price > 0:
                return {
                    "symbol": "xauusd",
                    "source": "faraz-forexcom",
                    "price": price,
                    "open": price,
                    "high": price,
                    "low": price,
                    "change_pct": round(change, 4),
                    "raw": {"symbol": sym},
                }
    return None


def fetch_iran_mirror_xauusd() -> dict | None:
    """Exact Iran VPS FOREXCOM XAU last bar (chart history service).

    Note: Iran nginx `/crypto-api/` may now proxy Germany crypto only, so we
    read the local TradingView/FOREXCOM chart history endpoint instead.
    """
    base = getattr(settings, "IRAN_VPS_BASE_URL", "").rstrip("/")
    if not base:
        return None
    urls = [
        f"{base}:8088/crypto-chart/history?symbol=xauusd&timeframe=1m&limit=3&group=1",
        f"{base}/crypto-chart/history?symbol=xauusd&timeframe=1m&limit=3&group=1",
    ]
    for url in urls:
        try:
            data = http_get_json(url, timeout=2, provider="iran-mirror-xau")
        except Exception:
            continue
        rows = data.get("bars") if isinstance(data, dict) else data
        if not rows:
            continue
        row = rows[-1]
        try:
            if isinstance(row, (list, tuple)) and len(row) >= 5:
                _t, o, h, l, c = row[0], row[1], row[2], row[3], row[4]
            elif isinstance(row, dict):
                o = row.get("open")
                h = row.get("high")
                l = row.get("low")
                c = row.get("close")
            else:
                continue
            price = float(c or 0)
            if price <= 0:
                continue
            open_ = float(o or price)
            return {
                "symbol": "xauusd",
                "source": "iran-forexcom",
                "price": price,
                "open": open_,
                "high": float(h or price),
                "low": float(l or price),
                "change_pct": round(((price - open_) / open_) * 100.0, 4) if open_ else 0.0,
                "raw": {"bar": row},
            }
        except (TypeError, ValueError):
            continue
    return None


def fetch_tv_xauusd() -> dict | None:
    """FOREXCOM gold from TradingView, the book the chart candles use."""
    base = getattr(settings, "FORGE_TV_RELAY", "http://127.0.0.1:8093").rstrip("/")
    try:
        data = http_get_json(
            f"{base}/tv-quote",
            params={"symbol": "FOREXCOM:XAUUSD"},
            timeout=3,
            provider="tv-quote",
        )
        price = float(data.get("price") or 0)
    except Exception:
        return None
    if price <= 0:
        return None
    return {
        "symbol": "xauusd",
        "source": "tv-forexcom",
        "price": price,
        "open": price,
        "high": price,
        "low": price,
        "change_pct": 0.0,
        "raw": {"book": data.get("symbol")},
    }
