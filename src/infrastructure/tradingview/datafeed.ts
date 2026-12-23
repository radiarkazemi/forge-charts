import { replaySymbolKey, replayClosedAt } from "./replay-context";
import { normalizeTicker, parseInterval, intervalSeconds, isMarketSessionOpen, SYMBOL_TYPE_LABELS, type Bar, type SymbolInfo } from "@/domain";
import { createStore, type MarketDataService, type Store, type SymbolRepository, type Unsubscribe } from "@/application";
import { EXCHANGE_PRIORITY } from "@/infrastructure/symbols/static-symbol-repository";
import { presentCandleSeries } from "@/infrastructure/market-data/candle-series";
import { exactBrokerEnabled } from "@/infrastructure/market-data/exact-broker-live";
import { chartPeriodOpen } from "@/infrastructure/market-data/calendar-bars";
import { firstHistoryPage, markTfSwitch, monthSeriesBars } from "@/infrastructure/market-data/history-page";
import { brokerClockReady, brokerNowSec, ensureBrokerClock } from "@/infrastructure/market-data/broker-clock";
import { alignSessionBarTime, intradaySessionOpenHour } from "@/infrastructure/market-data/broker-session";
import {
  adoptBrokerCandle,
  candleDrifted,
  canonicalizeBar,
  closedBookDrifted,
  isBrokerClose,
  releaseAfterClose,
} from "@/infrastructure/market-data/session-bars";
import { joinLiveCandle, previousSessionBar } from "@/infrastructure/market-data/tick-shadow";
import {
  appendLive,
  emptyTseSeries,
  packNewestWindow,
  slicePacked,
  type TsePackedSeries,
} from "@/infrastructure/market-data/tse-pack";
import type {
  DatafeedConfiguration,
  DatafeedErrorCallback,
  HistoryCallback,
  IBasicDataFeed,
  LibrarySymbolInfo,
  OnReadyCallback,
  PeriodParams,
  ResolutionString,
  ResolveCallback,
  SearchSymbolsCallback,
  ServerTimeCallback,
  SubscribeBarsCallback,
  Timezone,
} from "./types";

/** Tiny Yahoo demo venues — sticky chips here make Symbol Search look empty. */
const SPARSE_EXCHANGE_FILTERS = new Set(["NASDAQ", "NYSE", "AMEX", "SP"]);

/**
 * A history request sometimes lands on an address that drops the connection.
 * One more try reaches the address that is answering, instead of the chart
 * going blank and then loading again.
 */
function transientHistoryError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return false;
  const message = error instanceof Error ? error.message : String(error);
  return /fetch|network|502|504|reset|offline|timed out|timeout|failed|germany-market/i.test(message);
}

async function retryHistory<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!transientHistoryError(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 600));
    return load();
  }
}

/** Full TradingView resolution set (seconds → months). */
export const SUPPORTED_RESOLUTIONS = [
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
  "3M",
  "6M",
  "12M",
] as ResolutionString[];

function barStep(resolution: string): number {
  try {
    return Math.max(1, intervalSeconds(resolution as never));
  } catch {
    return 300;
  }
}

/**
 * Open of the candle that is forming now.
 * 1m–1H use the clock. 2H–12H use the broker's New York session, so a gold
 * 4H candle counts down to 06:00 New York and not to the next UTC block.
 * The library countdown is this open plus the bar length, minus server time,
 * and it draws nothing once that sum is already in the past.
 */
function liveBarOpen(symbol: SymbolInfo, resolution: string, nowSec: number, step: number): number {
  const hour = intradaySessionOpenHour(symbol.exchange, symbol.ticker, resolution);
  if (hour != null) return alignSessionBarTime(nowSec, step, hour);
  // Weekly is the New York trading week (Monday), not a Thursday epoch block.
  // Tehran and TSE books keep their own stamps.
  const book = symbol.exchange.toUpperCase();
  if (
    step >= 604_800 &&
    step < 2_592_000 &&
    book !== "TSE" &&
    book !== "IRAN" &&
    book !== "TGJU" &&
    book !== "FARAZ"
  ) {
    return chartPeriodOpen(nowSec, 604_800);
  }
  const size = Math.max(1, step);
  return nowSec - (nowSec % size);
}

const MAX_COVER_PAGES = 6;
const COVER_PAGE_BARS = 2_000;
/** Traded candles the live stream may skip before the pane reloads history. */
const GAP_RELOAD_SLOTS = 2;
const GAP_RELOAD_COOLDOWN_MS = 120_000;
/** Give the price API a moment to close the candles the stream skipped. */
const GAP_RELOAD_DELAY_MS = 4_000;

export interface HistoryGap {
  /** `EXCHANGE:TICKER` */
  readonly ticker: string;
  readonly resolution: string;
}

const SECONDS_MULTIPLIERS = ["1", "5", "10", "15", "30", "45"];
const INTRADAY_MULTIPLIERS = ["1", "2", "3", "5", "10", "15", "30", "45", "60", "120", "180", "240", "360", "480", "720"];

export interface DataSourceInfo {
  readonly ticker: string;
  readonly providerId: string;
  readonly isSynthetic: boolean;
}

function toTvBar(bar: Bar, stepSec = 300) {
  // Library crashes with RangeError: Invalid time value if `time` is NaN/non-finite.
  // Daily, weekly, and monthly broker bars are stamped at the New York session
  // open (the evening before the trading day). The library reads that UTC date,
  // so July's candle landed in June and every daily candle sat on the previous
  // weekday. It wants 00:00 UTC of the trading day instead.
  const timeSec = chartPeriodOpen(Number(bar.time), stepSec);
  if (!Number.isFinite(timeSec) || timeSec <= 0) {
    throw new Error(`Invalid bar time: ${String(bar.time)}`);
  }
  const rawVol = Number(bar.volume);
  // A quote sometimes carries the session total (1e100). The library throws on
  // that and then ignores every later candle for the symbol.
  let volume = Number.isFinite(rawVol) && rawVol > 0 && rawVol < 1e12 ? rawVol : 0;
  // No exchange volume: estimate activity from range, scaled by bar length.
  // A raw range proxy made a 5m spike and the 4h candle that contains it
  // draw the same volume bar.
  if (volume <= 0) {
    const range = Math.abs(bar.high - bar.low);
    const body = Math.abs(bar.close - bar.open);
    const proxy = (range * 4 + body * 2) * 1e4;
    const slots = Math.max(1, stepSec / 300);
    volume = Math.max(1, Math.round(proxy / slots));
  }
  return {
    time: timeSec * 1000,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume,
  };
}

/** One library candle per trading day, week, or month. Intraday bars pass through. */
function toTvBars(bars: readonly Bar[], stepSec: number) {
  if (stepSec < 86_400) return bars.map((bar) => toTvBar(bar, stepSec));
  const merged = new Map<number, Bar>();
  for (const bar of bars) {
    const time = chartPeriodOpen(bar.time, stepSec);
    const prev = merged.get(time);
    if (!prev) {
      merged.set(time, { ...bar, time });
      continue;
    }
    merged.set(time, {
      time,
      open: prev.open,
      high: Math.max(prev.high, bar.high),
      low: Math.min(prev.low, bar.low),
      close: bar.close,
      volume: prev.volume + bar.volume,
    });
  }
  return [...merged.values()].sort((a, b) => a.time - b.time).map((bar) => toTvBar(bar, stepSec));
}

/** Charting Library timestamps are unix seconds; some builds send ms or 0. */
function asUnixSec(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
}

function stripExchange(symbolName: string): string {
  const idx = symbolName.lastIndexOf(":");
  return idx >= 0 ? symbolName.slice(idx + 1) : symbolName;
}

/** Case-fold resolution so "30S" / "30s" pins match subscribeBars keys. */
function normalizeReplayResolution(resolution: string): string {
  return String(resolution).trim().toUpperCase();
}

function parseExchangePrefix(symbolName: string): string | undefined {
  const idx = symbolName.lastIndexOf(":");
  return idx >= 0 ? symbolName.slice(0, idx) : undefined;
}

/**
 * Adapts the application's `MarketDataService` to the TradingView
 * `IBasicDataFeed` contract (Adapter pattern). Everything TradingView-specific
 * about symbology and resolution rules lives here.
 */
