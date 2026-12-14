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
/**
 * Native monthly bars in one request. 2,000 months is 166 years, which is
 * the whole listing of every symbol these brokers carry. 3M, 6M, and 12M
 * are rolled from that series, so the chart does not rebuild them from a
 * short run of daily candles.
 */
export const MONTH_SERIES_BARS = 2_000;
const MONTH_SEC = 30 * 86_400;

/** Bars of this step that cover {@link MONTH_SERIES_BARS} months. 0 below 1M. */
export function monthSeriesBars(stepSec: number): number {
  if (!(stepSec >= MONTH_SEC)) return 0;
  const span = Math.max(1, Math.round(stepSec / MONTH_SEC));
  return Math.max(1, Math.ceil(MONTH_SERIES_BARS / span));
}

/** Nominal length of a 3M / 6M / 12M candle, or null for every other resolution. */
export function multiMonthStep(interval: string): number | null {
  const parsed = parseInterval(interval as Interval);
  if (parsed.unit !== "months" || parsed.count <= 1) return null;
  return parsed.seconds;
}

/**
 * The chart shows whatever monthly history the broker returned.
 * Forcing a 12-bar window is what hid everything before 2024.
 */
export function multiMonthViewport(
  _interval: string,
  _nowSec = Math.floor(Date.now() / 1000),
): { from: number; to: number } | null {
  return null;
}

/** A monthly chart keeps the range the user is looking at. */
export function cappedMultiMonthRange(
  _interval: string,
  _from: number,
  _to: number,
  _nowSec = Math.floor(Date.now() / 1000),
): { from: number; to: number } | null {
  return null;
}

/** Monthly and higher ask for the whole series. Every other resolution stays as requested. */
export function clampMultiMonthRequest(
  stepSec: number,
  from: number,
  to: number,
  countBack: number,
): { from: number; to: number; countBack: number } {
  const full = monthSeriesBars(stepSec);
  if (full <= 0) return { from, to, countBack };
  return { from, to, countBack: full };
}

/** How many bars the first page loads before the chart can paint. */
export function firstHistoryPage(stepSec: number): number {
  const months = monthSeriesBars(stepSec);
  if (months > 0) return months;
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
  const months = monthSeriesBars(stepSec);
  if (months > 0) return months;
  const asked = Math.max(1, Math.floor(Number(countBack) || 300));
  if (asked <= 24) return asked;
  const first = firstHistoryPage(stepSec);
  const want = Math.max(asked, first);
  if (want >= 3_000) return Math.min(want, 5_000);
  return Math.min(want, SCROLL_HISTORY_PAGE);
}

/**
 * An older page has to end at the cutoff the chart already has.
 * Friday's close before Sunday's open is about two days. A page that
 * stops a week earlier is another book, and drawing it leaves a hole.
 */
export function historyPageReaches(lastBarSec: number, endSec: number): boolean {
  if (!Number.isFinite(lastBarSec) || !Number.isFinite(endSec) || endSec <= 0) return true;
  return endSec - lastBarSec <= 4 * 24 * 3_600;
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
