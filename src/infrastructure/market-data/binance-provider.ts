import { intervalSeconds, parseInterval, type Bar, type BarRange, type Interval, type Quote, type SymbolInfo } from "@/domain";
import type { MarketDataProvider, Unsubscribe } from "@/application";
import { buildUrl, fetchJson, HttpError } from "../http/fetch-json";
import { startPolling } from "./polling";
import { aggregateMonthBars } from "./calendar-bars";
import { synthesizeFromMinuteBars, SYNTH_SECONDS_INTERVALS } from "./synthesize-seconds";

const REST_BASE = "/api/binance/api/v3";
const WS_BASE = "wss://stream.binance.com:9443/ws";
const MAX_LIMIT = 1000;

const PAIR_BY_TICKER: Readonly<Record<string, string>> = {
  BTCUSD: "BTCUSDT",
  ETHUSD: "ETHUSDT",
  SOLUSD: "SOLUSDT",
  BNBUSDT: "BNBUSDT",
  XRPUSD: "XRPUSDT",
};

const KLINE_BY_INTERVAL: Readonly<Record<string, string>> = {
  "1": "1m",
  "3": "3m",
  "5": "5m",
  "15": "15m",
  "30": "30m",
  "60": "1h",
  "120": "2h",
  "240": "4h",
  "1D": "1d",
  "1W": "1w",
  "1M": "1M",
};

const NATIVE_INTERVALS: readonly Interval[] = [...SYNTH_SECONDS_INTERVALS, ...Object.keys(KLINE_BY_INTERVAL)];

type Kline = [openTime: number, open: string, high: string, low: string, close: string, volume: string];

interface Ticker24h {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
}

interface KlineEvent {
  k?: { t: number; o: string; h: string; l: string; c: string; v: string };
}

function klineToBar(k: Kline): Bar {
  return { time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] };
}

/** Binance answers 451 from restricted regions; once seen, the whole provider is unusable for the session. */
const HTTP_UNAVAILABLE_FOR_LEGAL_REASONS = 451;

/** Binance spot klines over REST + WebSocket streaming for crypto pairs. */
export class BinanceProvider implements MarketDataProvider {
  readonly id = "binance";
  readonly isSynthetic = false;
  private geoBlocked = false;
  /** The quote proxy is down on some hosts. Polling it every 2s only fills the log. */
  private quotesDownUntil = 0;

  supports(symbol: SymbolInfo, interval: Interval): boolean {
    if (this.geoBlocked || !(symbol.ticker in PAIR_BY_TICKER)) return false;
    const { unit, count } = parseInterval(interval);
    if (unit === "seconds") return count >= 1 && count <= 45;
    if (unit === "months" && [1, 3, 6, 12].includes(count)) return true;
    return this.klineInterval(interval) !== null;
  }

  nativeIntervals(): readonly Interval[] {
    return this.geoBlocked ? [] : NATIVE_INTERVALS;
  }

  async fetchBars(symbol: SymbolInfo, interval: Interval, range: BarRange): Promise<Bar[]> {
    const { unit } = parseInterval(interval);
    if (unit === "seconds") {
      const step = intervalSeconds(interval);
      const parentNeed = Math.min(MAX_LIMIT, Math.ceil((Math.max(range.countBack, 50) * step) / 60) + 40);
      const parents = await this.fetchBars(symbol, "1", {
        from: 0,
        to: range.to > 0 ? range.to : Math.floor(Date.now() / 1000) + 60,
        countBack: parentNeed,
      });
      if (!parents.length) return [];
      const now = Math.floor(Date.now() / 1000);
      const before = range.to > 0 ? Math.min(range.to, now + 1) : now + 1;
      return synthesizeFromMinuteBars(parents, step)
        .filter((bar) => bar.time < before)
        .slice(-Math.max(range.countBack, 1));
    }

    const { count } = parseInterval(interval);
    if (unit === "months" && count > 1) {
      const parents = await this.fetchBars(symbol, "1M", {
        ...range,
        countBack: Math.min(MAX_LIMIT, Math.max(range.countBack * count, count * 8)),
      });
      const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
      return aggregateMonthBars(parents, count)
        .filter((bar) => bar.time < before)
        .slice(-Math.max(range.countBack, 1));
    }

    const url = buildUrl(`${REST_BASE}/klines`, {
      symbol: this.pair(symbol),
      interval: this.klineInterval(interval) ?? "1m",
      endTime: range.to * 1000 - 1,
      limit: Math.min(MAX_LIMIT, Math.max(1, range.countBack)),
    });
    const rows = await this.request<Kline[]>(url);
    return rows.map(klineToBar);
  }

