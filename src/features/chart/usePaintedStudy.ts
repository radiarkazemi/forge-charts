import { subscribeStudyReplayAdvance } from "./chart-export-cache";
/**
 * Shared paint loop for overlay studies that draw shapes from exported OHLC.
 */

import { useEffect, useRef } from "react";
import type { ChartController } from "./chart-controller";
import { useBoundChartState } from "./study-controller-bind";
import type { EntityId, IChartWidgetApi } from "@/infrastructure/tradingview";
import { studyIsVisible, markChartPaintBusy } from "./study-paint-gate";
import {
  exportChartBarsCached,
  STUDY_DEBOUNCE_MS,
  STUDY_LIVE_REFRESH_MS,
  STUDY_MAX_BARS,
  STUDY_PAINT_MUTE_MS,
  STUDY_PRESENCE_POLL_MS,
} from "./chart-export-cache";
import type { OrcaBar } from "@/features/pine/orca-runtime";

interface StudyApi {
  getInputValues?: () => ReadonlyArray<{ id?: string; value?: unknown }>;
  getStyleValues?: () => unknown;
  isVisible?: () => boolean;
}

export interface PaintedStudySpec<TInputs> {
  readonly logName: string;
  readonly matchStudy: (name: string) => boolean;
  readonly readInputs: (api: StudyApi) => TInputs;
  readonly minBars: (inputs: TInputs) => number;
  readonly compute: (bars: readonly OrcaBar[], inputs: TInputs) => { readonly fingerprint: string; readonly cmds: unknown };
  readonly paint: (
    chart: IChartWidgetApi,
    cmds: unknown,
    ownerStudyId: EntityId,
  ) => Promise<EntityId[]>;
}

