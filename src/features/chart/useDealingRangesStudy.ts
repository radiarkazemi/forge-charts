import { subscribeStudyReplayAdvance } from "./chart-export-cache";
/**
 * Watches the Indicators “Dealing Ranges” study and paints multi-TF
 * Orca dealing ranges with ICT halves (0–0.5 green · 0.5–1 red · EQ mid).
 *
 * Critical: do NOT subscribe to onAutoSaveNeeded — creating shapes fires
 * autosave, which would force-repaint forever and freeze the chart.
 */

import { useEffect, useRef } from "react";
import { useServices } from "@/app/use-services";
import type { ChartController } from "./chart-controller";
import { useBoundChartState } from "./study-controller-bind";
import type { EntityId, TradingViewDatafeed } from "@/infrastructure/tradingview";
import { paintOrcaOnChart, type DrawCmd, type OrcaBar } from "@/features/pine/orca-runtime";
import { paintSessionsOnChart } from "@/features/sessions/runtime";
import { publishGoldHud } from "@/features/gold-forge/hud";
import { fractalSetup, type FractalSource } from "@/features/gold-forge/fractal-setup";
import { separateGoldText } from "@/features/gold-forge/label-slots";
import { detectGoldSignals, signalDrawCmds, signalRows } from "@/features/gold-forge/signals";
import {
  alignmentRow,
  chartFrameLabel,
  goldEntryFrames,
  goldFractalFrames,
  goldTimeDrawCmds,
  goldTimeRows,
  profileTimeline,
  type FractalFrame,
  type GoldHudRow,
  type ProfileTimeline,
} from "@/features/gold-forge/time";
import { intervalSeconds } from "@/domain";
import { arrayDrawCmds, detectGoldArrays, goldFlowFrom, publishGoldFlow } from "@/features/gold-forge/arrays";
import { detectGoldLiquidity, liquidityDrawCmds } from "@/features/gold-forge/liquidity";
import {
  detectGoldStructure,
  goldStructurePivot,
  publishGoldProfile,
  structureDrawCmds,
} from "@/features/gold-forge/structure";
import { computeMultiTfDealingRanges, MULTI_TF_DR_DEFAULTS, type MultiTfDealingRangesOptions } from "@/features/dealing-ranges/runtime";
import { brokerIntradayOpenHour } from "@/infrastructure/market-data/broker-session";
import { GOLD_FORGE_DEFAULTS, GOLD_FORGE_STUDY_NAME, goldForgeOptionsFromMap } from "./gold-forge-indicator";
import {
  DEALING_RANGES_DEFAULTS,
  DR_STYLE_DISCOUNT,
  DR_STYLE_EDGES,
  DR_STYLE_FIB618,
  DR_STYLE_FIB786,
  DR_STYLE_MID,
  DR_STYLE_PREMIUM,
  dealingRangesOptionsFromMap,
} from "./dealing-ranges-indicator";
import { applyTransparency, readStylePlot } from "./study-style-plots";
import { studyIsVisible, markChartPaintBusy } from "./study-paint-gate";
import { exportChartBarsCached, STUDY_DEBOUNCE_MS, STUDY_MAX_BARS, STUDY_PRESENCE_POLL_MS } from "./chart-export-cache";

const DR_STYLE_FALLBACK = MULTI_TF_DR_DEFAULTS;

/** Cap bars fed into Orca so 1m/seconds charts stay responsive. */
const MAX_BARS = STUDY_MAX_BARS;
/** Debounce study add/remove/input changes before expensive export+paint. */
// STUDY_DEBOUNCE_MS from chart-export-cache
/** Cheap presence check only (no export) while a study is active. */
const PRESENCE_POLL_MS = STUDY_PRESENCE_POLL_MS;
/** Multi-TF + multi-scale halves need more shapes than the default Orca cap. */
const MAX_PAINT_CMDS = 220;
/**
 * Ignore study_event feedback while shapes are created or removed.
 * A short mute lets our own deletions schedule another full wipe, so the
 * drawings vanish and come back in a loop.
 */
