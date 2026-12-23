import { isPortableDrawingRestore } from "./portable-drawing-hydrator";
import { createStore, type Store, type ThemeMode } from "@/application";
import type { Interval } from "@/domain";
import {
  type CrossHairMovedEventParams,
  type EntityId,
  type IChartingLibraryWidget,
  type IChartWidgetApi,
  type MouseEventParams,
  type ResolutionString,
} from "@/infrastructure/tradingview";
import {
  barsFromChartExport,
  computeOrcaDraws,
  paintOrcaOnChart,
  parseOrcaInputs,
} from "@/features/pine/orca-runtime";
import { resolvePineStudy } from "@/features/pine/pine-runner";
import { FTA_STUDY_ID } from "@/features/chart/forge-trading-assistant-indicator";
import { CERTAINTY_STUDY_ID } from "@/features/chart/forge-certainty-indicator";
import { DEALING_RANGES_STUDY_ID } from "@/features/chart/dealing-ranges-indicator";
import { HTF_CANDLES_STUDY_ID } from "@/features/chart/htf-candles-indicator";
import { IRL_ERL_STUDY_ID } from "@/features/chart/irl-erl-indicator";
import { REPLAY_MENTOR_STUDY_ID } from "@/features/chart/replay-mentor-indicator";
import { SESSIONS_STUDY_ID } from "@/features/chart/sessions-indicator";
import { FRACTAL_TIME_STUDY_ID } from "@/features/chart/fractal-time-indicator";
import { WILLIAMS_FRACTALS_STUDY_ID } from "@/features/chart/williams-fractals-indicator";
import { ZIGZAG_STUDY_ID } from "@/features/chart/zigzag-indicator";
import { SWEEP_SETUP_STUDY_ID } from "@/features/chart/sweep-setup-indicator";
import { SI_STUDY_ID } from "@/features/chart/structure-intelligence-indicator";
import { WATERMARK_STUDY_ID } from "@/features/chart/watermark-indicator";
import { isVipForgeIndicator } from "@/features/chart/forge-indicators-catalog";
import { isDevSite } from "@/dev-site";
import { allowNativeIndicatorsOnce } from "@/features/chart/indicators-intercept";
import { invalidateChartExportCache } from "@/features/chart/chart-export-cache";
import { cappedMultiMonthRange, markTfSwitch, multiMonthViewport } from "@/infrastructure/market-data/history-page";
import {
  isTextMenuDrawingTool,
  shouldSkipDrawingOneShot,
} from "@/features/chart/drawing-oneshot-guard";
import { isOpenEndedDrawingTool } from "@/features/chart/open-ended-draw-tools";

export interface ChartState {
  readonly symbol: string;
  readonly interval: Interval;
  readonly ready: boolean;
  readonly error: string | null;
}

export interface CrosshairValue {
  readonly title: string;
  readonly value: string;
}

export interface CrosshairSnapshot {
  readonly time: number;
  readonly price: number;
  readonly values: readonly CrosshairValue[];
}

export interface HorizontalLineOptions {
  readonly price: number;
  readonly text: string;
  readonly color: string;
}

export interface ChartSyncHooks {
  /** `previous` is the ticker before this change (for multi-pane header routing). */
  readonly onSymbolChanged?: (ticker: string, previous: string) => void;
  /** `previous` is the interval before this change (for multi-pane header routing). */
  readonly onIntervalChanged?: (interval: Interval, previous: Interval) => void;
  readonly onVisibleRangeChanged?: (from: number, to: number) => void;
  readonly onCrosshairMoved?: (time: number, price: number) => void;
}

const MAIN_SERIES_ID = "_seriesId";

const CROSSHAIR_LINE = {
  shape: "vertical_line" as const,
  lock: true,
  disableSelection: true,
  disableSave: true,
  disableUndo: true,
  showInObjectsTree: false,
  zOrder: "top" as const,
  overrides: {
    linecolor: "#9598A1",
    linestyle: 0,
    linewidth: 1,
    showLabel: false,
    showTime: false,
    transparency: 0,
  },
};

const CROSSHAIR_LINE_HORZ = {
  ...CROSSHAIR_LINE,
  shape: "horizontal_line" as const,
  overrides: {
    ...CROSSHAIR_LINE.overrides,
    showPrice: false,
  },
};

function stripExchange(symbol: string): string {
  const idx = symbol.lastIndexOf(":");
  return idx >= 0 ? symbol.slice(idx + 1) : symbol;
}

/**
 * Facade over `IChartingLibraryWidget` that exposes only what the rest of the
 * UI needs and mirrors chart state into observable stores. Components never
 * touch the widget directly, which keeps TradingView specifics contained.
 */
export class ChartController {
  readonly state: Store<ChartState>;
  readonly crosshair: Store<CrosshairSnapshot | null> = createStore<CrosshairSnapshot | null>(null);

  private widget: IChartingLibraryWidget | null = null;
  private desiredTheme: ThemeMode | null = null;
  private crosshairFrame = 0;
  private syncHooks: ChartSyncHooks = {};
  private orcaEntityIds: EntityId[] = [];
  private readonly drawingHandlers = new Set<(entityId: EntityId, eventType: string) => void>();
  private oneShotDrawingHandler: ((entityId: EntityId, eventType: string) => void) | null = null;
  private drawingBridge: ((entityId: EntityId, eventType: string) => void) | null = null;
  /** Last non-cursor tool armed via selectLineTool — survives paint cursor echoes. */
  private lastArmedTool: string | null = null;
  private readonly mouseDownHandlers = new Set<(params: MouseEventParams) => void>();
  private mouseDownBridge: ((params: MouseEventParams) => void) | null = null;
  private readonly studyHandlers = new Set<(entityId: EntityId, eventType: string) => void>();
  private studyBridge: ((entityId: EntityId, eventType: string) => void) | null = null;
  /** Linked-crosshair lines must not count as drawings the user made. */
  private ignoreDrawingEvents = false;
  private readonly ignoredDrawingIds = new Set<string>();