  subscribeBars(symbol: SymbolInfo, interval: Interval, onBar: (bar: Bar) => void): Unsubscribe {
    const { unit } = parseInterval(interval);
    if (unit === "seconds") {
      const step = intervalSeconds(interval);
      const pollMs = Math.min(3_000, Math.max(1_000, step * 1_000));
      return startPolling(async () => {
        const to = Math.floor(Date.now() / 1000) + step;
        const bars = await this.fetchBars(symbol, interval, {
          from: to - Math.max(60, step * 24),
          to,
          countBack: Math.max(24, Math.ceil(120 / step)),
        });
        const last = bars.at(-1);
        if (last) onBar(last);
      }, pollMs);
    }

    const stream = `${this.pair(symbol).toLowerCase()}@kline_${this.klineInterval(interval) ?? "1m"}`;
    let socket: WebSocket | null = null;
    let closed = false;
    let retryDelay = 1_000;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(`${WS_BASE}/${stream}`);
      socket.onopen = () => {
        retryDelay = 1_000;
      };
      socket.onmessage = (event) => {
        const k = (JSON.parse(String(event.data)) as KlineEvent).k;
        if (k) onBar({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      };
      socket.onclose = () => {
        if (closed) return;
        setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      };
    };
    connect();

    return () => {
      closed = true;
      socket?.close();
    };
  }

  async fetchQuotes(symbols: readonly SymbolInfo[]): Promise<Quote[]> {
    const pairs = symbols.filter((s) => s.ticker in PAIR_BY_TICKER).map((s) => this.pair(s));
    if (pairs.length === 0 || this.geoBlocked) return [];

    const tickerByPair = new Map(Object.entries(PAIR_BY_TICKER).map(([ticker, pair]) => [pair, ticker]));
    if (Date.now() < this.quotesDownUntil) throw new Error("Binance quotes unavailable");
    let rows: Ticker24h[];
    try {
      rows = await this.request<Ticker24h[]>(buildUrl(`${REST_BASE}/ticker/24hr`, { symbols: JSON.stringify(pairs) }));
    } catch (error) {
      this.quotesDownUntil = Date.now() + 60_000;
      throw error;
    }
    const now = Math.floor(Date.now() / 1000);

    return rows.flatMap((row) => {
      const ticker = tickerByPair.get(row.symbol);
      return ticker
        ? [{ ticker, price: +row.lastPrice, changePercent: +row.priceChangePercent, updatedAt: now, synthetic: false }]
        : [];
    });
  }

  private async request<T>(url: string): Promise<T> {
    try {
      return await fetchJson<T>(url);
    } catch (error) {
      if (error instanceof HttpError && error.status === HTTP_UNAVAILABLE_FOR_LEGAL_REASONS) this.geoBlocked = true;
      throw error;
    }
  }

  private pair(symbol: SymbolInfo): string {
    return PAIR_BY_TICKER[symbol.ticker] ?? symbol.ticker;
  }

  private klineInterval(interval: Interval): string | null {
    const direct = KLINE_BY_INTERVAL[interval];
    if (direct) return direct;
    // Accept normalized aliases like "D" or "1d".
    const { unit, count } = parseInterval(interval);
    if (unit === "days" && count === 1) return "1d";
    if (unit === "weeks" && count === 1) return "1w";
    if (unit === "months" && count === 1) return "1M";
    return null;
  }
}
