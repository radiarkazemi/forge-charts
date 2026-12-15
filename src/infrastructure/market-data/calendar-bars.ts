import type { Bar } from "@/domain";

const DAY = 86_400;
const WEEK = 604_800;
const MONTH = 2_592_000;
/** 1970-01-05, the first Monday, so multi-week groups do not start on Thursday. */
const FIRST_MONDAY = 4 * DAY;

/**
 * New York calendar date of a session stamp.
 * A bar at or after 17:00 New York belongs to the next date: Sunday 18:00
 * is Monday's gold session, and Sunday 17:00 is Monday's FX session.
 * A bar already at 00:00 UTC stays on that UTC date, because midnight UTC
 * is the previous evening in New York and the next date is the same day.
 */
function tradingDayStart(timeSec: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timeSec * 1000));
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  let hour = pick("hour");
  if (hour === 24) hour = 0;
  let year = pick("year");
  let month = pick("month");
  let day = pick("day");
  if (hour >= 17) {
    const next = new Date(Date.UTC(year, month - 1, day) + DAY * 1000);
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  return Math.floor(Date.UTC(year, month - 1, day) / 1000);
}

/**
 * Time the charting library expects for a daily, weekly, or monthly bar:
 * 00:00 UTC of the trading day, the Monday of that week, or the first of
 * that month. Intraday stamps are unchanged. Session-open stamps (17:00 or
 * 18:00 New York) move onto the trading day they open, so a July candle
 * stamped June 30 does not leave July empty.
 */
export function chartPeriodOpen(timeSec: number, stepSec: number): number {
  if (!Number.isFinite(timeSec) || !(stepSec >= DAY)) return timeSec;
  const day = tradingDayStart(timeSec);
  if (stepSec < WEEK) return day;
  if (stepSec < MONTH) {
    const weekday = new Date(day * 1000).getUTCDay();
    const back = (weekday + 6) % 7;
    return day - back * DAY;
  }
  const span = Math.max(1, Math.round(stepSec / MONTH));
  const date = new Date(day * 1000);
  const startMonth = Math.floor(date.getUTCMonth() / span) * span;
  return Math.floor(Date.UTC(date.getUTCFullYear(), startMonth, 1) / 1000);
}

/**
 * First UTC instant of the calendar bucket that contains `timeSec`.
 * 3 months → Jan/Apr/Jul/Oct. 6 months → Jan/Jul. 12 months → 1 January.
 */
export function alignMonthBar(timeSec: number, months: number): number {
  const span = Math.max(1, Math.min(12, Math.floor(months)));
  const date = new Date(timeSec * 1000);
  const month0 = date.getUTCMonth();
  const startMonth = Math.floor(month0 / span) * span;
  return Math.floor(Date.UTC(date.getUTCFullYear(), startMonth, 1) / 1000);
}

/**
 * A weekly or monthly candle is stamped at its open and stays the current
 * bar until that period ends. Daily and intraday pages go stale after three
 * hours so a dead feed is replaced by the broker book.
 */
export function seriesStampIsStale(lastOpenSec: number, nowSec: number, stepSec: number): boolean {
  if (!Number.isFinite(lastOpenSec) || !Number.isFinite(nowSec)) return false;
  const step = Math.max(1, stepSec);
  const limit = step >= WEEK ? step + 3 * 3_600 : 3 * 3_600;
  return nowSec - lastOpenSec > limit;
}

/**
 * Roll session dailies into the broker week.
 * The week is the Monday of the New York trading day, so Sunday 17:00/18:00
 * opens the new week. A 7-day epoch bucket starts on Thursday and mixes
 * Friday of one week with Monday of the next.
 */
export function aggregateWeekBars(bars: readonly Bar[], weeks = 1): Bar[] {
  const span = Math.max(1, Math.floor(weeks));
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const out: Bar[] = [];
  let cur: Bar | null = null;
  let bucket = -1;
  for (const bar of sorted) {
    if (!Number.isFinite(bar.time)) continue;
    const monday = chartPeriodOpen(bar.time, WEEK);
    let start = monday;
    if (span > 1) {
      const index = Math.floor((monday - FIRST_MONDAY) / WEEK);
      const grouped = index - ((index % span) + span) % span;
      start = FIRST_MONDAY + grouped * WEEK;
    }
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start };
      continue;
    }
    cur = {
      time: start,
      open: cur.open,
      high: Math.max(cur.high, bar.high),
      low: Math.min(cur.low, bar.low),
      close: bar.close,
      volume: cur.volume + bar.volume,
    };
  }
  if (cur) out.push(cur);
  return out;
}

/** Roll daily (or monthly) candles into calendar quarters, halves, or years. */
export function aggregateMonthBars(bars: readonly Bar[], months: number): Bar[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const out: Bar[] = [];
  let cur: Bar | null = null;
  let bucket = -1;
  for (const bar of sorted) {
    if (!Number.isFinite(bar.time)) continue;
    const start = alignMonthBar(chartPeriodOpen(bar.time, MONTH), months);
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start };
      continue;
    }
    cur = {
      time: start,
      open: cur.open,
      high: Math.max(cur.high, bar.high),
      low: Math.min(cur.low, bar.low),
      close: bar.close,
      volume: cur.volume + bar.volume,
    };
  }
  if (cur) out.push(cur);
  return out;
}
