/**
 * Watches Indicators “NY Sweep Setup” and paints the London sweep trades and panel.
 */

import { useEffect, useRef } from "react";
import { useServices } from "@/app/use-services";
import type { EntityId, TradingViewDatafeed } from "@/infrastructure/tradingview";
import { paintOrcaOnChart } from "@/features/pine/orca-runtime";
import type { IctBar } from "@/features/fractal-time/ict-time";
import { scanSweepSetups } from "@/features/fractal-time/sweep-setup";
import {
  SWEEP_SETUP_DEFAULTS,
  computeSweepSetupDraws,
  publishSweepPanel,
  type SweepSetupOptions,
} from "@/features/fractal-time/sweep-runtime";
import { SWEEP_SETUP_STUDY_DEFAULTS } from "./sweep-setup-indicator";
import { liveChartResolution, markChartPaintBusy, studyIsVisible } from "./study-paint-gate";
import type { ChartController } from "./chart-controller";
import { useBoundChartState } from "./study-controller-bind";
import { exportChartBarsCached, STUDY_DEBOUNCE_MS, STUDY_LIVE_REFRESH_MS, STUDY_PAINT_MUTE_MS, STUDY_PRESENCE_POLL_MS } from "./chart-export-cache";

const SETUP_PAGE = 1_000;
const SETUP_OLDER_PAGES = 3;
const SETUP_TTL_MS = 60_000;
const SETUP_OLDER_TTL_MS = 30 * 60_000;
type SetupCache = { at: number; olderAt: number; bars: IctBar[] };
const setupCache = new Map<string, SetupCache>();
const setupInflight = new Map<string, Promise<IctBar[] | null>>();

const toIct = (b: { time: number; open: number; high: number; low: number; close: number }): IctBar => ({
  time: b.time,
  open: b.open,
  high: b.high,
  low: b.low,
  close: b.close,
});

/**
 * About four weeks of five-minute bars for H4 structure and the sweep scan,
 * whatever timeframe the chart shows. Older pages never change, so only the
 * newest page is refetched each minute.
 */
function loadSetupBars(datafeed: TradingViewDatafeed, symbol: string): Promise<IctBar[] | null> {
  const hit = setupCache.get(symbol);
  if (hit && Date.now() - hit.at < SETUP_TTL_MS) return Promise.resolve(hit.bars);
  const running = setupInflight.get(symbol);
  if (running) return running;
  const job = (async () => {
    const newest = (await datafeed.fetchStudyHistory(symbol, "5", SETUP_PAGE)).map(toIct);
    if (!newest.length) return hit?.bars ?? null;
    let older = hit?.bars ?? [];
    let olderAt = hit?.olderAt ?? 0;
    const joined = older.length > 0 && older[older.length - 1]!.time >= newest[0]!.time - 300;
    if (!joined || Date.now() - olderAt > SETUP_OLDER_TTL_MS) {
      const pages: IctBar[][] = [];
      let before = newest[0]!.time;
      for (let i = 0; i < SETUP_OLDER_PAGES; i += 1) {
        const page = (await datafeed.fetchStudyHistory(symbol, "5", SETUP_PAGE, before).catch(() => [])).map(toIct);
        if (!page.length || page[0]!.time >= before) break;
        pages.unshift(page);
        before = page[0]!.time;
      }
      if (pages.length) older = pages.flat();
      olderAt = pages.length === SETUP_OLDER_PAGES ? Date.now() : 0;
    }
    const byTime = new Map<number, IctBar>();
    for (const b of older) byTime.set(b.time, b);
    for (const b of newest) byTime.set(b.time, b);
    const bars = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-6_000);
    setupCache.set(symbol, { at: Date.now(), olderAt, bars });
    return bars;
  })()
    .catch(() => hit?.bars ?? null)
    .finally(() => setupInflight.delete(symbol));
  setupInflight.set(symbol, job);
  return job;
}

function bool(map: Map<string, unknown>, id: string, fallback: boolean): boolean {
  const v = map.get(id);
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : fallback;
  return fallback;
}

