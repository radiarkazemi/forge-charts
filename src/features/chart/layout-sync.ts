import { migrateStudySafely } from "./indicator-study-actions";
import { resolvedDrawingSymbol } from "@/infrastructure/tradingview/local-save-load-adapter";
import type { Interval } from "@/domain";
import type { EntityId, IChartWidgetApi } from "@/infrastructure/tradingview";
import type { ChartController } from "./chart-controller";
import {
  applyShapeSnapshot,
  createShapeFromSnapshot,
  normalizeShapeName,
  readAllShapeSnapshots,
  readShapeSnapshotRetry,
  type ShapeSnapshot,
} from "./drawing-sync";
import {
  isForgeOverlayDrawing,
  isTextMenuDrawingTool,
  shouldSkipDrawingOneShot,
} from "./drawing-oneshot-guard";
import { isOpenEndedDrawingTool } from "./open-ended-draw-tools";
import { isChartPaintBusy, markChartPaintBusy } from "./study-paint-gate";

export interface LayoutSyncFlags {
  readonly symbol: boolean;
  readonly interval: boolean;
  readonly crosshair: boolean;
  /** Pan / scroll / zoom shared across panes (“Scroll / move” in the menu). */
  readonly time: boolean;
  readonly dateRange: boolean;
  /** Mirror drawings across panes (same time/price — works across TFs). */
  readonly drawings: boolean;
  /** Clone new indicators onto every visible pane. */
  readonly indicators: boolean;
}

export const DEFAULT_LAYOUT_SYNC: LayoutSyncFlags = {
  symbol: true,
  interval: false,
  crosshair: false,
  time: false,
  dateRange: false,
  drawings: true,
  indicators: false,
};

interface PaneEntry {
  readonly index: number;
  readonly controller: ChartController;
  unsubDrawing?: () => void;
  unsubMouse?: () => void;
  unsubStudy?: () => void;
}

interface DrawingGroup {
  readonly key: string;
  readonly entities: Map<number, EntityId>;
  /** Canonical create* shape id (e.g. long_position) — used to detect bad mirrors. */
  shape?: string;
}

/**
 * Multi-pane coordination matching TradingView linked layouts:
 * - blue active pane (mouse_down inside each CL iframe)
 * - one shared drawing tool from primary toolbar
 * - drawings synced by absolute time/price both ways
 * - seed existing drawings onto newly visible panes
 */
class LayoutSyncBus {
  private readonly panes = new Map<number, PaneEntry>();
  private flags: LayoutSyncFlags = { ...DEFAULT_LAYOUT_SYNC };
  private locked = false;
  private activeCount = 1;
  private activePane = 0;
  private sharedTool: string | null = null;
  private applyingTool = false;
  private syncingDrawings = false;
  private migratingStudy = false;
  private readonly groups: DrawingGroup[] = [];
  private readonly entityToGroup = new Map<string, DrawingGroup>();
  /** Entity ids created as mirrors — ignore their create events to avoid loops. */
  private readonly mirrorIds = new Set<string>();
  private readonly activeListeners = new Set<(paneIndex: number) => void>();
  private readonly paneStateListeners = new Set<(state: { pane: number; symbol: string; interval: Interval }) => void>();
  private drawTargetPane = 0;
  private seedTimer = 0;
  /** Last intentionally-applied interval per pane (for header routing). */
  private readonly paneIntervals = new Map<number, Interval>();
  private readonly paneSymbols = new Map<number, string>();
  /** Last ticker this pane actually changed to. A repeated event is not a new symbol. */
  private readonly broadcastSymbol = new Map<number, string>();
  /** Pane focused before the latest focusPane (header clicks often re-focus 0). */
  private priorChartPane = 0;
  private lastFocusAtMs = 0;
  /** Last pane the user clicked on the plot (not header/toolbar). */
  private plotFocusPane = 0;
  private plotFocusAtMs = 0;
  /**
   * After a header intercept routes TF to a secondary pane, CL may still mutate
   * pane 0 — snap it back to this value for a short window.
   */
  private primaryIntervalGuard: Interval | null = null;
  private primaryIntervalGuardUntil = 0;
  private primarySymbolGuard: string | null = null;
  private primarySymbolGuardUntil = 0;
  /** Ignore primary onIntervalChanged echoes while we force-restore pane 0. */
  private ignoringPrimaryInterval = false;
  private ignorePrimaryIntervalTimer = 0;
  private restorePrimaryTimer = 0;
  /** Pending re-arm timeouts for drawing tools — must cancel on one-shot reset. */
  private toolReapplyTimers: number[] = [];
  /**
   * After a shape finishes, ignore non-cursor tool echoes from CL for this window.
   * Without it, onSelectedLineToolChanged / stay-in-draw re-arms rectangle after Cross.
   */
  private oneShotLockUntil = 0;
  /** Last user drawing tool that completed oneshot — echoes of THIS tool are dropped. */
  private lastOneShotTool: string | null = null;
  /**
   * Last tool the user explicitly armed from the toolbar.
   * Survives oneshot lock (unlike sharedTool) so Text stays protected while
   * Sessions overlays paint and briefly flip selectedLineTool to cursor.
   */
  private armedTool: string | null = null;
  /** One linked cross per pane (CL has no setCrossHair across widgets). */
  private readonly crosshairMarkers = new Map<number, { vert: EntityId; horz: EntityId | null }>();
  private crosshairRaf = 0;
  private crosshairGen = 0;
  /** Serializes marker creates so a fast mouse cannot stack a column of lines. */
  private crosshairChain: Promise<void> = Promise.resolve();
  private pendingCrosshair: { sourceIndex: number; time: number; price: number } | null = null;
  /** Suppress visible-range echo while we apply a peer’s range. */
  private applyingVisibleRange = false;

  private clearToolReapplyTimers(): void {
    for (const id of this.toolReapplyTimers) window.clearTimeout(id);
    this.toolReapplyTimers = [];
  }

  private scheduleToolReapply(fn: () => void, ms: number): void {
    this.toolReapplyTimers.push(window.setTimeout(fn, ms));
  }

  private isCursorTool(tool: string | null | undefined): boolean {
    return !tool || tool === "cursor" || tool === "arrow_cursor" || tool === "dot";
  }

  private isOneShotLocked(): boolean {
    return Date.now() < this.oneShotLockUntil;
  }

  /** Lock tool selection to Cross so CL / multipane echoes cannot re-arm a shape. */
  private beginOneShotLock(ms = 900, completedTool?: string | null): void {
    this.oneShotLockUntil = Date.now() + ms;
    if (completedTool && !this.isCursorTool(completedTool)) {
      this.lastOneShotTool = completedTool;
    }
    this.clearToolReapplyTimers();
    this.sharedTool = "cursor";
    // Keep armedTool so Text/Path guards still see the user’s intent.
  }

