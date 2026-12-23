import { replayChartSymbol, replaySymbolKey, replayClosedAt, latestClosedReplayIndex } from "@/infrastructure/tradingview/replay-context";
import { createStore, type Store } from "@/application";
import {
  formingBarFromOhlc,
  formingBarFromSubBars,
  intervalSeconds,
  isValidBar,
  type Bar,
} from "@/domain";
import { aggregateSessionBars, intradaySessionOpenHour } from "@/infrastructure/market-data/broker-session";
import type { TradingViewDatafeed } from "@/infrastructure/tradingview/datafeed";
import type { EntityId, IChartingLibraryWidget } from "@/infrastructure/tradingview";
import { isForgeOverlayDrawing } from "../drawing-oneshot-guard";

/**
 * Bar (checkbox / 1-bar step): ×2 / ×3 / ×4 / ×5.
 * Candles (unchecked / form): ×5 / ×10 / ×15 / ×20.
 */
export type BarReplaySpeed = 2 | 3 | 4 | 5 | 10 | 15 | 20;

/** Speeds when checkbox is ON — one closed bar per step. */
export const CANDLE_BY_CANDLE_SPEEDS: readonly BarReplaySpeed[] = [2, 3, 4, 5];

/** Speeds when checkbox is OFF — each candle forms over TF duration ÷ speed. */
export const FORM_PLAY_SPEEDS: readonly BarReplaySpeed[] = [5, 10, 15, 20];

export type BarReplayPhase = "idle" | "selecting" | "ready" | "playing";

export interface BarReplayState {
  readonly active: boolean;
  readonly phase: BarReplayPhase;
  readonly speed: BarReplaySpeed;
  /**
   * When true, Play advances one fully-closed bar per tick
   * (×N ≈ N closed bars / second). When false, each candle forms over
   * real TF duration ÷ speed (candles ×5–×20).
   */
  readonly candleByCandle: boolean;
  readonly resolution: string;
  readonly cursorIndex: number;
  readonly startIndex: number;
  readonly bufferLength: number;
  readonly selecting: boolean;
  /** 0–1 progress through the forming candle (realtime-form mode only). */
  readonly formProgress: number;
}

const INITIAL: BarReplayState = {
  active: false,
  phase: "idle",
  speed: 5,
  candleByCandle: false,
  resolution: "15",
  cursorIndex: -1,
  startIndex: -1,
  bufferLength: 0,
  selecting: false,
  formProgress: 0,
};

function formatResolution(res: string): string {
  if (/^\d+$/.test(res)) {
    const n = Number(res);
    if (n < 60) return `${n}m`;
    if (n % 60 === 0) return `${n / 60}h`;
    return `${n}m`;
  }
  return res;
}

/** Real wall duration of one candle for this resolution (ms). */
function resolutionToStepMs(res: string): number {
  try {
    return Math.max(1_000, intervalSeconds(res) * 1_000);
  } catch {
    return 60_000;
  }
}

function resolutionToSec(res: string): number {
  return Math.max(1, Math.floor(resolutionToStepMs(res) / 1000));
}

/** Tick cadence while a candle is forming (denser on short TFs). */
function tickIntervalMs(stepMs: number, speed: BarReplaySpeed): number {
  const effective = stepMs / Math.max(0.25, speed);
  if (effective <= 2_000) return 50;
  if (effective <= 15_000) return 100;
  if (effective <= 60_000) return 200;
  if (effective <= 5 * 60_000) return 400;
  return 1_000;
}

/**
 * Target wall ms between closed-bar steps when the checkbox is ON.
 * ×2 → 500ms, ×3 → ~333ms, ×4 → 250ms, ×5 → 200ms (1 bar per step).
 */
export function candleStepIntervalMs(speed: BarReplaySpeed): number {
  // Floor at 50ms — faster floods TradingView onTick and drops/corrupts bars.
  return Math.max(50, Math.round(1_000 / Math.max(1, speed)));
}

/** Prefer a denser TF for true intra-bar path when available. */
function microResolutionFor(res: string): string | null {
  const sec = resolutionToSec(res);
  if (sec <= 1) return null;
  // Sub-minute → 1S ticks; 1–15m → 1m; higher → 5m.
  if (sec < 60) return "1S";
  if (sec <= 60) return "1S";
  if (sec <= 900) return "1";
  if (sec <= 3600) return "5";
  return "15";
}

/**
 * TradingView-style Bar Replay: select a bar, truncate future history,
 * then either:
 * - form each next candle over real TF duration (scaled by speed), or
 * - advance one fully-closed candle at a time (candle-by-candle, ~1/sec at 1×).
 * Forming mode uses lower-TF data for the path when available; otherwise
 * simulates a natural O→H→L→C path from the closed bar’s OHLC.
 */
export class BarReplayController {
  readonly state: Store<BarReplayState> = createStore(INITIAL);

  private widget: IChartingLibraryWidget | null = null;
  private datafeed: TradingViewDatafeed | null = null;
  /** Every layout window. The selected one is the replay driver. */
  private readonly panes = new Map<number, IChartingLibraryWidget>();
  private activePane = 0;
  private driverPane = 0;
  /** Resolution of the lower-timeframe path used to build other windows. */
  private microResolution: string | null = null;
  /** Last bar time already pushed to each follower, so a step does not replay history. */
  private readonly followerTail = new Map<string, number>();
  /** True after other windows were cut to the replay cursor, so leaving replay reloads them. */
  private followersArmed = false;
  private buffer: Bar[] = [];
  /** Lower-TF bars for true intra-candle paths (optional). */
  private microBuffer: Bar[] = [];
  private playTimer = 0;
  private markerId: EntityId | null = null;
  /** Replay cursor line on each window, so a line left on another pane can be removed. */
  private readonly markerByPane = new Map<number, EntityId>();
  private selectToken = 0;
  /** Drops a timeframe rebuild that finished after a newer switch. */
  private resolutionGen = 0;
  private formStartedAtMs = 0;
  private formProgressAtStart = 0;
  private formingTarget: Bar | null = null;
  private formingSubs: Bar[] = [];
  /** Prevent overlapping candle-by-candle advances while an async step is in flight. */
  private candleStepBusy = false;
  /** Remember last speed per mode so toggling bar/candles keeps each menu’s choice. */
  private lastFormSpeed: BarReplaySpeed = 5;
  private lastTickSpeed: BarReplaySpeed = 2;
  /** Candle-by-candle uses chained timeouts (not interval) so ×N isn’t lost to busy-skips. */
  private candleStepChain = false;
  /** Bumped on stop/restart so an in-flight step cannot schedule the next one. */
  private candleStepGen = 0;
  /** Count closed-candle steps since last series reload (tick mode). */
  private candleStepsSinceReload = 0;

  attach(widget: IChartingLibraryWidget, datafeed: TradingViewDatafeed): void {
    this.datafeed = datafeed;
    const selected = this.state.get().active ? null : this.panes.get(this.activePane);
    this.widget = selected ?? widget;
    if (selected) this.driverPane = this.activePane;
  }

  /** Remember a layout window so replay can step it when it is selected. */
  registerPane(index: number, widget: IChartingLibraryWidget): void {
    this.panes.set(index, widget);
    if (this.state.get().active) return;
    if (index === this.activePane) {
      this.widget = widget;
      this.driverPane = index;
    }
  }

  unregisterPane(index: number): void {
    const widget = this.panes.get(index);
    this.panes.delete(index);
    if (widget && this.widget === widget && !this.state.get().active) {
      this.widget = this.panes.get(this.activePane) ?? this.panes.get(0) ?? null;
    }
  }

