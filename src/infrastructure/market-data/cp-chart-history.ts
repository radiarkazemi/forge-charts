import { intervalSeconds, parseInterval, type Bar, type BarRange, type Interval } from "@/domain";
import { buildUrl, fetchJson } from "../http/fetch-json";
import { aggregateMonthBars } from "./calendar-bars";
import { aggregateSessionBars, onSessionGrid } from "./broker-session";
import { historyFetchLimit, historyTimeoutMs, MULTI_MONTH_BARS } from "./history-page";

/** VPS cp_fetcher chart_ws HTTP (nginx `/crypto-chart/` → :8003). */
const CHART_HISTORY_BASE = "/crypto-chart/history";
const REQUEST_TIMEOUT_MS = 22_000;

/** Target depths for TradingView scroll-back (as many as Mongo can serve). */
export function targetHistoryDepth(interval: Interval): number {
  const { unit, count } = parseInterval(interval);
  // Keep first pages modest — TV left-scroll pages more. Huge limits + on-read
  // expand starved the 2GB VPS (504s on /crypto-chart/history).
  // Seconds need depth for 10S charts + Bar Replay densify from 1S.
  if (unit === "seconds") return 20_000;
  if (unit === "minutes" && count === 1) return 20_000;
  if (unit === "minutes" && count === 5) return 10_000;
  return 5_000;
}

/**
 * Map a TV interval onto a native Mongo parent + group multiplier.
 * Other TFs are created by aggregating existing 1m / 1h / 1d candles.
 */
export function mongoHistoryPlan(interval: Interval): { timeframe: "1m" | "1h" | "1d"; group: number } | null {
  const { unit, count } = parseInterval(interval);
  if (unit === "seconds") return null;
  if (unit === "minutes") {
    if (count === 60) return { timeframe: "1h", group: 1 };
    if (count > 60 && count % 60 === 0) return { timeframe: "1h", group: count / 60 };
    if (count >= 1 && count <= 720) return { timeframe: "1m", group: count };
    return null;
  }
  if (unit === "days" && count === 1) return { timeframe: "1d", group: 1 };
  if (unit === "weeks" && count === 1) return { timeframe: "1d", group: 7 };
  if (unit === "months" && count === 1) return { timeframe: "1d", group: 30 };
  // 3M / 6M / 12M are rolled onto calendar quarters here, not 90-day epoch buckets.
  if (unit === "months") return { timeframe: "1d", group: 1 };
  if (unit === "days" || unit === "weeks" || unit === "months") {
    const step = intervalSeconds(interval);
    const group = Math.max(1, Math.round(step / 86_400));
    return { timeframe: "1d", group };
  }
  return null;
}

interface ChartHistoryResponse {
  symbol?: string;
  parent?: string;
  timeframe?: string;
  group?: number;
  count?: number;
  bars?: unknown[];
  detail?: string;
}

function parsePackedBar(row: unknown): Bar | null {
  if (!Array.isArray(row) || row.length < 5) return null;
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

const NY = "America/New_York";

function nyClock(timeSec: number): { year: number; month: number; day: number; hour: number } {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: NY,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(new Date(timeSec * 1000));
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  let hour = pick("hour");
  if (hour === 24) hour = 0;
  return { year: pick("year"), month: pick("month"), day: pick("day"), hour };
}

/** UTC instant of `hour:00` on a New York calendar day, DST-aware. */
function utcAtNewYork(year: number, month: number, day: number, hour: number): number {
  const desired = Date.UTC(year, month - 1, day, hour, 0, 0);
  const guess = Math.floor(desired / 1000);
  const got = nyClock(guess);
  const gotAsUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, 0, 0);
  return Math.floor((desired - (gotAsUtc - desired)) / 1000);
}

/**
 * Snap a daily bar onto a New York session open.
 *
 * FX majors open at 17:00. FOREXCOM gold opens at 18:00, so a 17:00 stamp
 * lands in the daily break and the candle shows on the previous day.
 * The hour follows daylight time, so summer and winter stay one candle.
 */
export function alignFxSessionDailyTime(timeSec: number, openHour = 17): number {
  const ny = nyClock(timeSec);
  let year = ny.year;
  let month = ny.month;
  let day = ny.day;
  if (ny.hour < openHour) {
    const prev = new Date(Date.UTC(year, month - 1, day) - 86_400_000);
    year = prev.getUTCFullYear();
    month = prev.getUTCMonth() + 1;
    day = prev.getUTCDate();
  }
  return utcAtNewYork(year, month, day, openHour);
}

