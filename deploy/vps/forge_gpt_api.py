"""Read-only chart API for ChatGPT.

ChatGPT calls these routes, gets the same candles the Forge chart uses, and a
short factual brief. Nothing here places or suggests an order.
"""

from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from typing import Any

_BUCKET: dict[str, list[float]] = {}
_WINDOW_SEC = 10.0
_BURST = 20
_CACHE: dict[tuple[str, str, int], tuple[float, dict[str, Any]]] = {}
_CACHE_TTL = 20.0

_INTERVALS = {
    "1": "1",
    "1m": "1",
    "5": "5",
    "5m": "5",
    "15": "15",
    "15m": "15",
    "30": "30",
    "30m": "30",
    "60": "60",
    "1h": "60",
    "240": "240",
    "4h": "240",
    "1d": "1D",
    "d": "1D",
    "1w": "1W",
    "w": "1W",
    "1mo": "1M",
    "1mth": "1M",
}

_FX = {"EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD", "XAUUSD", "XAGUSD"}


def allow(ip: str) -> bool:
    now = time.monotonic()
    recent = [stamp for stamp in _BUCKET.get(ip, []) if now - stamp < _WINDOW_SEC]
    if len(recent) >= _BURST:
        _BUCKET[ip] = recent
        return False
    recent.append(now)
    _BUCKET[ip] = recent[-_BURST * 2 :]
    return True


def normalize_interval(raw: str | None) -> str:
    key = (raw or "5").strip().lower()
    if key in _INTERVALS:
        return _INTERVALS[key]
    upper = (raw or "").strip().upper()
    if upper in {"1D", "1W", "1M"}:
        return upper
    return "5"


def parse_book(raw: str) -> tuple[str, str, str]:
    """Return kind (`tse` or `tv`), display symbol, and the feed symbol."""
    text = (raw or "").strip()
    if not text:
        raise ValueError("symbol is required")
    if ":" in text:
        exchange, ticker = text.split(":", 1)
        exchange = exchange.strip().upper()
        ticker = ticker.strip()
        if exchange in {"TSE", "TSETMC", "IRAN"}:
            return "tse", f"TSE:{ticker}", ticker
        book = f"{exchange}:{ticker.upper()}"
        return "tv", book, book
    if any("\u0600" <= ch <= "\u06ff" for ch in text):
        return "tse", f"TSE:{text}", text
    ticker = text.upper()
    if ticker in _FX or ticker.startswith("XAU") or ticker.startswith("XAG"):
        book = f"FOREXCOM:{ticker}"
        return "tv", book, book
    if ticker.endswith("USDT"):
        book = f"BINANCE:{ticker}"
        return "tv", book, book
    return "tse", f"TSE:{text}", text


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def rows_to_bars(rows: list[list[float]]) -> list[dict[str, Any]]:
    bars: list[dict[str, Any]] = []
    for row in rows:
        if len(row) < 5:
            continue
        ts, open_, high, low, close = (float(row[0]), float(row[1]), float(row[2]), float(row[3]), float(row[4]))
        volume = float(row[5]) if len(row) > 5 else 0.0
        if not all(map(_finite, (ts, open_, high, low, close))) or close <= 0:
            continue
        bars.append(
            {
                "time": _iso(ts),
                "unix": int(ts),
                "open": open_,
                "high": high,
                "low": low,
                "close": close,
                "volume": volume,
            }
        )
    bars.sort(key=lambda bar: bar["unix"])
    return bars


def _finite(value: float) -> bool:
    return value == value and value not in {float("inf"), float("-inf")}


def brief_for(bars: list[dict[str, Any]]) -> dict[str, Any]:
    last = bars[-1]
    first_open = float(bars[0]["open"])
    high = max(float(bar["high"]) for bar in bars)
    low = min(float(bar["low"]) for bar in bars)
    span = high - low
    position = (float(last["close"]) - low) / span if span else 0.5
    up = sum(1 for bar in bars if float(bar["close"]) >= float(bar["open"]))
    change = float(last["close"]) - first_open
    percent = (change / first_open * 100.0) if first_open else 0.0
    return {
        "last": last,
        "windowHigh": high,
        "windowLow": low,
        "changePoints": round(change, 6),
        "changePercent": round(percent, 4),
        "closePosition": round(position, 4),
        "upCloses": up,
        "downCloses": len(bars) - up,
        "note": "Market data for review. Not a trade instruction.",
    }


def openapi_document() -> dict[str, Any]:
    return {
        "openapi": "3.1.0",
        "info": {
            "title": "Forge chart",
            "version": "1.0.0",
            "description": (
                "Read Forge candles for a symbol. Use the returned prices only. "
                "Do not invent candles or give an order as if Forge placed one. "
                "Tell the user this is market data, not a trade instruction."
            ),
        },
        "servers": [{"url": "https://forgechart.ir"}],
        "paths": {
            "/api/forge-gpt/chart": {
                "get": {
                    "operationId": "getForgeChart",
                    "summary": "Candles and a factual brief for one symbol",
                    "parameters": [
                        {
                            "name": "symbol",
                            "in": "query",
                            "required": True,
                            "schema": {"type": "string"},
                            "description": "FOREXCOM:XAUUSD, EURUSD, BINANCE:BTCUSDT, or a Tehran symbol such as فولاد",
                        },
                        {
                            "name": "interval",
                            "in": "query",
                            "schema": {"type": "string", "default": "5"},
                            "description": "1, 5, 15, 30, 60, 240, 1D, 1W, 1M. Also 5m, 1h, 4h, 1d.",
                        },
                        {
                            "name": "limit",
                            "in": "query",
                            "schema": {"type": "integer", "default": 80, "minimum": 1, "maximum": 300},
                        },
                    ],
                    "responses": {
                        "200": {
                            "description": "Candles plus a factual window brief",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "required": ["symbol", "interval", "count", "bars"],
                                        "properties": {
                                            "symbol": {"type": "string"},
                                            "interval": {"type": "string"},
                                            "count": {"type": "integer"},
                                            "bars": {
                                                "type": "array",
                                                "items": {
                                                    "type": "object",
                                                    "required": ["time", "open", "high", "low", "close"],
                                                    "properties": {
                                                        "time": {"type": "string"},
                                                        "unix": {"type": "integer"},
                                                        "open": {"type": "number"},
                                                        "high": {"type": "number"},
                                                        "low": {"type": "number"},
                                                        "close": {"type": "number"},
                                                        "volume": {"type": "number"},
                                                    },
                                                },
                                            },
                                            "brief": {"type": "object"},
                                        },
                                    }
                                }
                            },
                        }
                    },
                }
            }
        },
    }


