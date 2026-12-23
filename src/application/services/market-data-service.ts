import {
  intervalSeconds,
  normalizeBars,
  resampleBars,
  type Bar,
  type BarRange,
  type Interval,
  type SymbolInfo,
} from "@/domain";
import type { MarketDataProvider, Unsubscribe } from "../ports";
import { isTfSwitching } from "@/infrastructure/market-data/history-page";
import { exactBrokerEnabled, fetchExactBrokerHistory, subscribeExactBroker } from "@/infrastructure/market-data/exact-broker-live";

export interface HistoryResult {
  readonly bars: Bar[];
  /** Provider that produced the bars. */
  readonly providerId: string;
  readonly isSynthetic: boolean;
}

export interface MarketDataLogger {
  warn(message: string, detail?: unknown): void;
}

/**
 * Resolves market data by walking an ordered chain of providers
 * (Chain of Responsibility). The first provider that supports the symbol and
 * answers successfully wins; the synthetic provider is expected to sit last so
 * the chart is never blank.
 */
function coversRequestedRange(slice: readonly Bar[], range: BarRange, want: number, need: number): boolean {
  if (slice.length < 2) return false;
  const first = slice[0]!.time;
  const last = slice[slice.length - 1]!.time;
  if (last - first < need * want * 0.35) return false;
  if (range.from > 0 && first > range.from + want * 4) return false;
  return true;
}

interface StepSeries {
  readonly bars: Bar[];
  /** Exclusive end of the page these bars came from (unix sec). */
  readonly coverTo: number;
}

/** A rolled candle that starts before the first source bar only holds part of its period. */
function dropPartialHead(rolled: Bar[], firstSourceTime: number): Bar[] {
  if (rolled.length > 0 && rolled[0]!.time < firstSourceTime) return rolled.slice(1);
  return rolled;
}

export class MarketDataService {
  private readonly providers: readonly MarketDataProvider[];
  private readonly logger: MarketDataLogger;
  /** Dedupe parallel getBars (TF switch / quotes vs chart). */
  private readonly inflight = new Map<string, Promise<HistoryResult>>();
  /** Short memory of the last page — Chartix-style; CL also caches in the widget. */
  private readonly memo = new Map<string, { at: number; value: HistoryResult }>();
  /** Per-symbol OHLC by bar step so TF switches never wait on the network. */
  private readonly byStep = new Map<string, StepSeries>();
  private readonly warming = new Set<string>();
  private static readonly ROLL_STEPS = [60, 300, 900, 1_800, 3_600, 7_200, 14_400, 86_400] as const;

  constructor(providers: readonly MarketDataProvider[], logger: MarketDataLogger = console) {
    if (providers.length === 0) throw new Error("MarketDataService requires at least one provider");
    this.providers = providers;
    this.logger = logger;
  }

  private historyKey(symbol: SymbolInfo, interval: Interval, range: BarRange): string {
    const toBucket = range.to > 0 ? Math.floor(range.to / 20) : Math.floor(Date.now() / 20_000);
    return `${symbol.exchange}:${symbol.ticker}|${interval}|${toBucket}|${range.countBack}|${Math.floor(range.from / 3_600)}`;
  }

  /** The provider that would currently serve `symbol` (used for streaming). */
  resolveProvider(symbol: SymbolInfo, interval: Interval): MarketDataProvider {
    const match = this.providers.find((p) => p.supports(symbol, interval));
    if (!match) throw new Error(`No provider supports ${symbol.ticker} @ ${interval}`);
    return match;
  }

  /** Primary provider for `symbol` and the intervals it serves natively. */
  describe(symbol: SymbolInfo): { provider: MarketDataProvider; nativeIntervals: readonly Interval[] } {
    for (const provider of this.providers) {
      const nativeIntervals = provider.nativeIntervals(symbol).filter((iv) => provider.supports(symbol, iv));
      if (nativeIntervals.length > 0) return { provider, nativeIntervals };
    }
    const fallback = this.providers[this.providers.length - 1]!;
    return { provider: fallback, nativeIntervals: fallback.nativeIntervals(symbol) };
  }

