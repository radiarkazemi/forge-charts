import type { Bar } from "@/domain";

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

/** Roll daily (or monthly) candles into calendar quarters, halves, or years. */
export function aggregateMonthBars(bars: readonly Bar[], months: number): Bar[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const out: Bar[] = [];
  let cur: Bar | null = null;
  let bucket = -1;
  for (const bar of sorted) {
    if (!Number.isFinite(bar.time)) continue;
    const start = alignMonthBar(bar.time, months);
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
