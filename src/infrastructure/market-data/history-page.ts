import { parseInterval, type Interval } from "@/domain";

/**
 * First-paint bar counts by timeframe. 4H still covers about six months
 * (800 session bars). A ~240 bar cap left weeks of empty time on that axis.
 * Intraday pages stay near one screen: a 1h page of 2,400 bars and a 5m page
 * of 1,800 bars kept the chart blank on a slow link, and the library asks
 * for older bars when the user scrolls.
 */

/** Typical Charting Library first `getBars` for sub-hour charts. */
export const FIRST_HISTORY_PAGE = 240;
/** Extra bars when the user scrolls left. */
export const SCROLL_HISTORY_PAGE = 2_400;
/** 3M / 6M / 12M. A short page is what the chart can open. */
export const MULTI_MONTH_BARS = 12;

/** Nominal length of a 3M / 6M / 12M candle, or null for every other resolution. */
export function multiMonthStep(interval: string): number | null {
  const parsed = parseInterval(interval as Interval);
  if (parsed.unit !== "months" || parsed.count <= 1) return null;
  return parsed.seconds;
}

/** Viewport the chart may show for a multi-month resolution. */
export function multiMonthViewport(
  interval: string,
  nowSec = Math.floor(Date.now() / 1000),
): { from: number; to: number } | null {
  const step = multiMonthStep(interval);
  if (step == null) return null;
  return { from: nowSec - step * MULTI_MONTH_BARS, to: nowSec + 86_400 };
}

/**
 * A multi-month view wider than {@link MULTI_MONTH_BARS} is what froze the chart.
 * Returns the capped viewport, or null when the current one can stay.
 */
export function cappedMultiMonthRange(
  interval: string,
  from: number,
  to: number,
  nowSec = Math.floor(Date.now() / 1000),
): { from: number; to: number } | null {
  const view = multiMonthViewport(interval, nowSec);
  if (!view) return null;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to - from > (view.to - view.from) * 1.25) return view;
  return null;
}

/** One history request may not span more than one multi-month page. */
export function clampMultiMonthRequest(
  stepSec: number,
  from: number,
  to: number,
  countBack: number,
): { from: number; to: number; countBack: number } {
  if (!(stepSec >= 60 * 86_400)) return { from, to, countBack };
  const count = Math.min(MULTI_MONTH_BARS, Math.max(1, Math.floor(countBack) || MULTI_MONTH_BARS));
  const span = count * stepSec;
  const nextFrom = to > from && to - from > span ? to - span : from;
  return { from: nextFrom, to, countBack: count };
}

/** How many bars the first page loads before the chart can paint. */
export function firstHistoryPage(stepSec: number): number {
  // 3M / 6M / 12M. 600 of those bars is more than a century, and the library
  // tries to build every one before the chart can appear.
  if (stepSec >= 60 * 86_400) return MULTI_MONTH_BARS;
  if (stepSec >= 86_400) return 600;
  // ~6 months of a 4h session (about six bars a day).
  if (stepSec >= 14_400) return 800;
  // One month of hourly bars. Deeper history loads when the user scrolls.
  if (stepSec >= 3_600) return 720;
  if (stepSec >= 900) return 400;
  if (stepSec >= 300) return 480;
  if (stepSec >= 60) return 400;
  return FIRST_HISTORY_PAGE;
}

export function historyFetchLimit(countBack: number | undefined, stepSec = 60): number {
  const asked = Math.max(1, Math.floor(Number(countBack) || 300));
  if (asked <= 24) return asked;
  const first = firstHistoryPage(stepSec);
  const want = Math.max(asked, first);
  if (want >= 3_000) return Math.min(want, 5_000);
  return Math.min(want, SCROLL_HISTORY_PAGE);
}

export function historyTimeoutMs(limit: number): number {
  // The product history route is down, so the first paint waits on `/ohlc/`.
  // A 2.5s cutoff returned an empty chart before Yahoo or Binance answered.
  if (limit <= 800) return 8_000;
  if (limit <= 1_500) return 12_000;
  return 20_000;
}

/** Latest visible page (TF switch / first paint) — do not run hole-repair fetches. */
export function isLiveHistoryPage(range: { to: number; countBack: number }): boolean {
  const now = Math.floor(Date.now() / 1000);
  const to = range.to > 0 ? range.to : now;
  return range.countBack <= 3_000 && now - to < 4 * 3_600;
}

let tfSwitchUntil = 0;
export function markTfSwitch(ms = 1_200): void {
  tfSwitchUntil = Math.max(tfSwitchUntil, Date.now() + ms);
}
export function isTfSwitching(): boolean {
  return Date.now() < tfSwitchUntil;
}
