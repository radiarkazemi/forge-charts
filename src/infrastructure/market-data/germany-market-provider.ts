import { alignToInterval, intervalSeconds, parseInterval, isFxDailyBreak, isMarketSessionOpen, type Bar, type BarRange, type Interval, type Quote, type SymbolInfo } from "@/domain";
import type { MarketDataProvider, Unsubscribe } from "@/application";
import { buildUrl, fetchJson } from "../http/fetch-json";
import { startPolling } from "./polling";
import {
  alignFxDailyBars,
  alignFxSessionDailyTime,
  fetchCpChartHistory,
  mongoHistoryPlan,
} from "./cp-chart-history";
import { mergeSessionBars } from "./session-fill";
import { aggregateMonthBars, aggregateWeekBars, chartPeriodOpen, seriesStampIsStale } from "./calendar-bars";
import { aggregateBars, liveSecondUpdate, presentSecondBars } from "./synthesize-seconds";
import { adoptBrokerCandle, markBrokerClose } from "./session-bars";
import { allowPrint, candlesLeavePriceGap, clipFreshBrokerWick, emptyShadowGuard } from "./tick-shadow";
import { brokerClockReady, brokerNowSec, noteBrokerTime } from "./broker-clock";
import { aggregateSessionBars, alignSessionBarTime, brokerIntradayOpenHour, intradaySessionOpenHour } from "./broker-session";
import { historyPageReaches, isLiveHistoryPage, MONTH_SERIES_BARS } from "./history-page";
import { volumeDelta, type VolumeCursor } from "./volume-delta";

/**
 * Germany Market Price API via `/market-api/` + browser Binance tick streams.
 * History: VPS Mongo via `/crypto-chart/history` (deep 20k/10k/5k) with Germany
 * `/ohlc/` fallback for the recent window / seconds synth.
 * Realtime: Binance trade+bookTicker (crypto & PAXG), VPS `/market-ticks`
 * (TradingView quote feed + Germany/Mongo fallback), `/crypto-ws` (cp_fetcher).
 */
const BASE = "/market-api";
const REQUEST_TIMEOUT_MS = 15_000;
const HEALTH_TTL_MS = 60_000;
const TICK_POLL_MS = 120;
/**
 * Browser forex HTTP is fallback only — VPS /market-ticks owns the Germany budget.
 * The API allows 120 requests a minute per visitor; 400ms polling went over it.
 */
const FOREX_POLL_MS = 600;
/** One answer serves every pane that polls within this window. */
const FOREX_SHARED_MS = 700;
const BAR_RECONCILE_MS = 12_000;
/** Germany `/ohlc/` hard ceiling (API truncates above this). Deep history uses Mongo. */
const MAX_BARS = 1_000;

/** Full TradingView-style resolution set we advertise and serve. */
export const GERMANY_NATIVE_INTERVALS: readonly Interval[] = [
  "1S",
  "5S",
  "10S",
  "15S",
  "30S",
  "45S",
  "1",
  "2",
  "3",
  "5",
  "10",
  "15",
  "30",
  "45",
  "60",
  "120",
  "180",
  "240",
  "360",
  "480",
  "720",
  "1D",
  "1W",
  "1M",
];


/** Map any TV interval → OHLC request interval + optional aggregate step. */
function ohlcPlan(interval: Interval): { request: string; aggregateStep: number } {
  const { unit, count, seconds } = parseInterval(interval);
  if (unit === "seconds") return { request: "1", aggregateStep: 60 }; // parents for synth
  if (unit === "minutes") {
    if (count === 1) return { request: "1", aggregateStep: 0 };
    if (count === 5) return { request: "5", aggregateStep: 0 };
    if (count === 15) return { request: "15", aggregateStep: 0 };
    if (count === 30) return { request: "30", aggregateStep: 0 };
    if (count === 60) return { request: "60", aggregateStep: 0 };
    if (count === 240) return { request: "240", aggregateStep: 0 };
    if (count < 5) return { request: "1", aggregateStep: seconds };
    if (count < 15) return { request: "5", aggregateStep: seconds };
    if (count < 60) return { request: "15", aggregateStep: seconds };
    if (count < 240) return { request: "60", aggregateStep: seconds };
    return { request: "240", aggregateStep: seconds };
  }
  if (unit === "days" && count === 1) return { request: "1D", aggregateStep: 0 };
  if (unit === "months" && count > 1) return { request: "1D", aggregateStep: 0 };
  // The broker week is Sunday 17:00/18:00 New York through Friday. Grouping
  // seven dailies from the Unix epoch starts on Thursday and mixes two weeks.
  if (unit === "weeks") return { request: count === 1 ? "1W" : "1D", aggregateStep: 0 };
  if (unit === "months" || unit === "days") {
    return { request: "1D", aggregateStep: seconds };
  }
  return { request: "15", aggregateStep: 0 };
}

type Route = {
  apiSymbol: string;
  exchange: "BINANCE" | "FOREXCOM" | "FXPRO" | "FXCM";
  /** metal/crypto use Germany `/ohlc/`; forex is Mongo-only (`/crypto-chart`). */
  kind: "crypto" | "metal" | "forex";
  /** Binance stream symbol for tick proxy (e.g. PAXGUSDT for XAUUSD). */
  tickSymbol?: string;
};

/** FX majors mirrored in VPS Mongo — keep charts alive when `/tv-history` 502s. */
const MONGO_FX_TICKERS = new Set([
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCHF",
  "USDCAD",
  "NZDUSD",
  "EURGBP",
  "EURJPY",
  "GBPJPY",
  "USOIL",
  "XAGUSD",
]);

function metalBrokerTag(ex: string): "FOREXCOM" | "FXPRO" | "FXCM" {
  const u = ex.toUpperCase();
  if (u === "FXPRO") return "FXPRO";
  if (u === "FXCM") return "FXCM";
  return "FOREXCOM";
}