  setFlags(flags: LayoutSyncFlags): void {
    const prev = this.flags;
    // Always keep drawings ON unless the user explicitly turns them off.
    // Interval sync stays OFF unless the user turns it on (independent TFs).
    this.flags = {
      ...DEFAULT_LAYOUT_SYNC,
      ...flags,
      interval: flags.interval === true,
      drawings: flags.drawings !== false,
      indicators: flags.indicators === true,
      time: flags.time === true,
      dateRange: flags.dateRange === true,
      crosshair: flags.crosshair === true,
    };
    // Symbol sync just turned ON — push the active pane’s ticker to every pane
    // so the header and plots stop disagreeing (e.g. NAS100 header / XAUUSD pane).
    if (!prev.symbol && this.flags.symbol) {
      const ticker =
        this.paneSymbols.get(this.activePane) ||
        this.panes.get(this.activePane)?.controller.state.get().symbol ||
        this.paneSymbols.get(0) ||
        "";
      if (ticker) this.notifySymbol(this.activePane, ticker, true);
    }
    // Scroll / date-range just turned ON — mirror the active pane’s visible range now
    // (without waiting for a refresh or the next pan gesture).
    if (
      (!prev.time && this.flags.time) ||
      (!prev.dateRange && this.flags.dateRange)
    ) {
      const src = this.panes.get(this.activePane) ?? this.panes.get(0);
      const range = src?.controller.getVisibleRange();
      if (range) this.notifyVisibleRange(this.activePane, range.from, range.to);
    }
    // Crosshair off → drop temp markers immediately.
    if (prev.crosshair && !this.flags.crosshair) {
      this.clearCrosshairMarkers();
    }
    // Indicators just turned ON — clone studies from the active pane onto peers.
    if (!prev.indicators && this.flags.indicators) {
      void this.seedStudiesFromPane(this.activePane);
    }
  }

  getFlags(): LayoutSyncFlags {
    return this.flags;
  }

  getActiveCount(): number {
    return this.activeCount;
  }

  setActiveCount(count: number): void {
    const prev = this.activeCount;
    this.activeCount = Math.max(1, count);
    if (this.activePane >= this.activeCount) {
      this.focusPane(0);
    }
    if (this.activeCount > prev) {
      // New panes join the layout — clone primary symbol + drawings.
      this.clonePrimarySymbolToNewPanes(prev);
      this.scheduleSeedFromPrimary();
    }
  }

  getActivePane(): number {
    return this.activePane;
  }

  /** Pane that should receive shared-header actions (TV active chart). */
  getHeaderTargetPane(): number {
    return this.headerTargetPane();
  }

  getSharedTool(): string | null {
    return this.sharedTool;
  }

  subscribeActivePane(listener: (paneIndex: number) => void): () => void {
    this.activeListeners.add(listener);
    listener(this.activePane);
    return () => this.activeListeners.delete(listener);
  }

  subscribeActivePaneState(
    listener: (state: { pane: number; symbol: string; interval: Interval }) => void,
  ): () => void {
    this.paneStateListeners.add(listener);
    listener({
      pane: this.activePane,
      symbol: this.getPaneState(this.activePane).symbol,
      interval: this.getPaneState(this.activePane).interval,
    });
    return () => this.paneStateListeners.delete(listener);
  }

  getPaneState(paneIndex: number): { symbol: string; interval: Interval } {
    const entry = this.panes.get(paneIndex);
    const st = entry?.controller.state.get();
    return {
      symbol: this.paneSymbols.get(paneIndex) ?? st?.symbol ?? "",
      interval: this.paneIntervals.get(paneIndex) ?? st?.interval ?? "15",
    };
  }

  /** Change only one pane’s interval (never broadcasts unless Interval sync is ON). */
  setPaneInterval(paneIndex: number, interval: Interval): void {
    const entry = this.panes.get(paneIndex);
    if (!entry?.controller.isReady) return;
    this.withLock(() => {
      entry.controller.setInterval(interval);
      this.paneIntervals.set(paneIndex, interval);
    });
    if (paneIndex === this.activePane) this.emitPaneState();
    if (this.flags.interval === true) {
      this.notifyInterval(paneIndex, interval);
    }
  }

  /** Change only the selected pane’s interval (never broadcasts unless Interval sync is ON). */
  setActivePaneInterval(interval: Interval): void {
    this.setPaneInterval(this.activePane, interval);
  }

  /**
   * Header TF click (TV layers): apply to the active chart only.
   * Interval sync ON → every visible pane. Otherwise only the focused pane.
   * When the focused pane is secondary, guard pane 0 against accidental CL mutation.
   */
  applyHeaderInterval(interval: Interval): void {
    const multi = this.activeCount > 1;
    const syncOn = this.flags.interval === true;
    const target = this.headerTargetPane();

    if (!multi || syncOn) {
      this.setPaneInterval(0, interval);
      return;
    }

    if (target === 0) {
      this.setPaneInterval(0, interval);
      return;
    }

    if (this.activePane !== target) {
      this.activePane = target;
      this.drawTargetPane = target;
      this.emitActive();
      this.emitPaneState();
    }

    const keep = this.paneIntervals.get(0) ?? this.panes.get(0)?.controller.state.get().interval ?? "15";
    this.armPrimaryIntervalGuard(keep);
    this.setPaneInterval(target, interval);
    // CL often still mutates pane 0 from the same click — pin it back.
    if (keep !== interval) this.forceRestorePrimaryInterval(keep);
  }

  /** Change only the selected pane’s symbol (broadcast only when Symbol sync is ON). */
  setActivePaneSymbol(ticker: string): void {
    const active = this.activePane;
    const entry = this.panes.get(active);
    if (!entry?.controller.isReady) return;
    this.withLock(() => {
      entry.controller.setSymbol(ticker);
      this.paneSymbols.set(active, ticker);
    });
    this.emitPaneState();
    if (this.flags.symbol) {
      this.notifySymbol(active, ticker);
    }
  }

  openIndicatorsOnActive(): void {
    // Shared header lives on pane 0 — open the dialog there (full-bleed overlay).
    // Newly created studies are migrated to the active plot via study_event.
    this.panes.get(0)?.controller.openIndicators();
  }

  openSymbolSearchOnActive(): void {
    // Dialog on pane 0; symbol change is routed by handlePrimarySymbolChanged.
    const target = this.headerTargetPane();
    if (this.activeCount > 1 && this.flags.symbol !== true && target > 0) {
      const keep = this.paneSymbols.get(0) ?? this.panes.get(0)?.controller.state.get().symbol ?? "";
      if (keep) {
        this.primarySymbolGuard = keep;
        this.primarySymbolGuardUntil = Date.now() + 2500;
      }
    }
    this.panes.get(0)?.controller.openSymbolSearch();
  }

  undoOnActive(): void {
    this.panes.get(this.activePane)?.controller.undo();
  }

  redoOnActive(): void {
    this.panes.get(this.activePane)?.controller.redo();
  }

  openChartPropertiesOnActive(): void {
    this.panes.get(this.activePane)?.controller.openChartProperties();
  }

  takeScreenshotOnActive(): void {
    this.panes.get(this.activePane)?.controller.takeScreenshot();
  }

  private emitPaneState(): void {
    const st = this.getPaneState(this.activePane);
    for (const listener of this.paneStateListeners) {
      try {
        listener({ pane: this.activePane, ...st });
      } catch {
        /* ignore */
      }
    }
  }