  /**
   * The highlighted window is the one whose candles advance the replay.
   * The other windows move with it, in their own timeframe.
   */
  setActivePane(index: number): void {
    if (index < 0 || index === this.activePane) return;
    this.activePane = index;
    const widget = this.panes.get(index);
    if (!this.state.get().active) {
      if (widget) {
        this.widget = widget;
        this.driverPane = index;
      }
      return;
    }
    if (!widget) return;
    if (this.state.get().cursorIndex < 0 || this.state.get().phase === "selecting" || this.state.get().selecting) {
      const previous = this.widget;
      try {
        previous?.activeChart().cancelSelectBar();
      } catch {
        /* ignore */
      }
      this.widget = widget;
      this.driverPane = index;
      void this.selectBar();
      return;
    }
    void this.adoptDriver(index, widget);
  }

  detach(): void {
    this.stopPlayTimer();
    this.selectToken += 1;
    this.widget = null;
    this.datafeed = null;
    this.panes.clear();
    this.buffer = [];
    this.microBuffer = [];
    this.microResolution = null;
    this.followerTail.clear();
    this.followersArmed = false;
    this.formingTarget = null;
    this.formingSubs = [];
    this.markerId = null;
    this.markerByPane.clear();
    this.state.set(INITIAL);
  }

  resolutionLabel(): string {
    return formatResolution(this.state.get().resolution);
  }

  /** Open the bottom replay bar and enter Select bar mode. */
  async enter(): Promise<void> {
    const datafeed = this.datafeed;
    const widget = this.panes.get(this.activePane) ?? this.widget;
    if (!widget || !datafeed) return;
    this.widget = widget;
    this.driverPane = this.panes.has(this.activePane) ? this.activePane : this.driverPane;

    this.stopPlayTimer();
    this.formingTarget = null;
    this.followerTail.clear();
    try {
      widget.activeChart().cancelSelectBar();
    } catch {
      /* ignore */
    }

    let resolution = "15";
    try {
      resolution = String(widget.activeChart().resolution());
    } catch {
      /* ignore */
    }

    let ticker = "";
    try {
      ticker = replayChartSymbol(widget.activeChart());
    } catch {
      /* ignore */
    }
    if(!ticker)return;
    datafeed.beginReplay({ ticker, resolution });
    this.buffer = [];
    this.microBuffer = [];
    const prev = this.state.get();
    const speed = this.clampSpeedForMode(prev.candleByCandle, prev.speed);
    if (prev.candleByCandle) this.lastTickSpeed = speed;
    else this.lastFormSpeed = speed;
    this.state.set({
      active: true,
      phase: "selecting",
      speed,
      candleByCandle: prev.candleByCandle,
      resolution,
      cursorIndex: -1,
      startIndex: -1,
      bufferLength: 0,
      selecting: true,
      formProgress: 0,
    });

    try {
      widget.applyOverrides({ "mainSeriesProperties.showCountdown": true });
    } catch {
      /* ignore */
    }

    void this.selectBar();
  }

  async selectBar(): Promise<void> {
    const widget = this.widget;
    const datafeed = this.datafeed;
    if (!widget || !datafeed || !this.state.get().active) return;

    this.stopPlayTimer();
    this.formingTarget = null;
    const token = ++this.selectToken;
    this.patch({ phase: "selecting", selecting: true, formProgress: 0 });

    try {
      widget.activeChart().cancelSelectBar();
    } catch {
      /* ignore */
    }

    let selectedTime: number;
    try {
      selectedTime = await widget.activeChart().requestSelectBar();
    } catch {
      if (token !== this.selectToken) return;
      const hasCursor = this.state.get().cursorIndex >= 0;
      this.patch({
        phase: hasCursor ? "ready" : "selecting",
        selecting: false,
      });
      return;
    }

    if (token !== this.selectToken || !this.state.get().active) return;

    await this.applySelection(selectedTime);
  }

  cancelSelect(): void {
    this.selectToken += 1;
    try {
      this.widget?.activeChart().cancelSelectBar();
    } catch {
      /* ignore */
    }
    const hasCursor = this.state.get().cursorIndex >= 0;
    this.patch({
      phase: hasCursor ? "ready" : "selecting",
      selecting: false,
    });
  }

  setSpeed(speed: BarReplaySpeed): void {
    const playing = this.isPlayClockActive();
    const candleMode = this.state.get().candleByCandle;
    const allowed = candleMode ? CANDLE_BY_CANDLE_SPEEDS : FORM_PLAY_SPEEDS;
    const next = (allowed as readonly number[]).includes(speed)
      ? speed
      : candleMode
        ? this.lastTickSpeed
        : this.lastFormSpeed;
    if (candleMode) this.lastTickSpeed = next;
    else this.lastFormSpeed = next;
    // Preserve mid-candle progress across speed changes (on-bar form mode only).
    if (playing && this.formingTarget && !candleMode) {
      const stepMs = resolutionToStepMs(this.state.get().resolution);
      const prevSpeed = this.state.get().speed;
      const elapsed = Date.now() - this.formStartedAtMs;
      const progress = Math.min(
        1,
        this.formProgressAtStart + elapsed / (stepMs / Math.max(0.25, prevSpeed)),
      );
      this.formProgressAtStart = progress;
      this.formStartedAtMs = Date.now();
      this.patch({ speed: next, formProgress: progress });
    } else {
      this.patch({ speed: next });
    }
    if (playing) {
      this.stopPlayTimer();
      this.startPlayTimer();
    }
  }

  /**
   * Toggle candle-by-candle (per-tick) play: each step advances exactly one closed bar.
   * Speed ×N targets N closed candles per second (delay only — never N bars in one step).
   */
  setCandleByCandle(enabled: boolean): void {
    const playing = this.isPlayClockActive();
    const next = Boolean(enabled);
    if (next === this.state.get().candleByCandle) return;

    // Persist the speed leaving this mode, restore the other mode’s last choice.
    if (this.state.get().candleByCandle) this.lastTickSpeed = this.state.get().speed;
    else this.lastFormSpeed = this.state.get().speed;
    const speed = next ? this.lastTickSpeed : this.lastFormSpeed;

    if (playing && next && this.formingTarget) {
      // Switching into step mode mid-form — finish the current bar first.
      void this.commitFormingBar().then(() => {
        this.patch({ candleByCandle: true, formProgress: 0, speed });
        if (this.isPlayClockActive()) {
          this.stopPlayTimer();
          this.startPlayTimer();
        }
      });
      return;
    }

    if (playing && next) {
      this.formingTarget = null;
      this.formingSubs = [];
      this.patch({ candleByCandle: true, formProgress: 0, speed });
      this.stopPlayTimer();
      this.startPlayTimer();
      return;
    }

    this.patch({
      candleByCandle: next,
      formProgress: next ? 0 : this.state.get().formProgress,
      speed,
    });
    if (playing) {
      if (!next && !this.formingTarget) {
        this.beginFormingNext();
      }
      this.stopPlayTimer();
      this.startPlayTimer();
    }
  }