  private seriesKey(symbol: SymbolInfo): string {
    return `${symbol.exchange}:${symbol.ticker}`;
  }

  private stepKey(symbol: SymbolInfo, step: number): string {
    return `${this.seriesKey(symbol)}|${step}`;
  }

  /**
   * Only the newest page is kept, for instant timeframe switches. An older
   * page stored here once answered a request for a later stretch, and the
   * chart showed days of missing candles in the middle of 5m and 15m.
   */
  private rememberSeries(symbol: SymbolInfo, interval: Interval, bars: Bar[], range: BarRange): void {
    if (bars.length < 8) return;
    const step = intervalSeconds(interval);
    // 30s history is a path drawn from 1m. Rolling it back into 1m/30m replaced
    // the real candles on the other panes of a multi-chart layout.
    if (step < 60) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const coverTo = range.to > 0 ? range.to : nowSec + 60;
    if (coverTo < nowSec - step) return;
    for (const roll of MarketDataService.ROLL_STEPS) {
      if (roll < step || roll % step !== 0) continue;
      const rolled = roll === step ? bars : dropPartialHead(resampleBars(bars, roll), bars[0]!.time);
      if (rolled.length < 8) continue;
      const key = this.stepKey(symbol, roll);
      const prev = this.byStep.get(key);
      // A short page (the 1m warm-up) must not replace a deeper fresh series.
      const span = (series: readonly Bar[]) => series[series.length - 1]!.time - series[0]!.time;
      if (prev && prev.coverTo >= coverTo - roll && span(prev.bars) > span(rolled) && roll !== step) continue;
      this.byStep.set(key, { bars: rolled.slice(roll === step ? -12_000 : -4_000), coverTo });
    }
  }

  private resampleCached(symbol: SymbolInfo, interval: Interval, range: BarRange): HistoryResult | null {
    const want = intervalSeconds(interval);
    if (want < 60) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    const asked = range.to > 0 ? range.to : nowSec + 60;
    // Scrolling back always reads the feed.
    if (asked < nowSec - want) return null;
    const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
    const need = Math.max(1, range.countBack);
    const minHit = want >= 3_600 ? Math.min(need, 100) : Math.min(need, 24);
    const fresh = (entry: StepSeries | undefined) => entry != null && entry.coverTo >= asked - want;
    const exact = this.byStep.get(this.stepKey(symbol, want));
    if (fresh(exact) && exact!.bars.length >= minHit) {
      const filtered = exact!.bars.filter((b) => b.time < before);
      if (filtered.length >= minHit) {
        const slice = filtered.slice(-need);
        if (!coversRequestedRange(slice, range, want, need)) return null;
        return { bars: slice, providerId: "tf-cache", isSynthetic: false };
      }
    }
    let best: Bar[] | null = null;
    let bestStep = Number.POSITIVE_INFINITY;
    const prefix = `${this.seriesKey(symbol)}|`;
    for (const [key, entry] of this.byStep) {
      if (!key.startsWith(prefix) || !fresh(entry)) continue;
      const step = Number(key.slice(prefix.length));
      if (!Number.isFinite(step) || step < 60 || want < step || want % step !== 0) continue;
      if (step < bestStep && entry.bars.length >= 8) {
        best = entry.bars;
        bestStep = step;
      }
    }
    if (!best) return null;
    const src = bestStep === want ? best : dropPartialHead(resampleBars(best, want), best[0]!.time);
    const filtered = src.filter((b) => b.time < before);
    if (filtered.length < minHit) return null;
    const slice = filtered.slice(-need);
    if (!coversRequestedRange(slice, range, want, need)) return null;
    return { bars: slice, providerId: "tf-cache", isSynthetic: false };
  }

  private warmMinuteHistory(symbol: SymbolInfo): void {
    const key = `${this.seriesKey(symbol)}|1`;
    if (this.warming.has(key)) return;
    if ((this.byStep.get(this.stepKey(symbol, 60))?.bars.length ?? 0) >= 200) return;
    this.warming.add(key);
    const to = Math.floor(Date.now() / 1000) + 60;
    void this.fetchHistory(symbol, "1", { from: 0, to, countBack: 400 }).catch(() => {
      this.warming.delete(key);
    });
  }