  register(index: number, controller: ChartController): () => void {
    const prev = this.panes.get(index);
    prev?.unsubDrawing?.();
    prev?.unsubMouse?.();
    prev?.unsubStudy?.();
    const entry: PaneEntry = { index, controller };
    entry.unsubDrawing = controller.onDrawingEvent((entityId, eventType) => {
      void this.onDrawingEvent(index, entityId, eventType);
    });
    // Clicks inside the CL iframe never bubble to React — use library mouse_down.
    entry.unsubMouse = controller.onMouseDown((params) => {
      // Primary widget owns the shared header + left toolbar. Clicks there must
      // NOT steal the active layer (TV: header drives whichever chart is selected).
      if (index === 0) {
        const y = params?.clientY ?? 0;
        const x = params?.clientX ?? 0;
        if (y < 52 || x < 56) return;
      }
      this.focusPaneFromPlot(index);
    });
    // Header Indicators dialog always creates studies on pane 0 — migrate to active plot.
    if (index === 0) {
      entry.unsubStudy = controller.onStudyEvent((entityId, eventType) => {
        void this.onPrimaryStudyEvent(entityId, eventType);
      });
    }
    this.panes.set(index, entry);
    if (controller.isReady && this.activeCount > 1) {
      this.scheduleSeedFromPrimary();
    }
    return () => {
      const cur = this.panes.get(index);
      if (cur?.controller === controller) {
        cur.unsubDrawing?.();
        cur.unsubMouse?.();
        cur.unsubStudy?.();
        this.panes.delete(index);
        this.pruneGroupsForPane(index);
      }
    };
  }

  /** Call when a pane's widget becomes ready so we can seed drawings. */
  notifyPaneReady(paneIndex: number): void {
    const entry = this.panes.get(paneIndex);
    if (entry) {
      const st = entry.controller.state.get();
      this.paneIntervals.set(paneIndex, st.interval);
      this.paneSymbols.set(paneIndex, st.symbol);
      this.broadcastSymbol.set(paneIndex, this.normalizeSymbol(st.symbol));
    }
    if (this.activeCount > 1 && this.flags.drawings) {
      this.scheduleSeedFromPrimary();
    }
    // Secondary panes that just became ready: match primary symbol immediately.
    if (paneIndex > 0 && this.activeCount > 1 && this.flags.symbol) {
      const primary = this.panes.get(0);
      const ticker = primary?.controller.state.get().symbol;
      if (ticker && entry) {
        const bare = this.normalizeSymbol(entry.controller.state.get().symbol);
        if (bare !== this.normalizeSymbol(ticker)) {
          this.withLock(() => entry.controller.setSymbol(ticker));
        }
      }
    }
    // Late-ready panes (common for layers 2–3) must inherit the armed tool,
    // otherwise Long/Trend/Fib stay dead on half the 4-pane layout.
    const tool = this.sharedTool;
    if (
      tool &&
      !this.isCursorTool(tool) &&
      tool !== "eraser" &&
      !this.isOneShotLocked() &&
      paneIndex < this.activeCount
    ) {
      void this.applyToolToPane(paneIndex, tool);
      // Hit-testing needs a real size before CL accepts the tool on secondaries.
      this.scheduleToolReapply(() => entry?.controller.requestResize(), 120);
      this.scheduleToolReapply(() => {
        if (this.isOneShotLocked()) return;
        if (this.sharedTool === tool) void this.applyToolToPane(paneIndex, tool);
      }, 350);
    }
  }

  reflowVisible(): void {
    for (const { index, controller } of this.panes.values()) {
      if (index >= this.activeCount) continue;
      controller.requestResize();
    }
  }

  notifyToolSelected(sourceIndex: number, tool: string | null): void {
    if (this.applyingTool) return;
    if (sourceIndex !== 0) return;
    const isCursor = this.isCursorTool(tool);
    // One-shot lock: drop CL *echoes* that re-select the just-finished tool
    // (rectangle/trend). Do NOT block a deliberate new pick (e.g. Text) — and
    // never force Cross while indicator overlays are painting.
    if (!isCursor && this.isOneShotLocked()) {
      const sameAsCompleted =
        tool != null &&
        this.lastOneShotTool != null &&
        tool.toLowerCase() === this.lastOneShotTool.toLowerCase();
      if (sameAsCompleted) {
        void this.applyToolToAllPanes("cursor");
        return;
      }
      // User picked a different tool (Text, …) — clear lock and arm it.
      this.oneShotLockUntil = 0;
      this.lastOneShotTool = null;
    }
    this.clearToolReapplyTimers();
    this.sharedTool = tool;
    // Only arm on a real drawing pick. Cursor echoes from Sessions paint /
    // oneshot must not wipe Text — that left armedTool=cursor and forced Cross
    // onto every pane, cancelling the in-chart text editor mid-click.
    if (!isCursor && tool) {
      this.armedTool = tool;
    }
    // Cursor / eraser: mirror to all panes so every layer returns to Cross.
    if (isCursor || !tool) {
      if (
        isChartPaintBusy() ||
        isOpenEndedDrawingTool(this.armedTool) ||
        isTextMenuDrawingTool(this.armedTool)
      ) {
        return;
      }
      void this.applyToolToAllPanes(tool ?? "cursor");
      return;
    }
    const drawingTool = tool;
    // Drawing tools: arm EVERY visible layer. Arming only the focused pane left
    // 2 of 4 layers without the tool (focus races / late-ready secondaries).
    const target =
      this.drawTargetPane >= 0 && this.drawTargetPane < this.activeCount
        ? this.drawTargetPane
        : this.activePane;
    const pane = Math.max(0, Math.min(this.activeCount - 1, target));
    this.activePane = pane;
    this.drawTargetPane = pane;
    this.emitActive();
    // Text / Anchored Text / Path: CL already armed the tool on the primary
    // toolbar click. Re-selectLineTool (and delayed reapply) cancels the
    // in-chart text editor / multipoint stroke on the placing click.
    const fragile = isTextMenuDrawingTool(drawingTool) || isOpenEndedDrawingTool(drawingTool);
    if (fragile) {
      void this.applyToolToSecondaryPanes(drawingTool);
      return;
    }
    void this.applyToolToAllPanes(drawingTool);
    // Secondaries often need a resize before selectLineTool sticks.
    this.scheduleToolReapply(() => this.reflowVisible(), 80);
    this.scheduleToolReapply(() => {
      if (this.isOneShotLocked()) return;
      if (this.sharedTool === drawingTool) void this.applyToolToAllPanes(drawingTool);
    }, 280);
  }

  focusPane(paneIndex: number): void {
    if (paneIndex < 0 || paneIndex >= this.activeCount) return;
    const changed = this.activePane !== paneIndex;
    if (changed) {
      this.priorChartPane = this.activePane;
      this.lastFocusAtMs = Date.now();
    }
    this.activePane = paneIndex;
    this.drawTargetPane = paneIndex;
    if (changed) {
      this.emitActive();
      this.emitPaneState();
    }
    // Do not re-arm a shape while one-shot lock is holding Cross.
    if (this.isOneShotLocked()) return;
    const tool = this.sharedTool;
    // Never re-select Text/Path on mouse_down — that same click is the place
    // gesture; selectLineTool mid-click aborts the editor / stroke.
    if (
      tool &&
      (isTextMenuDrawingTool(tool) || isOpenEndedDrawingTool(tool))
    ) {
      return;
    }
    // Re-apply the shared drawing tool onto whichever pane the user just focused.
    if (tool && !this.isCursorTool(tool) && tool !== "eraser") {
      void this.applyToolToPane(paneIndex, tool);
    }
  }

  /** User clicked a chart plot — this is the authoritative active layer. */
  focusPaneFromPlot(paneIndex: number): void {
    this.plotFocusPane = paneIndex;
    this.plotFocusAtMs = Date.now();
    this.focusPane(paneIndex);
  }