  /**
   * Chart interval changed during replay — rebuild buffer at the new TF and
   * keep forming candles at that TF’s real duration.
   */
  async onResolutionChanged(resolution: string): Promise<void> {
    if (!this.state.get().active || this.state.get().cursorIndex < 0) return;
    const next = String(resolution || "").trim();
    if (!next || next === this.state.get().resolution) return;

    const wasPlaying = this.isPlayClockActive();
    this.stopPlayTimer();
    this.formingTarget = null;
    this.formingSubs = [];
    (this.datafeed as { expectReplayResolution?: (resolution: string | null) => void } | null)?.expectReplayResolution?.(
      next,
    );
    const savedDrawings = this.captureDrawings(this.widget);

    const gen = ++this.resolutionGen;
    const previousBar=this.buffer[this.state.get().cursorIndex];
    const cursorTime = previousBar?.time;
    const closeAt=previousBar?replayClosedAt(previousBar.time,this.state.get().resolution):undefined;
    // The library already reloads the series for the new timeframe. A second
    // reset while that load is in flight is what stuck the chart or sent the
    // replay back to the start. getBars waits for this buffer instead.
    let ok = false;
    try {
      ok = await this.rebuildBufferAt(next, cursorTime, { reload: false, applyGen: gen, closeAt });
    } finally {
      if (gen === this.resolutionGen) {
        (this.datafeed as { expectReplayResolution?: (resolution: string | null) => void } | null)?.expectReplayResolution?.(
          null,
        );
      }
    }
    if (gen !== this.resolutionGen) return;
    if (!ok) {
      (this.datafeed as { releaseReplayWait?: () => void } | null)?.releaseReplayWait?.();
      this.holdDrawings(this.widget, savedDrawings);
      return;
    }
    this.holdDrawings(this.widget, savedDrawings);
    if (wasPlaying && this.state.get().cursorIndex >= 0) {
      this.patch({ phase: "playing" });
      if (!this.state.get().candleByCandle) {
        this.beginFormingNext();
      }
      this.startPlayTimer();
    }
  }

  async play(): Promise<void> {
    if (!this.state.get().active || this.state.get().cursorIndex < 0) return;
    if (this.isPlayClockActive()) {
      this.pause();
      return;
    }
    // The other windows have to be on the cursor before the first tick.
    // Catching up after a click leaves a hole in their candles.
    if (!this.followersArmed) {
      await this.prepareFollowers();
      const shots = this.captureFollowerDrawings();
      this.reloadFollowerCharts();
      this.followerTail.clear();
      this.holdFollowerDrawings(shots);
    }
    this.patch({ phase: "playing" });
    if (this.state.get().candleByCandle) {
      // Step mode: no intra-bar forming — jump closed candles on the timer.
      if (this.formingTarget) {
        await this.commitFormingBar();
      }
    } else if (!this.formingTarget) {
      this.beginFormingNext();
    } else {
      // Resume mid-candle from saved progress.
      this.formStartedAtMs = Date.now();
      this.formProgressAtStart = this.state.get().formProgress;
    }
    this.startPlayTimer();
  }

  pause(): void {
    if (this.formingTarget && this.playTimer !== 0 && !this.state.get().candleByCandle) {
      const stepMs = resolutionToStepMs(this.state.get().resolution);
      const speed = this.state.get().speed;
      const elapsed = Date.now() - this.formStartedAtMs;
      const progress = Math.min(
        1,
        this.formProgressAtStart + elapsed / (stepMs / Math.max(0.25, speed)),
      );
      this.patch({ formProgress: progress });
      this.formProgressAtStart = progress;
    }
    this.stopPlayTimer();
    if (this.state.get().active && this.state.get().cursorIndex >= 0) {
      this.patch({ phase: "ready" });
    }
  }

  /** Complete the forming candle immediately (or step one closed bar). */
  async stepForward(): Promise<void> {
    if (!this.state.get().active) return;
    this.pause();
    if (this.formingTarget) {
      await this.commitFormingBar();
      return;
    }
    await this.advanceClosedOne();
  }

  /**
   * Move one candle back and drop anything already played after it, so Play
   * draws that stretch again. A forming candle counts as the step: it is
   * discarded and the last closed bar stays. Otherwise the closed cursor
   * moves back one bar and the series reloads up to that bar.
   */
  async stepBackward(): Promise<void> {
    if (!this.state.get().active) return;
    this.pause();
    const forming = this.formingTarget != null;
    this.formingTarget = null;
    this.formingSubs = [];
    const { cursorIndex } = this.state.get();
    const index = forming ? cursorIndex : cursorIndex - 1;
    if (index < 0 || index >= this.buffer.length) return;
    this.candleStepsSinceReload = 0;
    await this.seekToIndex(index, { pushTick: false, reload: true, reloadFollowers: true });
    this.pinCursorInView(index);
  }

  async jumpToStart(): Promise<void> {
    const { startIndex, active } = this.state.get();
    if (!active || startIndex < 0) return;
    this.pause();
    this.formingTarget = null;
    this.formingSubs = [];
    this.patch({ formProgress: 0 });
    await this.seekToIndex(startIndex, { pushTick: false, reload: true, reloadFollowers: true });
  }

  async jumpToRealtime(): Promise<void> {
    await this.exit();
  }

  async exit(): Promise<void> {
    this.stopPlayTimer();
    this.selectToken += 1;
    this.formingTarget = null;
    this.formingSubs = [];
    try {
      this.widget?.activeChart().cancelSelectBar();
    } catch {
      /* ignore */
    }

    await this.removeMarker();

    const datafeed = this.datafeed;
    const widget = this.widget;
    datafeed?.endReplay();
    if (this.followersArmed) this.reloadFollowerCharts();
    this.followersArmed = false;
    this.buffer = [];
    this.microBuffer = [];
    this.microResolution = null;
    this.followerTail.clear();
    const { speed, candleByCandle } = this.state.get();
    this.state.set({ ...INITIAL, speed, candleByCandle });

    if (widget) {
      try {
        widget.resetCache();
        widget.activeChart().resetData();
      } catch {
        /* ignore */
      }
    }
  }

  /* ── internals ─────────────────────────────────────────────────────── */

  private async applySelection(selectedTimeSec: number): Promise<void> {
    const widget = this.widget;
    const datafeed = this.datafeed;
    if (!widget || !datafeed) return;

    const chart = widget.activeChart();
    const resolution = String(chart.resolution());
    const ok = await this.rebuildBufferAt(resolution, selectedTimeSec, {
      resetStart: true,
      selecting: false,
    });
    if (!ok) {
      this.patch({ phase: "selecting", selecting: false });
    }
  }