const PAINT_MUTE_MS = 4_000;
/**
 * Gold Forge rereads the chart this often. Faster than this calls exportData
 * again while the previous read is still on the main thread, and the chart
 * stops and starts. The dealing-range border still moves on the candle that
 * printed the new wick.
 */
const GOLD_LIVE_MS = 12_000;
const FRAME_TTL_MS = 60_000;
/** Chart-timeframe history for the last three results; the chart itself keeps about 1,200 candles. */
const SIGNAL_HISTORY_BARS = 5_000;

const frameCaches = new WeakMap<TradingViewDatafeed, { cache: Map<string,{ at:number;bars:OrcaBar[] }>; inflight: Map<string,Promise<OrcaBar[]>> }>();


/** ITF / HTF candles from the datafeed; the chart only holds the execution timeframe. */
function loadFrameBars(
  datafeed: TradingViewDatafeed,
  symbol: string,
  frame: FractalFrame,
  count = frame.sec >= 86_400 ? 200 : 500,
): Promise<OrcaBar[]> {
  const scope = frameCaches.get(datafeed) ?? {cache:new Map(),inflight:new Map()};
  frameCaches.set(datafeed,scope);
  const frameCache = scope.cache, frameInflight = scope.inflight;
  const replayContext = () => datafeed.getReplayStudyContext().key;
  const replay = replayContext();
  const key = `${symbol}|${frame.resolution}|${count}|${replay}`;
  const hit = frameCache.get(key);
  const ttl = count > 1_000 ? 5 * FRAME_TTL_MS : FRAME_TTL_MS;
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.bars);
  const running = frameInflight.get(key);
  if (running) return running;
  const job = datafeed
    .fetchStudyHistory(symbol, frame.resolution, count)
    .then((rows) => {
      if (replayContext() !== replay) return [];
      const bars = rows.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
      if (bars.length) {
        frameCache.set(key, { at: Date.now(), bars });
        if (frameCache.size > 64) frameCache.delete(frameCache.keys().next().value!);
      }
      return bars.length ? bars : (hit?.bars ?? []);
    })
    .catch(() => replayContext() === replay ? hit?.bars ?? [] : [])
    .finally(() => frameInflight.delete(key));
  frameInflight.set(key, job);
  return job;
}