  constructor(symbol: string, interval: Interval) {
    this.state = createStore<ChartState>({ symbol, interval, ready: false, error: null });
  }

  setSyncHooks(hooks: ChartSyncHooks): void {
    this.syncHooks = hooks;
  }

  /** Call from `onChartReady`. */
  attach(widget: IChartingLibraryWidget): void {
    this.widget = widget;
    const chart = widget.activeChart();

    const forceCountdown = () => {
      try {
        widget.applyOverrides({ "mainSeriesProperties.showCountdown": true });
      } catch {
        /* chart tearing down */
      }
    };

    const syncSymbol = () => {
      const ext = chart.symbolExt();
      const ticker = stripExchange(ext?.ticker ?? ext?.name ?? chart.symbol());
      const previous = this.state.get().symbol;
      this.patch({ symbol: ticker });
      forceCountdown();
      this.syncHooks.onSymbolChanged?.(ticker, previous);
    };
    chart.onSymbolChanged().subscribe(null, syncSymbol);
    chart.onIntervalChanged().subscribe(null, (interval) => {
      markTfSwitch();
      const previous = this.state.get().interval;
      this.patch({ interval });
      forceCountdown();
      this.pinMultiMonth(String(interval));
      this.syncHooks.onIntervalChanged?.(interval, previous);
    });
    chart.crossHairMoved().subscribe(null, (params) => {
      this.scheduleCrosshair(params);
      if (typeof params.time === "number" && Number.isFinite(params.time)) {
        const price = typeof params.price === "number" && Number.isFinite(params.price) ? params.price : Number.NaN;
        this.syncHooks.onCrosshairMoved?.(params.time, price);
      }
    });

    try {
      chart.onVisibleRangeChanged().subscribe(null, (range) => {
        this.holdMultiMonthView(undefined, range);
        this.syncHooks.onVisibleRangeChanged?.(range.from, range.to);
      });
    } catch {
      /* older builds */
    }
    this.pinMultiMonth(String(chart.resolution()));

    this.patch({ ready: true, error: null, symbol: stripExchange(chart.symbol()), interval: chart.resolution() });

    forceCountdown();
    try {
      chart.dataReady(() => forceCountdown());
    } catch {
      window.setTimeout(forceCountdown, 500);
    }
    window.setTimeout(forceCountdown, 500);
    window.setTimeout(forceCountdown, 1_200);
    window.setTimeout(forceCountdown, 3_000);

    if (this.desiredTheme && this.desiredTheme !== widget.getTheme()) void this.applyTheme(this.desiredTheme);

    // Bind drawing_event + mouse_down + study_event bridges (handlers may register before attach).
    this.bindDrawingBridge(widget);
    this.bindMouseDownBridge(widget);
    this.bindStudyBridge(widget);
    // Match TradingView default: one-shot drawings (return to Cross after each shape).
    this.ensureStayInDrawingModeOff();
    window.setTimeout(() => this.ensureStayInDrawingModeOff(), 200);
    window.setTimeout(() => this.ensureStayInDrawingModeOff(), 800);
    // Belt-and-suspenders: finished user shapes return to Cross even if
    // layout-sync missed the create event. Never oneshot for:
    // - Path / Text / Note / Callout (still editing), or
    // - Forge indicator overlays (Sessions boxes etc.) — those create storms
    //   were forcing Cross and cancelling Text mid-edit.
    if (!this.oneShotDrawingHandler) {
      this.oneShotDrawingHandler = (id, eventType) => {
        if (eventType !== "create") return;
        if (this.isIgnoredDrawing(id)) return;
        const chart = this.activeChart();
        if (
          shouldSkipDrawingOneShot({
            chart,
            entityId: id,
            selectedTool: this.selectedLineTool(),
            armedTool: this.lastArmedTool,
          })
        ) {
          return;
        }
        this.lastArmedTool = "cursor";
        void this.exitDrawingTool();
        window.setTimeout(() => void this.exitDrawingTool(), 50);
        window.setTimeout(() => void this.exitDrawingTool(), 180);
        window.setTimeout(() => void this.exitDrawingTool(), 450);
      };
      this.drawingHandlers.add(this.oneShotDrawingHandler);
    }
  }

  private bindDrawingBridge(widget: IChartingLibraryWidget): void {
    if (this.drawingBridge) {
      try {
        widget.unsubscribe("drawing_event", this.drawingBridge);
      } catch {
        /* ignore */
      }
      this.drawingBridge = null;
    }
    const bridge = (entityId: EntityId, eventType: string) => {
      for (const handler of this.drawingHandlers) {
        try {
          handler(entityId, eventType);
        } catch {
          /* ignore */
        }
      }
    };
    try {
      widget.subscribe("drawing_event", bridge);
      this.drawingBridge = bridge;
    } catch {
      this.drawingBridge = null;
    }
  }

  private bindMouseDownBridge(widget: IChartingLibraryWidget): void {
    if (this.mouseDownBridge) {
      try {
        widget.unsubscribe("mouse_down", this.mouseDownBridge);
      } catch {
        /* ignore */
      }
      this.mouseDownBridge = null;
    }
    const bridge = (params: MouseEventParams) => {
      for (const handler of this.mouseDownHandlers) {
        try {
          handler(params);
        } catch {
          /* ignore */
        }
      }
    };
    try {
      widget.subscribe("mouse_down", bridge);
      this.mouseDownBridge = bridge;
    } catch {
      this.mouseDownBridge = null;
    }
  }

