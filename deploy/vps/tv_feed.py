"""TradingView broker books: candles and live quotes.

The chart labels a broker (FOREXCOM, FXPRO, OANDA, ...). Candles and the
live price come from that broker's own TradingView book. A venue TradingView
does not list falls back to the book the chart already used for it.
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
import string
import time
from typing import Awaitable, Callable

import aiohttp

LOG = logging.getLogger("forge.tv_feed")

SOCKET_URL = "wss://data.tradingview.com/socket.io/websocket?from=chart%2F&type=chart"
SOCKET_HEADERS = {"Origin": "https://www.tradingview.com", "User-Agent": "Mozilla/5.0"}
PAGE = 5_000


def history_page_done(gained: int, have: int, want: int, page: int) -> bool:
    """True when another TradingView page will not add candles.

    A monthly book is a few hundred bars. Asking for 2,000 and then paging
    until the count is filled is what held a timeframe switch for a minute.
    A page that comes back shorter than it was asked for is the start of the book.

    `have` counts bars older than `before`. A full page that is entirely
    newer than that cutoff still has older candles behind it, so paging
    continues. Stopping there made a history request fall through to a
    stale store and the 15m chart lost the broker's spike.
    """
    if have >= want:
        return True
    return gained < page

# TradingView rejects these venues' CFD symbols. Same fallback the client uses.
EXCHANGE_FALLBACK = {
    "FXCM": "FOREXCOM",
    "TVC": "FOREXCOM",
    "DJ": "FOREXCOM",
    "SP": "FOREXCOM",
    "NASDAQ": "FOREXCOM",
}

# Feeds that carry no exchange (Mongo-style symbol only).
BARE_BOOK = "FOREXCOM"


class InvalidSymbol(Exception):
    pass


def frame(method: str, params: list) -> str:
    body = json.dumps({"m": method, "p": params}, separators=(",", ":"))
    return f"~m~{len(body)}~m~{body}"


def split_frames(text: str) -> list[str]:
    out: list[str] = []
    while text.startswith("~m~"):
        try:
            _, size, rest = text.split("~m~", 2)
            n = int(size)
        except ValueError:
            break
        out.append(rest[:n])
        text = rest[n:]
    return out


def session_id(prefix: str) -> str:
    return prefix + "".join(random.choices(string.ascii_lowercase, k=12))


def tv_resolution(resolution: str) -> str:
    raw = str(resolution or "1").strip()
    table = {
        "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240",
        "1d": "1D", "d": "1D", "D": "1D", "1w": "1W", "w": "1W", "W": "1W", "1M": "1M",
    }
    return table.get(raw, raw)


def book_candidates(symbol: str) -> list[str]:
    """`FXPRO:XAUUSD` first, then the fallback book if TradingView rejects it."""
    raw = symbol.strip().upper()
    if ":" not in raw:
        return [f"{BARE_BOOK}:{raw}"]
    ex, ticker = raw.split(":", 1)
    out = [f"{ex}:{ticker}"]
    fallback = EXCHANGE_FALLBACK.get(ex)
    if fallback and fallback != ex:
        out.append(f"{fallback}:{ticker}")
    elif ex != BARE_BOOK and ex not in ("BINANCE",):
        out.append(f"{BARE_BOOK}:{ticker}")
    return out


def bare_symbol_book(api_symbol: str) -> str:
    """Mongo/chart_ws symbols carry no exchange: `xauusd`, `btcusdt`, `eurusd`."""
    raw = api_symbol.strip().upper()
    if ":" in raw:
        return raw
    if raw.endswith("USDT"):
        return f"BINANCE:{raw}"
    return f"{BARE_BOOK}:{raw}"


def symbol_book(api_symbol: str, exchange: str = "") -> str:
    """A bare symbol on the chart's broker: (`xauusd`, `FXPRO`) → `FXPRO:XAUUSD`."""
    ex = exchange.strip().upper()
    raw = api_symbol.strip().upper()
    if ex and ":" not in raw and not raw.endswith("USDT"):
        return f"{ex}:{raw}"
    return bare_symbol_book(raw)


_INVALID: dict[str, float] = {}


def live_book(symbol: str) -> str:
    """The first candidate TradingView has not rejected in the last hour."""
    candidates = book_candidates(symbol)
    for book in candidates:
        if time.monotonic() - _INVALID.get(book, -1e9) >= 3_600:
            return book
    return candidates[-1]