/** Chart candles win over the datafeed copy, so the live candle is the chart's. */
function mergeBars(older: readonly OrcaBar[], chartBars: readonly OrcaBar[]): OrcaBar[] {
  if (older.length === 0) return [...chartBars];
  const byTime = new Map<number, OrcaBar>();
  for (const bar of older) byTime.set(bar.time, bar);
  for (const bar of chartBars) byTime.set(bar.time, bar);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function timelineOf(bars: readonly OrcaBar[], frame: FractalFrame): ProfileTimeline | null {
  return bars.length > 20 ? profileTimeline(bars, frame.sec, frame.resolution) : null;
}

function fingerprintCmds(cmds: readonly DrawCmd[]): string {
  if (cmds.length === 0) return "empty";
  const head = cmds.slice(0, 6);
  const tail = cmds.length > 6 ? cmds.slice(-6) : [];
  const part = (c: DrawCmd) =>
    `${c.kind}:${c.t1}:${c.p1}:${c.t2 ?? ""}:${c.p2 ?? ""}:${c.color}`;
  return `${cmds.length}|${[...head, ...tail].map(part).join(";")}`;
}

interface RangeStudySpec {
  readonly match: (label: string) => boolean;
  readonly defaults: Record<string, string | number | boolean>;
  readonly optionsFromMap: (map: Map<string, unknown>) => MultiTfDealingRangesOptions;
  readonly logTag: string;
  /** BOS, MSS, false MSS, and the Market Profile row. */
  readonly structure?: boolean;
  /** Align 4H and daily ranges to the broker session. Gold Forge only. */
  readonly sessionCandles?: boolean;
  /** Resting daily and 4H liquidity, plus the latest sweep. Gold Forge only. */
  readonly liquidity?: boolean;
  /** Fair value gap, inversion, balanced price range, and order block. */
  readonly arrays?: boolean;
  /** Handbook sessions, macros, cycle, and HTF / ITF / LTF alignment. */
  readonly time?: boolean;
  /** Long / short positions from the other modules. */
  readonly signals?: boolean;
  /** IRL, ERL, and the forming entry on each fractal. */
  readonly fractals?: boolean;
}

const DEALING_SPEC: RangeStudySpec = {
  match: (label) => /dealing\s*ranges/i.test(label) || /DealingRanges@/i.test(label),
  defaults: DEALING_RANGES_DEFAULTS as unknown as Record<string, string | number | boolean>,
  optionsFromMap: dealingRangesOptionsFromMap,
  logTag: "forge-dr",
};

const GOLD_FORGE_SPEC: RangeStudySpec = {
  match: (label) => label.toLowerCase().includes(GOLD_FORGE_STUDY_NAME.toLowerCase()) || /GoldForge@/i.test(label),
  defaults: GOLD_FORGE_DEFAULTS as unknown as Record<string, string | number | boolean>,
  optionsFromMap: goldForgeOptionsFromMap,
  logTag: "gold-forge",
  structure: true,
  sessionCandles: true,
  liquidity: true,
  arrays: true,
  time: true,
  signals: true,
  fractals: true,
};

function clearGoldHud(): void {
  publishGoldProfile(null);
  publishGoldFlow(null);
  publishGoldHud(null);
}

function chartSessionOpenHour(widget: {
  activeChart?: () => { symbolExt?: () => { exchange?: string; ticker?: string; name?: string } | null } | null;
}): number | null {
  try {
    const ext = widget.activeChart?.()?.symbolExt?.();
    if (!ext) return null;
    return brokerIntradayOpenHour(String(ext.exchange ?? ""), String(ext.ticker || ext.name || ""));
  } catch {
    return null;
  }
}

export function useDealingRangesStudy(chart: ChartController | null): void {
  useRangeStudy(chart, DEALING_SPEC);
}

export function useGoldForgeStudy(chart: ChartController | null, publishProfile = false): void {
  useRangeStudy(chart, GOLD_FORGE_SPEC, publishProfile);
}

function useRangeStudy(
  chart: ChartController | null,
  spec: RangeStudySpec,
  publishProfile = false,
): void {
  const { ready, symbol, interval, studyEpoch } = useBoundChartState(chart);
  const { datafeed } = useServices();
  const entityIdsRef = useRef<EntityId[]>([]);
  const busyRef = useRef(false);
  const lastKeyRef = useRef("");
  const lastFpRef = useRef("");
  const genRef = useRef(0);
  const pendingRef = useRef(false);
  const muteUntilRef = useRef(0);

  useEffect(() => {
    if (!chart || !ready) return;
    const widget = chart.getWidget();
    if (!widget) return;
    const owningApi = widget.activeChart();

    let cancelled = false;
    let studyTimer: number | undefined;

    const mutePaintEvents = () => {
      muteUntilRef.current = Date.now() + PAINT_MUTE_MS;
      markChartPaintBusy(PAINT_MUTE_MS);
    };
    const isMuted = () => Date.now() < muteUntilRef.current;

    const clearDrawings = () => {
      const ids = entityIdsRef.current;
      entityIdsRef.current = [];
      if (ids.length === 0) return;
      mutePaintEvents();
      for (const id of ids) {
        try {
          owningApi.removeEntity(id, {disableUndo:true});
        } catch {
          /* ignore */
        }
      }
    };

    const moduleOn = (
      studyApi: { getInputValues?: () => Array<{ id?: string; value?: unknown }> } | null,
      inputId: string,
    ): boolean => {
      try {
        const values = studyApi?.getInputValues?.() ?? [];
        const found = values.find((item) => String(item.id) === inputId);
        if (!found) return true;
        return found.value !== false;
      } catch {
        return true;
      }
    };

    const readOptions = (studyId: EntityId): MultiTfDealingRangesOptions | null => {
      try {
        const api = widget.activeChart()?.getStudyById(studyId);
        if (!api) return null;
        const values = api.getInputValues() ?? [];
        const map = new Map<string, unknown>();
        for (const item of values) {
          map.set(String(item.id), item.value);
        }
        // Legacy studies may lack new keys — merge with defaults via map reader.
        for (const [k, v] of Object.entries(spec.defaults)) {
          if (!map.has(k)) map.set(k, v);
        }
        const base = spec.optionsFromMap(map);

        const premium = readStylePlot(api, DR_STYLE_PREMIUM, {
          color: DR_STYLE_FALLBACK.premiumColor,
          visible: true,
          transparency: 100 - DR_STYLE_FALLBACK.fillOpacity,
          linewidth: 1,
          linestyle: 0,
        });
        const discount = readStylePlot(api, DR_STYLE_DISCOUNT, {
          color: DR_STYLE_FALLBACK.discountColor,
          visible: true,
          transparency: 100 - DR_STYLE_FALLBACK.fillOpacity,
          linewidth: 1,
          linestyle: 0,
        });
        const mid = readStylePlot(api, DR_STYLE_MID, {
          color: DR_STYLE_FALLBACK.midColor,
          visible: DR_STYLE_FALLBACK.showMid,
          transparency: 0,
          linewidth: DR_STYLE_FALLBACK.midWidth,
          linestyle: 2,
        });
        const edges = readStylePlot(api, DR_STYLE_EDGES, {
          color: DR_STYLE_FALLBACK.zeroOneColor,
          visible: DR_STYLE_FALLBACK.showZeroOne,
          transparency: 0,
          linewidth: 1,
          linestyle: 0,
        });
        const fib618 = readStylePlot(api, DR_STYLE_FIB618, {
          color: DR_STYLE_FALLBACK.fib618Color,
          visible: DR_STYLE_FALLBACK.showFibs,
          transparency: 0,
          linewidth: 1,
          linestyle: 1,
        });
        const fib786 = readStylePlot(api, DR_STYLE_FIB786, {
          color: DR_STYLE_FALLBACK.fib786Color,
          visible: DR_STYLE_FALLBACK.showFibs,
          transparency: 0,
          linewidth: 1,
          linestyle: 1,
        });

        const fillFromTransparency = (t: number) =>
          Math.max(4, Math.min(40, Math.round(100 - Math.max(0, Math.min(100, t)))));
        const fillOpacity = Math.round(
          (fillFromTransparency(premium.transparency) + fillFromTransparency(discount.transparency)) /
            2,
        );

        return {
          ...base,
          premiumColor: applyTransparency(premium.color, 0),
          discountColor: applyTransparency(discount.color, 0),
          midColor: applyTransparency(mid.color, mid.transparency),
          zeroOneColor: applyTransparency(edges.color, edges.transparency),
          fib618Color: applyTransparency(fib618.color, fib618.transparency),
          fib786Color: applyTransparency(fib786.color, fib786.transparency),
          midWidth: Math.max(1, Math.min(4, Math.round(mid.linewidth || base.midWidth))),
          fillOpacity,
          showPremium: premium.visible,
          showDiscount: discount.visible,
          showMid: mid.visible,
          showZeroOne: edges.visible,
          showFibs: fib618.visible || fib786.visible,
        };
      } catch {
        return null;
      }
    };

    const findStudyIds = (): EntityId[] => {
      try {
        const studies = widget.activeChart()?.getAllStudies() ?? [];
        return studies
          .filter((s: { name?: string; id?: string | EntityId }) => {
            const name = `${s.name ?? ""} ${s.id ?? ""}`;
            return spec.match(name);
          })
          .map((s: { id?: string | EntityId }) => s.id as EntityId);
      } catch {
        return [];
      }
    };

    /** `live` rereads the candles but repaints only when the drawings changed. */
    const repaint = async (force: boolean | "live" = false) => {
      if (cancelled) return;
      if (busyRef.current) {
        pendingRef.current = true;
        return;
      }

      const studyIds = findStudyIds();
      if (studyIds.length === 0) {
        genRef.current += 1;
        clearDrawings();
        lastKeyRef.current = "";
        lastFpRef.current = "";
        if (spec.structure && publishProfile) clearGoldHud();
        return;
      }

      const studyId = studyIds[0]!;
      const studyApi = widget.activeChart()?.getStudyById(studyId);
      if (!studyIsVisible(studyApi)) {
        genRef.current += 1;
        clearDrawings();
        lastKeyRef.current = `hidden:${symbol}:${interval}`;
        lastFpRef.current = "";
        if (spec.structure && publishProfile) clearGoldHud();
        return;
      }
      const read = readOptions(studyId) ?? spec.optionsFromMap(new Map(Object.entries(spec.defaults)));
      const opts = spec.sessionCandles
        ? { ...read, sessionOpenHour: chartSessionOpenHour(widget) }
        : read;
      const key = JSON.stringify({ symbol, interval, opts, studies: studyIds });
      if (force === false && key === lastKeyRef.current && entityIdsRef.current.length > 0) {
        return;
      }

      const myGen = ++genRef.current;
      busyRef.current = true;
      try {
        const api = widget.activeChart();
        if (!api) return;

        const bars = await exportChartBarsCached(api, MAX_BARS);
        if (cancelled || myGen !== genRef.current) return;
        if (bars.length < 20) {
          if (entityIdsRef.current.length === 0) {
            lastKeyRef.current = "";
          }
          return;
        }

        const cmds = computeMultiTfDealingRanges(bars, String(interval), opts);
        const structureOn = spec.structure === true && moduleOn(studyApi, "moduleStructure");
        const liquidityOn = spec.liquidity === true && moduleOn(studyApi, "moduleLiquidity");
        const arraysOn = spec.arrays === true && moduleOn(studyApi, "moduleArrays");
        const structure = structureOn || liquidityOn
          ? detectGoldStructure(bars, goldStructurePivot(String(interval)))
          : null;
        if (spec.structure && publishProfile) {
          publishGoldProfile(
            structureOn && structure?.profile
              ? { profile: structure.profile, interval: String(interval) }
              : null,
          );
        }
        const structCmds = structureOn && structure ? structureDrawCmds(structure.events) : [];
        const liquidity = liquidityOn
          ? detectGoldLiquidity(
              bars,
              String(interval),
              opts.sessionOpenHour ?? null,
              structure?.profile ?? null,
            )
          : null;
        const liqCmds = liquidity
          ? liquidityDrawCmds(liquidity, bars[bars.length - 1]!.time, intervalSeconds(String(interval)))
          : [];
        const arrays = arraysOn ? detectGoldArrays(bars, String(interval)) : null;
        if (spec.arrays && publishProfile) publishGoldFlow(arrays ? goldFlowFrom(arrays) : null);
        const arrayCmds = arrays ? arrayDrawCmds(arrays, bars[bars.length - 1]!.time) : [];
        const chartSec = intervalSeconds(String(interval));
        const timeOn = spec.time === true && moduleOn(studyApi, "moduleTime");
        const signalsOn = spec.signals === true && moduleOn(studyApi, "moduleSignals");
        const fractalsOn = spec.fractals === true && moduleOn(studyApi, "moduleFractals");
        const historyOn = signalsOn && moduleOn(studyApi, "signalHistory");
        const frames = timeOn || signalsOn || fractalsOn ? goldFractalFrames(chartSec) : null;
        const entryFrames = fractalsOn
          ? goldEntryFrames(chartSec).filter(
              (frame) => frame.resolution !== frames?.itf.resolution && frame.resolution !== frames?.htf.resolution,
            )
          : [];
        const [itfBars, htfBars, olderBars, ...entryBarSets] = frames
          ? await Promise.all([
              loadFrameBars(datafeed, symbol, frames.itf),
              loadFrameBars(datafeed, symbol, frames.htf),
              historyOn
                ? loadFrameBars(
                    datafeed,
                    symbol,
                    { resolution: String(interval), label: String(interval), sec: chartSec },
                    SIGNAL_HISTORY_BARS,
                  )
                : Promise.resolve([] as OrcaBar[]),
              ...entryFrames.map((frame) => loadFrameBars(datafeed, symbol, frame)),
            ])
          : [[], [], []];
        if (cancelled || myGen !== genRef.current) return;
        const itf = frames ? timelineOf(itfBars, frames.itf) : null;
        const htf = frames ? timelineOf(htfBars, frames.htf) : null;
        const timeCmds = timeOn ? goldTimeDrawCmds(bars, chartSec) : [];
        const signals = signalsOn && itf && htf
          ? detectGoldSignals(historyOn ? mergeBars(olderBars, bars) : bars, String(interval), { chartSec, itf, htf })
          : [];
        const signalCmds = signalsOn ? signalDrawCmds(signals, historyOn) : [];
        const chartSource: FractalSource = {
          label: chartFrameLabel(chartSec),
          resolution: String(interval),
          bars,
          sessionOpenHour: opts.sessionOpenHour ?? null,
          profile: structure?.profile ?? null,
        };
        const higherSources: FractalSource[] = [];
        const entryOnOwnCandles = (frame: FractalFrame) => frame.sec === 5 * 60 || frame.sec === 15 * 60;
        if (fractalsOn) {
          entryFrames.forEach((frame, index) => {
            const loaded = entryBarSets[index] ?? [];
            if (loaded.length) {
              higherSources.push({
                label: frame.label,
                resolution: frame.resolution,
                bars: loaded,
                chartBars: bars,
                ownEntry: true,
                sessionOpenHour: opts.sessionOpenHour ?? null,
              });
            }
          });
          if (frames && itfBars.length) {
            higherSources.push({
              label: frames.itf.label,
              resolution: frames.itf.resolution,
              bars: itfBars,
              chartBars: bars,
              ownEntry: entryOnOwnCandles(frames.itf),
              sessionOpenHour: opts.sessionOpenHour ?? null,
            });
          }
          if (frames && htfBars.length) {
            higherSources.push({
              label: frames.htf.label,
              resolution: frames.htf.resolution,
              bars: htfBars,
              chartBars: bars,
              ownEntry: entryOnOwnCandles(frames.htf),
              sessionOpenHour: opts.sessionOpenHour ?? null,
            });
          }
        }
        const fractal = fractalsOn ? fractalSetup(chartSource, higherSources) : null;
        const fractalCmds = fractal?.cmds ?? [];
        if (spec.structure) {
          separateGoldText([cmds, structCmds, liqCmds, arrayCmds, timeCmds, signalCmds, fractalCmds], bars);
        }
        if ((spec.time || spec.signals || spec.fractals) && publishProfile) {
          const rows: GoldHudRow[] = [];
          if (timeOn) {
            rows.push(...goldTimeRows(bars, chartSec));
            if (frames) {
              rows.push(alignmentRow(frames, chartSec, {
                htf: htf?.last ?? null,
                itf: itf?.last ?? null,
                ltf: structure?.profile ?? detectGoldStructure(bars, goldStructurePivot(String(interval))).profile,
              }));
            }
          }
          if (signalsOn) rows.push(...signalRows(signals, chartSec, historyOn));
          if (fractal) rows.push(fractal.row);
          publishGoldHud(rows.length ? { rows } : null);
        }
        const lastStruct = structCmds[structCmds.length - 1];
        const lastLiq = liqCmds[liqCmds.length - 1];
        const fp = `${fingerprintCmds(cmds)}|${structCmds.length}|${lastStruct?.text ?? ""}|${lastStruct?.t2 ?? ""}|${structureOn ? structure?.profile ?? "" : ""}|${liqCmds.length}|${lastLiq?.text ?? ""}|${lastLiq?.p1 ?? ""}|${arrayCmds.map((cmd) => `${cmd.text ?? cmd.kind}@${cmd.t1}@${cmd.p1}`).join(",")}|${fingerprintCmds(timeCmds)}|${signalCmds.map((cmd) => `${cmd.text ?? cmd.kind}@${cmd.t1}@${cmd.p1}`).join(",")}|${fractalCmds.map((cmd) => `${cmd.text ?? cmd.kind}@${cmd.t1}@${cmd.p1}`).join(",")}`;
        if (force !== true && fp === lastFpRef.current && lastKeyRef.current === key) {
          return;
        }
        if (cancelled || myGen !== genRef.current) return;

        mutePaintEvents();
        const rangeIds =
          cmds.length === 0
            ? ([] as EntityId[])
            : await paintOrcaOnChart(api, cmds, {
                ownerStudyId: studyId,
                maxCmds: MAX_PAINT_CMDS,
              });
        const structIds =
          structCmds.length === 0
            ? ([] as EntityId[])
            : await paintOrcaOnChart(api, structCmds, {
                ownerStudyId: studyId,
                maxCmds: 80,
              });
        const liqIds =
          liqCmds.length === 0
            ? ([] as EntityId[])
            : await paintOrcaOnChart(api, liqCmds, {
                ownerStudyId: studyId,
                maxCmds: 24,
              });
        const arrayIds =
          arrayCmds.length === 0
            ? ([] as EntityId[])
            : await paintOrcaOnChart(api, arrayCmds, {
                ownerStudyId: studyId,
                maxCmds: 24,
              });
        const timeIds =
          timeCmds.length === 0
            ? ([] as EntityId[])
            : await paintSessionsOnChart(api, timeCmds, { ownerStudyId: studyId, maxDrawings: 120 });
        const signalIds =
          signalCmds.length === 0
            ? ([] as EntityId[])
            : await paintOrcaOnChart(api, signalCmds, {
                ownerStudyId: studyId,
                maxCmds: 20,
              });
        const fractalIds =
          fractalCmds.length === 0
            ? ([] as EntityId[])
            : await paintOrcaOnChart(api, fractalCmds, {
                ownerStudyId: studyId,
                maxCmds: 48,
              });
        const ids = [...rangeIds, ...structIds, ...liqIds, ...arrayIds, ...timeIds, ...signalIds, ...fractalIds];
        if (cancelled || myGen !== genRef.current) {
          mutePaintEvents();
          for (const id of ids) {
            try {
              owningApi.removeEntity(id, {disableUndo:true});
            } catch {
              /* ignore */
            }
          }
          return;
        }

        const prev = entityIdsRef.current;
        entityIdsRef.current = ids;
        lastKeyRef.current = key;
        lastFpRef.current = fp;
        mutePaintEvents();
        for (const id of prev) {
          try {
            owningApi.removeEntity(id, {disableUndo:true});
          } catch {
            /* ignore */
          }
        }
        console.info(
          `[${spec.logTag}] painted ${ids.length} shapes from ${bars.length} bars (cmds=${cmds.length})`,
          cmds[0]
            ? `first=${cmds[0].kind}@${cmds[0].t1}/${cmds[0].p1}->${cmds[0].t2}/${cmds[0].p2}`
            : "none",
          `bars=${bars[0]?.time}..${bars[bars.length - 1]?.time}`,
        );
      } catch (err) {
        console.warn(`[${spec.logTag}] paint failed`, err);
      } finally {
        busyRef.current = false;
        if (!cancelled && pendingRef.current) {
          pendingRef.current = false;
          window.setTimeout(() => {
            void repaint(false);
          }, 1_500);
        }
      }
    };

    const scheduleRepaint = () => {
      window.clearTimeout(studyTimer);
      studyTimer = window.setTimeout(() => {
        void repaint(false);
      }, STUDY_DEBOUNCE_MS);
    };

    /** Only react to create/remove/property edits — ignore noise that would loop. */
    const onStudyEvent = (...args: unknown[]) => {
      if (isMuted() || busyRef.current) return;
      const eventType = String(args[1] ?? args[0] ?? "");
      if (/remove/i.test(eventType)) {
        window.clearTimeout(studyTimer);
        const still = findStudyIds();
        if (still.length === 0) {
          genRef.current += 1;
          clearDrawings();
          lastKeyRef.current = "";
          lastFpRef.current = "";
          if (spec.structure && publishProfile) clearGoldHud();
          return;
        }
      }
      if (/^(create|remove|price_scale|properties|visibility|toggle|hide|show)/i.test(eventType)) {
        scheduleRepaint();
      }
    };

    const onStudyProperties = (...args: unknown[]) => {
      if (isMuted() || busyRef.current) return;
      const id = String(args[0] ?? "");
      if (!id) return;
      const ours = findStudyIds().some((s) => String(s) === id);
      if (ours) scheduleRepaint();
    };

    const kickoff = () => {
      void repaint(true);
    };
    try {
      widget.activeChart()?.dataReady(kickoff);
    } catch {
      kickoff();
    }
    const kickoffTimer = window.setTimeout(kickoff, 1_200);

    const poll = window.setInterval(() => {
      if (cancelled || busyRef.current) return;
      const ids = findStudyIds();
      if (ids.length === 0) {
        if (entityIdsRef.current.length > 0 || lastKeyRef.current) {
          genRef.current += 1;
          clearDrawings();
          lastKeyRef.current = "";
          lastFpRef.current = "";
          if (spec.structure && publishProfile) clearGoldHud();
        }
        return;
      }
      try {
        const api = widget.activeChart()?.getStudyById(ids[0]!);
        if (!studyIsVisible(api)) {
          if (entityIdsRef.current.length > 0 || (lastKeyRef.current && !String(lastKeyRef.current).startsWith("hidden:"))) {
            genRef.current += 1;
            clearDrawings();
            lastKeyRef.current = "hidden:presence";
            lastFpRef.current = "";
            if (spec.structure && publishProfile) clearGoldHud();
          }
          return;
        }
      } catch {
        /* ignore */
      }
      if (lastKeyRef.current === "" || String(lastKeyRef.current).startsWith("hidden:")) {
        void repaint(false);
      }
    }, PRESENCE_POLL_MS);
    const live = spec.signals || spec.time
      ? window.setInterval(() => {
          if (cancelled || busyRef.current || !lastKeyRef.current || String(lastKeyRef.current).startsWith("hidden:")) return;
          void repaint("live");
        }, GOLD_LIVE_MS)
      : undefined;

    try {
      widget.subscribe("study_event", onStudyEvent as never);
      widget.subscribe("study_properties_changed", onStudyProperties as never);
    } catch {
      /* ignore */
    }

    const stopReplayAdvance = subscribeStudyReplayAdvance(widget.activeChart(), scheduleRepaint);
    return () => {
      stopReplayAdvance();
      cancelled = true;
      genRef.current += 1;
      window.clearTimeout(studyTimer);
      window.clearTimeout(kickoffTimer);
      window.clearInterval(poll);
      if (live !== undefined) window.clearInterval(live);
      try {
        widget.unsubscribe("study_event", onStudyEvent as never);
        widget.unsubscribe("study_properties_changed", onStudyProperties as never);
      } catch {
        /* ignore */
      }
      clearDrawings();
      lastKeyRef.current = "";
      lastFpRef.current = "";
      if (spec.structure && publishProfile) clearGoldHud();
    };
  }, [chart, ready, symbol, studyEpoch, interval, spec, publishProfile, datafeed]);
}