  private bindStudyBridge(widget: IChartingLibraryWidget): void {
    if (this.studyBridge) {
      try {
        widget.unsubscribe("study_event", this.studyBridge);
      } catch {
        /* ignore */
      }
      this.studyBridge = null;
    }
    const bridge = (entityId: EntityId, eventType: string) => {
      for (const handler of this.studyHandlers) {
        try {
          handler(entityId, eventType);
        } catch {
          /* ignore */
        }
      }
    };
    try {
      widget.subscribe("study_event", bridge);
      this.studyBridge = bridge;
    } catch {
      this.studyBridge = null;
    }
  }

  detach(): void {
    cancelAnimationFrame(this.crosshairFrame);
    if (this.widget && this.drawingBridge) {
      try {
        this.widget.unsubscribe("drawing_event", this.drawingBridge);
      } catch {
        /* ignore */
      }
    }
    if (this.widget && this.mouseDownBridge) {
      try {
        this.widget.unsubscribe("mouse_down", this.mouseDownBridge);
      } catch {
        /* ignore */
      }
    }
    if (this.widget && this.studyBridge) {
      try {
        this.widget.unsubscribe("study_event", this.studyBridge);
      } catch {
        /* ignore */
      }
    }
    this.drawingBridge = null;
    this.mouseDownBridge = null;
    this.studyBridge = null;
    this.widget = null;
    this.patch({ ready: false });
  }

  fail(message: string): void {
    this.patch({ ready: false, error: message });
  }

  get isReady(): boolean {
    return this.widget !== null && this.state.get().ready;
  }

  /** Raw widget for features that need APIs not wrapped here (e.g. Bar Replay). */
  getWidget(): IChartingLibraryWidget | null {
    return this.widget;
  }

  setSymbol(ticker: string): void {
    const chart = this.activeChart();
    if (!chart) return;
    void chart.setSymbol(ticker);
  }

  setInterval(interval: Interval): void {
    markTfSwitch();
    invalidateChartExportCache();
    void this.activeChart()?.setResolution(interval as ResolutionString, { doNotActivateChart: true });
  }

  /**
   * Restore interval after a redirected header TF change.
   * Updates the widget and local store without relying on the async CL event.
   */
  restoreInterval(interval: Interval): void {
    markTfSwitch();
    invalidateChartExportCache();
    this.patch({ interval });
    void this.activeChart()?.setResolution(interval as ResolutionString, { doNotActivateChart: true });
  }

  /** Same for symbol restore after redirected header search. */
  restoreSymbol(ticker: string): void {
    this.patch({ symbol: ticker });
    this.setSymbol(ticker);
  }


  /**
   * 3M / 6M / 12M stay on the same candle series. A viewport wider than about
   * a decade makes the library build the whole span and the chart never opens.
   */
  /** Open 3M / 6M / 12M on the recent page, even while the previous zoom is still on screen. */
  private pinMultiMonth(interval: string): void {
    const view = multiMonthViewport(interval);
    if (!view) return;
    const chart = this.activeChart();
    if (!chart) return;
    const apply = () => {
      try {
        void chart.setVisibleRange(view);
      } catch {
        /* chart tearing down */
      }
    };
    apply();
    window.setTimeout(apply, 60);
    window.setTimeout(apply, 350);
    window.setTimeout(apply, 1_000);
  }

  private holdMultiMonthView(resolution?: string, range?: { from: number; to: number } | null): void {
    const chart = this.activeChart();
    if (!chart) return;
    const interval = resolution ?? this.state.get().interval;
    const current = range === undefined ? this.getVisibleRange() : range;
    const next = cappedMultiMonthRange(interval, current?.from ?? Number.NaN, current?.to ?? Number.NaN);
    if (!next) return;
    try {
      void chart.setVisibleRange(next);
    } catch {
      /* range API unavailable while the chart is tearing down */
    }
  }

  getVisibleRange(): { from: number; to: number } | null {
    try {
      const range = this.activeChart()?.getVisibleRange();
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return null;
      return { from: range.from, to: range.to };
    } catch {
      return null;
    }
  }

  /** Visible price scale range for the main series (for on-chart trade chips). */
  getVisiblePriceRange(): { from: number; to: number } | null {
    try {
      const chart = this.activeChart() as
        | (IChartWidgetApi & {
            getPanes?: () => Array<{
              getMainSourcePriceScale?: () => { getVisiblePriceRange?: () => { from: number; to: number } | null } | null;
            }>;
            getPriceScaleById?: (id: string) => { getVisiblePriceRange?: () => { from: number; to: number } | null } | null;
          })
        | null;
      if (!chart) return null;
      const fromPane = chart.getPanes?.()?.[0]?.getMainSourcePriceScale?.()?.getVisiblePriceRange?.();
      if (fromPane && Number.isFinite(fromPane.from) && Number.isFinite(fromPane.to) && fromPane.to !== fromPane.from) {
        return { from: fromPane.from, to: fromPane.to };
      }
      const right = chart.getPriceScaleById?.("right")?.getVisiblePriceRange?.();
      if (right && Number.isFinite(right.from) && Number.isFinite(right.to) && right.to !== right.from) {
        return { from: right.from, to: right.to };
      }
      return null;
    } catch {
      return null;
    }
  }