  async fetchHistory(symbol: SymbolInfo, interval: Interval, range: BarRange): Promise<HistoryResult> {
    const exact = exactBrokerEnabled(symbol, interval);
    const cachedTf = !exact && range.countBack > 24 ? this.resampleCached(symbol, interval, range) : null;
    if (cachedTf) {
      if (intervalSeconds(interval) > 60 && !isTfSwitching()) this.warmMinuteHistory(symbol);
      return cachedTf;
    }

    const key = this.historyKey(symbol, interval, range);
    const hit = this.memo.get(key);
    const ttl = range.countBack <= 24 ? 4_000 : 12_000;
    if (hit && Date.now() - hit.at < ttl && hit.value.bars.length > 0) {
      return hit.value;
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const run = this.fetchHistoryUncached(symbol, interval, range).then((value) => {
      if (value.bars.length > 0) {
        this.memo.set(key, { at: Date.now(), value });
        if (!exact) {
          this.rememberSeries(symbol, interval, value.bars, range);
          if (intervalSeconds(interval) > 60 && !isTfSwitching()) this.warmMinuteHistory(symbol);
        }
      }
      if (this.memo.size > 64) {
        const oldest = this.memo.keys().next().value;
        if (oldest) this.memo.delete(oldest);
      }
      return value;
    });
    this.inflight.set(key, run);
    try {
      return await run;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async fetchHistoryUncached(
    symbol: SymbolInfo,
    interval: Interval,
    range: BarRange,
  ): Promise<HistoryResult> {
    if (exactBrokerEnabled(symbol, interval)) {
      const bars = await fetchExactBrokerHistory(symbol, interval, range);
      return { bars, providerId: "exact-broker", isSynthetic: false };
    }
    let lastError: unknown = null;
    let sawRealProvider = false;
    let emptyRealId: string | null = null;

    for (const provider of this.providers) {
      if (!provider.supports(symbol, interval)) continue;
      // Never invent demo OHLC for symbols that a real feed owns (e.g. XAUUSD).
      if (provider.isSynthetic && sawRealProvider) {
        this.logger.warn(
          `[market-data] skipping synthetic for ${symbol.ticker} @ ${interval} (real provider failed)`,
          lastError,
        );
        break;
      }
      if (!provider.isSynthetic) sawRealProvider = true;
      try {
        const bars = normalizeBars(await provider.fetchBars(symbol, interval, range));
        // Empty real history must not stop the chain (e.g. missing Mongo → Yahoo).
        // If every real feed is empty (end of paging), return noData — not an error.
        if (bars.length === 0 && !provider.isSynthetic) {
          emptyRealId = provider.id;
          lastError = new Error(`${provider.id}: empty history for ${symbol.ticker} @ ${interval}`);
          this.logger.warn(`[market-data] ${provider.id} empty for ${symbol.ticker} @ ${interval}`);
          continue;
        }
        return { bars, providerId: provider.id, isSynthetic: provider.isSynthetic };
      } catch (error) {
        lastError = error;
        this.logger.warn(`[market-data] ${provider.id} failed for ${symbol.ticker} @ ${interval}`, error);
      }
    }

    if (emptyRealId) {
      return { bars: [], providerId: emptyRealId, isSynthetic: false };
    }

    throw lastError ?? new Error(`No data for ${symbol.ticker} @ ${interval}`);
  }

  subscribe(symbol: SymbolInfo, interval: Interval, onBar: (bar: Bar) => void): Unsubscribe {
    let active = true;
    let unsubscribe: Unsubscribe = () => {};

    try {
      const deliver = (bar: Bar) => { if (active) onBar(bar); };
      unsubscribe = exactBrokerEnabled(symbol, interval)
        ? subscribeExactBroker(symbol, interval, deliver)
        : this.resolveProvider(symbol, interval).subscribeBars(symbol, interval, deliver);
    } catch (error) {
      this.logger.warn(`[market-data] subscribe failed for ${symbol.ticker}`, error);
    }

    return () => {
      active = false;
      unsubscribe();
    };
  }
}
