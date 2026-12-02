import { parseInterval, type Bar, type Interval } from "@/domain";

/**
 * New York open hour for TradingView 2H–12H candles.
 *
 * Measured from each broker's own 4H series (December 2026):
 * metals on FOREXCOM / FXPRO / PEPPERSTONE / CAPITALCOM open at 18:00,
 * OANDA metals open at 17:00, and FX majors open at 17:00 on every book.
 * Pepperstone index CFDs open at 18:00; FOREXCOM and OANDA indices at 17:00.
 * US oil on FOREXCOM is a UTC 4H series, so it is left on the clock grid.
 * Iran and Binance books keep their own clocks.
 */
const FX_MAJORS = new Set([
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
]);

const INDEXES = new Set([
  "NAS100",
  "NAS100USD",
  "NASDAQ",
  "US30",
  "US30USD",
  "DOW",
  "US500",
  "US100",
  "SPX500",
  "SPX500USD",
  "GER40",
  "DE30EUR",
  "DAX",
  "UK100",
  "UK100GBP",
  "FTSE",
  "JPN225",
  "JP225USD",
  "NIKKEI",
  "AUS200",
  "AU200AUD",
  "ASX",
]);

export function brokerIntradayOpenHour(exchange: string, ticker: string): number | null {
  const ex = exchange.toUpperCase();
  const t = ticker.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (ex === "BINANCE" || ex === "TSE" || ex === "IRAN" || ex === "TGJU" || ex === "FARAZ") return null;
  const metal = t === "XAUUSD" || t === "XAU" || t === "GOLD" || t === "XAGUSD" || t === "XAG" || t === "GC1";
  if (metal) return ex === "OANDA" ? 17 : 18;
  if (FX_MAJORS.has(t)) return 17;
  if (INDEXES.has(t)) {
    if (ex === "PEPPERSTONE") return 18;
    if (ex === "FOREXCOM" || ex === "OANDA" || ex === "FXPRO" || ex === "FXCM") return 17;
  }
  return null;
}

/** Hour for a 2H–12H chart. 1H and below stay on clock time; daily has its own snap. */
export function intradaySessionOpenHour(exchange: string, ticker: string, interval: Interval): number | null {
  const { unit, count } = parseInterval(interval);
  if (unit !== "minutes" || count <= 60 || count % 60 !== 0 || count >= 24 * 60) return null;
  return brokerIntradayOpenHour(exchange, ticker);
}

const NY = "America/New_York";

function nyParts(timeSec: number): { year: number; month: number; day: number; hour: number } {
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

function utcAtNewYork(year: number, month: number, day: number, hour: number): number {
  const desired = Date.UTC(year, month - 1, day, hour, 0, 0);
  const guess = Math.floor(desired / 1000);
  const got = nyParts(guess);
  const gotAsUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, 0, 0);
  return Math.floor((desired - (gotAsUtc - desired)) / 1000);
}

/** Snap a unix time onto a broker session grid (DST-aware). */
export function alignSessionBarTime(timeSec: number, stepSec: number, openHour: number): number {
  if (!(stepSec > 0)) return timeSec;
  const ny = nyParts(timeSec);
  let year = ny.year;
  let month = ny.month;
  let day = ny.day;
  if (ny.hour < openHour) {
    const prev = new Date(Date.UTC(year, month - 1, day) - 86_400_000);
    year = prev.getUTCFullYear();
    month = prev.getUTCMonth() + 1;
    day = prev.getUTCDate();
  }
  let origin = utcAtNewYork(year, month, day, openHour);
  if (timeSec < origin) {
    const prev = new Date(Date.UTC(year, month - 1, day) - 86_400_000);
    origin = utcAtNewYork(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate(), openHour);
  }
  const elapsed = timeSec - origin;
  return origin + Math.floor(elapsed / stepSec) * stepSec;
}

export function onSessionGrid(bars: readonly Bar[], stepSec: number, openHour: number): boolean {
  const sample = bars.slice(0, 8);
  if (!sample.length) return true;
  return sample.every((bar) => alignSessionBarTime(bar.time, stepSec, openHour) === bar.time);
}

/** Roll clock-hour (or finer) bars into one session candle. Parents must be time-sorted. */
export function aggregateSessionBars(bars: readonly Bar[], stepSec: number, openHour: number): Bar[] {
  if (stepSec <= 1 || bars.length === 0) return [...bars];
  const out: Bar[] = [];
  let cur: Bar | null = null;
  let bucket = -1;
  for (const bar of bars) {
    const start = alignSessionBarTime(bar.time, stepSec, openHour);
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { time: start, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
        volume: cur.volume + (bar.volume || 0),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}