/** Quote currency shown on the price scale (XAUUSD → USD, USDJPY → JPY). */
function quoteCurrency(symbol: SymbolInfo): string {
  const ticker = symbol.ticker.toUpperCase();
  if (ticker.endsWith("USDT")) return "USDT";
  if (ticker.endsWith("USDC")) return "USDC";
  const quotes = ["USD", "EUR", "JPY", "GBP", "AUD", "CHF", "CAD", "NZD", "TRY", "IRT"];
  for (const quote of quotes) {
    if (ticker.endsWith(quote) && ticker.length > quote.length) return quote;
  }
  const exchange = symbol.exchange.toUpperCase();
  if (exchange === "TSE" || exchange === "IRAN" || exchange === "TGJU") return "IRT";
  return "USD";
}

export class TradingViewDatafeed implements IBasicDataFeed {
  /** Which provider is currently feeding the main series — lets the UI flag demo data. */
  readonly source: Store<DataSourceInfo | null> = createStore<DataSourceInfo | null>(null);

  private readonly subscriptions = new Map<string, Unsubscribe>();
  /** Last bar time the chart actually has, per symbol+resolution. */
  private readonly seriesTail = new Map<string, number>();
  /** Exact history and reconnect seed per native widget, never per market globally. */
  private readonly exactPaneSeeds = new Map<string,{ generation:number; historyTail:number; liveTail:number; pending:boolean; historyReady:boolean; historyHead:Bar|null }>();
  private exactSeedGeneration=0;
  private readonly exactSeedWaiters = new Map<string,Set<()=>void>>();
  private exactPaneKey(tailKey:string,scope?:string):string {
    return (scope??"unscoped")+"|"+tailKey;
  }
  private readExactPaneSeed(key:string) {
    let seed=this.exactPaneSeeds.get(key);
    if(!seed){
      seed={generation:++this.exactSeedGeneration,historyTail:0,liveTail:0,pending:false,historyReady:false,historyHead:null};
      this.exactPaneSeeds.set(key,seed);
      // Bound inactive bookkeeping across layout/widget changes. A running
      // callback keeps its own accepted timestamp even if its seed is evicted.
      if(this.exactPaneSeeds.size>1024){
        for(const candidate of this.exactPaneSeeds.keys()){
          if(candidate!==key&&!this.exactSeedWaiters.has(candidate)){this.exactPaneSeeds.delete(candidate);break;}
        }
      }
    }
    return seed;
  }
  /** Last bar OHLC, so a live tick updates the candle that is already drawn. */
  private readonly seriesHead = new Map<string, Bar>();
  /** One short 3M/6M/12M page. Later requests reuse it so the chart can open. */
  private readonly monthPage = new Map<string, Bar[]>();
  private readonly monthInflight = new Map<string, Promise<Bar[]>>();
  private readonly quoteTimers = new Map<string, ReturnType<typeof setInterval>>();

  /** When set, history past this unix-second is hidden and live ticks are muted. */
  private replayCutoffSec: number | null = null;
  /** Advancing clock for candle countdown during demo/replay (unix sec). */
  private replayClockSec: number | null = null;
  private replayActive = false;
  /**
   * All live bar subscribers. Multipane layouts share one datafeed — a single
   * `replayOnTick` let the last pane steal forming-candle ticks (30S looked cut off).
   */
  private readonly barSubs = new Map<
    string,
    { readonly ticker: string; readonly resolution: string; readonly onTick: SubscribeBarsCallback }
  >();
  /** Prefetched bars for replay/demo — served from memory so past cutoffs don't re-fetch live-only OHLC. */
  private replayBuffer: Bar[] | null = null;
  /** Resolution the replay buffer was built for — reject mismatches after TF changes. */
  private replayBufferResolution: string | null = null;
  /** Resolution the selected window is rebuilding. Other panes must not wait on it. */
  private replayAwaitResolution: string | null = null;
  /**
   * Other panes in the same replay. The driver buffer stays on
   * `replayBuffer`; these let a 5m window move while the selected window is 1m.
   */
  private readonly replaySeries = new Map<string, Bar[]>();
  /** Bumps only when a buffer is installed, so a failed switch can still load. */
  private replayEpoch = 0;
  /** Released when a new replay buffer is installed, so a timeframe switch can wait. */
  private wakeReplayBuffer: () => void = () => {};
  private replayBufferWait: Promise<void> = new Promise((resolve) => {
    this.wakeReplayBuffer = resolve;
  });
  /** Optional pin so pushReplayBar only feeds matching ticker/TF (set by BarReplayController). */
  private replayPushTicker: string | null = null;
  private replayPushResolution: string | null = null;
  /**
   * TSE history is sparse. Each symbol/resolution keeps one packed series so
   * missing minutes and holidays do not leave holes, and a later page does
   * not move candles already on the chart.
   */
  private readonly tsePacks = new Map<string, TsePackedSeries>();
  private readonly gapListeners = new Set<(gap: HistoryGap) => void>();
  private readonly gapReloadAt = new Map<string, number>();
  /**
   * Candles already handed to the library, by symbol and resolution.
   * A live quote can close a 15m bar without the broker's wick. The next
   * broker page is compared to this book, and a mismatch reloads history.
   */
  private readonly brokerBooks = new Map<string, Map<number, Bar>>();

  constructor(
    private readonly marketData: MarketDataService,
    private readonly symbols: SymbolRepository,
  ) {}

  /** Enable Bar Replay truncation (mute live, filter getBars). */
  beginReplay(opts?: { ticker?: string; resolution?: string }): void {
    this.replayEpoch++;
    this.replayActive = true;
    this.replayCutoffSec = null;
    this.replayClockSec = null;
    this.replayBuffer = null;
    this.replayBufferResolution = null;
    this.replaySeries.clear();
    this.replayAwaitResolution = null;
    this.replayPushTicker = replaySymbolKey(opts?.ticker) || null;
    this.replayPushResolution = opts?.resolution
      ? normalizeReplayResolution(opts.resolution)
      : null;
  }

  /**
   * The selected window is changing timeframe. Only that resolution may wait
   * for the new buffer. The other windows keep their own candles.
   */
  expectReplayResolution(resolution: string | null): void {
    this.replayAwaitResolution = resolution ? normalizeReplayResolution(resolution) : null;
  }

  /** Narrow which pane subscriptions receive forming/stepped replay ticks. */
  setReplayPushTarget(ticker: string | null, resolution: string | null): void {
    const symbol=replaySymbolKey(ticker)||null;
    if(this.replayPushTicker!==symbol){this.replaySeries.clear();this.replayBuffer=null;this.replayBufferResolution=null;this.replayEpoch++;}
    this.replayPushTicker = symbol;
    this.replayPushResolution = resolution ? normalizeReplayResolution(resolution) : null;
  }

  /** Hide bars with time (unix sec) strictly after cutoff. Also drives getServerTime fallback. */
  setReplayCutoff(cutoffSec: number | null): void {
    this.replayCutoffSec = cutoffSec;
    if (cutoffSec != null && this.replayClockSec == null) {
      this.replayClockSec = cutoffSec;
    }
  }

  /**
   * Wall-clock for countdown during demo/replay. Should advance within the
   * forming bar’s period (open … open+barSec) so TV countdown ticks down.
   */
  setReplayClock(clockSec: number | null): void {
    this.replayClockSec = clockSec;
  }

  /** Attach the prefetched stepping buffer so getBars can serve history at any past cutoff. */
  setReplayBuffer(bars: readonly Bar[], resolution?: string): void {
    this.replayBuffer = bars.length > 0 ? [...bars] : null;
    this.replayBufferResolution =
      bars.length > 0 && resolution != null && String(resolution).trim()
        ? String(resolution).trim()
        : this.replayBufferResolution;
    if (this.replayBuffer && this.replayBufferResolution) {
      if(this.replayPushTicker)this.replaySeries.set(this.replayPushTicker+"|"+normalizeReplayResolution(this.replayBufferResolution), this.replayBuffer);
    }
    this.replayEpoch += 1;
    this.releaseReplayBufferWait();
  }

  /**
   * History for a pane that is not the one being stepped. Does not replace the
   * driver buffer, so a timeframe change on the selected window still waits
   * for its own series.
   */
  setReplaySeries(resolution: string, bars: readonly Bar[]): void {
    const key = this.replayPushTicker && normalizeReplayResolution(resolution) ? this.replayPushTicker+"|"+normalizeReplayResolution(resolution) : "";
    if (!key) return;
    if (bars.length === 0) {
      this.replaySeries.delete(key);
      return;
    }
    this.replaySeries.set(key, [...bars]);
  }