  private async rebuildBufferAt(
    resolution: string,
    anchorTimeSec: number | undefined,
    opts: { resetStart?: boolean; selecting?: boolean; reload?: boolean; applyGen?: number; closeAt?:number } = {},
  ): Promise<boolean> {
    const widget = this.widget;
    const datafeed = this.datafeed;
    if (!widget || !datafeed) return false;

    const chart = widget.activeChart();
    const symbol = replayChartSymbol(chart);
    if(!symbol)return false;

    const stepSec = resolutionToSec(resolution);
    // Cap buffer depth so entering replay stays responsive; still enough for
    // multi-day history without freezing the chart on export/fetch.
    const parentNeed = stepSec < 60 ? 12_000 : 5_000;
    const microNeed = stepSec < 60 ? 28_000 : 12_000;

    // Chart export first — keeps candles the user already sees (including those
    // before the click). A fresh provider page often starts after the selection
    // and used to snap the cutoff to buffer[0], wiping prior history.
    // The series still on screen belongs to the previous timeframe. Mixing it
    // into the new one shifted the replay cursor.
    let exported: Bar[] = [];
    if (opts.reload !== false) {
      try {
        exported = barsFromExport(
          await chart.exportData({
            includeTime: true,
            includeSeries: true,
            includedStudies: [],
          }),
        );
      } catch {
        exported = [];
      }
    }

    let buffer = await datafeed.fetchReplayBuffer(symbol, resolution, parentNeed);
    if (buffer.length === 0) {
      buffer = [...exported];
    } else if (exported.length > 0) {
      // Fetched OHLC wins on overlap; exported fills older visible bars.
      buffer = mergeBarsPreferPrimary(buffer, exported);
    }

    // Prefer a denser TF for true intra-bar paths; also use it to synthesize
    // the chart TF when native history is missing or gappy.
    const microRes = microResolutionFor(resolution);
    let micro: Bar[] = [];
    if (microRes) {
      try {
        const fetched = await datafeed.fetchReplayBuffer(symbol, microRes, microNeed);
        micro = [...fetched];
      } catch {
        micro = [];
      }
    }
    const openHour = replayOpenHour(symbol, stepSec);
    const nextMicroResolution = micro.length > 0 ? microRes : null;

    buffer = densifyReplayBuffer(buffer, micro, stepSec, openHour);

    if (opts.applyGen != null && opts.applyGen !== this.resolutionGen) return false;
    if (buffer.length === 0) return false;

    const prev = this.state.get();
    // requestSelectBar may return ms on some CL builds — normalize to unix sec.
    const rawAnchor =
      anchorTimeSec != null && Number.isFinite(anchorTimeSec)
        ? Number(anchorTimeSec)
        : Number(this.buffer[Math.max(0, prev.cursorIndex)]?.time ?? buffer[0]!.time);
    const anchor = rawAnchor > 1e12 ? Math.floor(rawAnchor / 1000) : Math.floor(rawAnchor);

    // If the selection is older than anything we fetched, page history ending
    // at the click so prior candles exist in the replay buffer.
    if (anchor + stepSec < Number(buffer[0]!.time)) {
      try {
        const older = await datafeed.fetchReplayBufferBefore(
          symbol,
          resolution,
          parentNeed,
          anchor + stepSec,
        );
        if (older.length > 0) {
          buffer = densifyReplayBuffer(mergeBarsPreferPrimary(older, buffer), micro, stepSec, openHour);
        }
      } catch {
        /* keep current buffer */
      }
    }

    const asOf=opts.closeAt??Math.min(Math.floor(Date.now()/1000),replayClosedAt(anchor,resolution));
    let index=latestClosedReplayIndex(buffer,resolution,asOf);
    if(index<0){
      try {
        const earlier=await datafeed.fetchReplayBufferBefore(symbol,resolution,parentNeed,asOf);
        buffer=mergeBarsPreferPrimary(buffer,earlier);
        index=latestClosedReplayIndex(buffer,resolution,asOf);
      }catch{/* no closed coverage */}
      if(index<0)return false;
    }
    if(opts.applyGen!=null&&opts.applyGen!==this.resolutionGen)return false;
    if(replayChartSymbol(chart)!==symbol || this.widget!==widget)return false;
    if(index<0)return false;
    let startIndex = index;
    if (!opts.resetStart && prev.startIndex >= 0 && this.buffer[prev.startIndex]) {
      const startTime = Number(this.buffer[prev.startIndex]!.time);
      startIndex = nearestBarIndex(buffer, startTime);
      if (startIndex < 0) startIndex = index;
    }

    this.buffer = [...buffer];
    this.microBuffer = micro;
    this.microResolution = nextMicroResolution;
    this.formingTarget = null;
    this.formingSubs = [];
    this.patch({
      resolution,
      cursorIndex: index,
      startIndex,
      bufferLength: buffer.length,
      phase: this.isPlayClockActive() || prev.phase === "playing" ? "playing" : "ready",
      selecting: opts.selecting ?? false,
      formProgress: 0,
    });

    datafeed.setReplayCutoff(buffer[index]!.time);
    datafeed.setReplayClock(buffer[index]!.time);
    try {
      const ticker = replayChartSymbol(widget.activeChart());
      datafeed.setReplayPushTarget(ticker || null, resolution);
    } catch {
      datafeed.setReplayPushTarget(null, resolution);
    }
    // Install the buffer last so a waiting getBars reads the cutoff above.
    datafeed.setReplayBuffer(buffer, resolution);
    await this.drawMarker(buffer[index]!.time);
    // Selecting a start point has to reload the live series. A timeframe
    // change already did that, and doing it again resets the replay.
    if (opts.reload !== false) {
      const followerDrawings = this.captureFollowerDrawings();
      await this.prepareFollowers();
      this.reloadSeries();
      this.reloadFollowerCharts();
      this.followerTail.clear();
      this.holdFollowerDrawings(followerDrawings);
      try {
        const end = Number(buffer[index]!.time) + stepSec;
        const visible = Math.max(80, Math.min(400, index + 1));
        const start = Number(buffer[Math.max(0, index - visible + 1)]!.time);
        void chart.setVisibleRange({ from: start, to: end });
      } catch {
        /* ignore */
      }
    } else {
      void this.prepareFollowers();
    }
    return true;
  }

  /** Start forming the bar after the current closed cursor. */
  private beginFormingNext(): void {
    const { cursorIndex, bufferLength, resolution } = this.state.get();
    if (cursorIndex < 0 || cursorIndex >= bufferLength - 1) {
      this.pause();
      return;
    }
    const target = this.buffer[cursorIndex + 1];
    if (!target) {
      this.pause();
      return;
    }
    this.formingTarget = target;
    this.formStartedAtMs = Date.now();
    this.formProgressAtStart = 0;
    this.formingSubs = subsForBar(this.microBuffer, target, resolutionToSec(resolution));
    this.patch({ formProgress: 0 });
    this.pushForming(0.02);
  }

  private pushForming(progress: number): void {
    const datafeed = this.datafeed;
    const target = this.formingTarget;
    if (!datafeed || !target) return;
    const barSec = resolutionToSec(this.state.get().resolution);
    const forming =
      this.formingSubs.length > 0
        ? formingBarFromSubBars(target, this.formingSubs, progress, barSec)
        : formingBarFromOhlc(target, progress);
    const clockSec = target.time + Math.min(barSec - 1, Math.floor(progress * barSec));
    datafeed.setReplayClock(Math.max(target.time + 1, clockSec));
    datafeed.pushReplayBar(forming);
    this.publishFollowers(clockSec, forming);
  }

  private async commitFormingBar(): Promise<void> {
    const datafeed = this.datafeed;
    const target = this.formingTarget;
    if (!datafeed || !target) return;
    const barSec = resolutionToSec(this.state.get().resolution);
    const nextIndex = this.state.get().cursorIndex + 1;
    datafeed.setReplayCutoff(target.time);
    datafeed.setReplayClock(target.time + barSec);
    datafeed.pushReplayBar({ ...target });
    this.publishFollowers(target.time + barSec, null);
    this.formingTarget = null;
    this.formingSubs = [];
    this.patch({
      cursorIndex: nextIndex,
      formProgress: 0,
      phase: this.isPlayClockActive() ? "playing" : "ready",
    });
    await this.drawMarker(target.time);
  }

