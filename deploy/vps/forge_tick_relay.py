#!/usr/bin/env python3
"""Live socket relay for the dev host's charts.

The dev host cannot reach the product server, and the product server allows
only a few sockets per IP. This relay runs on the price host, which can reach
it. It keeps one upstream socket per feed and shares it with every viewer:

  /market-ticks  one upstream; every channel any viewer asked for
  /crypto-ws     one upstream per symbol and interval

While that server is down, both come from TradingView's broker books, and so
do /tv-history and /crypto-chart/history (see tv_feed.py).

Env:
  FORGE_PRODUCT_IP     product server address (required)
  FORGE_RELAY_HOST     listen address (default 127.0.0.1)
  FORGE_RELAY_PORT     listen port (default 8093)
  FORGE_RELAY_MAX_BAR_FEEDS  upstream /crypto-ws sockets at most (default 5)
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import ssl
import time

import aiohttp
from aiohttp import web

import tv_feed

LOG = logging.getLogger("forge.tick_relay")

PRODUCT_IP = os.environ.get("FORGE_PRODUCT_IP", "").strip()
HOST = os.environ.get("FORGE_RELAY_HOST", "127.0.0.1")
PORT = int(os.environ.get("FORGE_RELAY_PORT", "8093"))
MAX_BAR_FEEDS = int(os.environ.get("FORGE_RELAY_MAX_BAR_FEEDS", "5"))
UPSTREAM_HEADERS = {"Host": "forgechart.ir", "Origin": "https://forgechart.ir"}
# The upstream pings every 20s. A feed that sends nothing for this long while
# the market trades is a dead socket that never closed.
TICK_SILENCE_SEC = 45.0
BAR_SILENCE_SEC = 150.0
MAX_CHANNELS = 48
def round_px(price: float) -> float:
    if price >= 100:
        return round(price, 3)
    if price >= 10:
        return round(price, 4)
    return round(price, 5)


def upstream_ssl() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


async def send_all(targets, text: str) -> None:
    for ws in list(targets):
        if ws.closed:
            continue
        try:
            await ws.send_str(text)
        except Exception:  # noqa: BLE001
            pass


class TickHub:
    """One upstream /market-ticks socket for every viewer."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session
        self.viewers: dict[web.WebSocketResponse, set[str]] = {}
        self.channels: set[str] = set()
        self.latest: dict[str, str] = {}
        self.upstream: aiohttp.ClientWebSocketResponse | None = None
        self.wake = asyncio.Event()

    async def subscribe(self, ws: web.WebSocketResponse, channel: str) -> None:
        if not channel or len(channel) > 80:
            return
        self.viewers.setdefault(ws, set()).add(channel)
        if channel not in self.channels and len(self.channels) < MAX_CHANNELS:
            self.channels.add(channel)
            up = self.upstream
            if up is not None and not up.closed:
                try:
                    await up.send_str(json.dumps({"op": "subscribe", "channel": channel}))
                except Exception:  # noqa: BLE001
                    pass
        self.wake.set()
        last = self.latest.get(channel)
        if last:
            try:
                await ws.send_str(last)
            except Exception:  # noqa: BLE001
                pass

    def leave(self, ws: web.WebSocketResponse) -> None:
        self.viewers.pop(ws, None)

    async def run(self) -> None:
        backoff = 1.0
        while True:
            if not self.viewers:
                self.wake.clear()
                await self.wake.wait()
            self.channels = set().union(*self.viewers.values()) if self.viewers else set()
            try:
                async with self.session.ws_connect(
                    f"wss://{PRODUCT_IP}/market-ticks",
                    headers=UPSTREAM_HEADERS,
                    ssl=upstream_ssl(),
                    server_hostname="forgechart.ir",
                    heartbeat=20,
                ) as up:
                    self.upstream = up
                    backoff = 1.0
                    for channel in self.channels:
                        await up.send_str(json.dumps({"op": "subscribe", "channel": channel}))
                    LOG.info("ticks upstream open, %d channels", len(self.channels))
                    while self.viewers:
                        try:
                            msg = await up.receive(timeout=TICK_SILENCE_SEC)
                        except asyncio.TimeoutError:
                            LOG.warning("ticks upstream silent %ss, reconnecting", TICK_SILENCE_SEC)
                            break
                        if msg.type != aiohttp.WSMsgType.TEXT:
                            if msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                                break
                            continue
                        await self.forward(msg.data)
            except Exception as exc:  # noqa: BLE001
                LOG.warning("ticks upstream failed: %s", exc)
            self.upstream = None
            await asyncio.sleep(backoff)
            # The Iran socket stays down for long stretches. Retrying it every
            # few seconds stalls the TradingView quotes that are carrying the chart.
            backoff = min(60.0, backoff * 2)

    async def forward(self, text: str) -> None:
        try:
            channel = str(json.loads(text).get("channel") or "")
        except Exception:  # noqa: BLE001
            return
        if channel:
            self.latest[channel] = text
            await send_all([ws for ws, chans in self.viewers.items() if channel in chans], text)
        else:
            await send_all(self.viewers.keys(), text)


