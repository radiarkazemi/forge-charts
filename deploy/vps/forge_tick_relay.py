#!/usr/bin/env python3
"""Live socket relay for the dev host's charts.

The dev host cannot reach the product server, and the product server allows
only a few sockets per IP. This relay runs on the price host, which can reach
it. It keeps one upstream socket per feed and shares it with every viewer:

  /market-ticks  one upstream; every channel any viewer asked for
  /crypto-ws     one upstream per symbol and interval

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
            backoff = min(15.0, backoff * 2)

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

    def __init__(self, hub: "BarHub", key: tuple[str, str]) -> None:
        self.hub = hub
        self.key = key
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
            await asyncio.sleep(backoff)
            backoff = min(15.0, backoff * 2)
        self.hub.feeds.pop(self.key, None)


class BarHub:
    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session
        self.feeds: dict[tuple[str, str], BarFeed] = {}

    def join(self, ws: web.WebSocketResponse, symbol: str, interval: str) -> BarFeed | None:
        key = (symbol[:24], interval[:8])
        feed = self.feeds.get(key)
        if feed is None:
            if len(self.feeds) >= MAX_BAR_FEEDS:
                return None
            feed = BarFeed(self, key)
            self.feeds[key] = feed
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
                feed = hub.join(ws, str(body.get("symbol") or ""), str(body.get("interval") or ""))
    finally:
        if feed is not None:
            feed.viewers.discard(ws)
    return ws


async def health(request: web.Request) -> web.Response:
    ticks: TickHub = request.app["ticks"]
    bars: BarHub = request.app["bars"]
    return web.json_response(
        {
            "ok": True,
            "tickViewers": len(ticks.viewers),
            "tickChannels": len(ticks.channels),
            "tickUpstream": ticks.upstream is not None and not ticks.upstream.closed,
            "barFeeds": len(bars.feeds),
        }
    )


async def start(app: web.Application) -> None:
    session = aiohttp.ClientSession()
    app["session"] = session
    app["ticks"] = TickHub(session)
    app["bars"] = BarHub(session)
    app["ticks_task"] = asyncio.create_task(app["ticks"].run())


async def stop(app: web.Application) -> None:
    app["ticks_task"].cancel()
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
    app.router.add_get("/health", health)
    web.run_app(app, host=HOST, port=PORT, access_log=None)


if __name__ == "__main__":
    main()