  async setVisibleRange(from: number, to: number): Promise<void> {
    const chart = this.activeChart();
    if (!chart) return;
    try {
      await chart.setVisibleRange({ from, to });
    } catch {
      /* ignore */
    }
  }

  /** Show the last `spanMs` of the series without changing the interval. */
  showDateRange(fromMs: number): void {
    const to = Math.floor(Date.now() / 1000);
    const from = Math.floor(fromMs / 1000);
    if (to <= from) return;
    void this.setVisibleRange(from, to);
  }

  /** Regular price scale ↔ percentage, the mobile “%” control. */
  togglePercentageScale(): void {
    try {
      const chart = this.activeChart() as IChartWidgetApi & {
        getPanes?: () => Array<{
          getMainSourcePriceScale?: () => {
            getMode?: () => number;
            setMode?: (mode: number) => void;
          } | null;
        }>;
      };
      const scale = chart?.getPanes?.()?.[0]?.getMainSourcePriceScale?.();
      if (!scale?.getMode || !scale.setMode) return;
      // PriceScaleMode.Percentage = 2, Normal = 0.
      scale.setMode(scale.getMode() === 2 ? 0 : 2);
    } catch {
      /* chart tearing down */
    }
  }

  /**
   * Fit the price scale to the candles again. A saved layout keeps auto scale
   * off after the axis was dragged once, and then older candles were drawn
   * above or below the visible prices, so the chart looked empty there.
   */
  restoreAutoScale(): void {
    try {
      const chart = this.activeChart() as IChartWidgetApi & {
        getPanes?: () => Array<{
          getMainSourcePriceScale?: () => {
            isAutoScale?: () => boolean;
            setAutoScale?: (on: boolean) => void;
          } | null;
        }>;
      };
      for (const pane of chart?.getPanes?.() ?? []) {
        const scale = pane.getMainSourcePriceScale?.();
        if (scale?.setAutoScale && scale.isAutoScale?.() === false) scale.setAutoScale(true);
      }
    } catch {
      /* chart tearing down */
    }
  }

  /** Ask the library iframe to reflow after its box changes size. */
  requestResize(): void {
    const widget = this.widget;
    if (!widget) return;
    try {
      const iframe = (widget as unknown as { _iFrame?: HTMLIFrameElement })._iFrame;
      const win = iframe?.contentWindow;
      if (!win) return;
      // The outer window resize handler only acts in fullscreen mode.
      // The chart inside the iframe lays out from its own window size.
      win.dispatchEvent(new Event("resize"));
    } catch {
      /* ignore */
    }
  }

  /** Turn off sticky drawing mode so tools return to Cross after one use. */
  ensureStayInDrawingModeOff(): void {
    try {
      const chart = this.activeChart() as
        | (IChartWidgetApi & {
            getCheckableActionState?: (id: string) => boolean | null;
            executeActionById: (id: string) => void;
          })
        | null;
      if (!chart?.executeActionById) return;
      const state = chart.getCheckableActionState?.("stayInDrawingModeAction");
      // true = sticky draw ON; null/undefined = unknown — only toggle when ON.
      if (state === true) {
        chart.executeActionById("stayInDrawingModeAction");
      }
    } catch {
      /* ignore */
    }
  }

  /** Force Cross tool + stay-in-draw OFF (TradingView one-shot default). */
  async exitDrawingTool(): Promise<void> {
    this.ensureStayInDrawingModeOff();
    const pickCursor = async () => {
      this.ensureStayInDrawingModeOff();
      try {
        await this.widget?.selectLineTool("cursor" as never);
      } catch {
        try {
          await this.widget?.selectLineTool("arrow_cursor" as never);
        } catch {
          /* ignore */
        }
      }
    };
    await pickCursor();
  }

  /** Switch theme now, or as soon as the widget becomes ready. */
  async changeTheme(mode: ThemeMode): Promise<void> {
    this.desiredTheme = mode;
    if (this.isReady && this.widget?.getTheme() !== mode) await this.applyTheme(mode);
  }

  async addHorizontalLine({ price, text, color }: HorizontalLineOptions): Promise<EntityId | null> {
    const chart = this.activeChart();
    if (!chart) return null;
    try {
      return await chart.createShape(
        { time: Math.floor(Date.now() / 1000), price },
        {
          shape: "horizontal_line",
          text,
          lock: true,
          disableSelection: true,
          disableSave: true,
          disableUndo: true,
          showInObjectsTree: false,
          overrides: {
            linecolor: color,
            textcolor: color,
            linestyle: 2,
            linewidth: 1,
            showLabel: true,
            showPrice: true,
            horzLabelsAlign: "right",
            vertLabelsAlign: "middle",
          },
        },
      );
    } catch {
      return null;
    }
  }

  removeEntity(id: EntityId): void {
    try {
      this.activeChart()?.removeEntity(id, { disableUndo: true });
    } catch {
      /* entity already gone */
    }
  }

  saveState(onSaved: (state: object) => void): void {
    this.widget?.save(onSaved);
  }

  /** Ensure a Volume study exists (opt-in only — not used at startup). */
  ensureVolumeStudy(): void {
    try {
      const chart = this.activeChart() as
        | (IChartWidgetApi & {
            getAllStudies?: () => Array<{ name?: string; id?: string }>;
            createStudy?: (
              name: string,
              forceOverlay?: boolean,
              lock?: boolean,
              inputs?: unknown,
            ) => Promise<unknown>;
          })
        | null;
      if (!chart?.createStudy) return;
      const studies = chart.getAllStudies?.() ?? [];
      const hasVolume = studies.some(
        (s) => /volume/i.test(s.name ?? "") || /volume/i.test(String(s.id ?? "")),
      );
      if (hasVolume) return;
      void chart.createStudy("Volume", false, false);
    } catch {
      /* study API unavailable */
    }
  }