def channel_book(channel: str) -> str | None:
    """`forex:xauusd:FXPRO` → `FXPRO:XAUUSD`; `crypto:btcusdt` → `BINANCE:BTCUSDT`."""
    parts = channel.split(":")
    if len(parts) < 2:
        return None
    kind, ticker = parts[0].lower(), parts[1].upper()
    if not ticker:
        return None
    if kind == "crypto":
        if not ticker.endswith("USDT"):
            ticker = (ticker[:-3] if ticker.endswith("USD") else ticker) + "USDT"
        return f"BINANCE:{ticker}"
    if kind == "forex":
        exchange = parts[2].upper() if len(parts) > 2 and parts[2] else BARE_BOOK
        return live_book(f"{exchange}:{ticker}")
    return None


async def fetch_bars(
    session: aiohttp.ClientSession,
    symbol: str,
    resolution: str,
    count: int,
    before: float | None = None,
    deadline_sec: float = 15.0,
) -> list[list[float]]:
    """OHLCV rows `[time, open, high, low, close, volume]`, oldest first."""
    want = max(1, min(int(count), 12_000))
    res = tv_resolution(resolution)
    before_t = float(before) if before else None
    cs = session_id("cs_")
    by_t: dict[float, list[float]] = {}
    filled = 0
    page = min(want, PAGE)
    async with session.ws_connect(SOCKET_URL, headers=SOCKET_HEADERS, timeout=10, heartbeat=None) as ws:
        await ws.send_str(frame("set_auth_token", ["unauthorized_user_token"]))
        await ws.send_str(frame("chart_create_session", [cs, ""]))
        await ws.send_str(
            frame("resolve_symbol", [cs, "sym", "=" + json.dumps({"symbol": symbol, "adjustment": "splits"})])
        )
        await ws.send_str(frame("create_series", [cs, "s1", "s1", "sym", res, page, ""]))
        end = time.monotonic() + deadline_sec
        while time.monotonic() < end:
            msg = await asyncio.wait_for(ws.receive(), timeout=max(1.0, end - time.monotonic()))
            if msg.type != aiohttp.WSMsgType.TEXT:
                break
            for part in split_frames(msg.data):
                if part.startswith("~h~"):
                    await ws.send_str(f"~m~{len(part)}~m~{part}")
                    continue
                try:
                    data = json.loads(part)
                except ValueError:
                    continue
                kind = data.get("m")
                params = data.get("p") or []
                if kind in ("symbol_error", "series_error", "critical_error"):
                    raise InvalidSymbol(f"{symbol} {res}: {kind}")
                if kind in ("timescale_update", "du") and len(params) > 1 and isinstance(params[1], dict):
                    for series in params[1].values():
                        if not isinstance(series, dict):
                            continue
                        for row in series.get("s") or []:
                            v = row.get("v") or []
                            if len(v) >= 5:
                                by_t[float(v[0])] = [float(x) for x in (v + [0.0])[:6]]
                if kind == "series_completed":
                    gained = len(by_t) - filled
                    filled = len(by_t)
                    usable = [t for t in by_t if before_t is None or t < before_t]
                    if history_page_done(gained, len(usable), want, page):
                        return _finish(by_t, before_t, want)
                    page = PAGE
                    await ws.send_str(frame("request_more_data", [cs, "s1", page]))
    return _finish(by_t, before_t, want)


def _finish(by_t: dict[float, list[float]], before_t: float | None, want: int) -> list[list[float]]:
    rows = [by_t[t] for t in sorted(by_t)]
    if before_t is not None:
        rows = [r for r in rows if r[0] < before_t]
    return rows[-want:]


async def fetch_book_bars(
    session: aiohttp.ClientSession,
    symbol: str,
    resolution: str,
    count: int,
    before: float | None = None,
) -> tuple[str, list[list[float]]]:
    """Try the broker's own book, then its fallback. Returns the book used."""
    last: Exception | None = None
    for book in book_candidates(symbol):
        if time.monotonic() - _INVALID.get(book, -1e9) < 3_600:
            continue
        try:
            return book, await fetch_bars(session, book, resolution, count, before)
        except InvalidSymbol as exc:
            if "symbol_error" in str(exc):
                _INVALID[book] = time.monotonic()
            last = exc
    if last:
        raise last
    raise InvalidSymbol(symbol)


TickFn = Callable[[str, float, float], Awaitable[None]]