class BarFeed:
    """One upstream /crypto-ws socket for one symbol and interval."""

    def __init__(self, hub: "BarHub", key: tuple[str, str], exchange: str = "") -> None:
        self.hub = hub
        self.key = key
        self.exchange = exchange
        self.viewers: set[web.WebSocketResponse] = set()
        self.task: asyncio.Task | None = None

    async def run(self) -> None:
        symbol, interval = self.key
        backoff = 1.0
        idle_since: float | None = None
        while True:
            if not self.viewers:
                idle_since = idle_since or time.monotonic()
                if time.monotonic() - idle_since > 30:
                    break
                await asyncio.sleep(2)
                continue
            idle_since = None
            try:
                async with self.hub.session.ws_connect(
                    f"wss://{PRODUCT_IP}/crypto-ws",
                    headers=UPSTREAM_HEADERS,
                    ssl=upstream_ssl(),
                    server_hostname="forgechart.ir",
                    heartbeat=20,
                ) as up:
                    backoff = 1.0
                    await up.send_str(json.dumps({"op": "subscribe", "symbol": symbol, "interval": interval}))
                    while self.viewers:
                        try:
                            msg = await up.receive(timeout=BAR_SILENCE_SEC)
                        except asyncio.TimeoutError:
                            break
                        if msg.type == aiohttp.WSMsgType.TEXT:
                            await send_all(self.viewers, msg.data)
                        elif msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                            break
            except Exception as exc:  # noqa: BLE001
                LOG.warning("bars upstream %s failed: %s", self.key, exc)
            # The Iran chart socket carried TradingView's broker candles. While
            # it is down, read the same candles from TradingView.
            if self.viewers:
                await self.stream_tv()
            await asyncio.sleep(backoff)
            backoff = min(15.0, backoff * 2)
        self.hub.feeds.pop((self.key[0], self.key[1], self.exchange), None)

    async def stream_tv(self) -> None:
        symbol, interval = self.key
        book = tv_feed.live_book(tv_feed.symbol_book(symbol, self.exchange))
        until = time.monotonic() + 300
        try:
            stream = tv_feed.SeriesStream(self.hub.session, book, interval)
            async for row in stream.bars():
                text = json.dumps(
                    {
                        "type": "bar",
                        "bar": {"t": int(row[0]), "o": row[1], "h": row[2], "l": row[3], "c": row[4], "v": row[5]},
                        "src": "tv",
                    },
                    separators=(",", ":"),
                )
                await send_all(self.viewers, text)
                if not self.viewers or time.monotonic() > until:
                    return
        except tv_feed.InvalidSymbol:
            tv_feed._INVALID[book] = time.monotonic()
        except Exception as exc:  # noqa: BLE001
            LOG.warning("tv bars %s failed: %s", self.key, exc)


class BarHub:
    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session
        self.feeds: dict[tuple[str, str, str], BarFeed] = {}

    def join(self, ws: web.WebSocketResponse, symbol: str, interval: str, exchange: str = "") -> BarFeed | None:
        key = (symbol[:24], interval[:8])
        exchange = exchange.strip().upper()[:16]
        feed_key = (key[0], key[1], exchange)
        feed = self.feeds.get(feed_key)
        if feed is None:
            if len(self.feeds) >= MAX_BAR_FEEDS:
                return None
            feed = BarFeed(self, key, exchange)
            self.feeds[feed_key] = feed
            feed.task = asyncio.create_task(feed.run())
        feed.viewers.add(ws)
        return feed


async def ticks_handler(request: web.Request) -> web.WebSocketResponse:
    hub: TickHub = request.app["ticks"]
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    try:
        async for msg in ws:
            if msg.type != aiohttp.WSMsgType.TEXT:
                continue
            try:
                body = json.loads(msg.data)
            except Exception:  # noqa: BLE001
                continue
            if isinstance(body, dict) and body.get("op") == "subscribe":
                await hub.subscribe(ws, str(body.get("channel") or "").strip())
    finally:
        hub.leave(ws)
    return ws