  /**
   * Pane that should receive header TF/symbol changes.
   * Prefer the last plot the user clicked; only fall back to the short
   * header-steal heuristic when there is no recent plot focus.
   */
  private headerTargetPane(): number {
    if (this.activeCount < 2) return 0;
    // Explicit plot click wins for several seconds (covers TF click after select).
    if (
      this.plotFocusAtMs > 0 &&
      Date.now() - this.plotFocusAtMs < 8000 &&
      this.plotFocusPane >= 0 &&
      this.plotFocusPane < this.activeCount
    ) {
      return this.plotFocusPane;
    }
    // Very tight race: accidental focus to 0 in the same gesture as a header TF.
    if (
      this.activePane === 0 &&
      this.priorChartPane > 0 &&
      this.priorChartPane < this.activeCount &&
      Date.now() - this.lastFocusAtMs < 200
    ) {
      return this.priorChartPane;
    }
    return this.activePane;
  }

  private emitActive(): void {
    for (const listener of this.activeListeners) {
      try {
        listener(this.activePane);
      } catch {
        /* ignore */
      }
    }
  }

  private async applyToolToPane(paneIndex: number, tool: string): Promise<void> {
    const entry = this.panes.get(paneIndex);
    if (!entry?.controller.isReady) return;
    // No-op if already armed — avoids cancelling Text/Path mid-gesture.
    const current = entry.controller.selectedLineTool();
    if (
      current &&
      current.toLowerCase() === tool.toLowerCase() &&
      (isTextMenuDrawingTool(tool) || isOpenEndedDrawingTool(tool))
    ) {
      return;
    }
    this.applyingTool = true;
    try {
      await entry.controller.selectLineTool(tool);
    } finally {
      this.applyingTool = false;
    }
  }

  /** Arm the same line tool on every visible pane (4-layer layouts). */
  private async applyToolToAllPanes(tool: string): Promise<void> {
    this.applyingTool = true;
    try {
      for (const { index, controller } of this.panes.values()) {
        if (index >= this.activeCount || !controller.isReady) continue;
        try {
          await controller.selectLineTool(tool);
        } catch {
          /* pane may still be mounting */
        }
      }
    } finally {
      this.applyingTool = false;
    }
  }

  /** Arm secondaries only — primary already has the toolbar selection. */
  private async applyToolToSecondaryPanes(tool: string): Promise<void> {
    this.applyingTool = true;
    try {
      for (const { index, controller } of this.panes.values()) {
        if (index === 0 || index >= this.activeCount || !controller.isReady) continue;
        try {
          await controller.selectLineTool(tool);
        } catch {
          /* pane may still be mounting */
        }
      }
    } finally {
      this.applyingTool = false;
    }
  }

  /**
   * Primary CL header interval change (safety net).
   * Prefer `applyHeaderInterval` via capture-phase intercept so CL never mutates
   * pane 0. If a change still lands here, route like TradingView layers:
   * Interval sync OFF → only the active pane; restore pane 0 when needed.
   */
  handlePrimaryIntervalChanged(interval: Interval, previous?: Interval): void {
    if (this.locked || this.ignoringPrimaryInterval) {
      this.paneIntervals.set(0, interval);
      return;
    }

    const multi = this.activeCount > 1;
    const syncOn = this.flags.interval === true;

    // Intercept already applied TF to a secondary pane — undo CL's pane-0 mutation.
    if (
      multi &&
      !syncOn &&
      this.primaryIntervalGuard &&
      Date.now() < this.primaryIntervalGuardUntil &&
      this.primaryIntervalGuard !== interval
    ) {
      this.forceRestorePrimaryInterval(this.primaryIntervalGuard);
      return;
    }

    const target = this.headerTargetPane();

    // Sync ON → every visible pane follows the header.
    if (multi && syncOn) {
      this.paneIntervals.set(0, interval);
      this.notifyInterval(0, interval);
      return;
    }

    // Target is the primary chart — native CL change is already correct.
    if (!multi || target === 0) {
      this.paneIntervals.set(0, interval);
      return;
    }

    // Target is another pane: apply TF there only, snap primary back.
    if (this.activePane !== target) {
      this.activePane = target;
      this.drawTargetPane = target;
      this.emitActive();
      this.emitPaneState();
    }
    const restoreTo =
      (this.primaryIntervalGuard && Date.now() < this.primaryIntervalGuardUntil
        ? this.primaryIntervalGuard
        : null) ||
      previous ||
      this.paneIntervals.get(0) ||
      "15";

    this.armPrimaryIntervalGuard(restoreTo);
    // Only push to the target if it isn't already on this TF (avoid clobbering).
    const targetInterval = this.paneIntervals.get(target) ?? this.panes.get(target)?.controller.state.get().interval;
    if (targetInterval !== interval) {
      this.setPaneInterval(target, interval);
    }

    if (restoreTo !== interval) {
      this.forceRestorePrimaryInterval(restoreTo);
    } else {
      this.paneIntervals.set(0, restoreTo);
    }
  }

  /**
   * Primary CL header symbol change — same routing rules as interval.
   */
  handlePrimarySymbolChanged(ticker: string, previous?: string): void {
    if (this.locked) {
      this.paneSymbols.set(0, ticker);
      return;
    }

    const multi = this.activeCount > 1;
    const syncOn = this.flags.symbol === true;

    if (
      multi &&
      !syncOn &&
      this.primarySymbolGuard &&
      Date.now() < this.primarySymbolGuardUntil &&
      this.normalizeSymbol(this.primarySymbolGuard) !== this.normalizeSymbol(ticker)
    ) {
      const keep = this.primarySymbolGuard;
      const primary = this.panes.get(0);
      if (primary?.controller.isReady) {
        this.withLock(() => {
          primary.controller.restoreSymbol(keep);
          this.paneSymbols.set(0, keep);
        });
      } else {
        this.paneSymbols.set(0, keep);
      }
      return;
    }

    const target = this.headerTargetPane();

    if (multi && syncOn) {
      this.paneSymbols.set(0, ticker);
      this.notifySymbol(0, ticker);
      return;
    }

    if (!multi || target === 0) {
      this.paneSymbols.set(0, ticker);
      return;
    }

    if (this.activePane !== target) {
      this.activePane = target;
      this.drawTargetPane = target;
      this.emitActive();
    }
    const restoreTo =
      (this.primarySymbolGuard && Date.now() < this.primarySymbolGuardUntil
        ? this.primarySymbolGuard
        : null) ||
      previous ||
      this.paneSymbols.get(0) ||
      "";

    // Guard before set — openSymbolSearch on secondary may still race with pane 0.
    if (restoreTo) {
      this.primarySymbolGuard = restoreTo;
      this.primarySymbolGuardUntil = Date.now() + 1200;
    }
    this.setActivePaneSymbol(ticker);

    const primary = this.panes.get(0);
    if (primary?.controller.isReady && restoreTo && restoreTo !== ticker) {
      this.withLock(() => {
        primary.controller.restoreSymbol(restoreTo);
        this.paneSymbols.set(0, restoreTo);
      });
    } else if (restoreTo) {
      this.paneSymbols.set(0, restoreTo);
    }
  }