  private async advanceClosedOne(): Promise<boolean> {
    const { cursorIndex, bufferLength, speed } = this.state.get();
    if (cursorIndex < 0 || cursorIndex >= bufferLength - 1) {
      this.pause();
      return false;
    }
    const next = cursorIndex + 1;
    // Fast per-tick play: periodically hard-reload from the replay buffer so
    // TradingView does not lose bars when onTick floods the series.
    this.candleStepsSinceReload += 1;
    // A full series reload is a visible hitch. Push the closed bar, and only
    // rebuild the chart occasionally so a flooded onTick cannot drop one.
    const reloadEvery = speed >= 20 ? 40 : speed >= 10 ? 60 : 120;
    const reload = this.candleStepsSinceReload >= reloadEvery;
    if (reload) this.candleStepsSinceReload = 0;
    await this.seekToIndex(next, { pushTick: !reload, reload, reloadFollowers: false });
    return true;
  }

  private async seekToIndex(
    index: number,
    opts: { pushTick: boolean; reload: boolean; reloadFollowers?: boolean },
  ): Promise<void> {
    const datafeed = this.datafeed;
    const bar = this.buffer[index];
    if (!datafeed || !bar) return;

    this.formingTarget = null;
    this.formingSubs = [];
    datafeed.setReplayCutoff(bar.time);
    datafeed.setReplayClock(bar.time);
    const keepPlaying = this.isPlayClockActive();
    this.patch({
      cursorIndex: index,
      phase: keepPlaying ? "playing" : "ready",
      formProgress: 0,
    });
    await this.drawMarker(bar.time);

    if (opts.reload) {
      this.reloadSeries();
      if (opts.reloadFollowers) {
        const followerDrawings = this.captureFollowerDrawings();
        this.reloadFollowerCharts();
        this.followerTail.clear();
        this.holdFollowerDrawings(followerDrawings);
      }
      return;
    }
    if (opts.pushTick) {
      datafeed.pushReplayBar(bar);
    }
    const step = resolutionToSec(this.state.get().resolution);
    this.publishFollowers(bar.time + step, null);
  }

  private onFormTick(): void {
    if (this.state.get().phase !== "playing" && this.playTimer === 0) return;

    // Candle-by-candle: jump one fully-closed bar per timer tick.
    if (this.state.get().candleByCandle) {
      void this.onCandleByCandleTick();
      return;
    }

    const target = this.formingTarget;
    if (!target) {
      this.beginFormingNext();
      return;
    }

    const stepMs = resolutionToStepMs(this.state.get().resolution);
    const speed = this.state.get().speed;
    const elapsed = Date.now() - this.formStartedAtMs;
    const progress = Math.min(
      1,
      this.formProgressAtStart + elapsed / (stepMs / Math.max(0.25, speed)),
    );
    this.patch({ formProgress: progress, phase: "playing" });

    if (progress >= 1) {
      void this.commitFormingBar().then(() => {
        if (this.state.get().cursorIndex >= this.state.get().bufferLength - 1) {
          this.pause();
          return;
        }
        if (this.isPlayClockActive()) {
          this.beginFormingNext();
        }
      });
      return;
    }

    this.pushForming(progress);
  }

  /**
   * Advance exactly one closed candle per scheduled step.
   * Speed only changes the wait via `candleStepIntervalMs` — never N bars in one step.
   */
  private async onCandleByCandleTick(): Promise<void> {
    if (this.state.get().phase !== "playing" && this.playTimer === 0 && !this.candleStepChain) {
      return;
    }
    if (this.candleStepBusy) return;
    this.candleStepBusy = true;
    try {
      if (this.formingTarget) {
        await this.commitFormingBar();
        return;
      }
      // One bar only — ×2–×5 are delay multipliers, not bars-per-tick.
      const advanced = await this.advanceClosedOne();
      if (!advanced) return;
      if (this.state.get().cursorIndex >= this.state.get().bufferLength - 1) {
        this.pause();
      }
    } finally {
      this.candleStepBusy = false;
    }
  }

  /** Keep the replay cursor at the right edge after a step back. */
  private pinCursorInView(index: number): void {
    const chart = this.widget?.activeChart();
    const bar = this.buffer[index];
    if (!chart || !bar) return;
    try {
      const stepSec = resolutionToSec(this.state.get().resolution);
      const end = Number(bar.time) + stepSec;
      const visible = Math.max(80, Math.min(400, index + 1));
      const start = Number(this.buffer[Math.max(0, index - visible + 1)]!.time);
      void chart.setVisibleRange({ from: start, to: end });
    } catch {
      /* ignore */
    }
  }

  private reloadSeries(): void {
    const widget = this.widget;
    if (!widget) return;
    try {
      widget.resetCache();
      widget.activeChart().resetData();
    } catch {
      /* ignore */
    }
  }

  private async drawMarker(timeSec: number): Promise<void> {
    await this.removeMarkersExcept(this.driverPane);
    const chart = this.widget?.activeChart();
    if (!chart) return;
    const existing = this.markerByPane.get(this.driverPane);
    if (existing) {
      try {
        chart.getShapeById(existing).setPoints([{ time: timeSec }]);
        this.markerId = existing;
        return;
      } catch {
        this.markerByPane.delete(this.driverPane);
      }
    }
    try {
      const id = await chart.createShape(
        { time: timeSec },
        {
          shape: "vertical_line",
          lock: true,
          disableSelection: true,
          disableSave: true,
          disableUndo: true,
          overrides: {
            linecolor: "#9598a1",
            linestyle: 2,
            linewidth: 1,
            showLabel: false,
          },
        },
      );
      this.markerId = id;
      if (id) this.markerByPane.set(this.driverPane, id);
    } catch {
      this.markerId = null;
    }
  }

  private async removeMarkersExcept(keepPane: number): Promise<void> {
    for (const [pane, id] of [...this.markerByPane]) {
      if (pane === keepPane) continue;
      const widget = this.panes.get(pane);
      this.markerByPane.delete(pane);
      if (!widget) continue;
      try {
        widget.activeChart().removeEntity(id);
      } catch {
        /* ignore */
      }
    }
  }

  private async removeMarker(): Promise<void> {
    const id = this.markerId;
    this.markerId = null;
    for (const [pane, marker] of [...this.markerByPane]) {
      const widget = this.panes.get(pane) ?? this.widget;
      this.markerByPane.delete(pane);
      if (!widget) continue;
      try {
        widget.activeChart().removeEntity(marker);
      } catch {
        /* ignore */
      }
    }
    if (!id) return;
    try {
      this.widget?.activeChart().removeEntity(id);
    } catch {
      /* ignore */
    }
  }

  private isPlayClockActive(): boolean {
    return (
      this.state.get().phase === "playing" ||
      this.playTimer !== 0 ||
      this.candleStepChain
    );
  }

  private clampSpeedForMode(candleMode: boolean, speed: number): BarReplaySpeed {
    const allowed = candleMode ? CANDLE_BY_CANDLE_SPEEDS : FORM_PLAY_SPEEDS;
    if ((allowed as readonly number[]).includes(speed)) return speed as BarReplaySpeed;
    return candleMode ? 2 : 5;
  }

  private startPlayTimer(): void {
    this.stopPlayTimer();
    const { speed, candleByCandle, resolution } = this.state.get();
    if (candleByCandle) {
      // Chained timeouts: wait (interval − step cost) after each bar so ×2–×5
      // stay faster than ×5 even when chart updates take tens of ms.
      const gen = ++this.candleStepGen;
      this.candleStepChain = true;
      this.candleStepsSinceReload = 0;
      const stepOnce = async (): Promise<void> => {
        if (gen !== this.candleStepGen || !this.candleStepChain) return;
        if (this.state.get().phase !== "playing") return;
        const started = Date.now();
        await this.onCandleByCandleTick();
        if (gen !== this.candleStepGen || !this.candleStepChain) return;
        if (this.state.get().phase !== "playing") return;
        const target = candleStepIntervalMs(this.state.get().speed);
        const wait = Math.max(0, target - (Date.now() - started));
        this.playTimer = window.setTimeout(() => {
          this.playTimer = 0;
          void stepOnce();
        }, wait);
      };
      void stepOnce();
      return;
    }
    const ms = tickIntervalMs(resolutionToStepMs(resolution), speed);
    this.playTimer = window.setInterval(() => {
      this.onFormTick();
    }, ms);
  }