const ROUTES: Readonly<Record<string, Route>> = {
  BTCUSD: { apiSymbol: "BTCUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "BTCUSDT" },
  BTCUSDT: { apiSymbol: "BTCUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "BTCUSDT" },
  ETHUSD: { apiSymbol: "ETHUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "ETHUSDT" },
  ETHUSDT: { apiSymbol: "ETHUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "ETHUSDT" },
  SOLUSD: { apiSymbol: "SOLUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "SOLUSDT" },
  SOLUSDT: { apiSymbol: "SOLUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "SOLUSDT" },
  BNBUSDT: { apiSymbol: "BNBUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "BNBUSDT" },
  XRPUSD: { apiSymbol: "XRPUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "XRPUSDT" },
  XRPUSDT: { apiSymbol: "XRPUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "XRPUSDT" },
  ADAUSDT: { apiSymbol: "ADAUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "ADAUSDT" },
  DOGEUSDT: { apiSymbol: "DOGEUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "DOGEUSDT" },
  AVAXUSDT: { apiSymbol: "AVAXUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "AVAXUSDT" },
  DOTUSDT: { apiSymbol: "DOTUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "DOTUSDT" },
  LINKUSDT: { apiSymbol: "LINKUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "LINKUSDT" },
  LTCUSDT: { apiSymbol: "LTCUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "LTCUSDT" },
  MATICUSDT: { apiSymbol: "MATICUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "MATICUSDT" },
  ATOMUSDT: { apiSymbol: "ATOMUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "ATOMUSDT" },
  NEARUSDT: { apiSymbol: "NEARUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "NEARUSDT" },
  UNIUSDT: { apiSymbol: "UNIUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "UNIUSDT" },
  AAVEUSDT: { apiSymbol: "AAVEUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "AAVEUSDT" },
  SUIUSDT: { apiSymbol: "SUIUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "SUIUSDT" },
  APTUSDT: { apiSymbol: "APTUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "APTUSDT" },
  ARBUSDT: { apiSymbol: "ARBUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "ARBUSDT" },
  OPUSDT: { apiSymbol: "OPUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "OPUSDT" },
  XAUUSD: { apiSymbol: "XAUUSD", exchange: "FOREXCOM", kind: "metal" },
  PAXGUSDT: { apiSymbol: "PAXGUSDT", exchange: "BINANCE", kind: "crypto", tickSymbol: "PAXGUSDT" },
  "GC1!": { apiSymbol: "XAUUSD", exchange: "FOREXCOM", kind: "metal" },
};

interface OhlcResponse {
  symbol?: string;
  interval?: string;
  source?: string;
  live?: boolean;
  count?: number;
  bars?: unknown[];
  detail?: string;
}

interface CryptoLatest {
  symbol: string;
  exchange?: string;
  price: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  price_change?: number;
  bar_close_time?: number;
  updated_at?: string;
}


interface ForexXau {
  symbol?: string;
  source?: string;
  price: number;
  open?: number;
  high?: number;
  low?: number;
  change_pct?: number;
  updated_at?: string;
}

/** Brokers that share the Germany FOREXCOM gold book (labels only for CFD venues). */
const METAL_CFD_EXCHANGES = new Set([
  "FOREXCOM",
  "FXPRO",
  "FXCM",
  "OANDA",
  "PEPPERSTONE",
  "IG",
  "CAPITALCOM",
]);

function routeFor(symbol: SymbolInfo): Route | null {
  const byTicker = ROUTES[symbol.ticker.toUpperCase()];
  if (byTicker) {
    const ex = symbol.exchange.toUpperCase();
    if (byTicker.kind === "metal") {
      if (ex === "BINANCE") {
        // Explicit Binance gold listing uses PAXG, not XAU CFD.
        return {
          ...byTicker,
          exchange: "BINANCE",
          apiSymbol: "PAXGUSDT",
          tickSymbol: "PAXGUSDT",
          kind: "crypto",
        };
      }
      if (!ex || METAL_CFD_EXCHANGES.has(ex)) {
        return { ...byTicker, exchange: metalBrokerTag(ex || "FOREXCOM") };
      }
      return null;
    }
    if (byTicker.kind === "crypto") {
      if (ex && ex !== "BINANCE") return null;
      return byTicker;
    }
    return byTicker;
  }
  const ex = symbol.exchange.toUpperCase();
  if (ex === "BINANCE") {
    const t = symbol.ticker.toUpperCase();
    const api = t.endsWith("USDT") ? t : t.endsWith("USD") ? `${t.slice(0, -3)}USDT` : `${t}USDT`;
    return { apiSymbol: api, exchange: "BINANCE", kind: "crypto", tickSymbol: api };
  }
  if (METAL_CFD_EXCHANGES.has(ex)) {
    const t = symbol.ticker.toUpperCase();
    if (t === "XAUUSD" || t === "PAXGUSDT" || t === "GC1!") {
      return {
        apiSymbol: "XAUUSD",
        exchange: metalBrokerTag(ex),
        kind: "metal",
      };
    }
    // FX majors / oil / silver live in Mongo alongside gold. Prefer that path so
    // a market_ticks restart (which takes `/tv-history` down) does not blank the chart.
    if (MONGO_FX_TICKERS.has(t)) {
      return {
        apiSymbol: t,
        exchange: metalBrokerTag(ex),
        kind: "forex",
      };
    }
  }
  return null;
}

function parseBar(row: unknown): Bar | null {
  if (Array.isArray(row) && row.length >= 5) {
    const time = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5] ?? 0);
    if (![time, open, high, low, close].every(Number.isFinite)) return null;
    return {
      time: time > 1e12 ? Math.floor(time / 1000) : time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    };
  }
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const timeRaw = r.time ?? r.open_time ?? r.t;
  let time = typeof timeRaw === "number" ? timeRaw : Number(timeRaw);
  if (typeof timeRaw === "string" && !Number.isFinite(time)) {
    const ms = Date.parse(timeRaw.endsWith("Z") || timeRaw.includes("+") ? timeRaw : `${timeRaw}Z`);
    time = Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
  }
  if (time > 1e12) time = Math.floor(time / 1000);
  const open = Number(r.open ?? r.o);
  const high = Number(r.high ?? r.h);
  const low = Number(r.low ?? r.l);
  const close = Number(r.close ?? r.c ?? r.price);
  const volume = Number(r.volume ?? r.v ?? 0);
  if (![time, open, high, low, close].every(Number.isFinite)) return null;
  return { time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 };
}

/** An open session whose last candle is hours old is a dead feed, not a close. */
function barsAreStale(bars: readonly Bar[], symbol: SymbolInfo, stepSec: number): boolean {
  if (!bars.length || !isMarketSessionOpen(symbol)) return false;
  return seriesStampIsStale(bars[bars.length - 1]!.time, Math.floor(Date.now() / 1000), stepSec);
}

/** A print from another market (PAXG versus FOREXCOM) must not paint a wick. */
function priceMatchesBook(price: number, anchor: number): boolean {
  // No book yet: do not open the candle at whatever arrived first.
  if (!Number.isFinite(anchor) || anchor <= 0) return false;
  // Gold can move more than $30 between quotes on the way through a spike.
  // A print from another market still sits further out and is dropped.
  const room = Math.max(30, Math.abs(anchor) * 0.02);
  return Math.abs(price - anchor) <= room;
}

function alignTime(tsSec: number, step: number): number {
  // step<=0 would make `%` yield NaN and crash the Charting Library (`Invalid time value`).
  if (!Number.isFinite(tsSec) || !Number.isFinite(step) || step <= 0) {
    return Number.isFinite(tsSec) ? Math.floor(tsSec) : Math.floor(Date.now() / 1000);
  }
  return tsSec - (tsSec % step);
}

function parseUpdatedAt(raw?: string): number {
  if (!raw) return Math.floor(Date.now() / 1000);
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
}

function applyTick(
  current: Bar | null,
  price: number,
  tsSec: number,
  step: number,
  volumeDelta = 0,
  /** FX 1D sits on this broker's New York open, not midnight UTC. */
  fxDaily = false,
  /** 2H–12H broker session (NY open hour). Null keeps the UTC clock bucket. */
  sessionOpen: number | null = null,
  dailyOpenHour = 17,
  /** Weekly (and any other calendar bucket) must not use the Unix-epoch grid. */
  openOf?: (tsSec: number) => number,
): Bar {
  if (Number.isFinite(tsSec)) noteBrokerTime(tsSec);
  const nowSec = brokerNowSec();
  const clockBucket = (ts: number) => (openOf ? openOf(ts) : alignTime(ts, step));
  const wallBucket = fxDaily
    ? alignFxSessionDailyTime(nowSec, dailyOpenHour)
    : sessionOpen != null
      ? alignSessionBarTime(nowSec, step, sessionOpen)
      : clockBucket(nowSec);
  const vol = Math.max(0, volumeDelta);
  // Until the broker clock is known, keep updating the open candle. Rolling on
  // the computer clock opens the next minute early (countdown stuck near 52s).
  // A candle whose window has already ended must still roll. Leaving it in
  // place makes the price-scale countdown (open + length − now) blank.
  if (!brokerClockReady() && current) {
    const localNow = Math.floor(Date.now() / 1000);
    const localBucket = fxDaily
      ? alignFxSessionDailyTime(localNow, dailyOpenHour)
      : sessionOpen != null
        ? alignSessionBarTime(localNow, step, sessionOpen)
        : clockBucket(localNow);
    if (current.time >= localBucket) {
      return {
        time: current.time,
        open: current.open,
        high: Math.max(current.high, price),
        low: Math.min(current.low, price),
        close: price,
        volume: Math.max(0, current.volume + vol),
      };
    }
  }
  // A fast computer clock steps into the next minute before the broker.
  // Pull that candle back onto the broker minute.
  if (current && current.time > wallBucket && current.time - wallBucket < step * 2) {
    return {
      time: wallBucket,
      open: current.open,
      high: Math.max(current.high, price),
      low: Math.min(current.low, price),
      close: price,
      volume: Math.max(0, current.volume + vol),
    };
  }
  // Quote `t` is often the previous period or a future period-close.
  if (!current || current.time !== wallBucket) {
    const open = current && current.time < wallBucket ? current.close : price;
    return {
      time: wallBucket,
      open,
      high: Math.max(open, price),
      low: Math.min(open, price),
      close: price,
      volume: vol,
    };
  }
  return {
    time: wallBucket,
    open: current.open,
    high: Math.max(current.high, price),
    low: Math.min(current.low, price),
    close: price,
    volume: Math.max(0, current.volume + vol),
  };
}

/**
 * A missing stretch the broker still printed. The one-hour New York pause and
 * the weekend are real closes, so those stay empty.
 */
function isFillableHole(prevSec: number, nextSec: number, stepSec: number): boolean {
  const gap = nextSec - prevSec;
  if (!(gap > stepSec * 1.5)) return false;
  if (gap >= 12 * 3_600) return false;
  if (gap <= 90 * 60 && isFxDailyBreak(prevSec + Math.floor(gap / 2))) return false;
  return true;
}

/** Copied-close candles: several bars in a row with no range. Those draw as a dash. */
function seriesIsFlat(bars: readonly Bar[]): boolean {
  let run = 0;
  for (const bar of bars) {
    const scale = Math.max(Math.abs(bar.close), 1);
    const thin = bar.high - bar.low < Math.max(0.05, scale * 0.00008);
    run = thin ? run + 1 : 0;
    if (run >= 4) return true;
  }
  return false;
}

function hasMidSessionHoles(bars: readonly Bar[], stepSec: number): boolean {
  if (bars.length < 2 || stepSec <= 0 || stepSec >= 86_400) return false;
  for (let i = 1; i < bars.length; i += 1) {
    if (isFillableHole(bars[i - 1]!.time, bars[i]!.time, stepSec)) return true;
    if (candlesLeavePriceGap(bars[i - 1]!, bars[i]!, stepSec)) return true;
  }
  return false;
}

/** Combined trade + bookTicker stream for near-broker tick latency. */
function openBinanceTickSocket(
  streamSymbol: string,
  onTrade: (price: number, qty: number, tsSec: number) => void,
): Unsubscribe {
  let closed = false;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  const sym = streamSymbol.toLowerCase();

  const endpoints = [
    `wss://stream.binance.com:9443/stream?streams=${sym}@trade/${sym}@bookTicker`,
    `wss://data-stream.binance.vision/stream?streams=${sym}@trade/${sym}@bookTicker`,
    `wss://stream.binance.com:9443/ws/${sym}@trade`,
  ];

  const connect = (endpointIndex = 0) => {
    if (closed) return;
    const url = endpoints[Math.min(endpointIndex, endpoints.length - 1)]!;
    try {
      socket = new WebSocket(url);
    } catch {
      scheduleRetry(endpointIndex);
      return;
    }

    socket.onmessage = (event) => {
      try {
        const raw = JSON.parse(String(event.data)) as Record<string, unknown>;
        const msg = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
        const stream = String(raw.stream ?? "");
        if (stream.includes("bookTicker") || (msg.b != null && msg.a != null && msg.p == null)) {
          const bid = Number(msg.b);
          const ask = Number(msg.a);
          if (Number.isFinite(bid) && Number.isFinite(ask) && ask > 0) {
            onTrade((bid + ask) / 2, 0, Math.floor(Date.now() / 1000));
            attempt = 0;
          }
          return;
        }
        const price = Number(msg.p ?? msg.c);
        const qty = Number(msg.q ?? 0);
        const ts = msg.T ? Math.floor(Number(msg.T) / 1000) : Math.floor(Date.now() / 1000);
        if (!Number.isFinite(price)) return;
        onTrade(price, Number.isFinite(qty) ? qty : 0, ts);
        attempt = 0;
      } catch {
        /* ignore */
      }
    };

    socket.onclose = () => {
      socket = null;
      if (!closed) scheduleRetry(endpointIndex + 1);
    };

    socket.onerror = () => {
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
    };
  };

  const scheduleRetry = (nextEndpoint = 0) => {
    if (closed || retryTimer) return;
    const delay = Math.min(8_000, 250 * 2 ** Math.min(attempt, 5));
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect(nextEndpoint % endpoints.length);
    }, delay);
  };

  connect(0);

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    try {
      socket?.close();
    } catch {
      /* ignore */
    }
  };
}

/**
 * One `/market-ticks` socket for every pane. A multi-chart layout used to open
 * a socket per layer; the host caps those connections, and the 30s pane (opened
 * last) never received a price.
 */
type MarketTickFn = (price: number, tsSec: number, volume?: number) => void;
const marketTickListeners = new Map<string, Set<MarketTickFn>>();
/** Last quote per channel, so a pane that missed a socket callback still paints it. */
const marketTickLatest = new Map<string, { price: number; ts: number; at: number }>();
let marketTickSocket: WebSocket | null = null;
let marketTickRetry: ReturnType<typeof setTimeout> | null = null;
let marketTickLastMessage = 0;
let marketTickWatchdog: ReturnType<typeof setInterval> | null = null;
/**
 * A socket can stay OPEN after the far side is gone (sleep, network switch, a
 * relay restart). The chart then sits on the last price. Gold and crypto tick
 * every second or two, so this much silence means a dead socket.
 */
const MARKET_TICK_SILENCE_MS = 45_000;

function watchMarketTicks(): void {
  if (marketTickWatchdog || typeof window === "undefined") return;
  marketTickWatchdog = setInterval(() => {
    if (marketTickListeners.size === 0) {
      if (marketTickWatchdog) clearInterval(marketTickWatchdog);
      marketTickWatchdog = null;
      return;
    }
    const socket = marketTickSocket;
    if (!socket) {
      scheduleMarketTickRetry();
      return;
    }
    if (socket.readyState === WebSocket.OPEN && Date.now() - marketTickLastMessage > MARKET_TICK_SILENCE_MS) {
      marketTickSocket = null;
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      ensureMarketTickSocket();
    }
  }, 10_000);
}

function rememberMarketTick(channel: string, price: number, ts: number): void {
  if (!channel) return;
  marketTickLatest.set(channel, { price, ts, at: Date.now() });
}

function marketTickUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/market-ticks`;
}

function sendMarketTickSubscribes(): void {
  const socket = marketTickSocket;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  for (const channel of marketTickListeners.keys()) {
    socket.send(JSON.stringify({ op: "subscribe", channel }));
  }
}

function ensureMarketTickSocket(): void {
  if (typeof window === "undefined") return;
  if (
    marketTickSocket &&
    (marketTickSocket.readyState === WebSocket.OPEN || marketTickSocket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }
  let socket: WebSocket;
  try {
    socket = new WebSocket(marketTickUrl());
  } catch {
    scheduleMarketTickRetry();
    return;
  }
  marketTickSocket = socket;
  marketTickLastMessage = Date.now();
  watchMarketTicks();
  socket.onopen = () => {
    marketTickLastMessage = Date.now();
    sendMarketTickSubscribes();
  };
  socket.onmessage = (event) => {
    marketTickLastMessage = Date.now();
    try {
      const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (String(msg.type ?? "") !== "tick") return;
      const price = Number(msg.price);
      if (!Number.isFinite(price)) return;
      let ts = Number(msg.ts);
      if (ts > 1e12) ts = Math.floor(ts / 1000);
      if (!Number.isFinite(ts) || ts <= 0) ts = Math.floor(Date.now() / 1000);
      const volume = Number(msg.volume ?? 0);
      const channel = String(msg.channel ?? "");
      rememberMarketTick(channel, price, ts);
      const targets = channel ? marketTickListeners.get(channel) : null;
      const listeners = targets ?? (channel ? null : new Set([...marketTickListeners.values()].flatMap((set) => [...set])));
      if (!listeners) return;
      for (const fn of listeners) {
        try {
          fn(price, ts, volume);
        } catch {
          /* one pane must not drop the tick for every other broker */
        }
      }
    } catch {
      /* ignore */
    }
  };
  socket.onclose = () => {
    if (marketTickSocket === socket) marketTickSocket = null;
    if (marketTickListeners.size > 0) scheduleMarketTickRetry();
  };
}

function scheduleMarketTickRetry(): void {
  if (marketTickRetry) return;
  marketTickRetry = setTimeout(() => {
    marketTickRetry = null;
    if (marketTickListeners.size > 0) ensureMarketTickSocket();
  }, 600);
}

function openMarketTicksSocket(channel: string, onTick: MarketTickFn): Unsubscribe {
  let set = marketTickListeners.get(channel);
  if (!set) {
    set = new Set();
    marketTickListeners.set(channel, set);
  }
  set.add(onTick);
  ensureMarketTickSocket();
  if (marketTickSocket?.readyState === WebSocket.OPEN) {
    marketTickSocket.send(JSON.stringify({ op: "subscribe", channel }));
  }
  return () => {
    set?.delete(onTick);
    if (set && set.size === 0) marketTickListeners.delete(channel);
    if (marketTickListeners.size === 0) {
      if (marketTickRetry) clearTimeout(marketTickRetry);
      marketTickRetry = null;
      try {
        marketTickSocket?.close();
      } catch {
        /* ignore */
      }
      marketTickSocket = null;
    }
  };
}

/**
 * chart_ws keeps one symbol/interval per connection, so panes on the same
 * book share a socket and a different timeframe opens its own.
 */
type CpBarFn = (bar: Bar) => void;
interface CpHub {
  socket: WebSocket | null;
  listeners: Set<CpBarFn>;
  retry: ReturnType<typeof setTimeout> | null;
  symbol: string;
  interval: string;
  /** NY session open hour for 2H–12H. Shared by every listener on this socket. */
  session: number | null;
  /** The chart's broker, so the server reads that broker's book. */
  exchange: string;
}
const cpHubs = new Map<string, CpHub>();

function connectCpHub(key: string, hub: CpHub): void {
  if (typeof window === "undefined" || hub.listeners.size === 0) return;
  if (hub.socket && (hub.socket.readyState === WebSocket.OPEN || hub.socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  let socket: WebSocket;
  try {
    socket = new WebSocket(`${proto}//${window.location.host}/crypto-ws`);
  } catch {
    return;
  }
  hub.socket = socket;
  socket.onopen = () => {
    socket.send(
      JSON.stringify({
        op: "subscribe",
        symbol: hub.symbol,
        interval: hub.interval,
        exchange: hub.exchange,
        ...(hub.session != null ? { session: hub.session } : {}),
      }),
    );
  };
  socket.onmessage = (event) => {
    try {
      const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      const src = (msg.bar && typeof msg.bar === "object" ? msg.bar : msg) as Record<string, unknown>;
      if (String(msg.type ?? src.type ?? "") !== "bar" && src.t == null && src.c == null) return;
      const bar = parseBar({
        time: src.t ?? src.time,
        open: src.o ?? src.open,
        high: src.h ?? src.high,
        low: src.l ?? src.low,
        close: src.c ?? src.close,
        volume: src.v ?? src.volume,
      });
      if (!bar) return;
      for (const fn of hub.listeners) fn(bar);
    } catch {
      /* ignore */
    }
  };
  socket.onclose = () => {
    if (hub.socket === socket) hub.socket = null;
    if (!cpHubs.has(key) || hub.listeners.size === 0 || hub.retry) return;
    hub.retry = setTimeout(() => {
      hub.retry = null;
      connectCpHub(key, hub);
    }, 1_200);
  };
}

function openCpFetcherSocket(
  apiSymbol: string,
  interval: Interval,
  onBar: CpBarFn,
  sessionOpen: number | null = null,
  exchange = "",
): Unsubscribe {
  const key = `${apiSymbol}|${interval}|${sessionOpen ?? ""}|${exchange}`;
  let hub = cpHubs.get(key);
  if (!hub) {
    hub = {
      socket: null,
      listeners: new Set(),
      retry: null,
      symbol: apiSymbol,
      interval: String(interval),
      session: sessionOpen,
      exchange,
    };
    cpHubs.set(key, hub);
    connectCpHub(key, hub);
  }
  hub.listeners.add(onBar);
  return () => {
    const current = cpHubs.get(key);
    if (!current) return;
    current.listeners.delete(onBar);
    if (current.listeners.size > 0) return;
    if (current.retry) clearTimeout(current.retry);
    try {
      current.socket?.close();
    } catch {
      /* ignore */
    }
    cpHubs.delete(key);
  };
}


function transientFeedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /fetch|network|502|504|reset|offline|abort|timeout|timed out|failed|germany-market/i.test(message);
}

async function fetchOhlcOnce(
  apiSymbol: string,
  exchange: string,
  interval: string,
  limit: number,
  timeoutMs: number,
  endSec?: number,
  maxLimit = MAX_BARS,
): Promise<Bar[]> {
  const json = await fetchJson<OhlcResponse>(
    buildUrl(`${BASE}/ohlc/`, {
      symbol: apiSymbol,
      interval,
      limit: Math.min(maxLimit, Math.max(1, limit)),
      compat: "forge",
      exchange,
      ...(endSec && endSec > 0 ? { end: endSec } : {}),
    }),
    { timeoutMs },
  );
  if (json.source === "offline" || json.detail) {
    throw new Error(json.detail || `germany-market offline for ${apiSymbol}`);
  }
  return (json.bars ?? [])
    .map(parseBar)
    .filter((b): b is Bar => b !== null)
    .sort((a, b) => a.time - b.time);
}

/** One dropped connection must not become the chart's symbol error. */
async function fetchOhlc(
  apiSymbol: string,
  exchange: string,
  interval: string,
  limit: number,
  timeoutMs = REQUEST_TIMEOUT_MS,
  endSec?: number,
  maxLimit = MAX_BARS,
  retries = 1,
): Promise<Bar[]> {
  try {
    return await fetchOhlcOnce(apiSymbol, exchange, interval, limit, timeoutMs, endSec, maxLimit);
  } catch (error) {
    if (retries <= 0 || !transientFeedError(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 400));
    return fetchOhlcOnce(apiSymbol, exchange, interval, limit, timeoutMs, endSec, maxLimit);
  }
}

/**
 * The broker's own TradingView book. Gold stays on the Germany path first;
 * this is only used when that path came back empty, so a blip does not
 * leave the chart on "Symbol error".
 */
async function fetchBrokerBook(
  symbol: string,
  resolution: string,
  count: number,
  endSec?: number,
): Promise<Bar[]> {
  const url = buildUrl("/tv-history", {
    symbol,
    resolution,
    count: Math.min(2_000, Math.max(1, count)),
    ...(endSec && endSec > 0 ? { before: endSec } : {}),
  });
  const once = async (): Promise<Bar[] | null> => {
    try {
      const json = await fetchJson<{ bars?: unknown[]; detail?: string }>(url, {
        timeoutMs: endSec ? 4_000 : 8_000,
      });
      if (json.detail && !(json.bars && json.bars.length)) return [];
      return (json.bars ?? [])
        .map(parseBar)
        .filter((b): b is Bar => b !== null)
        .sort((a, b) => a.time - b.time);
    } catch {
      return null;
    }
  };
  const first = await once();
  if (first && first.length) return first;
  if (first) return [];
  await new Promise((resolve) => setTimeout(resolve, 400));
  return (await once()) ?? [];
}

export class GermanyMarketProvider implements MarketDataProvider {
  readonly id = "germany-market";
  readonly isSynthetic = false;

  private health: { ok: boolean; checkedAt: number } | null = null;
  /** Share the Germany forex 1 req/s budget across quotes + bar fallback. */
  private forexCache: { at: number; data: ForexXau } | null = null;
  private forexInflight: Promise<ForexXau> | null = null;

  /**
   * Every pane polls this. Each one fetching on its own was several hundred
   * requests a minute, the API answered 429, and history pages failed with it.
   */
  private async fetchForexXau(force = false): Promise<ForexXau> {
    const now = Date.now();
    const fresh = force ? FOREX_SHARED_MS : FOREX_POLL_MS;
    if (this.forexCache && now - this.forexCache.at < fresh) return this.forexCache.data;
    if (this.forexInflight) return this.forexInflight;
    const run = (async () => {
      try {
        const fx = await fetchJson<ForexXau>(`${BASE}/forex/xauusd/`, { timeoutMs: 1_500 });
        this.forexCache = { at: Date.now(), data: fx };
        return fx;
      } catch (error) {
        // Keep serving last good FOREXCOM tick through Germany 429 windows.
        if (this.forexCache && now - this.forexCache.at < 15_000) return this.forexCache.data;
        throw error;
      }
    })();
    this.forexInflight = run;
    try {
      return await run;
    } finally {
      this.forexInflight = null;
    }
  }

  supports(symbol: SymbolInfo, interval: Interval): boolean {
    if (routeFor(symbol) === null) return false;
    const { unit, count } = parseInterval(interval);
    if (unit === "seconds") return count >= 1 && count <= 45;
    if (unit === "minutes") return count >= 1 && count <= 720;
    if (unit === "days" || unit === "weeks" || unit === "months") return count >= 1;
    return false;
  }

  nativeIntervals(_symbol?: SymbolInfo): readonly Interval[] {
    return GERMANY_NATIVE_INTERVALS;
  }

  async fetchBars(symbol: SymbolInfo, interval: Interval, range: BarRange): Promise<Bar[]> {
    const route = routeFor(symbol);
    if (!route) throw new Error(`germany-market: unsupported ${symbol.ticker}`);
    const { unit, count } = parseInterval(interval);
    const step = intervalSeconds(interval);
    if (unit === "months") {
      return this.fetchMonthHistory(route, count, range);
    }
    let bars: Bar[] = [];
    const nowSec = Math.floor(Date.now() / 1000);
    const end = range.to > 0 && range.to < nowSec - 30 ? Math.floor(range.to) : undefined;
    // A short page whose newest print is still after `end` makes the relay
    // stop, and the chart then draws an older week with a hole before tonight.
    const olderMinute = end != null && unit === "minutes";
    const germanyLimit = Math.min(MAX_BARS, Math.max(olderMinute ? 1_000 : 50, range.countBack + 20));
    // The first paint already waited on history. A dead price API must not add
    // another long blank stretch on a VPN.
    const historyWait = isLiveHistoryPage(range) ? 8_000 : 12_000;
    if (unit === "seconds") {
      bars = await this.fetchSecondBars(route, step, germanyLimit, range);
    } else {
      // Mongo only on the paint path (~0.5s). Waiting on `/ohlc/` (1–3s, often 499)
      // made every TF switch slower than before. In-session holes are filled
      // locally in presentCandleSeries.
      // Gold history on Mongo still has the afternoon hole. That hole was drawn
      // as a flat line. The price API fills it from the minute series.
      // 2H–12H must use this broker's NY session, not a UTC midnight roll.
      // Metals skip Mongo on 1H (that series had copied closes) but the same
      // 1H parents are the source TradingView rolls into 4H.
      const sessionOpen = intradaySessionOpenHour(symbol.exchange, symbol.ticker, interval);
      const dailyOpen =
        unit === "days" && count === 1 && (route.kind === "forex" || route.kind === "metal")
          ? brokerIntradayOpenHour(symbol.exchange, symbol.ticker) ?? 17
          : null;
      if (mongoHistoryPlan(interval) && (route.kind !== "metal" || sessionOpen != null)) {
        try {
          bars = await fetchCpChartHistory(route.apiSymbol, interval, range, {
            exchange: route.exchange,
            fxSession: route.kind === "forex" || route.kind === "metal",
            sessionOpen: sessionOpen ?? undefined,
            dailyOpenHour: dailyOpen ?? undefined,
            // That history host is slow over a VPN, and often down. The price
            // API still has candles, so the first paint must not sit on the miss.
            timeoutMs: isLiveHistoryPage(range) ? (route.kind === "metal" ? 2_500 : 4_000) : undefined,
          });
        } catch {
          bars = [];
        }
      }
      if ((route.kind === "metal" || route.kind === "forex") && barsAreStale(bars, symbol, step)) {
        bars = [];
      }
      // Mongo on the product host is often down. Every book, including FX,
      // then reads /ohlc/ so a timeframe switch still has candles.
      const trustedSession = sessionOpen != null && bars.length > 0 && !seriesIsFlat(bars);
      const needsRepair =
        (route.kind === "metal" || route.kind === "forex") &&
        unit === "minutes" &&
        !trustedSession &&
        (bars.length === 0 || hasMidSessionHoles(bars, step) || seriesIsFlat(bars));
      if (!trustedSession && sessionOpen != null && (bars.length === 0 || seriesIsFlat(bars))) {
        const parents = await fetchOhlc(
          route.apiSymbol,
          route.exchange,
          "60",
          Math.min(MAX_BARS, 1_000),
          historyWait,
          end,
        ).catch(() => [] as Bar[]);
        const rolled = aggregateSessionBars(parents, step, sessionOpen);
        if (rolled.length) bars = rolled;
      } else if (needsRepair) {
        // Mongo keeps a full page of copied closes. The chart draws that as a
        // dashed line. The price API has the real candles, so use that page.
        const fill = await this.fetchOhlcBars(route, interval, germanyLimit, historyWait, end).catch(() => [] as Bar[]);
        // A stale stand-in (the Iran store stuck on an older week) must not
        // become the 15m series. The broker book below still has the spike.
        if (
          fill.length &&
          !barsAreStale(fill, symbol, step) &&
          historyPageReaches(fill[fill.length - 1]!.time, end ?? fill[fill.length - 1]!.time)
        ) {
          bars = fill;
        }
      } else if (!bars.length) {
        bars = await this.fetchOhlcBars(route, interval, germanyLimit, historyWait, end).catch(() => [] as Bar[]);
      }
    }

    if (unit === "months" && count > 1 && bars.length) {
      bars = aggregateMonthBars(bars, count);
    }

    if (!bars.length && unit !== "seconds" && (route.kind === "metal" || route.kind === "forex")) {
      const book = `${route.exchange}:${route.kind === "metal" ? "XAUUSD" : route.apiSymbol}`;
      const plan = ohlcPlan(interval);
      const session = unit === "minutes" ? intradaySessionOpenHour(symbol.exchange, symbol.ticker, interval) : null;
      const rescued = await fetchBrokerBook(
        book,
        session != null ? "60" : plan.request,
        session != null ? Math.min(MAX_BARS, 1_000) : germanyLimit,
        end,
      );
      if (rescued.length && session != null) bars = aggregateSessionBars(rescued, step, session);
      else if (rescued.length && unit === "weeks" && count > 1) bars = aggregateWeekBars(rescued, count);
      else if (rescued.length && plan.aggregateStep > 0) bars = aggregateBars(rescued, plan.aggregateStep);
      else if (rescued.length) bars = rescued;
      if (end && unit === "minutes" && bars.length && !historyPageReaches(bars[bars.length - 1]!.time, end)) {
        bars = [];
      }
    }

    if (!bars.length) {
      // An empty page is "no more history", not a symbol error. Throwing here
      // put "germany-market" on the chart whenever this feed blinked.
      return [];
    }

    // Exclusive `to`: bars at/after `to` belong to already-loaded pages.
    // Return [] (noData) — do NOT throw, or synthetic would invent fake history
    // and TradingView would keep paging forever.
    // `to <= 0` means “latest window” (TV first request sometimes sends 0).
    const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
    let filtered = bars.filter((b) => b.time < before).sort((a, b) => a.time - b.time);
    // Germany `/ohlc/` 1D is midnight UTC. Gold stays on 18:00 New York;
    // FX majors stay on 17:00. A 17:00 gold stamp sits in the daily break.
    if (unit === "days" && count === 1 && (route.kind === "forex" || route.kind === "metal")) {
      const hour = brokerIntradayOpenHour(symbol.exchange, symbol.ticker) ?? 17;
      filtered = alignFxDailyBars(filtered, hour).filter((b) => b.time < before);
    }
    // One candle per trading week, stamped on Monday so the live quote updates
    // that same bar. Sunday 17:00/18:00 New York belongs to the new week.
    if (unit === "weeks") {
      filtered = aggregateWeekBars(filtered, count).filter((b) => b.time < before);
    }
    if (!filtered.length) return [];
    if (
      end &&
      unit === "minutes" &&
      !historyPageReaches(filtered[filtered.length - 1]!.time, end)
    ) {
      return [];
    }
    return filtered.slice(-Math.max(range.countBack, 1));
  }

  subscribeBars(symbol: SymbolInfo, interval: Interval, onBar: (bar: Bar) => void): Unsubscribe {
    const route = routeFor(symbol);
    if (!route) return () => {};
    const step = intervalSeconds(interval);
    const { unit, count } = parseInterval(interval);
    // History already snaps 1D onto 22:00 UTC; live ticks must use the same grid
    // or `alignTime(..., 86400)` opens a midnight candle that looks "new" on Daily.
    // Seconds history is the 1m candle drawn as a clean path. Raw ticks, and the
    // 1m bar the socket sends for a "30S" subscribe, were painted onto the
    // forming slot — a wick from the whole minute on a 30s body. Refresh
    // replaced that with the path. Live updates use the same path.
    if (unit === "seconds") {
      return this.subscribeSecondBars(symbol, route, step, onBar);
    }
    const fxDaily =
      unit === "days" && count === 1 && (route.kind === "forex" || route.kind === "metal");
    const dailyOpenHour = fxDaily ? brokerIntradayOpenHour(symbol.exchange, symbol.ticker) ?? 17 : 17;
    const sessionOpen = intradaySessionOpenHour(symbol.exchange, symbol.ticker, interval);
    const weekOpen = (tsSec: number) => chartPeriodOpen(tsSec, 604_800);
    const alignOpen = (tsSec: number): number =>
      unit === "weeks"
        ? weekOpen(tsSec)
        : unit === "months"
          ? alignToInterval(tsSec, interval)
          : fxDaily
            ? alignFxSessionDailyTime(tsSec, dailyOpenHour)
            : sessionOpen != null
              ? alignSessionBarTime(tsSec, step, sessionOpen)
              : alignTime(tsSec, step);
    const disposers: Unsubscribe[] = [];
    let current: Bar | null = null;
    let lastEmittedClose = Number.NaN;
    let lastEmittedHigh = Number.NaN;
    let lastEmittedLow = Number.NaN;
    let lastEmittedOpen = Number.NaN;
    let lastEmittedTime = -1;
    let lastTickMs = 0;
    let lastSocketMs = 0;
    let lastPrice = Number.NaN;
    const shadow = emptyShadowGuard();
    // TV quote volume is the session total. Keep only the increment so a busy
    // 5m print is not copied, at the same size, onto the 4h candle.
    const quoteVolume: VolumeCursor = { last: null };
    const wallBucketAt = (tsSec: number) => alignOpen(tsSec);

    const emit = (bar: Bar) => {
      const wall = wallBucketAt(brokerNowSec());
      const next = bar.time > wall ? { ...bar, time: wall } : bar;
      // A correction for a candle that already closed must reach the chart,
      // but it must not rewind the candle that is forming.
      if (!current || next.time >= current.time) current = next;
      // A wick can change while the close prints the same price again. Dropping
      // that update left the spike on screen until a refresh.
      if (
        next.time === lastEmittedTime &&
        next.open === lastEmittedOpen &&
        next.high === lastEmittedHigh &&
        next.low === lastEmittedLow &&
        next.close === lastEmittedClose
      ) {
        return;
      }
      lastEmittedTime = next.time;
      lastEmittedOpen = next.open;
      lastEmittedHigh = next.high;
      lastEmittedLow = next.low;
      lastEmittedClose = next.close;
      onBar(next);
    };

    const onTick = (price: number, tsSec: number, volumeDelta = 0) => {
      // Market closed → no new forming candles (TradingView freezes the series).
      if (!isMarketSessionOpen(symbol)) return;
      const anchor = Number.isFinite(current?.close) ? current!.close : lastPrice;
      if (!priceMatchesBook(price, anchor)) return;
      const nowSec = Math.floor(Date.now() / 1000);
      let ts = tsSec;
      if (!Number.isFinite(ts) || ts <= 0 || ts > nowSec + 2) ts = nowSec;
      // Late quotes still move the forming close; only drop a dead feed.
      if (nowSec - ts > 180) ts = nowSec;
      const basis = current ?? {
        time: 0,
        open: anchor,
        high: anchor,
        low: anchor,
        close: anchor,
        volume: 0,
      };
      if (!allowPrint(shadow, basis, price, ts)) return;
      lastTickMs = Date.now();
      lastPrice = price;
      // Paint the live price immediately. Waiting for the history seed left the
      // 1m candle sitting on its low while 15s and 30s already showed the quote.
      emit(
        applyTick(
          current,
          price,
          ts,
          step,
          volumeDelta,
          fxDaily,
          sessionOpen,
          dailyOpenHour,
          unit === "weeks" ? weekOpen : undefined,
        ),
      );
    };

    // Seed forming bar from real OHLC before applying live ticks (avoids flat O=H=L=C).
    void (async () => {
      try {
        const seed = await this.fetchBars(symbol, interval, {
          from: Math.floor(Date.now() / 1000) - step * 5,
          to: Math.floor(Date.now() / 1000) + 1,
          countBack: 3,
        });
        const last = seed[seed.length - 1];
        if (!last) return;
        const wallBucket = alignOpen(brokerNowSec());
        const t = Math.min(alignOpen(last.time), wallBucket);
        // Read through a call so a tick that landed during fetchBars is visible.
        const quoteArrived = () => lastTickMs > 0;
        const brokerBar = { ...last, time: t };
        if (!quoteArrived()) {
          emit(brokerBar);
          return;
        }
        const forming = current as Bar | null;
        if (!forming) {
          emit(brokerBar);
          return;
        }
        // A tick that landed during the fetch must not leave a one-price
        // candle in place of the broker bar. Same bucket, or one bucket
        // ahead: the broker range is the candle.
        if (forming.time === t || (forming.time > t && forming.time - t < step * 2)) {
          emit(adoptBrokerCandle({ ...forming, time: t, close: forming.close }, { ...brokerBar, close: forming.close }));
        }
      } catch {
        /* ticks will create */
      }
    })();

    // Binance tick stream (crypto books only).
    if (route.tickSymbol) {
      disposers.push(
        openBinanceTickSocket(route.tickSymbol, (price, qty, ts) => {
          lastSocketMs = Date.now();
          onTick(price, ts, qty);
        }),
      );
    }

    // VPS market-ticks (TradingView quote feed primary; Germany/Mongo fallback).
    const channel =
      route.kind === "metal"
        ? `forex:xauusd:${route.exchange}`
        : route.kind === "forex"
          ? `forex:${route.apiSymbol.toLowerCase()}:${route.exchange}`
          : `crypto:${route.apiSymbol.toLowerCase()}`;
    disposers.push(
      openMarketTicksSocket(channel, (price, ts, vol) => {
        // Binance trade qty already carries real size for crypto. TV's field is
        // the day total — adding it again doubles crypto and matches 5m to 4h.
        lastSocketMs = Date.now();
        const delta = route.tickSymbol ? 0 : volumeDelta(quoteVolume, vol ?? 0);
        onTick(price, ts, delta);
      }),
    );

    // The big left chart was staying on the last history close while the
    // seconds panes kept the quote. Re-paint that same quote onto this candle.
    if (typeof window !== "undefined") {
      const paintShared = () => {
        const latest = marketTickLatest.get(channel);
        if (!latest || Date.now() - latest.at > 3_000) return;
        if (latest.price === lastPrice && Date.now() - lastTickMs < 200) return;
        onTick(latest.price, latest.ts, 0);
      };
      const sharedClock = window.setInterval(paintShared, 200);
      disposers.push(() => clearInterval(sharedClock));
    }

    // cp_fetcher chart_ws — emits the subscribed TF already aggregated from base
    // 1m/1h/1d candles (server sets `t` = period OPEN). Ticks still own liveness.
    disposers.push(
      openCpFetcherSocket(
        route.apiSymbol,
        interval,
        (bar) => {
        if (!isMarketSessionOpen(symbol)) return;
        // Server sends period open in `t` for native + derived TFs.
        // Daily FX must use the New York 17:00 open. 4H must use the broker
        // session. Midnight-flooring either one drew a second candle.
        const bucketOf = (ts: number) => alignOpen(ts);
        const wallBucket = bucketOf(brokerNowSec());
        let openTime = bucketOf(bar.time);
        // Refuse future buckets — only the current wall-clock candle may form.
        if (openTime > wallBucket) openTime = wallBucket;
        const aligned = { ...bar, time: openTime };
        const quietMs = Math.min(8_000, Math.max(5_000, step * 1_000));
        const quiet = lastTickMs === 0 || Date.now() - lastTickMs > quietMs;

        const mergeSame = (base: Bar, next: Bar, closeFrom: "tick" | "mongo"): Bar => {
          const close = closeFrom === "tick" ? base.close : next.close;
          // Server OHLC volume is per candle. A 0 from FX keeps the summed
          // quote deltas already accumulated on `base`.
          const merged = { ...next, close };
          // Live prints own a wick the broker does not have. The broker candle
          // keeps the wick it traded, so the minute stays joined to the last one.
          if (closeFrom === "tick") return clipFreshBrokerWick({ ...base, close }, merged);
          return adoptBrokerCandle({ ...base, close }, merged);
        };

        // Live ticks own the forming close and a wick they actually traded.
        // The broker bar still supplies the open. Rewriting that open to the
        // previous close made a candle the source does not have.
        // A just-closed bar still has to be delivered. Dropping it left the
        // tick-built candle on screen until a refresh.
        if (aligned.time < wallBucket) {
          if (wallBucket - aligned.time <= step && aligned.high > aligned.low) emit(markBrokerClose(aligned));
          return;
        }
        const sharedTick = marketTickLatest.get(channel);
        const sharedFresh = sharedTick != null && Date.now() - sharedTick.at < 15_000;
        const ticksFresh =
          sharedFresh || (lastTickMs > 0 && Date.now() - lastTickMs < Math.max(8_000, quietMs));
        if (ticksFresh) {
          if (aligned.time === wallBucket && (!current || current.time < wallBucket)) {
            emit(aligned);
            return;
          }
          if (current && aligned.time === current.time) {
            emit(mergeSame(current, aligned, "tick"));
          }
          return;
        }

        // Feed quiet: never invent *future* periods. Always keep/update the current
        // wall-clock forming bar so TradingView countdown keeps running.
        if (quiet) {
          if (aligned.time === wallBucket) {
            if (!current || current.time < wallBucket) {
              emit(aligned);
            } else if (current.time === wallBucket) {
              emit(mergeSame(current, aligned, "mongo"));
            }
          } else if (current && aligned.time === current.time) {
            emit(mergeSame(current, aligned, "mongo"));
          }
          return;
        }

        if (aligned.time > wallBucket) return;
        if (!current || aligned.time > current.time) {
          emit(aligned);
          return;
        }
        if (aligned.time === current.time) {
          emit(mergeSame(current, aligned, ticksFresh ? "tick" : "mongo"));
        }
      },
        sessionOpen,
        route.exchange,
      ),
    );

    // HTTP poll fallback — only when WS paths have been quiet.
    if (route.kind === "crypto") {
      disposers.push(
        startPolling(async () => {
          if (!isMarketSessionOpen(symbol)) return;
          if (Date.now() - lastTickMs < 450) return;
          const latest = await fetchJson<CryptoLatest>(
            buildUrl(`${BASE}/crypto/prices/${encodeURIComponent(route.apiSymbol.toLowerCase())}/`, {
              timeframe: "1s",
            }),
            { timeoutMs: 1_200 },
          );
          const price = +latest.price;
          if (!Number.isFinite(price)) return;
          const ts = parseUpdatedAt(latest.updated_at);
          // Ignore stale API snapshots (weekend / halted feed).
          if (Math.abs(Date.now() / 1000 - ts) > Math.max(30, step * 2)) return;
          onTick(price, ts, 0);
        }, TICK_POLL_MS),
      );
    } else {
      disposers.push(
        startPolling(async () => {
          if (!isMarketSessionOpen(symbol)) return;
          // /market-ticks is the TradingView quote. The HTTP snapshot lags that
          // feed by many seconds and was pulling every candle behind TV.
          if (Date.now() - lastSocketMs < 1_500) return;
          const fx = await this.fetchForexXau(true);
          const price = +fx.price;
          if (!Number.isFinite(price)) return;
          const anchor = current?.close ?? lastPrice;
          if (!priceMatchesBook(price, anchor)) return;
          const age = Math.abs(Date.now() / 1000 - parseUpdatedAt(fx.updated_at));
          // The socket is the Iran host. While it is quiet, keep the forming
          // candle on the HTTP quote instead of freezing after two seconds.
          if (age > (Date.now() - lastSocketMs > 3_000 ? 20 : 2)) return;
          onTick(price, Math.floor(Date.now() / 1000), 0);
        }, FOREX_POLL_MS),
      );
    }

    disposers.push(
      startPolling(async () => {
        try {
          if (!isMarketSessionOpen(symbol)) return;
          const seed = await this.fetchBars(symbol, interval, {
            from: Math.floor(Date.now() / 1000) - step * 3,
            to: Math.floor(Date.now() / 1000) + 1,
            countBack: 3,
          });
          const ordered = [...seed].sort((a, b) => a.time - b.time);
          const last = ordered[ordered.length - 1];
          if (!last) return;
          const aligned = { ...last, time: alignOpen(last.time) };
          const prev = ordered.length >= 2 ? ordered[ordered.length - 2] : null;
          // Without live ticks, never roll into a new candle from history reconcile.
          const quietMs = Math.min(8_000, Math.max(5_000, step * 1_000));
          const quiet = lastTickMs === 0 || Date.now() - lastTickMs > quietMs;
          if (quiet) return;
          // The candle that just closed. A tick held back on the 5m chart
          // must not leave its shadow only on the 1h candle. Paint that
          // broker wick while the candle is still the last bar, then open
          // the next one.
          const closedBroker = (includeCurrent: boolean) => {
            if (!current || !prev) return;
            const alignedPrev = { ...prev, time: alignOpen(prev.time) };
            if (includeCurrent && alignedPrev.time === current.time) {
              emit(alignedPrev);
              return;
            }
            const age = current.time - alignedPrev.time;
            if (age > 0 && age <= step) emit(alignedPrev);
          };
          if (!current || aligned.time > current.time) {
            closedBroker(true);
            if (!current || aligned.time - current.time <= step) emit(aligned);
            return;
          }
          if (aligned.time < current.time && current.time - aligned.time <= step) {
            emit(aligned);
            return;
          }
          if (aligned.time === current.time) {
            closedBroker(false);
            emit(clipFreshBrokerWick(current, { ...aligned, close: current.close }));
          }
        } catch {
          /* ignore */
        }
      }, BAR_RECONCILE_MS),
    );

    return () => {
      for (const stop of disposers) stop();
    };
  }

  /**
   * Seconds charts follow the same 1m path as history. Ticks and the 1m socket
   * update that parent; the chart only receives the current seconds slice.
   */
  private subscribeSecondBars(
    symbol: SymbolInfo,
    route: Route,
    step: number,
    onBar: (bar: Bar) => void,
  ): Unsubscribe {
    const disposers: Unsubscribe[] = [];
    let minute: Bar | null = null;
    let tickClose = false;
    let lastTickMs = 0;
    let lastSocketMs = 0;
    let lastEmittedKey = "";
    let liveBar: Bar | null = null;
    const quoteVolume: VolumeCursor = { last: null };

    let lastPrice = Number.NaN;
    const shadow = emptyShadowGuard();
    const paintLive = (price: number) => {
      if (!Number.isFinite(price) || !isMarketSessionOpen(symbol)) return;
      const nowSec = brokerClockReady() ? brokerNowSec() : Math.floor(Date.now() / 1000);
      const bucket = nowSec - (nowSec % Math.max(1, step));
      if (!brokerClockReady() && liveBar && liveBar.time >= bucket) {
        liveBar = {
          time: liveBar.time,
          open: liveBar.open,
          high: Math.max(liveBar.high, price),
          low: Math.min(liveBar.low, price),
          close: price,
          volume: liveBar.volume,
        };
      } else if (!liveBar || liveBar.time !== bucket) {
        const open = liveBar && liveBar.time < bucket ? liveBar.close : price;
        liveBar = {
          time: bucket,
          open,
          high: Math.max(open, price),
          low: Math.min(open, price),
          close: price,
          volume: 1,
        };
      } else {
        liveBar = {
          time: bucket,
          open: liveBar.open,
          high: Math.max(liveBar.high, price),
          low: Math.min(liveBar.low, price),
          close: price,
          volume: liveBar.volume,
        };
      }
      const key = `${liveBar.time}:${liveBar.open}:${liveBar.high}:${liveBar.low}:${liveBar.close}`;
      if (key === lastEmittedKey) return;
      lastEmittedKey = key;
      onBar(liveBar);
    };

    const onTick = (price: number, tsSec: number, volumeDelta = 0) => {
      if (!isMarketSessionOpen(symbol)) return;
      const anchor = Number.isFinite(minute?.close) ? minute!.close : lastPrice;
      if (!priceMatchesBook(price, anchor)) return;
      const nowSec = Math.floor(Date.now() / 1000);
      let ts = tsSec;
      if (!Number.isFinite(ts) || ts <= 0 || ts > nowSec + 2 || nowSec - ts > 180) ts = nowSec;
      const basis = minute ?? {
        time: 0,
        open: anchor,
        high: anchor,
        low: anchor,
        close: anchor,
        volume: 0,
      };
      if (!allowPrint(shadow, basis, price, ts)) return;
      lastTickMs = Date.now();
      lastPrice = price;
      minute = applyTick(minute, price, ts, 60, volumeDelta, false);
      tickClose = true;
      paintLive(price);
    };

    const adoptMinute = (bar: Bar) => {
      if (!isMarketSessionOpen(symbol)) return;
      const t = alignTime(bar.time, 60);
      const wall = alignTime(brokerNowSec(), 60);
      if (t > wall || t < wall - 60) return;
      if (!minute || t > minute.time) {
        minute = { ...bar, time: t };
        tickClose = false;
      } else if (t === minute.time) {
        const close = tickClose ? minute.close : bar.close;
        const broker = { ...bar, time: t, close };
        minute = tickClose
          ? clipFreshBrokerWick({ ...minute, close }, broker)
          : adoptBrokerCandle({ ...minute, close }, broker);
      } else {
        return;
      }
      // The seconds slice was built from the spike. Rebuild it from the broker
      // minute so the wick matches the candle a refresh would draw.
      if (tickClose && liveBar && minute) {
        const slices = liveSecondUpdate(minute, step, brokerNowSec(), liveBar.time);
        const next = slices[slices.length - 1];
        if (next && next.time === liveBar.time) {
          const close = Number.isFinite(lastPrice) ? lastPrice : next.close;
          liveBar = {
            ...next,
            close,
            high: Math.max(next.high, close),
            low: Math.min(next.low, close),
          };
          const key = `${liveBar.time}:${liveBar.open}:${liveBar.high}:${liveBar.low}:${liveBar.close}`;
          if (key !== lastEmittedKey) {
            lastEmittedKey = key;
            onBar(liveBar);
          }
        }
      }
      if (!tickClose && Number.isFinite(minute.close)) paintLive(minute.close);
    };

    void (async () => {
      try {
        const seed = await this.fetchBars(symbol, "1", {
          from: Math.floor(Date.now() / 1000) - 180,
          to: Math.floor(Date.now() / 1000) + 1,
          countBack: 2,
        });
        const last = seed[seed.length - 1];
        if (last) adoptMinute(last);
      } catch {
        /* ticks will open the minute */
      }
    })();

    if (typeof window !== "undefined") {
      const clock = window.setInterval(() => {
        if (Number.isFinite(lastPrice)) paintLive(lastPrice);
      }, 250);
      disposers.push(() => clearInterval(clock));
    }

    if (route.tickSymbol) {
      disposers.push(
        openBinanceTickSocket(route.tickSymbol, (price, qty, ts) => {
          lastSocketMs = Date.now();
          onTick(price, ts, qty);
        }),
      );
    }

    const channel =
      route.kind === "metal"
        ? `forex:xauusd:${route.exchange}`
        : route.kind === "forex"
          ? `forex:${route.apiSymbol.toLowerCase()}:${route.exchange}`
          : `crypto:${route.apiSymbol.toLowerCase()}`;
    disposers.push(
      openMarketTicksSocket(channel, (price, ts, vol) => {
        lastSocketMs = Date.now();
        const delta = route.tickSymbol ? 0 : volumeDelta(quoteVolume, vol ?? 0);
        onTick(price, ts, delta);
      }),
    );

    // The socket has no seconds stream. "30S" used to resolve to the 1m bar
    // and that whole candle was merged into one 30s slot.
    disposers.push(
      openCpFetcherSocket(
        route.apiSymbol,
        "1",
        (bar) => {
          adoptMinute(bar);
        },
        null,
        route.exchange,
      ),
    );

    if (route.kind === "crypto") {
      disposers.push(
        startPolling(async () => {
          if (!isMarketSessionOpen(symbol)) return;
          if (Date.now() - lastTickMs < 450) return;
          const latest = await fetchJson<CryptoLatest>(
            buildUrl(`${BASE}/crypto/prices/${encodeURIComponent(route.apiSymbol.toLowerCase())}/`, {
              timeframe: "1s",
            }),
            { timeoutMs: 1_200 },
          );
          const price = +latest.price;
          if (!Number.isFinite(price)) return;
          const ts = parseUpdatedAt(latest.updated_at);
          if (Math.abs(Date.now() / 1000 - ts) > 120) return;
          onTick(price, ts, 0);
        }, TICK_POLL_MS),
      );
    } else {
      disposers.push(
        startPolling(async () => {
          if (!isMarketSessionOpen(symbol)) return;
          // /market-ticks is the TradingView quote. The HTTP snapshot lags that
          // feed by many seconds and was pulling every candle behind TV.
          if (Date.now() - lastSocketMs < 1_500) return;
          const fx = await this.fetchForexXau(true);
          const price = +fx.price;
          if (!Number.isFinite(price)) return;
          const anchor = minute?.close ?? lastPrice;
          if (!priceMatchesBook(price, anchor)) return;
          const age = Math.abs(Date.now() / 1000 - parseUpdatedAt(fx.updated_at));
          if (age > (Date.now() - lastSocketMs > 3_000 ? 20 : 2)) return;
          onTick(price, Math.floor(Date.now() / 1000), 0);
        }, FOREX_POLL_MS),
      );
    }

    return () => {
      for (const stop of disposers) stop();
    };
  }

  async fetchQuotes(symbols: readonly SymbolInfo[]): Promise<Quote[]> {
    if (!(await this.isHealthy())) return [];
    const now = Math.floor(Date.now() / 1000);
    const out: Quote[] = [];
    const cryptoWanted = new Map<string, string>();
    const xauTickers: string[] = [];

    for (const s of symbols) {
      const route = routeFor(s);
      if (!route) continue;
      if (route.kind === "metal") xauTickers.push(s.ticker);
      else if (route.kind === "crypto") cryptoWanted.set(route.apiSymbol.toLowerCase(), s.ticker);
      // forex quotes: leave to tv_broker / Yahoo — Germany `/crypto/prices` is Binance-only.
    }

    if (cryptoWanted.size) {
      if (cryptoWanted.size > 4) {
        try {
          const json = await fetchJson<{ results?: CryptoLatest[] }>(
            buildUrl(`${BASE}/crypto/prices/`, { timeframe: "1s", exchange: "binance", page_size: 100 }),
            { timeoutMs: 2_000 },
          );
          for (const row of json.results ?? []) {
            const ticker = cryptoWanted.get(String(row.symbol ?? "").toLowerCase());
            if (!ticker) continue;
            out.push({
              ticker,
              price: +row.price,
              changePercent: +(row.price_change ?? 0),
              updatedAt: now,
              synthetic: false,
            });
          }
        } catch {
          /* fall through */
        }
      }
      if (out.length === 0) {
        const settled = await Promise.allSettled(
          [...cryptoWanted.entries()].map(async ([apiSym, ticker]) => {
            const latest = await fetchJson<CryptoLatest>(
              buildUrl(`${BASE}/crypto/prices/${encodeURIComponent(apiSym)}/`, { timeframe: "1s" }),
              { timeoutMs: 1_500 },
            );
            return {
              ticker,
              price: +latest.price,
              changePercent: +(latest.price_change ?? 0),
              updatedAt: now,
              synthetic: false,
            } satisfies Quote;
          }),
        );
        for (const result of settled) {
          if (result.status === "fulfilled" && Number.isFinite(result.value.price)) out.push(result.value);
        }
      }
    }

    if (xauTickers.length) {
      try {
        const fx = await this.fetchForexXau();
        if (Number.isFinite(+fx.price)) {
          for (const ticker of xauTickers) {
            out.push({
              ticker,
              price: +fx.price,
              changePercent: +(fx.change_pct ?? 0),
              updatedAt: now,
              synthetic: false,
            });
          }
        }
      } catch {
        /* ignore */
      }
    }

    return out;
  }

  /**
   * The broker's own monthly candles, then 3M / 6M / 12M rolled from them.
   * A page of daily bars only reaches about 2024.
   */
  private async fetchMonthHistory(route: Route, count: number, range: BarRange): Promise<Bar[]> {
    // One short read. The broker's monthly book is a few hundred bars, and a
    // second 20s try was what left the chart spinning past a minute.
    let parents = await fetchOhlc(
      route.apiSymbol,
      route.exchange,
      "1M",
      MONTH_SERIES_BARS,
      8_000,
      undefined,
      MONTH_SERIES_BARS,
      0,
    ).catch(() => [] as Bar[]);
    if (!parents.length) {
      const book = `${route.exchange}:${route.kind === "metal" ? "XAUUSD" : route.apiSymbol}`;
      parents = await fetchBrokerBook(book, "1M", MONTH_SERIES_BARS);
    }
    const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
    const rolled = count > 1 ? aggregateMonthBars(parents, count) : parents;
    return rolled.filter((bar) => bar.time < before).sort((a, b) => a.time - b.time);
  }

  /** Fresh minute+ history from Germany `/ohlc/` — aggregate non-native TFs from parents. */
  private async fetchOhlcBars(
    route: Route,
    interval: Interval,
    limit: number,
    timeoutMs = REQUEST_TIMEOUT_MS,
    endSec?: number,
  ): Promise<Bar[]> {
    const plan = ohlcPlan(interval);
    const requestLimit =
      plan.aggregateStep > 0 ? Math.min(MAX_BARS, Math.max(limit * 12, limit + 30)) : Math.min(MAX_BARS, limit);
    const raw = await fetchOhlc(route.apiSymbol, route.exchange, plan.request, requestLimit, timeoutMs, endSec);
    const parsed = parseInterval(interval);
    if (parsed.unit === "weeks" && parsed.count > 1) return aggregateWeekBars(raw, parsed.count);
    if (plan.aggregateStep > 0) return aggregateBars(raw, plan.aggregateStep);
    // Even for "native" Germany intervals, when the request TF differs from what we store
    // deeply in Mongo we already preferred Mongo. Here just return Germany's bars.
    return raw;
  }

  /**
   * Seconds history: synthesize from deep 1m parents (Mongo first, Germany `/ohlc/`
   * fallback). Do not splice Germany `/history/?timeframe=1s` — that archive lags
   * and produced gaps + staircase garbage when mixed with live ticks.
   */
  private async fetchSecondBars(
    route: Route,
    step: number,
    limit: number,
    range: BarRange,
  ): Promise<Bar[]> {
    const parentNeed = Math.min(20_000, Math.ceil((limit * step) / 60) + 50);
    let parents: Bar[] = [];
    if (mongoHistoryPlan("1")) {
      try {
        parents = await fetchCpChartHistory(
          route.apiSymbol,
          "1",
          {
            from: 0,
            to: range.to > 0 ? range.to : Math.floor(Date.now() / 1000) + 60,
            countBack: parentNeed,
          },
          { exchange: route.exchange },
        );
      } catch {
        parents = [];
      }
    }
    if (!parents.length) {
      const germanyNeed = Math.min(MAX_BARS, Math.ceil((limit * step) / 60) + 10);
      parents = await fetchOhlc(route.apiSymbol, route.exchange, "1", germanyNeed).catch(() => [] as Bar[]);
    }
    if (!parents.length && (route.kind === "metal" || route.kind === "forex")) {
      const book = `${route.exchange}:${route.kind === "metal" ? "XAUUSD" : route.apiSymbol}`;
      const before = range.to > 0 ? Math.floor(range.to) : undefined;
      parents = await fetchBrokerBook(book, "1", Math.min(MAX_BARS, Math.ceil((limit * step) / 60) + 10), before);
    }
    if ((route.kind === "metal" || route.kind === "forex") && parents.length) {
      parents = mergeSessionBars(parents, 60);
    }
    if (!parents.length) return [];
    const nowSec = Math.floor(Date.now() / 1000);
    const bars = presentSecondBars(parents, step, nowSec);
    const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
    return bars.filter((b) => b.time < before).slice(-Math.max(limit, 1));
  }

  private async isHealthy(): Promise<boolean> {
    const now = Date.now();
    if (this.health && now - this.health.checkedAt < HEALTH_TTL_MS) return this.health.ok;
    try {
      const data = await fetchJson<{ status?: string }>(`${BASE}/health/`, { timeoutMs: 2_000 });
      this.health = { ok: data.status === "ok", checkedAt: now };
    } catch {
      this.health = { ok: false, checkedAt: now };
    }
    return this.health.ok;
  }

  private async assertHealthy(): Promise<void> {
    if (!(await this.isHealthy())) throw new Error("germany-market is unavailable");
  }
}