  /** After one drawing completes, return every pane to the Cross tool. */
  async resetToolsToCursor(): Promise<void> {
    // Cancel pending "re-arm rectangle" timeouts and lock out tool echoes.
    this.beginOneShotLock(900);
    for (const { index, controller } of this.panes.values()) {
      if (index >= this.activeCount || !controller.isReady) continue;
      controller.ensureStayInDrawingModeOff();
    }
    await this.applyToolToAllPanes("cursor");
    // CL can flip stay-in-draw / tool back on after create — force Cross again.
    for (const delay of [0, 50, 150, 350, 700]) {
      this.scheduleToolReapply(() => {
        if (!this.isOneShotLocked() && this.sharedTool !== "cursor") return;
        this.sharedTool = "cursor";
        for (const { index, controller } of this.panes.values()) {
          if (index >= this.activeCount) continue;
          controller.ensureStayInDrawingModeOff();
          void controller.exitDrawingTool();
        }
        void this.applyToolToAllPanes("cursor");
      }, delay);
    }
  }

  recordPaneInterval(paneIndex: number, interval: Interval): void {
    this.paneIntervals.set(paneIndex, interval);
  }

  recordPaneSymbol(paneIndex: number, ticker: string): void {
    this.paneSymbols.set(paneIndex, ticker);
  }

  notifySymbol(sourceIndex: number, ticker: string, force = false): void {
    const next = this.normalizeSymbol(ticker);
    const previous = this.broadcastSymbol.get(sourceIndex) ?? "";
    this.paneSymbols.set(sourceIndex, ticker);
    this.broadcastSymbol.set(sourceIndex, next);
    // A symbol change can leave a cross on a pane that no longer matches.
    if (!this.locked && this.flags.crosshair && previous !== next) {
      this.clearCrosshairMarkers();
    }
    // Symbol OFF: each pane keeps the ticker it was given.
    // A history reload reports the same ticker again. That is not a change,
    // and it must not pull the other windows onto this symbol.
    if (!this.flags.symbol || this.locked) return;
    if (!force && (previous === "" || previous === next)) return;
    this.withLock(() => {
      for (const { index, controller } of this.panes.values()) {
        if (index === sourceIndex || index >= this.activeCount) continue;
        if (this.normalizeSymbol(this.symbolOf(index)) === next) continue;
        controller.setSymbol(ticker);
        this.paneSymbols.set(index, ticker);
        this.broadcastSymbol.set(index, next);
      }
    });
  }

  notifyInterval(sourceIndex: number, interval: Interval): void {
    this.paneIntervals.set(sourceIndex, interval);
    // Strict check — never mirror TF unless the user turned Interval sync ON.
    if (this.flags.interval !== true || this.locked) return;
    this.withLock(() => {
      for (const { index, controller } of this.panes.values()) {
        if (index === sourceIndex || index >= this.activeCount) continue;
        controller.setInterval(interval);
        this.paneIntervals.set(index, interval);
      }
    });
  }

  notifyVisibleRange(sourceIndex: number, from: number, to: number): void {
    // Scroll/move = `time`; zoom extent = `dateRange`. Either enables range sync.
    if ((!this.flags.time && !this.flags.dateRange) || this.locked) return;
    if (this.applyingVisibleRange) return;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
    this.applyingVisibleRange = true;
    try {
      this.withLock(() => {
        for (const { index, controller } of this.panes.values()) {
          if (index === sourceIndex || index >= this.activeCount) continue;
          if (!controller.isReady) continue;
          void controller.setVisibleRange(from, to);
        }
      });
    } finally {
      // Release on next frame so peer onVisibleRangeChanged echoes are ignored.
      window.requestAnimationFrame(() => {
        this.applyingVisibleRange = false;
      });
    }
  }

  notifyCrosshair(sourceIndex: number, time: number, price = Number.NaN): void {
    if (!this.flags.crosshair || this.locked) return;
    if (!Number.isFinite(time) || time <= 0) return;
    this.pendingCrosshair = { sourceIndex, time, price };
    if (this.crosshairRaf) return;
    this.crosshairRaf = window.requestAnimationFrame(() => {
      this.crosshairRaf = 0;
      const pending = this.pendingCrosshair;
      this.pendingCrosshair = null;
      if (!pending || !this.flags.crosshair) return;
      void this.applyCrosshairMarkers(pending.sourceIndex, pending.time, pending.price);
    });
  }

  /** Drop linked crosshair lines on every pane except `keepIndex` (-1 clears all). */
  releaseCrosshair(keepIndex: number): void {
    this.crosshairGen += 1;
    this.pendingCrosshair = null;
    if (this.crosshairRaf) {
      window.cancelAnimationFrame(this.crosshairRaf);
      this.crosshairRaf = 0;
    }
    for (const index of [...this.crosshairMarkers.keys()]) {
      if (index === keepIndex) continue;
      this.dropCrosshairMarker(index);
    }
    this.sweepStuckCrossLines(keepIndex);
    if (keepIndex >= 0) {
      this.setPaneCrosshairVisible(keepIndex, true);
      for (const { index } of this.panes.values()) {
        if (index !== keepIndex) this.setPaneCrosshairVisible(index, false);
      }
    }
  }

  /**
   * The chart library draws its cross on a canvas and often misses the leave
   * event when the pointer moves onto another window. Hiding that color takes
   * the line with it. The window under the pointer keeps the normal color.
   */
  setPaneCrosshairVisible(index: number, visible: boolean): void {
    const widget = this.panes.get(index)?.controller.getWidget();
    if (!widget) return;
    try {
      widget.applyOverrides({
        "paneProperties.crossHairProperties.color": visible ? "#9598a1" : "rgba(0,0,0,0)",
        "paneProperties.crossHairProperties.transparency": visible ? 0 : 100,
      });
    } catch {
      /* chart not ready */
    }
  }

  /**
   * A cross moved from one window to the other can leave its vertical line
   * behind. Those lines are locked and not saved. A dashed replay cursor is kept.
   */
  private sweepStuckCrossLines(keepIndex: number): void {
    for (const { index, controller } of this.panes.values()) {
      if (index === keepIndex || index >= this.activeCount || !controller.isReady) continue;
      const chart = controller.getWidget()?.activeChart();
      if (!chart?.getAllShapes) continue;
      let shapes: Array<{ id: EntityId; name?: string }> = [];
      try {
        shapes = chart.getAllShapes();
      } catch {
        continue;
      }
      for (const info of shapes) {
        const name = String(info.name ?? "").toLowerCase();
        if (!name.includes("vert") && !name.includes("hor")) continue;
        try {
          const api = chart.getShapeById(info.id);
          const locked =
            (typeof api.isSavingEnabled === "function" && api.isSavingEnabled() === false) ||
            (typeof api.isSelectionEnabled === "function" && api.isSelectionEnabled() === false);
          if (!locked) continue;
          const props = (api.getProperties?.() ?? {}) as Record<string, unknown>;
          const style = Number(props.linestyle);
          // Dashed is the replay cursor. A solid locked line is the cross that got left behind.
          if (!Number.isFinite(style) || style === 2) continue;
          controller.removeEntity(info.id);
          controller.forgetIgnoredDrawing(info.id);
        } catch {
          /* shape already gone */
        }
      }
    }
  }

  private clearCrosshairMarkers(): void {
    for (const [paneIndex, marker] of this.crosshairMarkers) {
      const controller = this.panes.get(paneIndex)?.controller;
      controller?.removeEntity(marker.vert);
      controller?.forgetIgnoredDrawing(marker.vert);
      if (marker.horz) {
        controller?.removeEntity(marker.horz);
        controller?.forgetIgnoredDrawing(marker.horz);
      }
    }
    this.crosshairMarkers.clear();
  }