  private stopPlayTimer(): void {
    this.candleStepGen += 1;
    this.candleStepChain = false;
    if (this.playTimer) {
      window.clearTimeout(this.playTimer);
      window.clearInterval(this.playTimer);
      this.playTimer = 0;
    }
  }

  private patch(partial: Partial<BarReplayState>): void {
    this.state.update((s) => ({ ...s, ...partial }));
  }

  /** Move the stepping clock onto the window the user just selected. */
  private async adoptDriver(index: number, widget: IChartingLibraryWidget): Promise<void> {
    const wasPlaying = this.isPlayClockActive();
    this.stopPlayTimer();
    this.formingTarget = null;
    this.formingSubs = [];
    this.resolutionGen += 1;
    const oldWidget=this.widget,oldPane=this.driverPane;
    const oldBar=this.buffer[this.state.get().cursorIndex];
    const clock = oldBar?.time;
    const closeAt=oldBar?replayClosedAt(oldBar.time,this.state.get().resolution):undefined;
    const saved = this.captureDrawings(widget);
    this.widget = widget;
    this.driverPane = index;
    let resolution = this.state.get().resolution;
    try {
      resolution = String(widget.activeChart().resolution());
    } catch {
      /* keep the previous resolution */
    }
    const gen=this.resolutionGen;
    const ok = await this.rebuildBufferAt(resolution, clock, { reload: false,closeAt,applyGen:gen });
    if (this.driverPane !== index || gen!==this.resolutionGen) return;
    if (!ok){this.widget=oldWidget;this.driverPane=oldPane;this.holdDrawings(widget,saved);this.patch({phase:"ready"});return;}
    this.holdDrawings(widget, saved);
    if (wasPlaying && this.state.get().cursorIndex >= 0) {
      this.patch({ phase: "playing" });
      if (!this.state.get().candleByCandle) this.beginFormingNext();
      this.startPlayTimer();
    }
  }

  private chartSymbol(widget: IChartingLibraryWidget | null): string {
    try {
      return widget ? replayChartSymbol(widget.activeChart()) : "";
    } catch {
      return "";
    }
  }

  private sameMarket(a:string,b:string):boolean{
    const left=replaySymbolKey(a),right=replaySymbolKey(b);
    return !!left&&left===right;
  }

  /** Only the actual virtual clock during formation, never the whole target. */
  private cursorEndSec(): number {
    const cursor=this.buffer[this.state.get().cursorIndex];
    if(!cursor)return 0;
    const closeAt=replayClosedAt(cursor.time,this.state.get().resolution);
    const progress=this.state.get().formProgress;
    if(this.formingTarget) {
      const elapsed=Math.max(0,Math.floor(progress*resolutionToSec(this.state.get().resolution)));
      return Math.max(closeAt,this.formingTarget.time+elapsed);
    }
    return closeAt;
  }

  private sameResolution(a: string, b: string): boolean {
    return a.trim().toUpperCase() === b.trim().toUpperCase();
  }

  private barsForPane(stepSec: number): readonly Bar[] {
    const microStep = this.microResolution ? resolutionToSec(this.microResolution) : 0;
    if (this.microBuffer.length > 0 && microStep > 0 && microStep <= stepSec) return this.microBuffer;
    return resolutionToSec(this.state.get().resolution)<=stepSec?this.buffer:[];
  }

  private async followerBars(symbol: string, resolution: string): Promise<Bar[]> {
    const step = resolutionToSec(resolution);
    const hour = replayOpenHour(symbol, step);
    const clock = this.cursorEndSec();
    const source=this.barsForPane(step);
    const sourceStep=source===this.microBuffer?resolutionToSec(this.microResolution??resolution):resolutionToSec(this.state.get().resolution);
    const built = projectBars(source, step, hour, clock, null,sourceStep);
    if (built.length >= 10) return built;
    const datafeed = this.datafeed;
    if (!datafeed) return built;
    try {
      const fetched = await datafeed.fetchReplayBuffer(symbol, resolution, step < 60 ? 12_000 : 5_000);
      const cut = fetched.filter(bar=>replayClosedAt(bar.time,resolution)<=clock);
      if (cut.length === 0) return built;
      return densifyReplayBuffer([...cut],this.microResolution && resolutionToSec(this.microResolution)<=step ? this.microBuffer.filter(b=>replayClosedAt(b.time,this.microResolution!)<=clock):[], step, hour).filter(bar=>replayClosedAt(bar.time,resolution)<=clock);
    } catch {
      return built;
    }
  }

  private async prepareFollowers(): Promise<void> {
    const datafeed = this.datafeed as (TradingViewDatafeed & {
      setReplaySeries?: (resolution: string, bars: readonly Bar[]) => void;
    }) | null;
    if (!datafeed?.setReplaySeries) return;
    const driverSymbol = this.chartSymbol(this.widget);
    if (!driverSymbol) return;
    const driverRes = String(this.state.get().resolution);
    for (const [index, widget] of this.panes) {
      if (index === this.driverPane || widget === this.widget) continue;
      const symbol = this.chartSymbol(widget);
      if (!symbol || !this.sameMarket(symbol, driverSymbol)) continue;
      let resolution = driverRes;
      try {
        resolution = String(widget.activeChart().resolution());
      } catch {
        continue;
      }
      if (this.sameResolution(resolution, driverRes)) continue;
      const context=this.cursorEndSec();
      const bars = await this.followerBars(symbol, resolution);
      if(this.chartSymbol(this.widget)!==driverSymbol || this.chartSymbol(widget)!==symbol || this.cursorEndSec()!==context ||
        String(widget.activeChart().resolution())!==resolution)continue;
      datafeed.setReplaySeries(resolution, bars);
    }
  }

  private reloadFollowerCharts(): void {
    const driverSymbol = this.chartSymbol(this.widget);
    if (!driverSymbol) return;
    const cursor = this.buffer[this.state.get().cursorIndex];
    let reset = 0;
    for (const [index, widget] of this.panes) {
      if (index === this.driverPane || widget === this.widget) continue;
      const symbol = this.chartSymbol(widget);
      if (!symbol || !this.sameMarket(symbol, driverSymbol)) continue;
      let resolution = this.state.get().resolution;
      try {
        resolution = String(widget.activeChart().resolution());
        widget.resetCache();
        widget.activeChart().resetData();
        reset += 1;
        if (cursor) {
          const step = resolutionToSec(resolution);
          const end = Number(cursor.time) + step;
          const start = end - step * 80;
          void widget.activeChart().setVisibleRange({ from: start, to: end });
        }
      } catch {
        /* ignore */
      }
    }
    if (reset > 0) this.followersArmed = true;
  }

