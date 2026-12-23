/** Pane-scoped OHLC export cache. Never lend one broker/pane/replay's bars to another. */
import type { IChartWidgetApi } from "@/infrastructure/tradingview";
import { barsFromChartExport, type OrcaBar } from "@/features/pine/orca-runtime";
import { isTfSwitching } from "@/infrastructure/market-data/history-page";
import { resolvedDrawingSymbol } from "@/infrastructure/tradingview/local-save-load-adapter";
import { replayClosedAt } from "@/infrastructure/tradingview/replay-context";

export const STUDY_MAX_BARS = 1_200;
export const STUDY_DEBOUNCE_MS = 280;
export const STUDY_PRESENCE_POLL_MS = 5_000;
export const STUDY_LIVE_REFRESH_MS = 90_000;
export const STUDY_PAINT_MUTE_MS = 900;
const EXPORT_TTL_MS = 1_800;

export interface StudyReplayContext {
  active: boolean;
  cutoff: number | null;
  resolution: string;
  cursor: number;
  phase: string;
  formProgress: number;
  closeAt?:number|null;
  datafeedKey?:string;
}
type Entry = { key: string; epoch: number; cached?: { bars: OrcaBar[]; at: number }; inflight?: Promise<OrcaBar[]> };
let entries = new WeakMap<IChartWidgetApi, Entry>();
let globalEpoch = 0;
const replayContexts = new WeakMap<IChartWidgetApi, () => StudyReplayContext>();
const advanceSubscribers = new WeakMap<IChartWidgetApi, Set<() => void>>();
export function subscribeStudyReplayAdvance(chart: IChartWidgetApi, callback: () => void): () => void {
  const handlers = advanceSubscribers.get(chart) ?? new Set();
  handlers.add(callback); advanceSubscribers.set(chart, handlers);
  return () => { handlers.delete(callback); };
}
export function notifyStudyReplayAdvance(chart: IChartWidgetApi): void {
  invalidateChartExportCache(chart);
  for (const fn of advanceSubscribers.get(chart) ?? []) fn();
}


export function bindChartStudyReplayContext(chart: IChartWidgetApi, read: () => StudyReplayContext): void {
  replayContexts.set(chart, read);
  invalidateChartExportCache(chart);
}
export function unbindChartStudyReplayContext(chart: IChartWidgetApi): void {
  replayContexts.delete(chart);
  invalidateChartExportCache(chart);
}

export function invalidateChartExportCache(chart?: IChartWidgetApi): void {
  if (chart) entries.delete(chart);
  else { entries = new WeakMap(); globalEpoch++; }
}

function context(chart: IChartWidgetApi): { key: string; closeAt?: number } | null {
  try {
    const symbol = resolvedDrawingSymbol(chart);
    const interval = String(chart.resolution());
    if (!symbol || !interval) return null;
    const replay = replayContexts.get(chart)?.();
    if (!replay?.active) return { key: JSON.stringify([symbol, interval, "live"]) };
    if (replay.cutoff == null || !Number.isFinite(replay.cutoff) || replay.phase === "selecting" || (replay.datafeedKey!=null && replay.closeAt==null)) return null;

    return {
      key: JSON.stringify([symbol, interval, "replay", replay.cutoff, replay.cursor, replay.resolution, replay.phase, replay.formProgress > 0,replay.datafeedKey]),
      // The cutoff represents the last committed driver's candle open.
      // Never use a full higher-TF candle whose close lies after that candle.
      closeAt: replay.closeAt??replayClosedAt(replay.cutoff,replay.resolution),
    };
  } catch { return null; }
}

function sanitizeBars(rows: OrcaBar[], interval: string, closeAt?: number): OrcaBar[] {

  const byTime = new Map<number, OrcaBar>();
  for (const bar of rows) {
    if (![bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) ||
        bar.time <= 0 || bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) ||
        bar.high < bar.low) continue;
    if (closeAt != null && replayClosedAt(bar.time,interval) > closeAt) continue;
    byTime.set(bar.time, bar);
  }
  return [...byTime.values()].sort((a,b)=>a.time-b.time).slice(-5_000);
}

export async function exportChartBarsCached(chart: IChartWidgetApi, maxBars = STUDY_MAX_BARS): Promise<OrcaBar[]> {
  const limit = Math.max(200, Math.min(5_000, Math.floor(maxBars)));
  const current = context(chart);
  if (!current) return [];
  let entry = entries.get(chart);
  if (!entry || entry.key !== current.key || entry.epoch !== globalEpoch) {
    entry = { key: current.key, epoch: globalEpoch };
    entries.set(chart, entry);
  }
  const exact = entry;
  const slice = (bars: OrcaBar[]) => bars.slice(-limit).map(bar=>({...bar}));
  const stillCurrent = () => entries.get(chart) === exact && context(chart)?.key === exact.key;
  if (exact.cached && Date.now() - exact.cached.at < EXPORT_TTL_MS) return slice(exact.cached.bars);
  // During a switch only the *same* chart+broker+TF cache is allowed; if
  // there is no exact current-context cache, wait for the chart to settle.
  if (isTfSwitching()) return stillCurrent() && exact.cached ? slice(exact.cached.bars) : [];
  if (!exact.inflight) {
    const interval = String(chart.resolution());
    exact.inflight = (async () => {
      try {
        // Yield first so even a synchronous native throw clears the installed promise.
        const exported = await Promise.resolve().then(()=>chart.exportData({ includeTime: true, includeSeries: true, includedStudies: [] }));
        if (!stillCurrent()) return [];
        const bars = sanitizeBars(barsFromChartExport(exported), interval, current.closeAt);
        if (stillCurrent() && bars.length) exact.cached = { bars, at: Date.now() };
        return bars;
      } catch {
        // A failed/late export is not substitute OHLC.
        return [];
      } finally { exact.inflight = undefined; }
    })();
  }
  const bars = await exact.inflight;
  return stillCurrent() ? slice(bars) : [];
}