  private dropCrosshairMarker(paneIndex: number): void {
    const marker = this.crosshairMarkers.get(paneIndex);
    if (!marker) return;
    const controller = this.panes.get(paneIndex)?.controller;
    controller?.removeEntity(marker.vert);
    controller?.forgetIgnoredDrawing(marker.vert);
    if (marker.horz) {
      controller?.removeEntity(marker.horz);
      controller?.forgetIgnoredDrawing(marker.horz);
    }
    this.crosshairMarkers.delete(paneIndex);
  }

  /**
   * CL has no public setCrossHairPosition — mirror with one locked vertical line
   * per pane at the peer’s crosshair time (TradingView-like linked crosshair).
   * Creates are serialized: overlapping mouse moves used to leave a column of lines
   * and each create forced the toolbar back to Cross.
   */
  private applyCrosshairMarkers(sourceIndex: number, time: number, price: number): Promise<void> {
    const run = this.crosshairChain.then(() => this.paintCrosshairMarkers(sourceIndex, time, price));
    this.crosshairChain = run.catch(() => undefined);
    return run;
  }

  /**
   * Crosshair sync ON: move one cross on every other pane that shows the same
   * symbol. Panes with a different symbol keep their own cross.
   */
  private async paintCrosshairMarkers(sourceIndex: number, time: number, price: number): Promise<void> {
    const gen = this.crosshairGen;
    if (!this.flags.crosshair) {
      this.clearCrosshairMarkers();
      return;
    }
    const sourceSymbol = this.normalizeSymbol(this.symbolOf(sourceIndex));
    const keep = new Set<number>();
    for (const { index, controller } of this.panes.values()) {
      if (index === sourceIndex || index >= this.activeCount || !controller.isReady) continue;
      const same = sourceSymbol !== "" && this.normalizeSymbol(this.symbolOf(index)) === sourceSymbol;
      if (!same) {
        this.dropCrosshairMarker(index);
        continue;
      }
      keep.add(index);
      const existing = this.crosshairMarkers.get(index);
      if (existing && controller.moveCrosshairMarker(existing.vert, existing.horz, time, price)) continue;
      if (existing) this.dropCrosshairMarker(index);
      const created = await controller.createCrosshairMarker(time, price);
      if (gen !== this.crosshairGen || !this.flags.crosshair) {
        if (created) {
          controller.removeEntity(created.vert);
          controller.forgetIgnoredDrawing(created.vert);
          if (created.horz) {
            controller.removeEntity(created.horz);
            controller.forgetIgnoredDrawing(created.horz);
          }
        }
        this.clearCrosshairMarkers();
        return;
      }
      if (created) this.crosshairMarkers.set(index, created);
    }
    for (const index of [...this.crosshairMarkers.keys()]) {
      if (!keep.has(index)) this.dropCrosshairMarker(index);
    }
  }

  private symbolOf(paneIndex: number): string {
    return (
      this.paneSymbols.get(paneIndex) ||
      this.panes.get(paneIndex)?.controller.state.get().symbol ||
      ""
    );
  }

  private clonePrimarySymbolToNewPanes(fromIndex: number): void {
    if (!this.flags.symbol) return;
    const primary = this.panes.get(0);
    const ticker = primary?.controller.state.get().symbol;
    if (!ticker) return;
    this.withLock(() => {
      for (const { index, controller } of this.panes.values()) {
        if (index <= fromIndex || index >= this.activeCount) continue;
        controller.setSymbol(ticker);
        this.paneSymbols.set(index, ticker);
      }
    });
  }

  private scheduleSeedFromPrimary(): void {
    window.clearTimeout(this.seedTimer);
    this.seedTimer = window.setTimeout(() => {
      void this.seedDrawingsFromPane(0);
    }, 350);
  }