  private publishFollowers(clockSec: number, forming: Bar | null): void {
    const datafeed = this.datafeed;
    if (!datafeed || !Number.isFinite(clockSec)) return;
    const driverSymbol = this.chartSymbol(this.widget);
    const driverRes = String(this.state.get().resolution);
    if (!driverSymbol) return;
    for (const [index, widget] of this.panes) {
      if (index === this.driverPane || widget === this.widget) continue;
      const symbol = this.chartSymbol(widget);
      if (!symbol || !this.sameMarket(symbol, driverSymbol)) continue;
      let resolution = "";
      try {
        resolution = String(widget.activeChart().resolution());
      } catch {
        continue;
      }
      if (!resolution || this.sameResolution(resolution, driverRes)) continue;
      const step = resolutionToSec(resolution);
      const source=this.barsForPane(step);
      if(!source.length)continue; // a coarser parent is not a finer broker candle
      const sourceStep=source===this.microBuffer?resolutionToSec(this.microResolution??resolution):resolutionToSec(driverRes);
      const projected = projectBars(
        source,
        step,
        replayOpenHour(symbol, step),
        clockSec,
        forming,
        sourceStep,
        resolutionToSec(driverRes),
      );
      if (projected.length === 0) continue;
      const key = `${replaySymbolKey(symbol)}|${resolution.trim().toUpperCase()}`;
      const tail = this.followerTail.get(key);
      const fresh = tail == null ? projected.slice(-1) : projected.filter((bar) => bar.time >= tail);
      // A bar that skips ahead of the candle already on screen opens a hole.
      const stepLimited =
        tail == null ? fresh : fresh.filter((bar) => bar.time <= tail + step * 2);
      for (const bar of stepLimited) datafeed.pushReplayBar(bar, resolution);
      const last = stepLimited[stepLimited.length - 1];
      if (last) this.followerTail.set(key, last.time);
    }
  }

  private captureDrawings(widget: IChartingLibraryWidget | null): SavedDrawing[] {
    const chart = widget?.activeChart() as DrawingChart | undefined;
    if (!chart?.getAllShapes || !chart.getShapeById) return [];
    const out: SavedDrawing[] = [];
    try {
      for (const info of chart.getAllShapes()) {
        if (
          widget === this.widget &&
          this.markerId != null &&
          String(info.id) === String(this.markerId)
        ) {
          continue;
        }
        if (isForgeOverlayDrawing(chart as never, info.id)) continue;
        const points = sanitizeDrawingPoints(chart.getShapeById(info.id).getPoints?.() ?? []);
        if (points.length === 0) continue;
        out.push({ id: info.id, points });
      }
    } catch {
      return out;
    }
    return out;
  }

  private captureFollowerDrawings(): Array<{ widget: IChartingLibraryWidget; drawings: SavedDrawing[] }> {
    const out: Array<{ widget: IChartingLibraryWidget; drawings: SavedDrawing[] }> = [];
    for (const [index, widget] of this.panes) {
      if (index === this.driverPane || widget === this.widget) continue;
      if (!this.sameMarket(this.chartSymbol(widget), this.chartSymbol(this.widget))) continue;
      const drawings = this.captureDrawings(widget);
      if (drawings.length > 0) out.push({ widget, drawings });
    }
    return out;
  }

  private holdDrawings(widget: IChartingLibraryWidget | null, saved: readonly SavedDrawing[]): void {
    if (!widget || saved.length === 0) return;
    const apply = () => this.restoreDrawings(widget, saved);
    apply();
    try {
      const chart = widget.activeChart() as {
        dataReady?: (cb: () => void) => void;
        onDataLoaded?: () => {
          subscribe: (scope: null, cb: () => void) => void;
          unsubscribe: (scope: null, cb: () => void) => void;
        };
      };
      chart.dataReady?.(apply);
      const loaded = chart.onDataLoaded?.();
      if (loaded) {
        const once = () => {
          apply();
          try {
            loaded.unsubscribe(null, once);
          } catch {
            /* ignore */
          }
        };
        loaded.subscribe(null, once);
      }
    } catch {
      /* ignore */
    }
    // The library moves points when the new bars arrive, which is after this returns.
    window.setTimeout(apply, 0);
    window.setTimeout(apply, 160);
    window.setTimeout(apply, 480);
  }

  private holdFollowerDrawings(
    shots: readonly { widget: IChartingLibraryWidget; drawings: SavedDrawing[] }[],
  ): void {
    for (const shot of shots) this.holdDrawings(shot.widget, shot.drawings);
  }

  private restoreDrawings(widget: IChartingLibraryWidget, saved: readonly SavedDrawing[]): void {
    const chart = widget.activeChart() as DrawingChart;
    if (!chart.getShapeById) return;
    for (const item of saved) {
      try {
        const api = chart.getShapeById(item.id);
        const current = sanitizeDrawingPoints(api.getPoints?.() ?? []);
        if (sameDrawingPoints(current, item.points)) continue;
        api.setPoints?.([...item.points]);
      } catch {
        /* the shape was removed with the series reload */
      }
    }
  }
}

interface SavedDrawing {
  readonly id: EntityId;
  readonly points: readonly { time: number; price: number }[];
}

interface DrawingChart {
  getAllShapes?: () => ReadonlyArray<{ id: EntityId }>;
  getShapeById: (id: EntityId) => {
    getPoints?: () => ReadonlyArray<{ time?: number; price?: number }>;
    setPoints?: (points: Array<{ time: number; price: number }>) => void;
  };
}

function replayOpenHour(symbolName: string, stepSec: number): number | null {
  if (!(stepSec > 0) || stepSec % 60 !== 0) return null;
  const colon = symbolName.lastIndexOf(":");
  const exchange = colon >= 0 ? symbolName.slice(0, colon) : "";
  const ticker = colon >= 0 ? symbolName.slice(colon + 1) : symbolName;
  return intradaySessionOpenHour(exchange, ticker, String(Math.round(stepSec / 60)));
}

function seriesStep(bars: readonly Bar[]): number {
  let step = 0;
  const n = Math.min(bars.length - 1, 8);
  for (let i = 0; i < n; i += 1) {
    const gap = Number(bars[i + 1]!.time) - Number(bars[i]!.time);
    if (gap > 0 && (step === 0 || gap < step)) step = gap;
  }
  return step;
}

/** Bars of `stepSec` that exist at `clockSec`, built only from prices already reached. */
export function projectBars(
  source: readonly Bar[],
  stepSec: number,
  openHour: number | null,
  clockSec: number,
  forming: Bar | null,
  sourceStep?:number,
  formingStep?:number,
): Bar[] {
  if (source.length === 0 && !forming) return [];
  if (!(stepSec > 0) || !Number.isFinite(clockSec)) return [];
  const step = sourceStep??seriesStep(source);
  const closed: Bar[] = [];
  let partial: Bar | null = null;
  const price = forming?.close;
  for (const bar of source) {
    if (bar.time >= clockSec) break;
    if (step > 0 && bar.time + step > clockSec) {
      // No observed partial price means this bar has not closed. Its full
      // stored high/low/close cannot be included during follower preparation.
      partial =
        price == null
          ? null
          : {
              time: bar.time,
              open: bar.open,
              high: Math.max(bar.open, price),
              low: Math.min(bar.open, price),
              close: price,
              volume: 0,
            };
      break;
    }
    closed.push(bar);
  }
  if (forming && forming.time <= clockSec && stepSec>=(formingStep??step)) {
    const covered =
      closed.some((bar) => bar.time >= forming.time) || (partial != null && partial.time >= forming.time);
    if (!covered) partial = forming;
  }
  const rows = partial ? [...closed, partial] : closed;
  if (rows.length === 0) return [];
  const aggregated =
    openHour == null ? aggregateBars(rows, stepSec) : aggregateSessionBars(rows, stepSec, openHour);
  return aggregated.filter((bar) => bar.time <= clockSec);
}