def history_query(interval: str) -> tuple[str, int]:
    """Match the chart store: 5-minute candles are five 1-minute bars."""
    if interval == "1D":
        return "1d", 1
    if interval == "1W":
        return "1d", 7
    if interval == "1M":
        return "1d", 30
    minutes = int(interval) if str(interval).isdigit() else 5
    if minutes >= 60 and minutes % 60 == 0:
        return "1h", max(1, minutes // 60)
    return "1m", max(1, minutes)


async def _history_rows(session: Any, feed: str, interval: str, limit: int) -> list[list[float]]:
    """Candles from the same store the chart paints, when that store is configured."""
    base = os.environ.get("FORGE_CHART_HISTORY", "").strip().rstrip("/")
    if not base or session is None:
        return []
    timeframe, group = history_query(interval)
    import aiohttp

    ticker = feed.split(":", 1)[-1].lower()
    timeout = aiohttp.ClientTimeout(total=4)
    try:
        async with session.get(
            f"{base}/crypto-chart/history",
            params={"symbol": ticker, "timeframe": timeframe, "group": str(group), "limit": str(limit)},
            timeout=timeout,
        ) as resp:
            if resp.status != 200:
                return []
            payload = await resp.json(content_type=None)
    except Exception:
        return []
    rows = payload.get("bars") if isinstance(payload, dict) else None
    return rows if isinstance(rows, list) and rows else []


async def load_rows(session: Any, kind: str, feed: str, interval: str, limit: int) -> list[list[float]]:
    if kind == "tse":
        from tsetmc_feed import build_history

        return await build_history(session, feed, interval, 1, limit, None)
    cached = await _history_rows(session, feed, interval, limit)
    if cached:
        return cached
    from market_ticks import fetch_tv_history_bars

    return await fetch_tv_history_bars(feed, interval, limit, before=None)


async def chart_response(session: Any, symbol: str, interval_raw: str | None, limit_raw: str | None) -> dict[str, Any]:
    kind, display, feed = parse_book(symbol)
    interval = normalize_interval(interval_raw)
    try:
        limit = int(limit_raw or 80)
    except ValueError:
        limit = 80
    limit = max(1, min(limit, 300))
    cache_key = (feed, interval, limit)
    hit = _CACHE.get(cache_key)
    if hit and time.monotonic() - hit[0] < _CACHE_TTL:
        return hit[1]
    rows = await load_rows(session, kind, feed, interval, limit)
    bars = rows_to_bars(rows)[-limit:]
    payload: dict[str, Any] = {
        "symbol": display,
        "interval": interval,
        "count": len(bars),
        "bars": bars,
    }
    if bars:
        payload["brief"] = brief_for(bars)
    else:
        payload["brief"] = {"note": "No candles returned for this symbol and interval."}
    if bars:
        _CACHE[cache_key] = (time.monotonic(), payload)
        if len(_CACHE) > 40:
            oldest = sorted(_CACHE, key=lambda key: _CACHE[key][0])[:20]
            for key in oldest:
                _CACHE.pop(key, None)
    return payload


def _client_ip(request: Any) -> str:
    forwarded = str(request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
    return forwarded or str(getattr(request, "remote", "") or "0.0.0.0")


async def handle_chart(request: Any) -> Any:
    from aiohttp import web

    if not allow(_client_ip(request)):
        return web.json_response({"detail": "too many chart requests"}, status=429)
    symbol = str(request.query.get("symbol") or "")
    try:
        payload = await chart_response(
            request.app["session"],
            symbol,
            request.query.get("interval"),
            request.query.get("limit"),
        )
    except ValueError as exc:
        return web.json_response({"detail": str(exc)}, status=400)
    except Exception as exc:  # noqa: BLE001
        return web.json_response({"detail": str(exc), "symbol": symbol}, status=502)
    return web.json_response(payload)


async def handle_openapi(_request: Any) -> Any:
    from aiohttp import web

    return web.json_response(openapi_document())


def main() -> None:
    """Own process, so a chart request is not stuck behind the live price loop."""
    import aiohttp
    from aiohttp import web

    async def _session(app: web.Application):
        app["session"] = aiohttp.ClientSession()
        yield
        await app["session"].close()

    app = web.Application()
    app.cleanup_ctx.append(_session)
    app.router.add_get("/api/forge-gpt/chart", handle_chart)
    app.router.add_get("/api/forge-gpt/openapi.json", handle_openapi)
    web.run_app(app, host="127.0.0.1", port=int(os.environ.get("FORGE_GPT_PORT", "8016")), access_log=None)


if __name__ == "__main__":
    main()