  /** Copy every drawing on `sourceIndex` onto other visible panes (first open / join). */
  private async seedDrawingsFromPane(sourceIndex: number): Promise<void> {
    if (!this.flags.drawings || this.syncingDrawings) return;
    if (this.activeCount < 2) return;
    const source = this.panes.get(sourceIndex);
    if (!source?.controller.isReady) return;
    const chart = source.controller.getWidget()?.activeChart();
    if (!chart) return;

    const snaps = readAllShapeSnapshots(chart);
    if (snaps.length === 0) return;

    this.syncingDrawings = true;
    // Copied shapes must not snap every pane’s tool back to Cross.
    markChartPaintBusy(4_000);
    try {
      const sourceSymbol = resolvedDrawingSymbol(chart);
      for (const { id, snap } of snaps) {
        let group = this.entityToGroup.get(String(id));
        if (!group) {
          group = {
            key: `seed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            entities: new Map([[sourceIndex, id]]),
          };
          this.entityToGroup.set(String(id), group);
          this.groups.push(group);
        } else {
          group.entities.set(sourceIndex, id);
        }

        for (const { index, controller } of this.panes.values()) {
          if (index === sourceIndex || index >= this.activeCount) continue;
          if (!controller.isReady) continue;
          const destApi = controller.getWidget()?.activeChart();
          const destSymbol = destApi ? resolvedDrawingSymbol(destApi) : "";
          if (!sourceSymbol || destSymbol !== sourceSymbol) continue;
          if (group.entities.has(index)) continue;
          const destChart = controller.getWidget()?.activeChart();
          if (!destChart) continue;
          const created = await this.createShapeWithRetry(destChart, snap);
          if (created) {
            this.mirrorIds.add(String(created));
            group.entities.set(index, created);
            this.entityToGroup.set(String(created), group);
          }
        }
      }
    } finally {
      this.syncingDrawings = false;
    }
  }

  /** CL sometimes rejects the first create on a freshly resized secondary pane. */
  private async createShapeWithRetry(
    destChart: IChartWidgetApi,
    snap: ShapeSnapshot,
  ): Promise<EntityId | null> {
    let created = await createShapeFromSnapshot(destChart, snap);
    if (created) return created;
    await new Promise((r) => window.setTimeout(r, 80));
    created = await createShapeFromSnapshot(destChart, snap);
    if (created) return created;
    await new Promise((r) => window.setTimeout(r, 160));
    return createShapeFromSnapshot(destChart, snap);
  }

  private async onDrawingEvent(
    paneIndex: number,
    entityId: EntityId,
    eventType: string,
  ): Promise<void> {
    const idKey = String(entityId);
    const pane = this.panes.get(paneIndex);
    if (pane?.controller.isIgnoredDrawing(entityId)) return;
    // Do NOT gate on applyingTool — exitDrawingTool / multipane apply often
    // sets it true during create, which previously skipped the Cross reset and
    // left the toolbar stuck on rectangle/trend. Skip mirrors / in-flight sync copies.
    // Path / Text / Note and Forge overlay paints must never oneshot-reset.
    const activeTool =
      pane?.controller.selectedLineTool() ?? this.sharedTool ?? this.armedTool;
    const guardChart = pane?.controller.getWidget()?.activeChart() ?? null;

    // Text / Anchored Text BEFORE any Cross reset or multipane sync — create
    // opens the in-chart editor; touching tools here cancels it.
    // (Path stays open-ended for oneshot skip only; it still syncs on create.)
    if (
      eventType === "create" &&
      (isTextMenuDrawingTool(activeTool) ||
        isTextMenuDrawingTool(this.armedTool) ||
        isTextMenuDrawingTool(this.sharedTool))
    ) {
      return;
    }

    const skipOneShot =
      eventType === "create" &&
      shouldSkipDrawingOneShot({
        chart: guardChart,
        entityId,
        selectedTool: activeTool,
        sharedTool: this.sharedTool,
        armedTool: this.armedTool,
      });
    const shouldResetTool =
      eventType === "create" &&
      !skipOneShot &&
      !this.mirrorIds.has(idKey) &&
      !this.syncingDrawings;

    // Drop the armed tool immediately so delayed re-apply timers cannot stick
    // on rectangle/trend after the shape is finished.
    if (shouldResetTool) {
      this.beginOneShotLock(900, activeTool);
      this.armedTool = "cursor";
      // Kick Cross ASAP; full reset still runs at the end of this handler.
      void this.resetToolsToCursor();
    }

    // Indicator overlays never mirror across panes / never oneshot.
    if (eventType === "create" && isForgeOverlayDrawing(guardChart, entityId)) {
      return;
    }

    // Single-pane (or drawings sync off): still return to Cross after one use.
    if (this.activeCount < 2 || !this.flags.drawings) {
      if (shouldResetTool) await this.resetToolsToCursor();
      return;
    }

    if (this.syncingDrawings) return;
    if (paneIndex >= this.activeCount) return;

    // Mirrors: allow the user to edit on the focused pane (promote out of mirror set),
    // otherwise ignore to prevent sync loops. Without promote, drawings on 2 of 4
    // layers felt “dead” after seed/sync.
    if (this.mirrorIds.has(idKey)) {
      if (eventType === "remove") {
        this.mirrorIds.delete(idKey);
      } else if (
        paneIndex === this.activePane &&
        (eventType === "points_changed" ||
          eventType === "move" ||
          eventType === "properties_changed" ||
          eventType === "click")
      ) {
        this.mirrorIds.delete(idKey);
      } else {
        return;
      }
    }

    if (eventType === "remove") {
      const group = this.entityToGroup.get(idKey);
      if (!group) return;
      this.syncingDrawings = true;
      try {
        for (const [p, eid] of group.entities) {
          if (p === paneIndex) continue;
          const dest = this.panes.get(p)?.controller;
          const destChart = dest?.getWidget()?.activeChart();
          const sourceSymbol = guardChart ? resolvedDrawingSymbol(guardChart) : "";
          if (sourceSymbol && destChart && resolvedDrawingSymbol(destChart) === sourceSymbol) {
            this.mirrorIds.add(String(eid));
            dest?.removeEntity(eid);
          }
          this.entityToGroup.delete(String(eid));
        }
        const gi = this.groups.indexOf(group);
        if (gi >= 0) this.groups.splice(gi, 1);
        group.entities.clear();
        this.entityToGroup.delete(idKey);
      } finally {
        this.syncingDrawings = false;
      }
      return;
    }

    if (
      eventType !== "create" &&
      eventType !== "points_changed" &&
      eventType !== "move" &&
      eventType !== "properties_changed"
    ) {
      if (shouldResetTool) await this.resetToolsToCursor();
      return;
    }

    // Selecting a drawing also focuses that pane.
    this.focusPane(paneIndex);

    const source = this.panes.get(paneIndex);
    if (!source?.controller.isReady) {
      if (shouldResetTool) await this.resetToolsToCursor();
      return;
    }
    const chart = source.controller.getWidget()?.activeChart();
    if (!chart) {
      if (shouldResetTool) await this.resetToolsToCursor();
      return;
    }

    // Capture tool hint before we reset to Cross.
    const toolHint =
      normalizeShapeName(source.controller.selectedLineTool()) ??
      normalizeShapeName(this.sharedTool);

    const snap = await readShapeSnapshotRetry(chart, entityId, toolHint);
    if (!snap) {
      if (shouldResetTool) await this.resetToolsToCursor();
      return;
    }

    let group = this.entityToGroup.get(idKey);
    if (!group) {
      group = {
        key: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        entities: new Map(),
      };
      this.groups.push(group);
    }
    group.entities.set(paneIndex, entityId);
    group.shape = snap.shape;
    this.entityToGroup.set(idKey, group);

    this.syncingDrawings = true;
    try {
      const sourceSymbol = resolvedDrawingSymbol(chart);
      for (const { index, controller } of this.panes.values()) {
        if (index === paneIndex || index >= this.activeCount) continue;
        if (!controller.isReady) continue;
        const destApi = controller.getWidget()?.activeChart();
        const destSymbol = destApi ? resolvedDrawingSymbol(destApi) : "";
        if (!sourceSymbol || destSymbol !== sourceSymbol) continue;

        const existing = group.entities.get(index);
        const destChart = controller.getWidget()?.activeChart();
        if (!destChart) continue;

        if (existing) {
          // If an earlier sync created a wrong type (e.g. trend_line for Long),
          // remove and recreate with the correct full shape.
          let peerShape: string | null = null;
          try {
            const peerInfo = destChart.getAllShapes().find((s) => s.id === existing);
            peerShape = normalizeShapeName(peerInfo?.name);
          } catch {
            /* ignore */
          }
          const wrongType =
            peerShape != null &&
            peerShape !== snap.shape &&
            (snap.shape === "long_position" ||
              snap.shape === "short_position" ||
              snap.shape.startsWith("fib_") ||
              peerShape === "trend_line" ||
              peerShape === "horizontal_line");

          if (wrongType) {
            this.mirrorIds.add(String(existing));
            try {
              destChart.removeEntity(existing);
            } catch {
              /* ignore */
            }
            this.entityToGroup.delete(String(existing));
            group.entities.delete(index);
            const created = await this.createShapeWithRetry(destChart, snap);
            if (created) {
              this.mirrorIds.add(String(created));
              group.entities.set(index, created);
              this.entityToGroup.set(String(created), group);
            }
          } else {
            this.mirrorIds.add(String(existing));
            applyShapeSnapshot(destChart, existing, snap);
          }
        } else {
          const created = await this.createShapeWithRetry(destChart, snap);
          if (created) {
            this.mirrorIds.add(String(created));
            group.entities.set(index, created);
            this.entityToGroup.set(String(created), group);
          }
        }
      }
    } finally {
      this.syncingDrawings = false;
    }

    if (shouldResetTool) await this.resetToolsToCursor();
  }

  private normalizeSymbol(symbol: string): string {
    if (!symbol) return "";
    return (symbol.includes(":") ? symbol.slice(symbol.lastIndexOf(":") + 1) : symbol).toUpperCase();
  }

  private pruneGroupsForPane(paneIndex: number): void {
    for (const group of [...this.groups]) {
      const eid = group.entities.get(paneIndex);
      if (eid != null) {
        this.entityToGroup.delete(String(eid));
        group.entities.delete(paneIndex);
      }
      if (group.entities.size === 0) {
        const i = this.groups.indexOf(group);
        if (i >= 0) this.groups.splice(i, 1);
      }
    }
  }

  private withLock(fn: () => void): void {
    if (this.locked) return;
    this.locked = true;
    try {
      fn();
    } finally {
      this.locked = false;
    }
  }

  /**
   * Studies added via the shared header Indicators dialog land on pane 0.
   * - Indicators sync OFF → move to the active plot only (TV layers).
   * - Indicators sync ON → keep on pane 0 and clone onto every other visible pane.
   */
  private async onPrimaryStudyEvent(entityId: EntityId, eventType: string): Promise<void> {
    if (this.migratingStudy || this.locked) return;
    if (eventType !== "create" && eventType !== "paste_study") return;
    if (this.activeCount < 2) return;

    const source = this.panes.get(0);
    if (!source?.controller.isReady) return;

    const originWidgetAtEvent=source.controller.getWidget();
    const getApi=(w:ReturnType<ChartController["getWidget"]>): IChartWidgetApi|undefined=>{
      try{return w?.activeChart();}catch{return undefined;}
    };
    const originApiAtEvent=getApi(originWidgetAtEvent);
    const context=(api:IChartWidgetApi|undefined):string|null=>{
      try {
        const symbol=api && resolvedDrawingSymbol(api);
        const interval=api && String(api.resolution());
        return symbol && interval ? JSON.stringify([symbol,interval]) : null;
      } catch {return null;}
    };
    const sourceContextAtEvent=context(originApiAtEvent);
    const targetAtEvent=this.headerTargetPane();
    const syncAtEvent=this.flags.indicators;
    const destAtEvent=targetAtEvent>0 ? this.panes.get(targetAtEvent) : undefined;
    const destWidgetAtEvent=destAtEvent?.controller.getWidget();
    const destApiAtEvent=destWidgetAtEvent ? getApi(destWidgetAtEvent) : undefined;
    const destContextAtEvent=context(destApiAtEvent);
    if(!sourceContextAtEvent || (!syncAtEvent && targetAtEvent>0 && !destContextAtEvent)) return;
    // Let CL finish initializing the study before we read inputs / remove it.
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 80);
    });

    if (this.migratingStudy || this.locked || this.panes.get(0) !== source ||
      source.controller.getWidget()!==originWidgetAtEvent || getApi(originWidgetAtEvent)!==originApiAtEvent || context(originApiAtEvent)!==sourceContextAtEvent ||
      this.headerTargetPane()!==targetAtEvent || this.flags.indicators!==syncAtEvent ||
      (!syncAtEvent && targetAtEvent>0 && (this.panes.get(targetAtEvent)!==destAtEvent ||
        destAtEvent?.controller.getWidget()!==destWidgetAtEvent || !destWidgetAtEvent ||
        getApi(destWidgetAtEvent)!==destApiAtEvent || context(destApiAtEvent)!==destContextAtEvent))) return;
    this.migratingStudy = true;
    try {
      if (this.flags.indicators) {
        const snap = source.controller.snapshotStudy(entityId);
        if (!snap) return;
        for (const { index, controller } of this.panes.values()) {
          if (index === 0 || index >= this.activeCount || !controller.isReady) continue;
          await controller.createStudyFromSnapshot(snap.name, snap.inputs, snap.forceOverlay,snap.visible,snap.styleFingerprint);
        }
        return;
      }

      const target = this.headerTargetPane();
      if (target <= 0 || target >= this.activeCount) return;
      const dest = this.panes.get(target);
      if (!dest?.controller.isReady) return;
      const originWidget=source.controller.getWidget(), destWidget=dest.controller.getWidget();
      const destApi=getApi(destWidget);
      const destContext=context(destApi);
      if(!destContext || !destApi) return;
      await migrateStudySafely({
        snapshot: ()=>source.controller.snapshotStudy(entityId),
        create: snap=>dest.controller.createStudyFromSnapshot(snap.name,snap.inputs,snap.forceOverlay,snap.visible,snap.styleFingerprint),
        current: ()=>this.panes.get(0)===source && this.panes.get(target)===dest &&
          source.controller.getWidget()===originWidget && dest.controller.getWidget()===destWidget &&
          getApi(originWidget)===originApiAtEvent && getApi(destWidget)===destApi &&
          context(originApiAtEvent)===sourceContextAtEvent && context(destApi)===destContext &&
          !this.flags.indicators && this.headerTargetPane()===target && target<this.activeCount &&
          Boolean(source.controller.snapshotStudy(entityId)),
        remove: ()=>source.controller.removeEntity(entityId),
        rollback: id=>{try {destApi?.removeEntity(id,{disableUndo:true});}catch{/* old chart gone */}},
      });
    } finally {
      this.migratingStudy = false;
    }
  }

  /** Clone every study on `sourceIndex` onto other visible panes (Indicators sync ON). */
  private async seedStudiesFromPane(sourceIndex: number): Promise<void> {
    if (!this.flags.indicators || this.activeCount < 2) return;
    const source = this.panes.get(sourceIndex);
    if (!source?.controller.isReady) return;
    const snaps = source.controller.listStudySnapshots();
    if (snaps.length === 0) return;
    this.migratingStudy = true;
    try {
      for (const { index, controller } of this.panes.values()) {
        if (index === sourceIndex || index >= this.activeCount || !controller.isReady) continue;
        const existing = new Set(
          controller.listStudySnapshots().map((s) => s.name.toLowerCase()),
        );
        for (const snap of snaps) {
          if (existing.has(snap.name.toLowerCase())) continue;
          await controller.createStudyFromSnapshot(snap.name, snap.inputs, snap.forceOverlay,snap.visible,snap.styleFingerprint);
        }
      }
    } finally {
      this.migratingStudy = false;
    }
  }

  private armPrimaryIntervalGuard(keep: Interval): void {
    this.primaryIntervalGuard = keep;
    this.primaryIntervalGuardUntil = Date.now() + 2000;
  }

  /**
   * CL setResolution is async and can finish after our first restore.
   * Soft restore (≤2 attempts) — the old 5-shot hammer blanked pane-0 candles
   * when changing TF on a secondary pane ("mipare data candle").
   */
  private forceRestorePrimaryInterval(interval: Interval): void {
    const primary = this.panes.get(0);
    if (!primary?.controller.isReady) {
      this.paneIntervals.set(0, interval);
      return;
    }

    this.ignoringPrimaryInterval = true;
    window.clearTimeout(this.ignorePrimaryIntervalTimer);
    this.ignorePrimaryIntervalTimer = window.setTimeout(() => {
      this.ignoringPrimaryInterval = false;
    }, 1200);

    window.clearTimeout(this.restorePrimaryTimer);
    const delays = [0, 180];
    let step = 0;
    const range = primary.controller.getVisibleRange();

    const tick = () => {
      const entry = this.panes.get(0);
      if (!entry?.controller.isReady) return;

      const current = entry.controller.state.get().interval;
      const widgetRes = (() => {
        try {
          return entry.controller.getWidget()?.activeChart().resolution() as Interval | undefined;
        } catch {
          return undefined;
        }
      })();
      const ok = current === interval && (widgetRes == null || widgetRes === interval);
      if (ok) {
        this.paneIntervals.set(0, interval);
        return;
      }

      this.locked = true;
      try {
        entry.controller.restoreInterval(interval);
        this.paneIntervals.set(0, interval);
      } finally {
        this.locked = false;
      }
      if (range) {
        void entry.controller.setVisibleRange(range.from, range.to);
      }

      step += 1;
      if (step >= delays.length) return;
      this.restorePrimaryTimer = window.setTimeout(tick, delays[step]!);
    };

    tick();
  }
}

export const layoutSyncBus = new LayoutSyncBus();