function sanitizeDrawingPoints(
  points: ReadonlyArray<{ time?: number; price?: number }>,
): Array<{ time: number; price: number }> {
  const out: Array<{ time: number; price: number }> = [];
  for (const point of points) {
    const price = Number(point.price);
    let time = Number(point.time);
    if (!Number.isFinite(price) || !Number.isFinite(time) || time <= 0) continue;
    if (time > 1e12) time = Math.floor(time / 1000);
    else time = Math.floor(time);
    out.push({ time, price });
  }
  return out;
}

function sameDrawingPoints(
  left: readonly { time: number; price: number }[],
  right: readonly { time: number; price: number }[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((point, index) => point.time === right[index]!.time && point.price === right[index]!.price);
}

function nearestBarIndex(bars: readonly Bar[], timeSec: number): number {
  if (bars.length === 0) return -1;
  let best = 0;
  let bestDist = Math.abs(Number(bars[0]!.time) - timeSec);
  for (let i = 1; i < bars.length; i += 1) {
    const d = Math.abs(Number(bars[i]!.time) - timeSec);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}

function subsForBar(micro: readonly Bar[], parent: Bar, barSec: number): Bar[] {
  if (!micro.length || barSec <= 0) return [];
  const end = parent.time + barSec;
  return micro.filter((b) => {
    const t = Number(b.time);
    return t >= parent.time && t < end;
  });
}

/** Aggregate lower-TF closes into OHLC for a coarser step (seconds). */
function aggregateBars(micro: readonly Bar[], stepSec: number): Bar[] {
  if (!micro.length || stepSec <= 0) return [];
  type Acc = { time: number; open: number; high: number; low: number; close: number; volume: number };
  const buckets = new Map<number, Acc>();
  for (const b of micro) {
    const t0 = Number(b.time) - (Number(b.time) % stepSec);
    const existing = buckets.get(t0);
    if (!existing) {
      buckets.set(t0, {
        time: t0,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
      });
    } else {
      buckets.set(t0, {
        time: t0,
        open: existing.open,
        high: Math.max(existing.high, b.high),
        low: Math.min(existing.low, b.low),
        close: b.close,
        volume: existing.volume + (b.volume || 0),
      });
    }
  }
  return [...buckets.values()]
    .sort((a, b) => a.time - b.time)
    .map((b) => ({ ...b }));
}

function hasReplayHoles(bars: readonly Bar[], stepSec: number): boolean {
  if (bars.length < 2 || stepSec <= 0) return false;
  const limit = stepSec * 1.5;
  for (let i = 1; i < bars.length; i += 1) {
    if (Number(bars[i]!.time) - Number(bars[i - 1]!.time) > limit) return true;
  }
  return false;
}

function mergeBarsPreferPrimary(primary: readonly Bar[], fill: readonly Bar[]): Bar[] {
  const byTime = new Map<number, Bar>();
  for (const b of fill) byTime.set(Number(b.time), b);
  for (const b of primary) byTime.set(Number(b.time), b);
  return [...byTime.values()].sort((a, b) => Number(a.time) - Number(b.time));
}

/**
 * Bridge short holes with a visible OHLC path (never O=H=L=C).
 * Zero-range placeholders are dropped/invisible in TradingView and look like
 * missing or corrupted candles — especially under fast per-tick replay.
 */
function fillShortReplayGaps(bars: readonly Bar[], stepSec: number): Bar[] {
  if (bars.length < 2 || stepSec <= 0) return [...bars];
  // Only bridge sub-minute / very short holes. Minute+ TFs keep honest gaps
  // (session breaks) instead of inventing flat candles.
  if (stepSec >= 60) return [...bars];
  const maxFill = stepSec <= 10 ? 3_600 : stepSec <= 30 ? 2_400 : 720;
  const out: Bar[] = [bars[0]!];
  for (let i = 1; i < bars.length; i += 1) {
    const prev = out[out.length - 1]!;
    const cur = bars[i]!;
    const gap = Number(cur.time) - Number(prev.time);
    if (gap > stepSec * 1.5) {
      let t = Number(prev.time) + stepSec;
      let n = 0;
      const grid = Math.floor(t / stepSec) * stepSec;
      if (grid > Number(prev.time) && grid < Number(cur.time)) t = grid;
      const span = Number(cur.time) - Number(prev.time);
      while (t < Number(cur.time) - stepSec * 0.25 && n < maxFill) {
        const frac = Math.min(1, Math.max(0, (t - Number(prev.time)) / span));
        const px = prev.close + (cur.open - prev.close) * frac;
        // Tiny wick so the bar is drawable (TV hides true zero-range bars).
        const pad = Math.max(Math.abs(cur.open - prev.close) * 0.01, Math.abs(px) * 1e-7, 1e-6);
        out.push({
          time: t,
          open: px,
          high: px + pad,
          low: px - pad,
          close: px,
          volume: 0,
        });
        t += stepSec;
        n += 1;
      }
    }
    out.push(cur);
  }
  return out;
}

/** True when TradingView can paint a body or wick (rejects O=H=L=C placeholders). */
function isDrawableBar(bar: Bar): boolean {
  return isValidBar(bar) && (bar.high > bar.low || Math.abs(bar.close - bar.open) > 0);
}

/** Densify sparse replay series from real micro bars; only then bridge leftovers. */
function densifyReplayBuffer(
  buffer: readonly Bar[],
  micro: readonly Bar[],
  stepSec: number,
  openHour: number | null = null,
): Bar[] {
  let next = buffer.filter(isDrawableBar);
  if (micro.length > 0 && (next.length < 10 || hasReplayHoles(next, stepSec) || stepSec < 60)) {
    const fromMicro = (
      openHour == null ? aggregateBars(micro, stepSec) : aggregateSessionBars(micro, stepSec, openHour)
    ).filter(isDrawableBar);
    if (fromMicro.length > 0) {
      next = next.length === 0 ? fromMicro : mergeBarsPreferPrimary(next, fromMicro);
    }
  }
  // Sub-minute only — minute+ holes are session/data gaps, not “missing ticks”.
  if (stepSec < 60 && hasReplayHoles(next, stepSec)) {
    next = fillShortReplayGaps(next, stepSec).filter(isDrawableBar);
  }
  return next;
}

function barsFromExport(exported: {
  readonly data: ReadonlyArray<ArrayLike<number>>;
  readonly schema: ReadonlyArray<{ readonly type?: string; readonly plotTitle?: string }>;
}): Bar[] {
  const schema = exported.schema;
  const timeIdx = schema.findIndex((s) => s.type === "time");
  const find = (name: string) =>
    schema.findIndex((s) => (s.plotTitle ?? "").toLowerCase() === name);
  const o = find("open");
  const h = find("high");
  const l = find("low");
  const c = find("close");
  if (timeIdx < 0 || o < 0 || h < 0 || l < 0 || c < 0) return [];

  const out: Bar[] = [];
  for (const row of exported.data) {
    const t = Number(row[timeIdx]);
    if (!Number.isFinite(t) || t <= 0) continue;
    const timeSec = t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
    out.push({
      time: timeSec,
      open: Number(row[o]),
      high: Number(row[h]),
      low: Number(row[l]),
      close: Number(row[c]),
      volume: 0,
    });
  }
  return out;
}