class QuoteFeed:
    """One TradingView quote session for every broker symbol a viewer wants."""

    def __init__(self, session: aiohttp.ClientSession, on_tick: TickFn) -> None:
        self.session = session
        self.on_tick = on_tick
        self.wanted: set[str] = set()
        self.subscribed: set[str] = set()
        self.last: dict[str, tuple[float, float]] = {}
        self.volume: dict[str, float] = {}
        self.wake = asyncio.Event()

    def want(self, symbols: set[str]) -> None:
        if symbols != self.wanted:
            self.wanted = set(symbols)
            self.wake.set()

    def price(self, symbol: str, max_age: float = 30.0) -> float | None:
        hit = self.last.get(symbol)
        if not hit or time.time() - hit[1] > max_age:
            return None
        return hit[0]

    async def run(self) -> None:
        backoff = 1.0
        while True:
            if not self.wanted:
                self.wake.clear()
                await self.wake.wait()
            try:
                await self._session()
                backoff = 1.0
            except Exception as exc:  # noqa: BLE001
                LOG.warning("tv quotes: %s", exc)
            self.subscribed = set()
            await asyncio.sleep(backoff)
            backoff = min(15.0, backoff * 2)

    async def _session(self) -> None:
        qs = session_id("qs_")
        async with self.session.ws_connect(SOCKET_URL, headers=SOCKET_HEADERS, timeout=10, heartbeat=None) as ws:
            await ws.send_str(frame("set_auth_token", ["unauthorized_user_token"]))
            await ws.send_str(frame("quote_create_session", [qs]))
            await ws.send_str(frame("quote_set_fields", [qs, "lp", "lp_time", "volume"]))
            while True:
                add = self.wanted - self.subscribed
                rem = self.subscribed - self.wanted
                if add:
                    await ws.send_str(frame("quote_add_symbols", [qs, *sorted(add)]))
                    self.subscribed |= add
                if rem:
                    await ws.send_str(frame("quote_remove_symbols", [qs, *sorted(rem)]))
                    self.subscribed -= rem
                if not self.wanted:
                    return
                try:
                    msg = await ws.receive(timeout=2.0)
                except asyncio.TimeoutError:
                    continue
                if msg.type != aiohttp.WSMsgType.TEXT:
                    return
                for part in split_frames(msg.data):
                    if part.startswith("~h~"):
                        await ws.send_str(f"~m~{len(part)}~m~{part}")
                        continue
                    try:
                        data = json.loads(part)
                    except ValueError:
                        continue
                    if data.get("m") != "qsd":
                        continue
                    params = data.get("p") or []
                    body = params[1] if len(params) > 1 and isinstance(params[1], dict) else {}
                    name = str(body.get("n") or "")
                    values = body.get("v") or {}
                    if body.get("s") == "error":
                        self.last.pop(name, None)
                        _INVALID[name] = time.monotonic()
                        self.wake.set()
                        continue
                    lp = values.get("lp")
                    if not name or lp is None:
                        continue
                    price = float(lp)
                    # Session total, as the TradingView feed reports it. The
                    # chart keeps only the increment.
                    vol = values.get("volume")
                    if vol is not None:
                        self.volume[name] = float(vol)
                    self.last[name] = (price, time.time())
                    await self.on_tick(name, price, self.volume.get(name, 0.0))


class SeriesStream:
    """Live broker candles for one symbol and interval (`du` updates)."""

    def __init__(self, session: aiohttp.ClientSession, symbol: str, resolution: str) -> None:
        self.session = session
        self.symbol = symbol
        self.resolution = tv_resolution(resolution)

    async def bars(self):
        cs = session_id("cs_")
        async with self.session.ws_connect(SOCKET_URL, headers=SOCKET_HEADERS, timeout=10, heartbeat=None) as ws:
            await ws.send_str(frame("set_auth_token", ["unauthorized_user_token"]))
            await ws.send_str(frame("chart_create_session", [cs, ""]))
            await ws.send_str(
                frame("resolve_symbol", [cs, "sym", "=" + json.dumps({"symbol": self.symbol, "adjustment": "splits"})])
            )
            await ws.send_str(frame("create_series", [cs, "s1", "s1", "sym", self.resolution, 2, ""]))
            while True:
                msg = await ws.receive(timeout=60)
                if msg.type != aiohttp.WSMsgType.TEXT:
                    return
                for part in split_frames(msg.data):
                    if part.startswith("~h~"):
                        await ws.send_str(f"~m~{len(part)}~m~{part}")
                        continue
                    try:
                        data = json.loads(part)
                    except ValueError:
                        continue
                    kind = data.get("m")
                    params = data.get("p") or []
                    if kind in ("symbol_error", "series_error", "critical_error"):
                        raise InvalidSymbol(f"{self.symbol}: {kind}")
                    if kind not in ("timescale_update", "du") or len(params) < 2 or not isinstance(params[1], dict):
                        continue
                    for series in params[1].values():
                        if not isinstance(series, dict):
                            continue
                        rows = series.get("s") or []
                        if rows:
                            v = rows[-1].get("v") or []
                            if len(v) >= 5:
                                yield [float(x) for x in (v + [0.0])[:6]]