export function usePaintedStudy<TInputs>(
  chart: ChartController | null,
  spec: PaintedStudySpec<TInputs>,
): void {
  const { ready, symbol, interval, studyEpoch } = useBoundChartState(chart);
  const entityIdsRef = useRef<EntityId[]>([]);
  const busyRef = useRef(false);
  const lastKeyRef = useRef("");
  const lastFpRef = useRef("");
  const genRef = useRef(0);
  const pendingRef = useRef(false);
  const muteUntilRef = useRef(0);
  const specRef = useRef(spec);
  specRef.current = spec;

  useEffect(() => {
    if (!chart || !ready) return;
    const widget = chart.getWidget();
    if (!widget) return;
    const owningApi = widget.activeChart();

    let cancelled = false;
    let studyTimer: number | undefined;

    const mutePaintEvents = () => {
      muteUntilRef.current = Date.now() + STUDY_PAINT_MUTE_MS;
      markChartPaintBusy(STUDY_PAINT_MUTE_MS);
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

    const findStudyIds = (): EntityId[] => {
      try {
        const studies = widget.activeChart()?.getAllStudies() ?? [];
        return studies
          .filter((s: { name?: string; id?: string | EntityId }) => {
            const name = `${s.name ?? ""} ${s.id ?? ""}`;
            return specRef.current.matchStudy(name);
          })
          .map((s: { id?: string | EntityId }) => s.id as EntityId);
      } catch {
        return [];
      }
    };

    const repaint = async () => {
      if (cancelled) return;
      if (busyRef.current) {
        pendingRef.current = true;
        return;
      }
      busyRef.current = true;
      const gen = ++genRef.current;
      const current = specRef.current;
      try {
        const studyIds = findStudyIds();
        if (studyIds.length === 0) {
          clearDrawings();
          lastKeyRef.current = "";
          lastFpRef.current = "";
          return;
        }
        const studyId = studyIds[0]!;
        const api = widget.activeChart()?.getStudyById(studyId) as StudyApi | undefined;
        if (!studyIsVisible(api)) {
          clearDrawings();
          lastFpRef.current = "";
          return;
        }
        const inputs = current.readInputs(api ?? {});
        const key = JSON.stringify({ symbol, interval, inputs });
        const active = widget.activeChart();
        if (!active) return;
        const bars = await exportChartBarsCached(active, STUDY_MAX_BARS);
        if (cancelled || gen !== genRef.current) return;
        if (bars.length < current.minBars(inputs)) return;
        const drawn = current.compute(bars, inputs);
        if (key === lastKeyRef.current && drawn.fingerprint === lastFpRef.current) return;
        mutePaintEvents();
        const ids = await current.paint(active, drawn.cmds, studyId);
        if (cancelled || gen !== genRef.current) {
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
        lastFpRef.current = drawn.fingerprint;
        mutePaintEvents();
        for (const id of prev) {
          try {
            owningApi.removeEntity(id, {disableUndo:true});
          } catch {
            /* ignore */
          }
        }
      } catch (err) {
        console.warn(`[${current.logName}] paint failed`, err);
        lastKeyRef.current = "";
      } finally {
        busyRef.current = false;
        if (!cancelled && pendingRef.current) {
          pendingRef.current = false;
          window.setTimeout(() => {
            void repaint();
          }, 200);
        }
      }
    };

    const scheduleRepaint = () => {
      window.clearTimeout(studyTimer);
      studyTimer = window.setTimeout(() => {
        void repaint();
      }, STUDY_DEBOUNCE_MS);
    };

    const onStudyEvent = (...args: unknown[]) => {
      if (isMuted()) return;
      const eventType = String(args[1] ?? args[0] ?? "");
      if (/remove/i.test(eventType)) {
        window.clearTimeout(studyTimer);
        if (findStudyIds().length === 0) {
          genRef.current += 1;
          clearDrawings();
          lastKeyRef.current = "";
          lastFpRef.current = "";
          return;
        }
      }
      if (/^(create|remove|price_scale|properties|visibility|toggle|hide|show)/i.test(eventType)) {
        scheduleRepaint();
      }
    };

    const onStudyProperties = (...args: unknown[]) => {
      if (isMuted()) return;
      const id = String(args[0] ?? "");
      if (!id) return;
      if (findStudyIds().some((s) => String(s) === id)) scheduleRepaint();
    };

    const kickoff = () => {
      void repaint();
    };
    try {
      widget.activeChart()?.dataReady(kickoff);
    } catch {
      kickoff();
    }
    const kickoffTimer = window.setTimeout(kickoff, 1_400);
    const kickoffTimer2 = window.setTimeout(kickoff, 2_800);
    const poll = window.setInterval(() => {
      if (cancelled || busyRef.current) return;
      if (findStudyIds().length === 0) {
        if (entityIdsRef.current.length > 0 || lastKeyRef.current) {
          genRef.current += 1;
          clearDrawings();
          lastKeyRef.current = "";
          lastFpRef.current = "";
        }
        return;
      }
      const first = findStudyIds()[0];
      try {
        if (!first || !studyIsVisible(widget.activeChart()?.getStudyById(first))) {
          if (entityIdsRef.current.length) { genRef.current += 1; clearDrawings(); }
          lastKeyRef.current = ""; lastFpRef.current = "";
          return;
        }
      } catch { clearDrawings(); lastKeyRef.current = ""; lastFpRef.current = ""; return; }
      if (lastKeyRef.current === "") void repaint();
    }, STUDY_PRESENCE_POLL_MS);
    const livePoll = window.setInterval(() => {
      if (cancelled || busyRef.current || isMuted()) return;
      if (findStudyIds().length === 0) return;
      void repaint();
    }, STUDY_LIVE_REFRESH_MS);
    const onDataLoaded = () => {
      if (findStudyIds().length === 0) return;
      scheduleRepaint();
    };

    try {
      widget.subscribe("study_event", onStudyEvent as never);
      widget.subscribe("study_properties_changed", onStudyProperties as never);
    } catch {
      /* ignore */
    }
    try {
      widget.activeChart()?.onDataLoaded()?.subscribe(null, onDataLoaded);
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
      window.clearTimeout(kickoffTimer2);
      window.clearInterval(poll);
      window.clearInterval(livePoll);
      try {
        widget.unsubscribe("study_event", onStudyEvent as never);
        widget.unsubscribe("study_properties_changed", onStudyProperties as never);
      } catch {
        /* ignore */
      }
      try {
        widget.activeChart()?.onDataLoaded()?.unsubscribe(null, onDataLoaded);
      } catch {
        /* ignore */
      }
      clearDrawings();
      lastKeyRef.current = "";
      lastFpRef.current = "";
    };
  }, [chart, ready, symbol, studyEpoch, interval]);
}