async def bars_handler(request: web.Request) -> web.WebSocketResponse:
    hub: BarHub = request.app["bars"]
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    feed: BarFeed | None = None
    try:
        async for msg in ws:
            if msg.type != aiohttp.WSMsgType.TEXT:
                continue
            try:
                body = json.loads(msg.data)
            except Exception:  # noqa: BLE001
                continue
            if isinstance(body, dict) and body.get("op") == "subscribe" and feed is None:
                feed = hub.join(
                    ws,
                    str(body.get("symbol") or ""),
                    str(body.get("interval") or ""),
                    str(body.get("exchange") or ""),
                )
    finally:
        if feed is not None:
            feed.viewers.discard(ws)
    return ws


class TvBook:
    """TradingView broker quotes while the Iran socket is down.

    Each channel is that broker's own TradingView book: `forex:xauusd:FXPRO`
    is FXPRO:XAUUSD, `crypto:btcusdt` is BINANCE:BTCUSDT.
    """

    def __init__(self, session: aiohttp.ClientSession, hub: TickHub) -> None:
        self.hub = hub
        self.feed = tv_feed.QuoteFeed(session, self.on_tick)
        self.books: dict[str, str] = {}
        # Books the price API asked for, kept on the quote session a while.
        self.asked: dict[str, float] = {}

    def ask(self, book: str) -> None:
        self.asked[book] = time.monotonic() + 60

    def upstream_down(self) -> bool:
        up = self.hub.upstream
        return up is None or up.closed

    async def run(self) -> None:
        task = asyncio.create_task(self.feed.run())
        try:
            while True:
                books: dict[str, str] = {}
                for channel in list(self.hub.channels):
                    book = tv_feed.channel_book(channel)
                    if book:
                        books[channel] = book
                self.books = books
                now = time.monotonic()
                self.asked = {book: until for book, until in self.asked.items() if until > now}
                self.feed.want(set(books.values()) | set(self.asked))
                await asyncio.sleep(1)
        finally:
            task.cancel()

    async def on_tick(self, book: str, price: float, volume: float) -> None:
        if not self.upstream_down() or price <= 0:
            return
        now = int(time.time())
        for channel, mapped in list(self.books.items()):
            if mapped != book:
                continue
            text = json.dumps(
                {
                    "type": "tick",
                    "channel": channel,
                    "price": round_px(price),
                    "ts": now,
                    "volume": volume,
                    "src": "tv",
                },
                separators=(",", ":"),
            )
            await self.hub.forward(text)


HISTORY_SEM = asyncio.Semaphore(3)
HISTORY_CACHE: dict[tuple, tuple[float, str, list]] = {}
LATEST_TTL = 4.0
PAGE_TTL = 300.0