export function useSweepSetupStudy(chart: ChartController | null): void {
  const { chart: primaryChart, datafeed } = useServices();
  const { ready, symbol } = useBoundChartState(chart);
  const isPrimaryPane = chart != null && chart === primaryChart;
  const idsRef = useRef<EntityId[]>([]);
  const busyRef = useRef(false);
  const lastKeyRef = useRef("");
  const genRef = useRef(0);
  const muteUntilRef = useRef(0);

  useEffect(() => {
    if (!chart || !ready) return;
    const widget = chart.getWidget();
    const paneChart = chart;
    if (!widget) return;

    let cancelled = false;
    let timer: number | undefined;
    lastKeyRef.current = "";

    const removeAll = (ids: readonly EntityId[]) => {
      for (const id of ids) {
        try {
          paneChart.removeEntity(id);
        } catch {
          /* ignore */
        }
      }
    };
    const clear = () => {
      const ids = idsRef.current;
      idsRef.current = [];
      removeAll(ids);
      if (isPrimaryPane) publishSweepPanel(null);
    };

    const findStudyId = (): EntityId | null => {
      try {
        const studies = widget.activeChart()?.getAllStudies() ?? [];
        const hit = studies.find((s: { name?: string; id?: string | EntityId }) =>
          /ny\s*sweep\s*setup|ForgeSweepSetup@/i.test(`${s.name ?? ""} ${s.id ?? ""}`),
        );
        return (hit?.id as EntityId | undefined) ?? null;
      } catch {
        return null;
      }
    };

    const readOptions = (studyId: EntityId): SweepSetupOptions => {
      const S = SWEEP_SETUP_STUDY_DEFAULTS;
      const map = new Map<string, unknown>();
      try {
        for (const item of widget.activeChart()?.getStudyById(studyId)?.getInputValues() ?? []) map.set(String(item.id), item.value);
      } catch {
        /* defaults */
      }
      const n = Number(map.get("historyTrades"));
      return {
        showToday: bool(map, "showToday", S.showToday),
        showHistory: bool(map, "showHistory", S.showHistory),
        historyTrades: Number.isFinite(n) ? Math.max(0, Math.min(20, Math.round(n))) : SWEEP_SETUP_DEFAULTS.historyTrades,
        showPanel: bool(map, "showPanel", S.showPanel),
        showTehran: bool(map, "showTehran", S.showTehran),
      };
    };

    const repaint = async () => {
      if (cancelled || busyRef.current) return;
      const studyId = findStudyId();
      if (!studyId) {
        if (idsRef.current.length || lastKeyRef.current) {
          genRef.current += 1;
          clear();
        }
        lastKeyRef.current = "";
        return;
      }
      const res = liveChartResolution(widget) || "";
      if (!studyIsVisible(widget.activeChart()?.getStudyById(studyId))) {
        if (idsRef.current.length) {
          genRef.current += 1;
          clear();
        }
        lastKeyRef.current = `hidden:${symbol}:${res}`;
        return;
      }
      const opts = readOptions(studyId);
      busyRef.current = true;
      try {
        const api = widget.activeChart();
        if (!api || !symbol) return;
        if (isPrimaryPane && !idsRef.current.length && opts.showPanel) {
          publishSweepPanel(computeSweepSetupDraws(null, opts, true).panel);
        }
        const [bars, loaded] = await Promise.all([loadSetupBars(datafeed, symbol), exportChartBarsCached(api, 5_000)]);
        if (cancelled) return;
        const chartFrom = loaded[0]?.time ?? Number.POSITIVE_INFINITY;
        const scan = bars && bars.length ? scanSweepSetups(bars) : null;
        const { cmds, panel } = computeSweepSetupDraws(scan, opts, bars == null, chartFrom);
        if (isPrimaryPane) publishSweepPanel(opts.showPanel ? panel : null);
        const key = JSON.stringify({ symbol, res, studyId, cmds });
        if (key === lastKeyRef.current) return;
        const myGen = ++genRef.current;
        muteUntilRef.current = Date.now() + STUDY_PAINT_MUTE_MS;
        markChartPaintBusy(STUDY_PAINT_MUTE_MS);
        const next = cmds.length ? await paintOrcaOnChart(api, cmds, { ownerStudyId: studyId, maxCmds: 200 }) : [];
        if (cancelled || myGen !== genRef.current) {
          removeAll(next);
          return;
        }
        const prev = idsRef.current;
        idsRef.current = next;
        lastKeyRef.current = key;
        removeAll(prev);
      } catch (err) {
        console.warn("[sweep-setup] paint failed", err);
        lastKeyRef.current = "";
      } finally {
        busyRef.current = false;
      }
    };

    const schedule = () => {
      if (Date.now() < muteUntilRef.current) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void repaint(), STUDY_DEBOUNCE_MS);
    };
    const unStudy = paneChart.onStudyEvent(() => schedule());
    const onIntervalChanged = () => {
      lastKeyRef.current = "";
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void repaint(), 40);
    };
    const onDataLoaded = () => {
      if (findStudyId()) schedule();
    };
    try {
      widget.activeChart()?.onIntervalChanged()?.subscribe(null, onIntervalChanged);
      widget.activeChart()?.onDataLoaded()?.subscribe(null, onDataLoaded);
    } catch {
      /* ignore */
    }
    void repaint();
    const live = window.setInterval(() => void repaint(), STUDY_LIVE_REFRESH_MS);
    const presence = window.setInterval(() => {
      if (!findStudyId() && (idsRef.current.length || lastKeyRef.current)) void repaint();
    }, STUDY_PRESENCE_POLL_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearInterval(live);
      window.clearInterval(presence);
      unStudy();
      try {
        widget.activeChart()?.onIntervalChanged()?.unsubscribe(null, onIntervalChanged);
        widget.activeChart()?.onDataLoaded()?.unsubscribe(null, onDataLoaded);
      } catch {
        /* ignore */
      }
      clear();
    };
  }, [chart, ready, symbol, isPrimaryPane, datafeed]);
}