  /** Drop saved Forge VIP studies on the product chart. Dev keeps them. */
  removeProductVipStudies(): void {
    if (isDevSite() || !this.widget) return;
    const count = this.widget.chartsCount?.() ?? 1;
    for (let index = 0; index < count; index += 1) {
      try {
        const chart = this.widget.chart(index);
        for (const study of chart.getAllStudies?.() ?? []) {
          if (study.id == null || !isVipForgeIndicator(String(study.name ?? ""))) continue;
          chart.removeEntity(study.id, { disableUndo: true });
        }
      } catch {
        /* chart not ready */
      }
    }
  }

  /** Remove the default Volume pane so it does not load at startup. */
  removeVolumeStudy(): void {
    try {
      const chart = this.activeChart() as
        | (IChartWidgetApi & {
            getAllStudies?: () => Array<{ name?: string; id?: EntityId | string }>;
          })
        | null;
      if (!chart?.getAllStudies) return;
      for (const study of chart.getAllStudies()) {
        const name = (study.name ?? "").trim();
        // Only the plain Volume study — leave Volume Profile / VRVP alone.
        if (!/^volume$/i.test(name) || study.id == null) continue;
        this.removeEntity(study.id as EntityId);
      }
    } catch {
      /* study API unavailable */
    }
  }