async def cached_bars(
    session: aiohttp.ClientSession,
    symbol: str,
    resolution: str,
    count: int,
    before: float | None,
) -> tuple[str, list]:
    key = (symbol.upper(), resolution, int(count), int(before or 0) // 60)
    hit = HISTORY_CACHE.get(key)
    ttl = PAGE_TTL if before else LATEST_TTL
    if hit and time.monotonic() - hit[0] < ttl:
        return hit[1], hit[2]
    async with HISTORY_SEM:
        hit = HISTORY_CACHE.get(key)
        if hit and time.monotonic() - hit[0] < ttl:
            return hit[1], hit[2]
        book, bars = await tv_feed.fetch_book_bars(session, symbol, resolution, count, before)
    HISTORY_CACHE[key] = (time.monotonic(), book, bars)
    if len(HISTORY_CACHE) > 120:
        for old in sorted(HISTORY_CACHE, key=lambda k: HISTORY_CACHE[k][0])[:60]:
            HISTORY_CACHE.pop(old, None)
    return book, bars


def _float(raw: str | None) -> float | None:
    try:
        value = float(raw) if raw not in (None, "") else None
    except ValueError:
        return None
    if value and value > 10_000_000_000:
        value /= 1000
    return value


async def tv_history_handler(request: web.Request) -> web.Response:
    """Same shape as market_ticks `/tv-history`, from the broker's own book."""
    symbol = str(request.query.get("symbol") or "").strip()
    if ":" not in symbol:
        return web.json_response({"detail": "symbol must be EXCHANGE:TICKER", "bars": []}, status=400)
    resolution = str(request.query.get("resolution") or "1")
    try:
        count = max(1, min(int(request.query.get("count") or 500), 10_000))
    except ValueError:
        count = 500
    before = _float(request.query.get("before"))
    try:
        book, bars = await cached_bars(request.app["session"], symbol, resolution, count, before)
    except Exception as exc:  # noqa: BLE001
        LOG.warning("tv-history %s %s: %s", symbol, resolution, exc)
        return web.json_response({"detail": str(exc), "symbol": symbol, "bars": []}, status=502)
    return web.json_response({"symbol": book, "resolution": resolution, "count": len(bars), "bars": bars})


def chart_resolution(timeframe: str, group: int) -> str:
    group = max(1, int(group))
    if timeframe == "1h":
        return str(60 * group)
    if timeframe == "1d":
        if group == 7:
            return "1W"
        if group == 30:
            return "1M"
        return f"{group}D"
    return str(group)


async def chart_history_handler(request: web.Request) -> web.Response:
    """`/crypto-chart/history` for the bare symbol, from its TradingView book.

    The Iran chart store held these same broker candles. The broker's own
    series already sits on its session grid.
    """
    raw = str(request.query.get("symbol") or "").strip()
    if not raw:
        return web.json_response({"detail": "symbol required", "bars": []}, status=400)
    timeframe = str(request.query.get("timeframe") or "1m")
    try:
        group = int(request.query.get("group") or 1)
        limit = max(1, min(int(request.query.get("limit") or 500), 10_000))
    except ValueError:
        return web.json_response({"detail": "bad group or limit", "bars": []}, status=400)
    before = _float(request.query.get("before"))
    symbol = tv_feed.symbol_book(raw, str(request.query.get("exchange") or ""))
    resolution = chart_resolution(timeframe, group)
    try:
        book, bars = await cached_bars(request.app["session"], symbol, resolution, limit, before)
    except Exception as exc:  # noqa: BLE001
        LOG.warning("chart history %s %s: %s", symbol, resolution, exc)
        return web.json_response({"detail": str(exc), "bars": []}, status=502)
    return web.json_response(
        {
            "symbol": raw.lower(),
            "book": book,
            "parent": timeframe,
            "timeframe": timeframe,
            "group": group,
            "count": len(bars),
            "bars": bars,
        }
    )


async def tv_quote_handler(request: web.Request) -> web.Response:
    """Last TradingView price for one broker book, for the price API."""
    symbol = str(request.query.get("symbol") or "").strip().upper()
    if ":" not in symbol:
        return web.json_response({"detail": "symbol must be EXCHANGE:TICKER"}, status=400)
    book = tv_feed.live_book(symbol)
    local: TvBook = request.app["local"]
    local.ask(book)
    price = local.feed.price(book, max_age=20)
    if price is None:
        try:
            book, rows = await cached_bars(request.app["session"], symbol, "1", 2, None)
        except Exception as exc:  # noqa: BLE001
            return web.json_response({"detail": str(exc)}, status=502)
        if not rows:
            return web.json_response({"detail": "no price"}, status=404)
        price = float(rows[-1][4])
    return web.json_response({"symbol": book, "price": price, "source": "tv", "ts": int(time.time())})


async def health(request: web.Request) -> web.Response:
    ticks: TickHub = request.app["ticks"]
    bars: BarHub = request.app["bars"]
    local: TvBook = request.app["local"]
    return web.json_response(
        {
            "ok": True,
            "tickViewers": len(ticks.viewers),
            "tickChannels": len(ticks.channels),
            "tickUpstream": ticks.upstream is not None and not ticks.upstream.closed,
            "tvBooks": sorted(local.feed.subscribed),
            "barFeeds": len(bars.feeds),
        }
    )


async def start(app: web.Application) -> None:
    session = aiohttp.ClientSession()
    app["session"] = session
    app["ticks"] = TickHub(session)
    app["bars"] = BarHub(session)
    app["local"] = TvBook(session, app["ticks"])
    app["ticks_task"] = asyncio.create_task(app["ticks"].run())
    app["local_task"] = asyncio.create_task(app["local"].run())


async def stop(app: web.Application) -> None:
    app["ticks_task"].cancel()
    app["local_task"].cancel()
    await app["session"].close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not PRODUCT_IP:
        raise SystemExit("FORGE_PRODUCT_IP is required")
    app = web.Application()
    app.on_startup.append(start)
    app.on_cleanup.append(stop)
    app.router.add_get("/market-ticks", ticks_handler)
    app.router.add_get("/crypto-ws", bars_handler)
    app.router.add_get("/tv-history", tv_history_handler)
    app.router.add_get("/crypto-chart/history", chart_history_handler)
    app.router.add_get("/tv-quote", tv_quote_handler)
    app.router.add_get("/health", health)
    web.run_app(app, host=HOST, port=PORT, access_log=None)


if __name__ == "__main__":
    main()