  /** Let a timeframe switch that is waiting on history continue. */
  releaseReplayWait(): void {
    this.releaseReplayBufferWait();
  }

  private releaseReplayBufferWait(): void {
    const wake = this.wakeReplayBuffer;
    this.replayBufferWait = new Promise((resolve) => {
      this.wakeReplayBuffer = resolve;
    });
    wake();
  }

  private replayBufferMatches(resolution: string): boolean {
    if (!this.replayBuffer || this.replayBuffer.length === 0) return false;
    if (!this.replayBufferResolution) return true;
    return (
      normalizeReplayResolution(this.replayBufferResolution) === normalizeReplayResolution(resolution)
    );
  }

  /** A timeframe change fetches its buffer after getBars has already been called. */
  private async waitForReplayBuffer(resolution: string, timeoutMs = 28_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.replayBufferMatches(resolution)) return true;
      const pending = this.replayBufferWait;
      const left = Math.max(0, deadline - Date.now());
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          setTimeout(resolve, left);
        }),
      ]);
      if (this.replayBufferMatches(resolution)) return true;
      if (pending === this.replayBufferWait) return false;
    }
    return this.replayBufferMatches(resolution);
  }

  getReplayCutoff(): number | null {
    return this.replayCutoffSec;
  }

  getReplayStudyContext(): {active:boolean; closeAt:number|null; now:number|null; key:string} {
    const closeAt=this.replayActive&&this.replayCutoffSec!=null&&this.replayBufferResolution
      ? replayClosedAt(this.replayCutoffSec,this.replayBufferResolution):null;
    return {active:this.replayActive,closeAt,now:closeAt==null?null:Math.max(closeAt,this.replayClockSec??closeAt),
      key:JSON.stringify([this.replayActive,this.replayPushTicker,this.replayCutoffSec,this.replayBufferResolution,this.replayEpoch])};
  }

  isReplayActive(): boolean {
    return this.replayActive;
  }

  /**
   * Push one synthetic realtime bar while live feed is muted.
   * Pass `resolution` to update another pane (its own timeframe) without
   * letting that bar land on the window that is being stepped.
   */
  pushReplayBar(bar: Bar, resolution?: string): void {
    if (this.barSubs.size === 0) return;
    const pinned = resolution != null && String(resolution).trim() !== "";
    const wantRes = pinned
      ? normalizeReplayResolution(String(resolution))
      : this.replayPushResolution
        ? normalizeReplayResolution(this.replayPushResolution)
        : null;
    const tvBar = toTvBar(bar, wantRes ? barStep(wantRes) : 300);
    const wantTicker = this.replayPushTicker;
    if (!wantTicker) return;
    for (const sub of this.barSubs.values()) {
      if (sub.ticker !== wantTicker) continue;
      if (wantRes && normalizeReplayResolution(sub.resolution) !== wantRes) continue;
      try {
        sub.onTick(tvBar);
      } catch {
        /* ignore */
      }
    }

  }

  endReplay(): void {
    this.replayEpoch++;
    this.replayActive = false;
    this.replayCutoffSec = null;
    this.replayClockSec = null;
    this.replayBuffer = null;
    this.replayBufferResolution = null;
    this.replaySeries.clear();
    this.replayAwaitResolution = null;
    this.replayPushTicker = null;
    this.replayPushResolution = null;
    this.releaseReplayBufferWait();
  }

  /** Prefetch a deep history buffer for stepping (before cutoff is applied). */
  async fetchReplayBuffer(
    ticker: string,
    resolution: string,
    countBack = 5_000,
  ): Promise<readonly Bar[]> {
    return this.fetchReplayBufferBefore(ticker, resolution, countBack, Math.floor(Date.now() / 1000) + 60);
  }

  /**
   * Prefetch history ending at `beforeSec` (exclusive). Used when the user
   * selects a bar older than the latest provider page so prior candles exist.
   */
  async fetchReplayBufferBefore(
    ticker: string,
    resolution: string,
    countBack = 5_000,
    beforeSec: number,
  ): Promise<readonly Bar[]> {
    // Keep EX:TICKER so broker-specific TV books (CAPITALCOM vs OANDA) are used.
    const exact=replaySymbolKey(ticker);
    if(!exact)return [];
    const exchange=parseExchangePrefix(exact);
    const symbol=this.symbols.findByTicker(normalizeTicker(stripExchange(ticker)),exchange) ?? this.symbols.findByTicker(normalizeTicker(stripExchange(exact)),exchange);
    if(!symbol||replaySymbolKey(symbol.exchange+":"+symbol.ticker)!==exact)return [];
    const to = Number.isFinite(beforeSec) && beforeSec > 0 ? Math.floor(beforeSec) : Math.floor(Date.now() / 1000) + 60;
    const result = await this.marketData.fetchHistory(symbol, resolution, {from:0,to,countBack});
    return result.isSynthetic ? [] : result.bars;
  }

  /** `countBack` bars before `beforeSec` (newest when omitted) for a study; never touches replay state. */
  async fetchStudyHistory(
    ticker: string,
    resolution: string,
    countBack: number,
    beforeSec?: number,
  ): Promise<readonly Bar[]> {
    const exchange = parseExchangePrefix(ticker);
    if (!exchange) return []; // external indicator history never guesses a broker
    const symbol = this.symbols.findByTicker(normalizeTicker(stripExchange(ticker)), exchange);
    if (!symbol || symbol.exchange.toUpperCase() !== exchange.toUpperCase()) return [];
    const replay = this.replayActive;
    const cutoff = this.replayCutoffSec;
    const driver = this.replayBufferResolution;
    if (replay && (cutoff == null || !driver)) return [];
    const replayKey=this.getReplayStudyContext().key;
    const closeAt = replay ? replayClosedAt(cutoff!,driver!) : Number.POSITIVE_INFINITY;
    const requestedTo = beforeSec && beforeSec > 0 ? Math.floor(beforeSec) : Math.floor(Date.now() / 1000) + 60;
    const to = Math.min(requestedTo, closeAt);
    const result = await this.marketData.fetchHistory(symbol, resolution, { from: 0, to, countBack });
    // Do not let a late response from live or another replay cursor enter a
    // current computation. Higher-TF bars must already be fully closed.
    if (this.replayActive !== replay || this.replayCutoffSec !== cutoff || this.replayBufferResolution !== driver || this.getReplayStudyContext().key!==replayKey ||
        result.isSynthetic) return [];
    return result.bars.filter(bar => bar.time < to && (!replay || replayClosedAt(bar.time,resolution) <= closeAt));
  }

  onReady(callback: OnReadyCallback): void {
    const present = [...new Set(this.symbols.all().map((s) => s.exchange))];
    const priority = EXCHANGE_PRIORITY as readonly string[];
    present.sort((a, b) => {
      const ia = priority.indexOf(a);
      const ib = priority.indexOf(b);
      const ra = ia >= 0 ? ia : priority.length;
      const rb = ib >= 0 ? ib : priority.length;
      return ra - rb || a.localeCompare(b);
    });
    const configuration: DatafeedConfiguration = {
      supported_resolutions: SUPPORTED_RESOLUTIONS,
      // Empty value first — default chip must be All exchanges (not NASDAQ).
      exchanges: [
        { value: "", name: "All exchanges", desc: "" },
        ...present.map((e) => ({ value: e, name: e, desc: e })),
      ],
      symbols_types: [
        { name: "All types", value: "" },
        ...Object.entries(SYMBOL_TYPE_LABELS).map(([value, name]) => ({ name, value })),
      ],
      supports_marks: false,
      supports_timescale_marks: false,
      supports_time: true,
    };
    setTimeout(() => callback(configuration), 0);
  }

  searchSymbols(userInput: string, exchange: string, symbolType: string, onResult: SearchSymbolsCallback): void {
    const type = symbolType as SymbolInfo["type"] | "";
    const exchangeNeedle = exchange.trim().toUpperCase();
    const query = userInput.trim();
    // Sticky NASDAQ (etc.) with an empty query used to hide Iran/FX/crypto — treat as All.
    const applyExchange =
      Boolean(exchangeNeedle) && !(SPARSE_EXCHANGE_FILTERS.has(exchangeNeedle) && query.length === 0);
    let matched = this.symbols
      .search(userInput, type)
      .filter((s) => !applyExchange || s.exchange.toUpperCase() === exchangeNeedle);
    // If a real venue filter somehow yields nothing, fall back to unfiltered type search.
    if (matched.length === 0 && exchangeNeedle) {
      matched = this.symbols.search(userInput, type);
    }
    const results = matched.map((s) => ({
      symbol: s.ticker,
      full_name: `${s.exchange}:${s.ticker}`,
      ticker: `${s.exchange}:${s.ticker}`,
      description: s.name,
      exchange: s.exchange,
      type: s.type,
    }));
    onResult(results);
  }

  resolveSymbol(symbolName: string, onResolve: ResolveCallback, onError: DatafeedErrorCallback): void {
    const exchange = parseExchangePrefix(symbolName);
    const ticker = stripExchange(symbolName);
    const symbol =
      (exchange ? this.symbols.findByTicker(ticker, exchange) : undefined) ?? this.symbols.findByTicker(ticker);
    if (!symbol) {
      setTimeout(() => onError(`Unknown symbol: ${symbolName}`), 0);
      return;
    }
    setTimeout(() => onResolve(this.toLibrarySymbolInfo(symbol)), 0);
  }

  /** Bars for a pane that is following the replay, not the one being stepped. */
  private sideReplaySeries(resolution: string): Bar[] | null {
    const key = normalizeReplayResolution(resolution);
    if (
      this.replayBufferResolution &&
      normalizeReplayResolution(this.replayBufferResolution) === key
    ) {
      return null;
    }
    const bars = this.replaySeries.get(this.replayPushTicker+"|"+key);
    return bars && bars.length > 0 ? bars : null;
  }

  /** @returns true when a reply was sent. Empty driver windows fall through. */
  private replyFromReplayBars(
    symbol: SymbolInfo,
    resolution: string,
    periodParams: PeriodParams,
    bars: readonly Bar[],
    onResult: HistoryCallback,
  ): boolean {
    const liveCutoff = this.replayCutoffSec;
    const end = liveCutoff != null && Number.isFinite(liveCutoff) ? liveCutoff : Number.POSITIVE_INFINITY;
    const countBack = Math.max(periodParams.countBack || 300, 1);
    const closedUntil=this.getReplayStudyContext().closeAt;
    const upToCutoff = bars.filter(b=>closedUntil!=null && replayClosedAt(b.time,resolution)<=closedUntil);

    let slice: Bar[];
    if (periodParams.firstDataRequest || periodParams.from > end) {
      slice = upToCutoff.slice(-countBack);
    } else {
      const right = Math.min(periodParams.to, end);
      slice = upToCutoff.filter((b) => Number(b.time) >= periodParams.from && Number(b.time) <= right);
      if (slice.length === 0) {
        const older = upToCutoff.filter((b) => Number(b.time) < periodParams.from);
        if (older.length === 0) {
          onResult([], { noData: true });
          return true;
        }
        slice = older.slice(-countBack);
      }
    }

    if (slice.length === 0) return false;
    if (periodParams.firstDataRequest) {
      this.source.set({ ticker: symbol.ticker, providerId: "replay-buffer", isSynthetic: false });
    }
    const collapsed = this.closeBarHoles(symbol, resolution, slice);
    const ready =
      symbol.exchange.toUpperCase() === "TSE"
        ? this.packTseBars(symbol, String(resolution), collapsed, periodParams)
        : collapsed;
    if (ready.length === 0) return false;
    onResult(toTvBars(ready, barStep(resolution)), { noData: false });
    return true;
  }

  async getBars(
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    periodParams: PeriodParams,
    onResult: HistoryCallback,
    onError: DatafeedErrorCallback,
    scope?:string,
  ): Promise<void> {
    let exactSeedKey:string|undefined;
    let exactSeedGeneration:number|undefined;
    let exactHistoryTail=0;
    let exactHistoryHead:Bar|null=null;
    try {
      const symbol = this.requireSymbol(symbolInfo);
      const exact=exactBrokerEnabled(symbol,String(resolution));
      if(exact&&!this.replayActive&&periodParams.firstDataRequest){
        exactSeedKey=this.exactPaneKey(`${symbol.exchange}:${symbol.ticker}|${resolution}`,scope);
        exactSeedGeneration=++this.exactSeedGeneration;
        const previous=this.readExactPaneSeed(exactSeedKey);
        this.exactPaneSeeds.set(exactSeedKey,{generation:exactSeedGeneration,historyTail:previous.historyTail,
          liveTail:previous.liveTail,pending:true,historyReady:false,historyHead:previous.historyHead});
      }
      const cutoff = this.replayCutoffSec;
      const cutoffOn = cutoff != null && Number.isFinite(cutoff);
      const replayContext=this.getReplayStudyContext();
      const sameReplayVenue=!!this.replayPushTicker && replaySymbolKey(symbol.exchange+":"+symbol.ticker)===this.replayPushTicker;
      if(this.replayActive&&!cutoffOn){onResult([],{noData:false});return;}

      // Prefer the prefetched replay buffer — providers often only return the
      // latest window, so re-fetching with to=pastCutoff yields empty history.
      // A timeframe change calls getBars before the new buffer exists. Waiting
      // here avoids a second history load that leaves the chart spinning or
      // jumps the replay back to the start.
      if (
        this.replayActive && sameReplayVenue &&
        this.replayBufferResolution &&
        !this.replayBufferMatches(String(resolution))
      ) {
        const side = this.sideReplaySeries(String(resolution));
        if (side) {
          if (this.replyFromReplayBars(symbol, String(resolution), periodParams, side, onResult)) return;
        } else if (this.replayAwaitResolution === normalizeReplayResolution(String(resolution))) {
          // The selected window changed timeframe before its buffer exists.
          // Waiting here avoids a second history load that jumps the replay.
          // Any other window falls through and loads its own candles now.
          await this.waitForReplayBuffer(String(resolution));
        }
      }
      if (this.replayActive && sameReplayVenue && replaySymbolKey(symbol.exchange+":"+symbol.ticker)===this.replayPushTicker && this.replayBufferMatches(String(resolution)) && this.replayBuffer) {
        if (this.replyFromReplayBars(symbol, String(resolution), periodParams, this.replayBuffer, onResult)) {
          return;
        }
        // The cutoff window has no candles. History below still ends at the
        // replay cursor, so the timeframe change does not come up empty.
      }

      const nowSec = Math.floor(Date.now() / 1000);
      let from = asUnixSec(periodParams.from, 0);
      let to = asUnixSec(periodParams.to, nowSec + 60);
      let countBack = periodParams.countBack;
      const stepNow = barStep(String(resolution));
      const monthBars = monthSeriesBars(stepNow);
      const multiMonth = monthBars > 0;
      const monthKey = `${symbol.exchange}:${symbol.ticker}|${resolution}`;
      if (multiMonth && !this.replayActive) {
        markTfSwitch(8_000);
        const ready = this.monthPage.get(monthKey);
        if (ready?.length) {
          if(exactSeedKey){exactHistoryHead=ready[ready.length-1]!;exactHistoryTail=exactHistoryHead.time;}
          onResult(ready.map((bar) => toTvBar(bar, stepNow)), { noData: true });
          return;
        }
      }
      if (periodParams.firstDataRequest) {
        markTfSwitch();
        countBack = firstHistoryPage(stepNow);
      }
      if (multiMonth) {
        from = 0;
        countBack = monthBars;
      }
      if (cutoffOn) {
        const replayTo=replayContext.closeAt??cutoff!;
        if (from > replayTo) {
          to = replayTo;
          from = 0;
          countBack = Math.max(countBack || 300, 500);
        } else {
          to = Math.min(to, replayTo);
        }
      }
      if (multiMonth) {
        from = 0;
        countBack = monthBars;
      }

      const loadMonth = (): Promise<{ bars: Bar[]; providerId: string; isSynthetic: boolean }> => {
        const pending = this.monthInflight.get(monthKey);
        if (pending) {
          return pending.then((bars) => ({ bars, providerId: "month-page", isSynthetic: false }));
        }
        const run = this.marketData
          .fetchHistory(symbol, String(resolution), { from, to, countBack })
          .then((result) => result.bars);
        this.monthInflight.set(monthKey, run);
        void run.finally(() => {
          if (this.monthInflight.get(monthKey) === run) this.monthInflight.delete(monthKey);
        });
        return run.then((bars) => ({ bars, providerId: "month-page", isSynthetic: false }));
      };
      const { bars, providerId, isSynthetic } = await retryHistory(() =>
        multiMonth && !this.replayActive
          ? loadMonth()
          : this.fetchCovering(
              symbol,
              String(resolution),
              {
                from,
                to,
                countBack,
              },
              periodParams.firstDataRequest,
            ),
      );

      if (periodParams.firstDataRequest) {
        this.source.set({ ticker: symbol.ticker, providerId, isSynthetic });
      }

      if(this.getReplayStudyContext().key!==replayContext.key){onResult([],{noData:false});return;}
      let filtered = cutoffOn ? bars.filter(b=>replayClosedAt(b.time,String(resolution)) <= (replayContext.closeAt??cutoff!)) : bars;
      if (filtered.length === 0 && periodParams.firstDataRequest && !cutoffOn && !multiMonth) {
        // The library often asks for "now" while the book is closed. An empty
        // reply with noData stops the chart. One older page still has Friday.
        const olderTo = Math.min(to, nowSec) - 3 * 86_400;
        if (olderTo > 86_400) {
          try {
            const older = await retryHistory(() =>
              this.fetchCovering(symbol, String(resolution), { from: 0, to: olderTo, countBack }, true),
            );
            filtered = older.bars;
          } catch {
            filtered = [];
          }
        }
      }
      if (filtered.length === 0) {
        onResult([], { noData: !periodParams.firstDataRequest });
        return;
      }
      if(exactSeedKey&&this.exactPaneSeeds.get(exactSeedKey)?.generation!==exactSeedGeneration){
        onResult([],{noData:false});return;
      }
      const collapsed = this.closeBarHoles(symbol, resolution, filtered);
      const ready =
        symbol.exchange.toUpperCase() === "TSE"
          ? await this.packTseBars(symbol, String(resolution), collapsed, periodParams)
          : collapsed;
      if (ready.length === 0) {
        onResult([], { noData: !periodParams.firstDataRequest });
        return;
      }
      const step = barStep(resolution);
      const wall = liveBarOpen(symbol, String(resolution), brokerNowSec(), step);
      let painted = ready;
      if (!exactBrokerEnabled(symbol, String(resolution)) && step < 86_400 && ready.length > 0) {
        // A bar past the current bucket makes the library drop every live
        // update that follows (30s froze on the previous candle).
        const kept = ready.filter((bar) => bar.time <= wall);
        painted = kept.length > 0 ? kept : [{ ...ready[ready.length - 1]!, time: wall }];
      }
      if (painted.length > 0 && !this.replayActive) {
        const tail = painted[painted.length - 1]!;
        const tailKey = `${symbol.exchange}:${symbol.ticker}|${resolution}`;
        // The first page is the series the chart actually shows. A live tick
        // that landed before this must not leave the tail in the future, or
        // the big pane drops every later candle. Daily must seed from this
        // page too, or the first quote's open replaces the session open.
        if (periodParams.firstDataRequest || tail.time > (this.seriesTail.get(tailKey) ?? 0)) {
          this.seriesTail.set(tailKey, tail.time);
          this.seriesHead.set(tailKey, tail);
        }
      }
      if(!this.replayActive)this.noteBrokerBook(`${symbol.exchange}:${symbol.ticker}|${resolution}`, painted);
      const tvBars = toTvBars(painted, step);
      if(exactSeedKey && !this.replayActive && painted.length){exactHistoryHead=painted[painted.length-1]!;exactHistoryTail=exactHistoryHead.time;}
      if (multiMonth && !this.replayActive) {
        this.monthPage.set(monthKey, painted);
        const tail = painted[painted.length - 1]!;
        this.seriesTail.set(monthKey, tail.time);
        this.seriesHead.set(monthKey, tail);
      }
      // A 3M/6M/12M chart opens on this page. More history requests are what
      // kept the loading screen up.
      onResult(tvBars, { noData: multiMonth ? true : false });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      if(exactSeedKey){
        const seed=this.exactPaneSeeds.get(exactSeedKey);
        if(seed&&seed.generation===exactSeedGeneration){
          seed.pending=false;
          seed.historyReady=exactHistoryTail>0;
          if(seed.historyReady){seed.historyTail=exactHistoryTail;seed.historyHead=exactHistoryHead;seed.liveTail=0;}
          for(const wake of this.exactSeedWaiters.get(exactSeedKey)??[])wake();
        }
      }
    }
  }

  /**
   * The live stream skipped traded candles (tab asleep, socket dropped). The
   * library cannot insert bars behind the last one, so the pane must reload
   * its history. The price API has the real candles for that stretch.
   */
  onHistoryGap(listener: (gap: HistoryGap) => void): Unsubscribe {
    this.gapListeners.add(listener);
    return () => {
      this.gapListeners.delete(listener);
    };
  }

  private reportGap(
    symbol: SymbolInfo,
    resolution: string,
    fromSec: number,
    toSec: number,
    step: number,
    resetCache: (() => void) | undefined,
  ): void {
    if (this.replayActive || this.gapListeners.size === 0) return;
    let traded = 0;
    for (let t = fromSec + step, guard = 0; t < toSec && guard < 4_000; t += step, guard += 1) {
      if (isMarketSessionOpen(symbol, t * 1000)) traded += 1;
      if (traded >= GAP_RELOAD_SLOTS) break;
    }
    if (traded < GAP_RELOAD_SLOTS) return;
    this.requestResync(symbol, resolution, resetCache);
  }

  /**
   * A candle we already handed the library does not match the broker bar.
   * The next live tick replaces it. Reloading the pane looked like a refresh
   * and saved the chart before the drawings were back.
   */
  private requestResync(
    symbol: SymbolInfo,
    resolution: string,
    resetCache: (() => void) | undefined,
  ): void {
    if (this.replayActive || this.gapListeners.size === 0) return;
    // Only notify an explicitly registered gap consumer. Never reload the
    // document or remount the widget: that can discard unsaved drawings.
    const ticker = `${symbol.exchange}:${symbol.ticker}`;
    const key = `${ticker}|${resolution}`;
    const now = Date.now();
    const previous = this.gapReloadAt.get(key);
    if (previous != null && now >= previous && now - previous < GAP_RELOAD_COOLDOWN_MS) return;
    this.gapReloadAt.set(key, now);
    const requestedBy = [...this.gapListeners];
    globalThis.setTimeout(() => {
      if (this.replayActive) return;
      const listeners = requestedBy.filter(listener => this.gapListeners.has(listener));
      if (!listeners.length) return;
      try { resetCache?.(); } catch { /* the widget may have been disposed */ }
      for (const listener of listeners) {
        try { listener({ ticker, resolution }); } catch { /* other panes still need the notice */ }
      }
    }, GAP_RELOAD_DELAY_MS);
  }

  subscribeBars(
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    onTick: SubscribeBarsCallback,
    listenerGuid: string,
    onResetCacheNeeded?: () => void,
    scope?:string,
  ): void {
    this.unsubscribeBars(listenerGuid);
    let subscribed = true;
    const resetIfSubscribed = () => { if (subscribed) onResetCacheNeeded?.(); };
    const symbol = this.requireSymbol(symbolInfo);
    const resKey = String(resolution);

    // Keep every pane’s callback so multipane layouts don’t steal replay ticks.
    this.barSubs.set(listenerGuid, {
      ticker: replaySymbolKey(symbol.exchange+":"+symbol.ticker),
      resolution: resKey,
      onTick,
    });

    const step = barStep(resolution);
    const exactBroker = exactBrokerEnabled(symbol, resKey);
    const daily = step >= 86_400;
    const multiMonth = monthSeriesBars(step) > 0;
    const tailKey = `${symbol.exchange}:${symbol.ticker}|${resKey}`;
    const paneSeedKey=this.exactPaneKey(tailKey,scope);
    let ownSeed=exactBroker?this.readExactPaneSeed(paneSeedKey):undefined;
    let chartTime = ownSeed ? Math.max(ownSeed.historyTail,ownSeed.liveTail) : this.seriesTail.get(tailKey) ?? 0;
    let lastSent = 0;
    const seeded = this.seriesHead.get(tailKey);
    let forming: Bar | null = seeded && seeded.time === chartTime ? { ...seeded } : null;
    const paintedByTime = new Map<number, Bar>();
    if (forming) paintedByTime.set(forming.time, forming);
    const wallBucket = () => liveBarOpen(symbol, resKey, brokerNowSec(), step);
    // The next candle waits here until the broker bar for the one that just
    // closed has updated the right edge. Sending the new time first freezes
    // the wrong wick on the closed candle.
    let pendingNext: Bar | null = null;
    let sealTimer = 0;
    const clearSeal = () => {
      if (sealTimer) {
        globalThis.clearTimeout(sealTimer);
        sealTimer = 0;
      }
    };
    const holdNext = (next: Bar) => {
      if (pendingNext && pendingNext.time === next.time) {
        pendingNext = {
          time: next.time,
          open: pendingNext.open,
          high: Math.max(pendingNext.high, next.high),
          low: Math.min(pendingNext.low, next.low),
          close: next.close,
          volume: Math.max(pendingNext.volume, next.volume),
        };
      } else {
        pendingNext = next;
      }
      if (sealTimer) return;
      sealTimer = globalThis.setTimeout(() => {
        sealTimer = 0;
        const held = pendingNext;
        pendingNext = null;
        if (held) pushBar(held);
      }, 1_200);
    };
    const pushBar = (raw: Bar) => {
      if (this.replayActive) return;
      // The library drops a bar older than the one it already cached.
      // Moving that candle onto the live timestamp painted the closed wick
      // on the candle that is still forming.
      if (lastSent > 0 && raw.time < lastSent) return;
      // A broker update can shorten the wick that was touching the previous
      // candle. Pull this candle back to that close while it is still the
      // last bar. The chart does not reload.
      const safe = exactBroker ? raw : joinLiveCandle(previousSessionBar(paintedByTime.values(), raw.time, step), raw, step);
      try {
        const canonical = exactBroker ? safe : canonicalizeBar(symbol, resolution, safe);
        const packed =
          symbol.exchange.toUpperCase() === "TSE"
            ? this.packTseLive(symbol, resKey, canonical, step)
            : canonical;
        onTick(toTvBar(packed, step));
        chartTime = safe.time;
        lastSent = safe.time;
        paintedByTime.set(safe.time, safe);
        this.noteBrokerBar(tailKey, safe);
        this.seriesTail.set(tailKey, safe.time);
        this.seriesHead.set(tailKey, safe);
        if(exactBroker&&ownSeed===this.exactPaneSeeds.get(paneSeedKey)){
          ownSeed!.liveTail=Math.max(ownSeed!.liveTail,safe.time);
        }
      } catch {
        /* drop corrupt realtime bars instead of crashing the widget */
      }
    };
    const initialExact = new Map<number,Bar>();
    let pendingGeneration=0;
    let flushTimer:ReturnType<typeof setTimeout>|null=null;
    const reserveExact=(bar:Bar,gen:number)=>{
      if(pendingGeneration!==gen){
        initialExact.clear();
        if(flushTimer!=null)globalThis.clearTimeout(flushTimer);
        flushTimer=null;
        pendingGeneration=gen;
      }
      initialExact.set(bar.time,bar);
      while(initialExact.size>12)initialExact.delete(initialExact.keys().next().value!);
    };
    const syncOwnSeed=()=>{
      const seed=this.readExactPaneSeed(paneSeedKey);
      if(ownSeed!==seed){
        ownSeed=seed;
        // A new first-page reset can seed a later edge; never rewind a
        // live callback even if the vendor retains this subscription.
        if(!seed.pending)chartTime=Math.max(chartTime,lastSent,seed.historyTail,seed.liveTail);
      }
      return seed;
    };
    const deliverExact = (bar:Bar) => {
      if(!subscribed||this.replayActive)return;
      const seed=syncOwnSeed();
      if(seed.pending||flushTimer!=null || (initialExact.has(seed.historyTail)&&bar.time>seed.historyTail)){
        reserveExact(bar,seed.generation);
        // reserveExact may have cancelled an earlier generation's timer.
        if(!seed.pending&&flushTimer==null)flushInitial();
        return;
      }
      if(initialExact.has(bar.time))initialExact.delete(bar.time);
      if(lastSent===0)chartTime=Math.max(chartTime,seed.historyTail,seed.liveTail);
      if(multiMonth&&chartTime<=0)return;
      // Never use another listener's global seriesTail; this chart has its
      // own right edge and must receive its own predecessor close.
      if(bar.time<Math.max(chartTime,lastSent))return;
      pushBar(bar);
    };
    const flushInitial=()=>{
      if(!subscribed||this.replayActive||flushTimer!=null)return;
      const seed=syncOwnSeed();
      if(seed.pending)return;
      if(seed.historyReady)chartTime=Math.max(chartTime,lastSent,seed.historyTail);
      if(seed.generation!==pendingGeneration||!seed.historyReady){
        initialExact.clear();
        return;
      }
      chartTime=Math.max(chartTime,lastSent,seed.historyTail);
      for(const time of initialExact.keys())if(time<seed.historyTail||time<lastSent)initialExact.delete(time);
      const tail=initialExact.get(seed.historyTail);
      if(tail){
        // A live provider emits its sealed predecessor before its successor.
        // Preserve that correction when a delayed history page contains the
        // earlier draft. Without the successor, retain it until confirmed or
        // superseded by a fresh source callback.
        if(![...initialExact.keys()].some(time=>time>seed.historyTail))return;
        const same=(a:Bar|null,b:Bar)=>a!=null&&a.time===b.time&&a.open===b.open&&a.high===b.high&&a.low===b.low&&a.close===b.close&&a.volume===b.volume;
        const flat=(b:Bar)=>b.open===b.high&&b.high===b.low&&b.low===b.close;
        if(same(seed.historyHead,tail)||
           (seed.historyHead&&!flat(seed.historyHead)&&flat(tail))){
          // This is a repeated old draft, not the new closed correction.
          // Keep the newer native history rather than repainting it flat.
          initialExact.delete(seed.historyTail);
        }
      }
      if(!initialExact.size)return;
      // Separate vendor/browser tasks after onResult, and between bars, just
      // as the exact rollover provider separates predecessor/successor.
      flushTimer=globalThis.setTimeout(()=>{
        flushTimer=null;
        if(!subscribed||this.replayActive){initialExact.clear();return;}
        const current=syncOwnSeed();
        if(current.pending||current.generation!==pendingGeneration){initialExact.clear();return;}
        const [bar]=[...initialExact.values()].sort((a,b)=>a.time-b.time);
        if(!bar)return;
        initialExact.delete(bar.time);
        deliverExact(bar);
        flushInitial();
      },50);
    };
    if(exactBroker){
      const waiters=this.exactSeedWaiters.get(paneSeedKey)??new Set();
      waiters.add(flushInitial);this.exactSeedWaiters.set(paneSeedKey,waiters);
    }
    const unsubscribe = this.marketData.subscribe(symbol, resolution, (bar) => {
      if (this.replayActive) return;
      if (exactBroker) {
        deliverExact(bar);
        return;
      }
      // A tick before the quarter page arrives opens a candle the history then
      // cannot replace, and the 3M chart stays on the loading screen.
      if (multiMonth && (this.seriesTail.get(tailKey) ?? 0) <= 0) return;
      const price = bar.close;
      if (!Number.isFinite(price)) return;
      // The candle on the right edge is still the one that just closed.
      // Write the broker OHLC onto it, then let the next candle start.
      if (
        !daily &&
        isBrokerClose(bar) &&
        bar.high > bar.low &&
        chartTime > 0 &&
        bar.time === chartTime
      ) {
        const painted = paintedByTime.get(chartTime);
        const sealed = painted ? adoptBrokerCandle({ ...painted, close: bar.close }, bar) : bar;
        for (const piece of releaseAfterClose(chartTime, { ...sealed, time: chartTime }, pendingNext)) {
          pushBar(piece);
        }
        pendingNext = null;
        clearSeal();
        return;
      }
      // A broker bar for a candle we already closed. If that candle does not
      // match, reload history. Do not paint its close onto the candle that is
      // forming now — that pinned the live price back to the old wick.
      // The 15m spike is hours behind the candle that is forming. The last
      // two bars are not enough: the book from history is what we compare.
      if (!daily && chartTime > 0 && bar.time > 0 && bar.time < chartTime && bar.high > bar.low) {
        const booked = this.brokerBooks.get(tailKey)?.get(bar.time) ?? paintedByTime.get(bar.time);
        if (booked && candleDrifted(booked, bar)) {
          this.requestResync(symbol, resKey, resetIfSubscribed);
          return;
        }
        if (chartTime - bar.time <= step * 2 && paintedByTime.has(bar.time)) return;
      }
      const known = this.seriesTail.get(tailKey) ?? 0;
      // History can arrive after the first tick. Follow it only when it is
      // not behind a candle the library has already accepted.
      if (known > 0 && (chartTime === 0 || known < chartTime) && (lastSent === 0 || known >= lastSent)) {
        chartTime = known;
        const head = this.seriesHead.get(tailKey);
        forming = head && head.time === known ? { ...head } : null;
      }
      const wall = wallBucket();
      const nowSec = brokerNowSec();
      // The provider already chose the broker bucket (session open for 2H–1D,
      // UTC for the rest). A stamp past the broker clock is the next candle
      // arriving early; painting it stuck every later price on that false bar.
      let target = Number.isFinite(bar.time) && bar.time > 0 ? bar.time : wall;
      // Stay on the open candle until its window ends. Pinning a candle that
      // already closed hides the price-scale countdown.
      if (
        !daily &&
        !brokerClockReady() &&
        chartTime > 0 &&
        chartTime + step > Math.floor(Date.now() / 1000)
      ) {
        target = chartTime;
      }
      if (!daily && target > nowSec) target = wall;
      if (!daily && chartTime <= 0 && target < wall) target = wall;
      if (chartTime > 0 && target !== chartTime) {
        const delta = target - chartTime;
        if (delta < 0 || (delta > 0 && delta < step)) target = chartTime;
        else if (!daily && delta > step) {
          const fillSeconds = step < 60 && delta <= step * 3;
          if (!fillSeconds) {
            this.reportGap(symbol, resKey, chartTime, target, step, resetIfSubscribed);
            // The forming candle is the one open on the clock. Holding the
            // expired history bar leaves the countdown with nothing to draw.
            if (target !== wall) target = chartTime;
          }
        }
      }
      if (!forming || forming.time !== target) {
        const open =
          forming && target - forming.time <= step * 2 && target >= forming.time
            ? forming.close
            : bar.time === target
              ? bar.open
              : price;
        forming = {
          time: target,
          open,
          high: Math.max(bar.high, open, price),
          low: Math.min(bar.low, open, price),
          close: price,
          volume: bar.volume,
        };
      } else if (bar.time !== target) {
        // A late quote, or a stamp we refused to turn into its own candle.
        // Follow the price. Do not import that other bucket's wick.
        forming = {
          time: target,
          open: forming.open,
          high: Math.max(forming.high, price),
          low: Math.min(forming.low, price),
          close: price,
          volume: forming.volume,
        };
      } else {
        const adopted = adoptBrokerCandle({ ...forming, close: price }, { ...bar, close: price });
        forming = {
          ...adopted,
          time: target,
          volume: Math.max(forming.volume, bar.volume),
        };
      }
      // Seconds history can end one bucket early, and the library drops a bar
      // that skips ahead. Minute charts must not be filled: copying the close
      // across a missing afternoon is the flat line on 30m.
      if (step < 60 && chartTime > 0 && forming.time > chartTime + step) {
        let cursor = chartTime + step;
        let guard = 0;
        while (cursor < forming.time && guard < 3) {
          pushBar({
            time: cursor,
            open: price,
            high: price,
            low: price,
            close: price,
            volume: 0,
          });
          cursor += step;
          guard += 1;
        }
      }
      if (
        !daily &&
        !multiMonth &&
        step >= 60 &&
        chartTime > 0 &&
        forming.time > chartTime &&
        forming.time - chartTime <= step * 2
      ) {
        holdNext(forming);
        return;
      }
      pushBar(forming);
    });

    let auditStopped = false;
    let auditTimer = 0;
    const scheduleAudit = (delay: number) => {
      auditTimer = globalThis.setTimeout(() => {
        if (auditStopped || this.replayActive) return;
        void this.auditBrokerBook(symbol, resKey, step, resetIfSubscribed);
        scheduleAudit(90_000);
      }, delay);
    };
    // 1m through 12h. Daily already uses the session open. A chart left open
    // through a spike keeps the live wick until this reload.
    if (!exactBroker && typeof globalThis.window !== "undefined" && step >= 60 && step < 86_400 && !multiMonth) {
      scheduleAudit(25_000);
    }

    this.subscriptions.set(listenerGuid, () => {
      subscribed = false;
      auditStopped = true;
      globalThis.clearTimeout(auditTimer);
      clearSeal();
      pendingNext = null;
      initialExact.clear();
      if(flushTimer!=null)globalThis.clearTimeout(flushTimer);
      flushTimer=null;
      const waiters=this.exactSeedWaiters.get(paneSeedKey);
      waiters?.delete(flushInitial);
      if(waiters?.size===0)this.exactSeedWaiters.delete(paneSeedKey);
      unsubscribe();
      this.barSubs.delete(listenerGuid);
    });
  }

  /** Closed candles on screen versus the broker page. One mismatch reloads the pane. */
  private async auditBrokerBook(
    symbol: SymbolInfo,
    resolution: string,
    step: number,
    resetCache: (() => void) | undefined,
  ): Promise<void> {
    if (this.replayActive) return;
    const key = `${symbol.exchange}:${symbol.ticker}|${resolution}`;
    const book = this.brokerBooks.get(key);
    if (!book || book.size < 8) return;
    const nowSec = Math.floor(Date.now() / 1000);
    let fresh: Bar[] = [];
    try {
      const result = await this.marketData.fetchHistory(symbol, resolution, {
        from: 0,
        to: nowSec + 60,
        countBack: Math.min(500, Math.max(book.size, 80)),
      });
      fresh = this.closeBarHoles(symbol, resolution, result.bars);
    } catch {
      return;
    }
    const wall = liveBarOpen(symbol, resolution, brokerNowSec(), step);
    if (!closedBookDrifted(book, fresh, wall)) return;
    this.requestResync(symbol, resolution, resetCache);
  }

  private noteBrokerBook(key: string, bars: readonly Bar[]): void {
    const book = this.brokerBooks.get(key) ?? new Map<number, Bar>();
    for (const bar of bars) book.set(bar.time, bar);
    this.brokerBooks.set(key, book);
  }

  private noteBrokerBar(key: string, bar: Bar): void {
    const book = this.brokerBooks.get(key) ?? new Map<number, Bar>();
    book.set(bar.time, bar);
    this.brokerBooks.set(key, book);
  }

  unsubscribeBars(listenerGuid: string): void {
    this.subscriptions.get(listenerGuid)?.();
    this.subscriptions.delete(listenerGuid);
    this.barSubs.delete(listenerGuid);
  }

  getQuotes(
    symbols: string[],
    onDataCallback: (data: Array<{ s: "ok" | "error"; n: string; v: Record<string, number> }>) => void,
    onErrorCallback: (reason: string) => void,
  ): void {
    void this.pullQuotes(symbols)
      .then(onDataCallback)
      .catch((error: unknown) => onErrorCallback(error instanceof Error ? error.message : String(error)));
  }

  subscribeQuotes(
    symbols: string[],
    fastSymbols: string[],
    onRealtimeCallback: (data: Array<{ s: "ok" | "error"; n: string; v: Record<string, number> }>) => void,
    listenerGUID: string,
  ): void {
    this.unsubscribeQuotes(listenerGUID);
    void fastSymbols;
    void symbols;
    void onRealtimeCallback;
    void listenerGUID;
  }

  unsubscribeQuotes(listenerGUID: string): void {
    const timer = this.quoteTimers.get(listenerGUID);
    if (timer) clearInterval(timer);
    this.quoteTimers.delete(listenerGUID);
  }

  getServerTime(callback: ServerTimeCallback): void {
    // Demo/replay: use the advancing replay clock so candle countdown works.
    if (this.replayActive) {
      const clock = this.replayClockSec ?? this.replayCutoffSec;
      if (clock != null && Number.isFinite(clock)) {
        callback(Math.floor(clock));
        return;
      }
    }
    // The library stores this offset once and draws no countdown until it
    // arrives. The clock is this host's Date header, so it is ready at once.
    // A two-second wait on the Iran history URL made the library give up.
    if (brokerClockReady()) {
      callback(brokerNowSec());
      return;
    }
    let reported = false;
    const report = () => {
      if (reported) return;
      reported = true;
      callback(brokerNowSec());
    };
    globalThis.setTimeout(report, 700);
    void ensureBrokerClock().finally(report);
  }

  dispose(): void {
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
    this.exactPaneSeeds.clear();
    this.exactSeedWaiters.clear();
    for (const timer of this.quoteTimers.values()) clearInterval(timer);
    this.quoteTimers.clear();
  }

  private async pullQuotes(
    symbols: string[],
  ): Promise<Array<{ s: "ok" | "error"; n: string; v: Record<string, number> }>> {
    // Last price comes from the live bar (TradingView quote socket). The HTTP
    // forex snapshot lags that feed and was dragging the price line behind TV.
    return symbols.map((n) => ({ s: "error" as const, n, v: {} }));
  }

  /* ── internals ─────────────────────────────────────────────────────── */

  /**
   * The library treats every request as covering [from, to) and asks for the
   * next page before `from`. Providers return the newest `countBack` bars
   * before `to`, so anything between `from` and that page was never loaded
   * and stayed a hole until reload. Keep paging back until `from` is reached.
   * The first paint returns its page immediately. Waiting on the extra pages
   * left the chart blank for the whole walk on a slow link; scrolling still
   * covers the range.
   */
  private async fetchCovering(
    symbol: SymbolInfo,
    resolution: string,
    range: { from: number; to: number; countBack: number },
    firstPaint = false,
  ) {
    const first = await this.marketData.fetchHistory(symbol, resolution, range);
    if (
      firstPaint ||
      symbol.exchange.toUpperCase() === "TSE" ||
      range.from <= 0 ||
      first.bars.length === 0
    ) {
      return first;
    }
    const step = barStep(resolution);
    let bars = [...first.bars].sort((a, b) => a.time - b.time);
    for (let page = 0; page < MAX_COVER_PAGES; page += 1) {
      const oldest = bars[0]!.time;
      if (oldest - step < range.from) break;
      const missing = Math.ceil((oldest - range.from) / step);
      let older: readonly Bar[] = [];
      try {
        const result = await this.marketData.fetchHistory(symbol, resolution, {
          from: range.from,
          to: oldest,
          countBack: Math.min(Math.max(missing, range.countBack || 300), COVER_PAGE_BARS),
        });
        older = result.bars.filter((bar) => bar.time < oldest);
      } catch {
        older = [];
      }
      if (older.length === 0) break;
      bars = [...older, ...bars].sort((a, b) => a.time - b.time);
    }
    return { ...first, bars };
  }

  /**
   * Real candles only. Duplicate timestamps collapse. Empty minutes are not filled.
   */
  private closeBarHoles(symbol: SymbolInfo, resolution: string, bars: readonly Bar[]): Bar[] {
    return presentCandleSeries(symbol, resolution, bars, barStep(resolution));
  }

  private tsePackKey(symbol: SymbolInfo, resolution: string): string {
    return `${symbol.exchange}:${symbol.ticker}|${resolution}`;
  }

  /**
   * Place the bars we actually have next to each other. Missing TSETMC
   * minutes and holidays are not filled with flat candles.
   */
  private packTseBars(
    symbol: SymbolInfo,
    resolution: string,
    bars: readonly Bar[],
    periodParams: PeriodParams,
  ): Bar[] {
    const step = barStep(resolution);
    const key = this.tsePackKey(symbol, resolution);
    const prev = this.tsePacks.get(key);
    // One timeline for every page. Replacing the series on each first request
    // anchored an older page to an old date and left a hole before the newest page.
    const known = prev && prev.step === step ? prev.real : [];
    const series = packNewestWindow([...known, ...bars], step);
    this.tsePacks.set(key, series.packed.length > 0 ? series : emptyTseSeries(step));
    const countBack = Math.max(periodParams.countBack || 300, 1);
    const to = asUnixSec(periodParams.to, Number.POSITIVE_INFINITY);
    return slicePacked(series, to, countBack, Boolean(periodParams.firstDataRequest));
  }

  private packTseLive(symbol: SymbolInfo, resolution: string, bar: Bar, step: number): Bar {
    const key = this.tsePackKey(symbol, resolution);
    const prev = this.tsePacks.get(key) ?? emptyTseSeries(step);
    const next = appendLive(prev.step === step ? prev : emptyTseSeries(step), bar);
    this.tsePacks.set(key, next.series);
    return next.packed;
  }

  private requireSymbol(symbolInfo: LibrarySymbolInfo): SymbolInfo {
    const ticker = normalizeTicker(stripExchange(symbolInfo.ticker ?? symbolInfo.name));
    const exchange = symbolInfo.exchange || parseExchangePrefix(symbolInfo.ticker ?? symbolInfo.name);
    const exact = exchange ? this.symbols.findByTicker(ticker,exchange) : undefined;
    if(this.replayActive&&(!exact||!exchange))throw new Error(`Exact replay symbol unavailable: ${ticker}`);
    const symbol=exact??this.symbols.findByTicker(ticker);
    if (!symbol) throw new Error(`Unknown symbol: ${ticker}`);
    return symbol;
  }

  private toLibrarySymbolInfo(symbol: SymbolInfo): LibrarySymbolInfo {
    const native = this.marketData.describe(symbol).nativeIntervals;
    const exchange = symbol.exchange.toUpperCase();
    const iran = exchange === "IRAN" || exchange === "TGJU";
    const tse = exchange === "TSE";
    const hasIntraday = native.some((iv) => parseInterval(iv).unit === "minutes");
    // Any feed that can serve 1m can synthesize 5S (Yahoo / cp / Binance / Germany).
    // TSE has no sub-minute tape worth streaming. Advertising seconds would
    // synthesize a fake series and keep the chart busier than the cash session.
    const hasSeconds =
      !tse && (native.some((iv) => parseInterval(iv).unit === "seconds") || hasIntraday);
    const sessionOpen = isMarketSessionOpen(symbol);
    const adjusted = tse && !symbol.ticker.endsWith(".U");
    return {
      // Iran / TSE: show the Persian title in the legend.
      name: iran || tse ? symbol.name : symbol.ticker,
      ticker: `${symbol.exchange}:${symbol.ticker}`,
      description: iran ? symbol.ticker : tse ? (adjusted ? "تعدیل‌شده" : "تعدیل‌نشده") : symbol.name,
      ...(iran
        ? { listed_exchange: "Forge Plus" }
        : tse
          ? { listed_exchange: "TSETMC" }
          : { listed_exchange: symbol.exchange }),
      type: symbol.type,
      // The real session. 24x7 made the library open a new candle on
      // Saturday and Sunday while the metal and FX books were closed.
      session: symbol.session,
      timezone: symbol.timezone as Timezone,
      exchange: symbol.exchange,
      format: "price",
      minmov: 1,
      pricescale: 10 ** symbol.pricePrecision,
      currency_code: quoteCurrency(symbol),
      original_currency_code: quoteCurrency(symbol),
      has_seconds: hasSeconds,
      seconds_multipliers: hasSeconds ? SECONDS_MULTIPLIERS : [],
      has_intraday: hasIntraday,
      intraday_multipliers: hasIntraday ? INTRADAY_MULTIPLIERS : [],
      has_daily: true,
      daily_multipliers: ["1"],
      has_weekly_and_monthly: true,
      weekly_multipliers: ["1"],
      monthly_multipliers: ["1", "3", "6", "12"],
      // Never invent empty candles — flats looked worse than sparse Faraz history.
      // Overnight Iran gaps collapse via SESSION_IRAN_GOLD instead.
      has_empty_bars: false,
      supported_resolutions: SUPPORTED_RESOLUTIONS,
      volume_precision: symbol.type === "crypto" ? 3 : 0,
      visible_plots_set: "ohlcv",
      // Keep streaming whenever we can serve historical intraday/seconds.
      // `endofday` made the library skip history loads on weekends, which
      // emptied every timeframe while the book was closed. The real session
      // string is what stops a new candle from opening.
      data_status:
        this.replayActive || sessionOpen || hasSeconds || hasIntraday ? "streaming" : "endofday",
    };
  }
}
