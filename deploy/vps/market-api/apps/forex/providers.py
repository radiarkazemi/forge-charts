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


def fetch_binance_paxg() -> dict | None:
    base = settings.BINANCE_BASE_URL
    try:
        data = http_get_json(
            f"{base}/api/v3/ticker/24hr",
            params={"symbol": "PAXGUSDT"},
            timeout=10,
            provider="binance-paxg",
        )
        price = float(data["lastPrice"])
        return {
            "symbol": "xauusd",
            "source": "binance-paxg",
            "price": price,
            "open": float(data.get("openPrice") or price),
            "high": float(data.get("highPrice") or price),
            "low": float(data.get("lowPrice") or price),
            "change_pct": float(data.get("priceChangePercent") or 0),
            "raw": {"pair": "PAXGUSDT"},
        }
    except Exception:
        return None


def _catch_up_gold_price(price: float, market_time: int) -> float:
    """Yahoo's last trade is minutes old. The gold token has traded since."""
    import importlib.util
    from pathlib import Path

    for path in (
        Path(__file__).resolve().parent / "gold_live.py",
        Path("/opt/market-api/apps/ohlc/gold_live.py"),
    ):
        if not path.is_file():
            continue
        try:
            spec = importlib.util.spec_from_file_location("forge_gold_live", path)
            if spec is None or spec.loader is None:
                continue
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return float(mod.catch_up_price(price, market_time))
        except Exception:
            continue
    return price


def fetch_yahoo_xauusd() -> dict | None:
    """Spot first, then the COMEX future. PAXG is a different price and must not win."""
    base = settings.YAHOO_BASE_URL
    for symbol, source in (("XAUUSD=X", "yahoo-xauusd"), ("GC=F", "yahoo-gcf")):
        try:
            data = http_get_json(
                f"{base}/v8/finance/chart/{symbol}",
                params={"interval": "1m", "range": "1d"},
                headers={"User-Agent": "Mozilla/5.0 MarketPriceAPI/1.0"},
                timeout=6,
                provider="yahoo",
            )
            result = data["chart"]["result"][0]
            meta = result["meta"]
            price = float(meta.get("regularMarketPrice") or meta.get("previousClose") or 0)
            if price <= 0:
                continue
            market_time = int(meta.get("regularMarketTime") or 0)
            live = False
            adjusted = _catch_up_gold_price(price, market_time)
            if abs(adjusted - price) >= 0.05:
                price = adjusted
                live = True
                source = f"{source}-live"
            prev = float(meta.get("chartPreviousClose") or meta.get("previousClose") or price)
            change = ((price - prev) / prev * 100.0) if prev else 0.0
            return {
                "symbol": "xauusd",
                "source": source,
                "price": price,
                "open": float(meta.get("previousClose") or price),
                "high": price,
                "low": price,
                "change_pct": round(change, 4),
                "live": live,
                "raw": {"yahoo_symbol": symbol, "market_time": market_time, "live": live},
            }
        except Exception:
            continue
    return None