  /**
   * Run a Pine draft:
   * - Orca → JS structure/DR engine + chart drawings
   * - SMA/EMA/RSI/MACD → Charting Library studies
   * - else → compile-style error (never silent SMA)
   */
  async runPineDraft(code: string): Promise<{ ok: boolean; message: string }> {
    const resolved = resolvePineStudy(code);
    if (!resolved.ok) {
      return { ok: false, message: resolved.message };
    }
    if (resolved.kind === "orca") {
      return this.runOrcaDraft(code, resolved.label);
    }
    const req = resolved.study;
    try {
      const chart = this.activeChart();
      if (!chart) {
        return { ok: false, message: "Chart not ready — wait for candles, then Add to chart again" };
      }
      const id = await chart.createStudy(
        req.studyName,
        req.forceOverlay,
        false,
        req.inputs,
        req.overrides ?? {},
      );
      if (id == null) {
        return { ok: false, message: `Could not add ${req.label} — study API returned null` };
      }
      return { ok: true, message: `Added ${req.label} to chart` };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Failed to add study",
      };
    }
  }

  private async runOrcaDraft(code: string, label: string): Promise<{ ok: boolean; message: string }> {
    const chart = this.activeChart();
    if (!chart) {
      return { ok: false, message: "Chart not ready — wait for candles, then Add to chart again" };
    }
    try {
      const exported = await chart.exportData({
        includeTime: true,
        includeSeries: true,
        includedStudies: [],
      });
      const bars = barsFromChartExport(exported);
      if (bars.length < 20) {
        return { ok: false, message: "Not enough bars to run Orca — scroll/load more history" };
      }
      const inputs = parseOrcaInputs(code);
      const cmds = computeOrcaDraws(bars, inputs);
      for (const id of this.orcaEntityIds) {
        this.removeEntity(id);
      }
      this.orcaEntityIds = [];
      const ids = await paintOrcaOnChart(chart, cmds);
      this.orcaEntityIds = ids;
      return {
        ok: true,
        message: `Added ${label} — ${ids.length} drawings (${bars.length} bars)`,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Orca runtime failed",
      };
    }
  }

  /** Currently selected drawing tool / cursor on this widget. */
  selectedLineTool(): string | null {
    try {
      return this.widget?.selectedLineTool() ?? null;
    } catch {
      return null;
    }
  }

  /** Select a drawing tool (same as left toolbar click). */
  async selectLineTool(tool: string): Promise<void> {
    try {
      const key = tool.trim().toLowerCase();
      const isCursor =
        key === "cursor" || key === "arrow_cursor" || key === "eraser" || key === "dot";
      // Text / Anchored Text need the editor alive — do not hammer stay-in-draw OFF.
      const isTextMenu = isTextMenuDrawingTool(tool);
      if (!isCursor) {
        this.lastArmedTool = tool;
      }
      // Re-selecting Text/Path while already armed cancels the in-chart editor.
      const already = this.selectedLineTool();
      if (
        already &&
        already.toLowerCase() === key &&
        (isTextMenu || isOpenEndedDrawingTool(tool))
      ) {
        return;
      }
      if (isCursor) {
        this.ensureStayInDrawingModeOff();
      }
      await this.widget?.selectLineTool(tool as never);
      if (isTextMenu) return;
      // Keep stay-in-draw OFF so finished shapes return to Cross (TV default).
      this.ensureStayInDrawingModeOff();
      window.setTimeout(() => this.ensureStayInDrawingModeOff(), 0);
      window.setTimeout(() => this.ensureStayInDrawingModeOff(), 120);
      window.setTimeout(() => this.ensureStayInDrawingModeOff(), 320);
    } catch {
      /* ignore */
    }
  }

  /** Subscribe to left-toolbar tool changes. */
  onSelectedLineToolChanged(handler: () => void): () => void {
    const w = this.widget;
    if (!w) return () => undefined;
    try {
      w.subscribe("onSelectedLineToolChanged", handler);
      return () => {
        try {
          w.unsubscribe("onSelectedLineToolChanged", handler);
        } catch {
          /* ignore */
        }
      };
    } catch {
      return () => undefined;
    }
  }

  /** Subscribe to drawing create / move / remove / property changes. */
  onDrawingEvent(handler: (entityId: EntityId, eventType: string) => void): () => void {
    this.drawingHandlers.add(handler);
    if (this.widget && !this.drawingBridge) {
      this.bindDrawingBridge(this.widget);
    }
    return () => {
      this.drawingHandlers.delete(handler);
    };
  }

  /** Clicks inside the chart iframe (for active-pane selection). */
  onMouseDown(handler: (params: MouseEventParams) => void): () => void {
    this.mouseDownHandlers.add(handler);
    if (this.widget && !this.mouseDownBridge) {
      this.bindMouseDownBridge(this.widget);
    }
    return () => {
      this.mouseDownHandlers.delete(handler);
    };
  }

  /** Study create/remove on this chart (multi-pane: migrate header-added studies). */
  onStudyEvent(handler: (entityId: EntityId, eventType: string) => void): () => void {
    this.studyHandlers.add(handler);
    if (this.widget && !this.studyBridge) {
      this.bindStudyBridge(this.widget);
    }
    return () => {
      this.studyHandlers.delete(handler);
    };
  }

  private resolveStudyCreateName(displayName: string): string {
    const name = displayName.trim();
    if (!name) return name;
    // Custom indicators must be recreated with their metainfo id, not the
    // friendly display name (createStudy("Dealing Ranges") fails silently).
    if (/dealing\s*ranges/i.test(name)) return DEALING_RANGES_STUDY_ID;
    if (/irl\s*\/\s*erl|irl\s*·\s*erl/i.test(name)) return IRL_ERL_STUDY_ID;
    if (/^watermark$/i.test(name) || /forge\s*watermark/i.test(name)) return WATERMARK_STUDY_ID;
    if (/forge\s*structure\s*intelligence|forge\s*si/i.test(name)) return SI_STUDY_ID;
    if (/forge\s*sessions|sessions\s*\[luxalgo\]/i.test(name)) return SESSIONS_STUDY_ID;
    if (/fractal\s*(&|and)?\s*time|fractal\s*time\s*alignment|time\s*fractal\s*season/i.test(name)) return FRACTAL_TIME_STUDY_ID;
    if (/ny\s*sweep\s*setup/i.test(name)) return SWEEP_SETUP_STUDY_ID;
    if (/williams\s*fractals?/i.test(name)) return WILLIAMS_FRACTALS_STUDY_ID;
    if (/zig\s*zag/i.test(name)) return ZIGZAG_STUDY_ID;
    if (/forge\s*trading\s*assistant|forge\s*ta\b/i.test(name)) return FTA_STUDY_ID;
    if (/forge\s*certainty/i.test(name)) return CERTAINTY_STUDY_ID;
    if (/forge\s*replay\s*mentor|replay\s*mentor/i.test(name)) return REPLAY_MENTOR_STUDY_ID;
    if (/ict\s*htf\s*candles/i.test(name)) return HTF_CANDLES_STUDY_ID;
    return name;
  }

  private readStudyInputs(entityId: EntityId): Record<string, unknown> {
    const chart = this.activeChart();
    if (!chart) return {};
    try {
      const study = chart.getStudyById(entityId);
      const inputs: Record<string, unknown> = {};
      for (const item of study.getInputValues()) {
        const id = (item as { id?: string }).id;
        const value = (item as { value?: unknown }).value;
        if (id != null) inputs[id] = value;
      }
      return inputs;
    } catch {
      return {};
    }
  }

  /** Read a study without removing it (Indicators sync clone). */
  snapshotStudy(entityId: EntityId): {
    readonly name: string;
    readonly inputs: Record<string, unknown>;
    readonly forceOverlay?: boolean;
  } | null {
    const chart = this.activeChart();
    if (!chart) return null;
    try {
      const info = chart
        .getAllStudies()
        .find((s: { id?: string | EntityId; name?: string }) => String(s.id) === String(entityId));
      const displayName = (info?.name || "").trim();
      if (!displayName) return null;
      return {
        name: this.resolveStudyCreateName(displayName),
        inputs: this.readStudyInputs(entityId),
      };
    } catch {
      return null;
    }
  }

  /** Snapshot every study currently on this chart (for Indicators sync seed). */
  listStudySnapshots(): Array<{
    readonly name: string;
    readonly inputs: Record<string, unknown>;
    readonly forceOverlay?: boolean;
  }> {
    const chart = this.activeChart();
    if (!chart) return [];
    try {
      const out: Array<{
        readonly name: string;
        readonly inputs: Record<string, unknown>;
        readonly forceOverlay?: boolean;
      }> = [];
      for (const s of chart.getAllStudies()) {
        const id = (s as { id?: EntityId }).id;
        const displayName = String((s as { name?: string }).name ?? "").trim();
        if (!id || !displayName) continue;
        out.push({
          name: this.resolveStudyCreateName(displayName),
          inputs: this.readStudyInputs(id),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * Snapshot a study for cloning onto another pane, then remove it locally.
   * Returns null when the study cannot be read.
   */
  takeStudyForMigrate(entityId: EntityId): {
    readonly name: string;
    readonly inputs: Record<string, unknown>;
    readonly forceOverlay?: boolean;
  } | null {
    const snap = this.snapshotStudy(entityId);
    if (!snap) return null;
    try {
      this.activeChart()?.removeEntity(entityId);
    } catch {
      /* ignore */
    }
    return snap;
  }

  /** Drawings created as the linked crosshair — not user drawings. */
  isIgnoredDrawing(id: EntityId | string): boolean {
    return this.ignoreDrawingEvents || this.ignoredDrawingIds.has(String(id)) || isPortableDrawingRestore(this.activeChart(), String(id));
  }

  /**
   * One locked cross on another pane: vertical line at the same time, and a
   * horizontal line at the same price when the price is known.
   */
  async createCrosshairMarker(time: number, price: number): Promise<{ vert: EntityId; horz: EntityId | null } | null> {
    const chart = this.activeChart();
    if (!chart || !Number.isFinite(time)) return null;
    this.ignoreDrawingEvents = true;
    let vert: EntityId | null = null;
    try {
      vert = await chart.createShape({ time }, CROSSHAIR_LINE);
      if (!vert) return null;
      this.ignoredDrawingIds.add(String(vert));
      let horz: EntityId | null = null;
      if (Number.isFinite(price)) {
        try {
          horz = await chart.createShape({ time, price }, CROSSHAIR_LINE_HORZ);
        } catch {
          horz = null;
        }
        if (horz) this.ignoredDrawingIds.add(String(horz));
      }
      return { vert, horz };
    } catch {
      if (vert) {
        try {
          chart.removeEntity(vert, { disableUndo: true });
        } catch {
          /* already gone */
        }
        this.ignoredDrawingIds.delete(String(vert));
      }
      return null;
    } finally {
      this.ignoreDrawingEvents = false;
    }
  }

  /** Move the linked cross. Returns false when the shape is gone. */
  moveCrosshairMarker(vert: EntityId, horz: EntityId | null, time: number, price: number): boolean {
    const chart = this.activeChart();
    if (!chart || !Number.isFinite(time)) return false;
    try {
      chart.getShapeById(vert).setPoints([{ time }]);
      if (horz && Number.isFinite(price)) {
        chart.getShapeById(horz).setPoints([{ time, price }]);
      }
      return true;
    } catch {
      return false;
    }
  }

  forgetIgnoredDrawing(id: EntityId | string): void {
    this.ignoredDrawingIds.delete(String(id));
  }

  /** Locked vertical line used as a multipane crosshair stand-in. */
  async createVerticalLineMarker(time: number): Promise<EntityId | null> {
    const chart = this.activeChart();
    if (!chart || !Number.isFinite(time)) return null;
    try {
      return await chart.createShape(
        { time },
        {
          shape: "vertical_line",
          lock: true,
          disableSelection: true,
          disableSave: true,
          disableUndo: true,
          showInObjectsTree: false,
          overrides: {
            linecolor: "#787B86",
            linestyle: 2,
            linewidth: 1,
            showLabel: false,
            showTime: false,
            transparency: 30,
          },
        },
      );
    } catch {
      return null;
    }
  }

  /** Move an existing vertical-line marker to `time`. Returns false if gone. */
  moveVerticalLineMarker(entityId: EntityId, time: number): boolean {
    const chart = this.activeChart();
    if (!chart || !Number.isFinite(time)) return false;
    try {
      const shape = chart.getShapeById(entityId);
      shape.setPoints([{ time }]);
      return true;
    } catch {
      return false;
    }
  }

  /** Create a study from a migrated snapshot. */
  createStudyFromSnapshot(
    name: string,
    inputs: Record<string, unknown>,
    forceOverlay = false,
  ): void {
    const chart = this.activeChart();
    if (!chart) return;
    if (!isDevSite() && isVipForgeIndicator(name)) return;
    const fallback =
      name.includes("@")
        ? (name.split("@")[0] ?? name)
        : /dealing\s*ranges/i.test(name)
          ? DEALING_RANGES_STUDY_ID
          : /irl\s*\/\s*erl|irl\s*·\s*erl/i.test(name)
            ? IRL_ERL_STUDY_ID
            : /^watermark$/i.test(name) || /forge\s*watermark/i.test(name)
              ? WATERMARK_STUDY_ID
            : /forge\s*structure\s*intelligence|forge\s*si/i.test(name)
              ? SI_STUDY_ID
              : /forge\s*sessions|sessions\s*\[luxalgo\]/i.test(name)
                ? SESSIONS_STUDY_ID
              : /fractal\s*(&|and)?\s*time|fractal\s*time\s*alignment/i.test(name)
                ? FRACTAL_TIME_STUDY_ID
              : /ny\s*sweep\s*setup/i.test(name)
                ? SWEEP_SETUP_STUDY_ID
              : /williams\s*fractals?/i.test(name)
                ? WILLIAMS_FRACTALS_STUDY_ID
              : /zig\s*zag/i.test(name)
                ? ZIGZAG_STUDY_ID
                : /forge\s*trading\s*assistant|forge\s*ta\b/i.test(name)
                  ? FTA_STUDY_ID
                  : /forge\s*certainty/i.test(name)
                    ? CERTAINTY_STUDY_ID
                    : /forge\s*replay\s*mentor|replay\s*mentor/i.test(name)
                      ? REPLAY_MENTOR_STUDY_ID
                      : /ict\s*htf\s*candles/i.test(name)
                        ? HTF_CANDLES_STUDY_ID
                        : null;
    void chart
      .createStudy(name, forceOverlay, false, inputs as never)
      .catch(() => {
        if (!fallback || fallback === name) return null;
        return chart.createStudy(fallback, forceOverlay, false, inputs as never);
      })
      .catch(() => null);
  }

  /** Open the library Object Tree (layers) for drawings / studies. */
  openObjectTree(): void {
    try {
      this.activeChart()?.executeActionById("paneObjectTree");
    } catch {
      /* chart not ready */
    }
  }

  /** Open the Forge Indicators dialog (TV-style list). */
  openIndicators(): void {
    try {
      window.dispatchEvent(new CustomEvent("forge:open-indicators"));
      return;
    } catch {
      /* fall through */
    }
    this.openNativeIndicators();
  }

  /** Open Charting Library’s native insert-indicator dialog. */
  openNativeIndicators(): void {
    // Bypass Forge intercept for this open (see indicators-intercept.ts).
    allowNativeIndicatorsOnce();
    window.setTimeout(() => {
      try {
        this.activeChart()?.executeActionById("insertIndicator");
      } catch {
        /* chart not ready */
      }
    }, 30);
  }

  /**
   * Add a study by metainfo id (custom) or built-in name.
   * Tries studyId first, then optional display-name fallback.
   */
  async addIndicator(studyId: string, displayName?: string): Promise<boolean> {
    const chart = this.activeChart();
    if (!chart) return false;
    if (!isDevSite() && (isVipForgeIndicator(studyId) || (displayName != null && isVipForgeIndicator(displayName)))) {
      return false;
    }
    const tryCreate = async (name: string) => {
      try {
        const id = await chart.createStudy(name, false, false);
        return id != null;
      } catch {
        return false;
      }
    };
    if (await tryCreate(studyId)) return true;
    if (displayName && displayName !== studyId && (await tryCreate(displayName))) return true;
    // Custom studies sometimes accept the bare prefix before @.
    if (studyId.includes("@")) {
      const bare = studyId.split("@")[0]!;
      if (await tryCreate(bare)) return true;
    }
    return false;
  }

  /** Open the compare / add-symbol dialog on the active chart. */
  openCompare(): void {
    try {
      this.activeChart()?.executeActionById("compareOrAdd");
    } catch {
      /* chart not ready */
    }
  }

  /** Switch the main series style (candles, line, area, …). */
  setChartType(type: number): void {
    try {
      (this.activeChart() as { setChartType?: (next: number) => void } | null)?.setChartType?.(type);
    } catch {
      /* chart not ready */
    }
  }

  /** Open symbol search dialog. */
  openSymbolSearch(): void {
    // Prefer Forge Faraz-style picker (AppShell listens for this event).
    try {
      window.dispatchEvent(new CustomEvent("forge:open-symbol-search"));
      return;
    } catch {
      /* fall through */
    }
    try {
      this.activeChart()?.executeActionById("symbolSearch");
    } catch {
      /* chart not ready */
    }
  }

  /** Close library popups/dialogs (used when redirecting header actions to another pane). */
  closePopupsAndDialogs(): void {
    try {
      this.widget?.closePopupsAndDialogs();
    } catch {
      /* chart not ready */
    }
  }

  /** Toggle the left drawing toolbar (mobile Draw button). */
  toggleDrawingToolbar(): void {
    try {
      this.activeChart()?.executeActionById("drawingToolbarAction");
    } catch {
      /* chart not ready */
    }
  }

  /** Ensure left drawing toolbar starts collapsed. */
  ensureDrawingToolbarCollapsed(): void {
    try {
      const chart = this.activeChart() as
        | (IChartWidgetApi & {
            getCheckableActionState?: (id: string) => boolean;
          })
        | null;
      if (!chart?.getCheckableActionState) return;
      if (chart.getCheckableActionState("drawingToolbarAction")) {
        chart.executeActionById("drawingToolbarAction");
      }
    } catch {
      /* chart not ready */
    }
  }

  /** Ensure left drawing toolbar is visible (Forge mobile floating pill). */
  ensureDrawingToolbarOpen(): void {
    try {
      const chart = this.activeChart() as
        | (IChartWidgetApi & {
            getCheckableActionState?: (id: string) => boolean;
          })
        | null;
      if (!chart?.getCheckableActionState) return;
      if (!chart.getCheckableActionState("drawingToolbarAction")) {
        chart.executeActionById("drawingToolbarAction");
      }
    } catch {
      /* chart not ready */
    }
  }

  undo(): void {
    try {
      this.activeChart()?.executeActionById("undo");
    } catch {
      /* chart not ready */
    }
  }

  redo(): void {
    try {
      this.activeChart()?.executeActionById("redo");
    } catch {
      /* chart not ready */
    }
  }

  openChartProperties(): void {
    try {
      this.activeChart()?.executeActionById("chartProperties");
    } catch {
      /* chart not ready */
    }
  }

  takeScreenshot(): void {
    try {
      void this.widget?.takeScreenshot();
    } catch {
      /* chart not ready */
    }
  }

  /* ── internals ─────────────────────────────────────────────────────── */

  private async applyTheme(mode: ThemeMode): Promise<void> {
    if (!this.widget) return;
    await this.widget.changeTheme(mode);
    // Do not paint the theme's candle colors over a color the user chose.
    try {
      this.widget.applyOverrides({
        "mainSeriesProperties.showCountdown": true,
        "mainSeriesProperties.showPriceLine": true,
      });
    } catch {
      /* chart tearing down */
    }
  }

  private activeChart(): IChartWidgetApi | null {
    return this.isReady ? (this.widget?.activeChart() ?? null) : null;
  }

  private patch(partial: Partial<ChartState>): void {
    this.state.update((current) => ({ ...current, ...partial }));
  }

  private scheduleCrosshair(params: CrossHairMovedEventParams): void {
    cancelAnimationFrame(this.crosshairFrame);
    this.crosshairFrame = requestAnimationFrame(() => {
      const series = params.entityValues?.[MAIN_SERIES_ID as EntityId];
      this.crosshair.set({
        time: params.time,
        price: params.price,
        values: series?.values.map(({ title, value }) => ({ title, value })) ?? [],
      });
    });
  }
}