/** Dedupe daily bars onto one session open (last write wins). */
export function alignFxDailyBars(bars: readonly Bar[], openHour = 17): Bar[] {
  const byTime = new Map<number, Bar>();
  for (const bar of bars) {
    const time = alignFxSessionDailyTime(bar.time, openHour);
    byTime.set(time, { ...bar, time });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Deep OHLC from VPS Mongo via chart_ws — derived TFs aggregated from base candles.
 * `before` (= exclusive `range.to`) enables TradingView left-scroll paging.
 */
export async function fetchCpChartHistory(
  apiSymbol: string,
  interval: Interval,
  range: BarRange,
  options?: {
    /** The chart's broker. The server reads that broker's book. */
    readonly exchange?: string;
    readonly fxSession?: boolean;
    readonly sessionOpen?: number;
    readonly dailyOpenHour?: number;
    /** Cap a dead history host. The price API answers when this one does not. */
    readonly timeoutMs?: number;
  },
): Promise<Bar[]> {
  const plan = mongoHistoryPlan(interval);
  if (!plan) throw new Error(`cp-chart-history: unsupported interval ${interval}`);

  const parsed = parseInterval(interval);
  if (parsed.unit === "months" && parsed.count > 1) {
    const periods = Math.min(MULTI_MONTH_BARS, Math.max(4, range.countBack));
    const dailyNeed = Math.min(900, Math.max(120, parsed.count * 31 * periods));
    const daily = await fetchCpChartHistory(
      apiSymbol,
      "1D",
      { ...range, countBack: dailyNeed },
      options,
    );
    const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
    const rolled = aggregateMonthBars(daily, parsed.count).filter((bar) => bar.time < before);
    if (!rolled.length) return [];
    return rolled.slice(-Math.max(range.countBack, 1));
  }

  const target = targetHistoryDepth(interval);
  const limit = Math.min(target, historyFetchLimit(range.countBack, intervalSeconds(interval)));

  // Pass TV interval so the server can resolve parent+group (and still accept explicit group).
  const before = range.to > 0 ? range.to : Number.POSITIVE_INFINITY;
  const sessionOpen = options?.sessionOpen;
  const sessionStep = plan.timeframe === "1h" && plan.group > 1 && sessionOpen != null ? plan.group * 3600 : 0;
  const url = buildUrl(CHART_HISTORY_BASE, {
    symbol: apiSymbol.toLowerCase(),
    interval,
    timeframe: plan.timeframe,
    group: plan.group,
    limit,
    before: range.to > 0 ? range.to : undefined,
    session: sessionStep > 0 ? sessionOpen : undefined,
    exchange: options?.exchange || undefined,
  });

  const json = await fetchJson<ChartHistoryResponse>(url, {
    timeoutMs: Math.min(options?.timeoutMs ?? REQUEST_TIMEOUT_MS, historyTimeoutMs(limit)),
  });
  if (json.detail) throw new Error(json.detail);

  let bars = (json.bars ?? [])
    .map(parsePackedBar)
    .filter((b): b is Bar => b !== null)
    .filter((b) => b.time < before)
    .sort((a, b) => a.time - b.time);

  // A history process that still rolls on UTC midnight returns bars whose open
  // is not on this broker's grid. Rebuild those from the 1h series here.
  if (sessionStep > 0 && sessionOpen != null && bars.length > 0 && !onSessionGrid(bars, sessionStep, sessionOpen)) {
    const parentLimit = Math.min(8_000, Math.max(limit * plan.group, limit));
    const parentUrl = buildUrl(CHART_HISTORY_BASE, {
      symbol: apiSymbol.toLowerCase(),
      interval: "60",
      timeframe: "1h",
      group: 1,
      limit: parentLimit,
      before: range.to > 0 ? range.to : undefined,
      exchange: options?.exchange || undefined,
    });
    const parentJson = await fetchJson<ChartHistoryResponse>(parentUrl, {
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, historyTimeoutMs(parentLimit)),
    });
    if (!parentJson.detail) {
      const parents = (parentJson.bars ?? [])
        .map(parsePackedBar)
        .filter((b): b is Bar => b !== null)
        .filter((b) => b.time < before)
        .sort((a, b) => a.time - b.time);
      if (parents.length) {
        bars = aggregateSessionBars(parents, sessionStep, sessionOpen).filter((b) => b.time < before);
      }
    }
  }

  // FX/metals only. Snapping crypto (and equities) onto 22:00 UTC while the
  // live feed stays on midnight UTC painted a second daily candle.
  if (options?.fxSession && plan.timeframe === "1d" && plan.group === 1 && options.dailyOpenHour != null) {
    bars = alignFxDailyBars(bars, options.dailyOpenHour).filter((b) => b.time < before);
  }

  if (!bars.length) return [];
  return bars.slice(-Math.max(range.countBack, 1));
}
