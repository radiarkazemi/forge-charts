/**
 * Multi-timeframe Dealing Ranges — rejected swing → opposite major swing.
 *
 * Bearish DR: swing High (rejected) → later major swing Low → range H↔L.
 *   Price revisiting ~50% (EQ) is the dealing area for continuation lower.
 * Bullish DR: swing Low (rejected) → later major swing High → range L↔H.
 *   EQ revisit → continuation higher.
 *
 * Default: range confirms when the second swing prints (no BOS wait).
 * Borders are the wick high and wick low of every candle in the leg.
 * The newest leg keeps those borders as later candles extend it, so the
 * active range updates on the candle that prints the new wick.
 * Optional `requireBosConfirm` restores the older “break the 2nd extreme” gate.
 * 4H, daily, and weekly use the broker session open when one is set.
 *
 * Paint: 0→0.5 green · 0.5→1 red · 0 / 0.5 / 1 levels (OTE optional).
 * A solid 50% line starts at the first bar that comes back to equilibrium.
 */

import { intervalSeconds, type Bar } from "@/domain";
import { aggregateSessionBars } from "@/infrastructure/market-data/broker-session";
import { alignFxSessionDailyTime } from "@/infrastructure/market-data/cp-chart-history";
import {
  DEFAULT_STRUCTURE_SCALES,
  resolveStructureScales,
  scaleStrength,
} from "@/features/chart/structure-scales";
import {
  aggregateHtfBars,
  htfLabel,
  type DailyOpenMode,
  type HtfPreset,
} from "@/features/htf-candles/runtime";
import type {
  ConfirmedDealingRange,
  DrawCmd,
  OrcaBar,
} from "@/features/pine/orca-runtime";

export type DrHtfPreset = HtfPreset;

export const DR_HTF_SLOT_COUNT = 4;

export interface DrHtfSlot {
  readonly enable: boolean;
  readonly htf: DrHtfPreset;
}

export interface DealingRangesStyle {
  /** 0 → 0.5 (discount / lower half). */
  readonly discountColor: string;
  /** 0.5 → 1 (premium / upper half). */
  readonly premiumColor: string;
  readonly midColor: string;
  readonly midWidth: number;
  /** Style-tab visibility for the red premium half. */
  readonly showPremium: boolean;
  /** Style-tab visibility for the green discount half. */
  readonly showDiscount: boolean;
  readonly showMid: boolean;
  readonly showZeroOne: boolean;
  readonly zeroOneColor: string;
  readonly showLabels: boolean;
  readonly showFibs: boolean;
  readonly fib618Color: string;
  readonly fib786Color: string;
  /** Fill opacity 0–100 (lower = lighter). */
  readonly fillOpacity: number;
  /** Stretch each range’s right edge to the last chart bar. */
  readonly extendToLast: boolean;
}

export interface MultiTfDealingRangesOptions extends DealingRangesStyle {
  readonly maxRanges: number;
  readonly lookbackDays: number;
  readonly fromDate: string;
  readonly toDate: string;
  readonly pivotLeft: number;
  readonly pivotRight: number;
  readonly extendBars: number;
  readonly breakOnWick: boolean;
  /**
   * When true, wait for a break of the 2nd extreme before drawing (legacy).
   * Default false — DR forms as soon as rejected H→major L (or L→H) completes.
   */
  readonly requireBosConfirm: boolean;
  /** Run several pivot widths so minor + major DRs show together. */
  readonly smartScales: boolean;
  readonly scalesText: string;
  /**
   * Drop HH↔LL legs smaller than this % of mid-price
   * (filters micro noise so majors match hand-drawn DRs).
   */
  readonly minRangePct: number;
  /**
   * When true (default), drop DRs that sit fully inside a larger DR so only
   * the main (bigger) range remains — stops nested boxes-in-boxes.
   */
  readonly hideNested: boolean;
  /** Draw ranges on the chart’s own timeframe. */
  readonly showChartTf: boolean;
  readonly slots: readonly DrHtfSlot[];
  readonly dailyOpenMode: DailyOpenMode;
  readonly timezoneOffset: number;
  /**
   * Broker session open (New York hour). Used only when `handbook` is on.
   * The Dealing Ranges indicator leaves this unset and keeps its own candles.
   */
  readonly sessionOpenHour?: number | null;
  /**
   * Gold Forge dealing range. Wick borders, side-aware OTE, the 50% return
   * line, and session candles. The Dealing Ranges indicator leaves this off.
   */
  readonly handbook?: boolean;
}

/** Defaults: chart TF on; HTF slots available but off until chosen. */
export const DEFAULT_DR_HTF_SLOTS: readonly DrHtfSlot[] = [
  { enable: false, htf: "15" },
  { enable: false, htf: "60" },
  { enable: false, htf: "240" },
  { enable: false, htf: "1D" },
];

export const MULTI_TF_DR_DEFAULTS: MultiTfDealingRangesOptions = {
  maxRanges: 6,
  lookbackDays: 90,
  fromDate: "",
  toDate: "",
  showFibs: false,
  /** Wider pivots = swings closer to hand-drawn majors. */
  pivotLeft: 5,
  pivotRight: 5,
  extendBars: 12,
  breakOnWick: false,
  requireBosConfirm: false,
  smartScales: true,
  scalesText: DEFAULT_STRUCTURE_SCALES.join(","),
  /** ~0.15% of mid — keep real legs, drop pure noise. */
  minRangePct: 0.15,
  /** Prefer the larger dealing range; hide boxes nested inside it. */
  hideNested: true,
  showChartTf: true,
  slots: DEFAULT_DR_HTF_SLOTS,
  dailyOpenMode: "midnight",
  timezoneOffset: 0,
  sessionOpenHour: null,
  handbook: false,
  discountColor: "#089981",
  premiumColor: "#F23645",
  midColor: "#D1D4DC",
  midWidth: 1,
  showPremium: true,
  showDiscount: true,
  showMid: true,
  showZeroOne: true,
  zeroOneColor: "#9598A1",
  showLabels: true,
  fib618Color: "#A5D6A7",
  fib786Color: "#4DD0E1",
  fillOpacity: 16,
  extendToLast: true,
};

function normalizeHex(raw: string, fallback: string): string {
  const t = (raw || "").trim();
  if (/^#([0-9a-fA-F]{6})$/.test(t)) return t;
  if (/^#([0-9a-fA-F]{3})$/.test(t)) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(t)) return `#${t}`;
  return fallback;
}

function htfSeconds(htf: DrHtfPreset): number {
  switch (htf) {
    case "5":
      return 5 * 60;
    case "15":
      return 15 * 60;
    case "30":
      return 30 * 60;
    case "60":
      return 60 * 60;
    case "240":
      return 240 * 60;
    case "1D":
      return 86_400;
    case "1W":
      return 7 * 86_400;
    case "1M":
      return 30 * 86_400;
    default:
      return 60 * 60;
  }
}

function chartTfLabel(interval: string): string {
  const raw = interval.trim().toUpperCase();
  if (/^\d+S$/.test(raw)) return `${Number(raw.slice(0, -1))}s`;
  if (/^\d+D$/.test(raw)) return `${Number(raw.slice(0, -1)) || 1}D`;
  if (/^\d+W$/.test(raw)) return `${Number(raw.slice(0, -1)) || 1}W`;
  if (/^\d+M$/.test(raw)) return `${Number(raw.slice(0, -1)) || 1}M`;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n < 60) return `${n}m`;
    if (n % 60 === 0) return `${n / 60}H`;
    return `${n}m`;
  }
  return raw || "Chart";
}

function pivotHigh(bars: readonly OrcaBar[], i: number, left: number, right: number): number | null {
  const pivotIdx = i - right;
  if (pivotIdx < left || i >= bars.length) return null;
  const h = bars[pivotIdx]!.high;
  for (let j = pivotIdx - left; j <= pivotIdx + right; j += 1) {
    if (j === pivotIdx) continue;
    if (bars[j]!.high >= h) return null;
  }
  return h;
}

function pivotLow(bars: readonly OrcaBar[], i: number, left: number, right: number): number | null {
  const pivotIdx = i - right;
  if (pivotIdx < left || i >= bars.length) return null;
  const l = bars[pivotIdx]!.low;
  for (let j = pivotIdx - left; j <= pivotIdx + right; j += 1) {
    if (j === pivotIdx) continue;
    if (bars[j]!.low <= l) return null;
  }
  return l;
}

function rangeMeetsMinPct(topP: number, botP: number, minRangePct: number): boolean {
  const rng = topP - botP;
  if (!(rng > 0)) return false;
  if (!(minRangePct > 0)) return true;
  const mid = (topP + botP) / 2;
  if (!(mid > 0)) return false;
  return (rng / mid) * 100 >= minRangePct;
}

function parseDateStartSec(iso: string): number | null {
  const t = iso.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const ms = Date.parse(`${t}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function parseDateEndSec(iso: string): number | null {
  const t = iso.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const ms = Date.parse(`${t}T23:59:59Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

interface SwingPivot {
  kind: "high" | "low";
  index: number;
  time: number;
  price: number;
  scale: number;
}

interface PendingLeg {
  /** +1 = bullish (LL→HH); -1 = bearish (HH→LL). */
  side: 1 | -1;
  firstPrice: number;
  firstBar: number;
  secondPrice: number;
  secondBar: number;
  scale: number;
}

function collectSwings(
  bars: readonly OrcaBar[],
  left: number,
  right: number,
  scale: number,
): SwingPivot[] {
  const out: SwingPivot[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const ph = pivotHigh(bars, i, left, right);
    const pl = pivotLow(bars, i, left, right);
    if (ph != null) {
      out.push({
        kind: "high",
        index: i - right,
        time: bars[i - right]!.time,
        price: ph,
        scale,
      });
    }
    if (pl != null) {
      out.push({
        kind: "low",
        index: i - right,
        time: bars[i - right]!.time,
        price: pl,
        scale,
      });
    }
  }
  out.sort((a, b) => a.index - b.index || (a.kind === "high" ? -1 : 1));
  return out;
}

/** Keep alternating H↔L; same-side keeps the more extreme pivot. */
function alternateSwings(pivots: readonly SwingPivot[]): SwingPivot[] {
  if (pivots.length === 0) return [];
  const out: SwingPivot[] = [];
  for (const p of pivots) {
    const last = out[out.length - 1];
    if (!last) {
      out.push(p);
      continue;
    }
    if (last.kind === p.kind) {
      if (p.kind === "high" && p.price >= last.price) out[out.length - 1] = p;
      if (p.kind === "low" && p.price <= last.price) out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
  return out;
}

/** Wick high and wick low between the two swings, inclusive. */
function legWicks(
  bars: readonly OrcaBar[],
  firstBar: number,
  secondBar: number,
): { top: number; bot: number } {
  const start = Math.min(firstBar, secondBar);
  const end = Math.max(firstBar, secondBar);
  let top = bars[start]!.high;
  let bot = bars[start]!.low;
  for (let i = start; i <= end; i += 1) {
    top = Math.max(top, bars[i]!.high);
    bot = Math.min(bot, bars[i]!.low);
  }
  return { top, bot };
}

/**
 * The active range is the newest leg, drawn out to the current candle.
 * Every candle from its start through the latest bar sets the borders, including
 * a wick that is still extending the extreme. Older legs keep the swing-to-swing
 * wicks, because the candles after them belong to the next range.
 */
function coverActiveRange(
  range: ConfirmedDealingRange,
  bars: readonly OrcaBar[],
): ConfirmedDealingRange {
  const start = bars.findIndex((bar) => bar.time >= range.t0);
  if (start < 0) return range;
  let top = range.top;
  let bot = range.bot;
  let extremeAt = range.t1;
  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i]!;
    if (bar.high > top) {
      top = bar.high;
      extremeAt = Math.max(extremeAt, bar.time);
    }
    if (bar.low < bot) {
      bot = bar.low;
      extremeAt = Math.max(extremeAt, bar.time);
    }
  }
  if (top === range.top && bot === range.bot) return range;
  const mid = (top + bot) / 2;
  const rng = top - bot;
  const fromHigh = range.bullish;
  return {
    ...range,
    top,
    bot,
    mid,
    ote618: fromHigh ? top - rng * 0.618 : bot + rng * 0.618,
    ote786: fromHigh ? top - rng * 0.786 : bot + rng * 0.786,
    t1: Math.max(range.t1, extremeAt),
  };
}

function makeRange(
  side: 1 | -1,
  firstPrice: number,
  firstBar: number,
  secondPrice: number,
  secondBar: number,
  bars: readonly OrcaBar[],
  confirmBar: number,
  handbook: boolean,
): ConfirmedDealingRange {
  const wick = handbook ? legWicks(bars, firstBar, secondBar) : null;
  const topP = wick ? wick.top : Math.max(firstPrice, secondPrice);
  const botP = wick ? wick.bot : Math.min(firstPrice, secondPrice);
  const mid = (topP + botP) / 2;
  const rng = topP - botP;
  const bullish = side === 1;
  const earlierBar = Math.min(firstBar, secondBar);
  // Handbook: bullish OTE in discount, bearish OTE in premium.
  // The Dealing Ranges indicator keeps both measured down from the high.
  const oteFromHigh = !handbook || bullish;
  return {
    bullish,
    name: bullish ? "Bullish DR" : "Bearish DR",
    top: topP,
    bot: botP,
    mid,
    ote618: oteFromHigh ? topP - rng * 0.618 : botP + rng * 0.618,
    ote786: oteFromHigh ? topP - rng * 0.786 : botP + rng * 0.786,
    t0: bars[earlierBar]!.time,
    t1: bars[confirmBar]!.time,
    confirmBar,
  };
}

/**
 * Single-scale dealing ranges.
 * Default: rejected High → major Low (or Low → High) confirms the range immediately.
 */
export function computeIctConfirmedRangesAtScale(
  bars: readonly OrcaBar[],
  opts: Pick<
    MultiTfDealingRangesOptions,
    | "breakOnWick"
    | "minRangePct"
    | "requireBosConfirm"
    | "handbook"
  >,
  left: number,
  right: number,
  scale: number,
): ConfirmedDealingRange[] {
  const L = Math.max(1, Math.min(50, Math.floor(left)));
  const R = Math.max(1, Math.min(50, Math.floor(right)));
  if (bars.length < L + R + 5) return [];

  const swings = alternateSwings(collectSwings(bars, L, R, scale));
  const minPct = Math.max(0, opts.minRangePct);
  const completed: ConfirmedDealingRange[] = [];
  let pending: PendingLeg | null = null;

  const confirmNow = (confirmBar: number) => {
    if (!pending) return;
    if (confirmBar < pending.secondBar) return;
    if (!rangeMeetsMinPct(
      Math.max(pending.firstPrice, pending.secondPrice),
      Math.min(pending.firstPrice, pending.secondPrice),
      minPct,
    )) {
      pending = null;
      return;
    }
    completed.push(
      makeRange(
        pending.side,
        pending.firstPrice,
        pending.firstBar,
        pending.secondPrice,
        pending.secondBar,
        bars,
        confirmBar,
        opts.handbook === true,
      ),
    );
    pending = null;
  };

  // Build legs from alternating swings (H→L bearish, L→H bullish).
  for (let s = 1; s < swings.length; s += 1) {
    const a = swings[s - 1]!;
    const b = swings[s]!;
    let leg: PendingLeg | null = null;
    if (a.kind === "high" && b.kind === "low" && b.index > a.index && b.price < a.price) {
      if (!rangeMeetsMinPct(a.price, b.price, minPct)) continue;
      leg = {
        side: -1,
        firstPrice: a.price,
        firstBar: a.index,
        secondPrice: b.price,
        secondBar: b.index,
        scale,
      };
    } else if (a.kind === "low" && b.kind === "high" && b.index > a.index && b.price > a.price) {
      if (!rangeMeetsMinPct(b.price, a.price, minPct)) continue;
      leg = {
        side: 1,
        firstPrice: a.price,
        firstBar: a.index,
        secondPrice: b.price,
        secondBar: b.index,
        scale,
      };
    }
    if (!leg) continue;

    if (!opts.requireBosConfirm) {
      pending = leg;
      confirmNow(b.index);
      continue;
    }

    // Legacy: wait for break of the 2nd extreme after the leg forms.
    pending = leg;
    let confirmed = false;
    for (let i = leg.secondBar + 1; i < bars.length; i += 1) {
      const bar = bars[i]!;
      const useHigh = opts.breakOnWick ? bar.high : bar.close;
      const useLow = opts.breakOnWick ? bar.low : bar.close;
      if (leg.side === -1 && useLow < leg.secondPrice) {
        confirmNow(i);
        confirmed = true;
        break;
      }
      if (leg.side === 1 && useHigh > leg.secondPrice) {
        confirmNow(i);
        confirmed = true;
        break;
      }
    }
    if (!confirmed) pending = null;
  }

  return completed;
}

/**
 * Drop ranges that sit fully inside a larger one (price + time).
 * Keeps the main / bigger DR — handbook: one chosen reference range.
 */
export function filterNestedDealingRanges(
  ranges: readonly ConfirmedDealingRange[],
  hideNested: boolean,
  tEnd?: number,
): ConfirmedDealingRange[] {
  if (!hideNested || ranges.length <= 1) return [...ranges];

  const scored = ranges
    .map((r) => {
      const height = Math.max(0, r.top - r.bot);
      const end = Math.max(r.t1, tEnd ?? r.t1, r.t0 + 1);
      const width = Math.max(1, end - r.t0);
      return { r, height, width, area: height * width };
    })
    .sort((a, b) => b.area - a.area || b.height - a.height || a.r.t0 - b.r.t0);

  const kept: ConfirmedDealingRange[] = [];
  for (const cand of scored) {
    const nested = kept.some((outer) => {
      const outerEnd = Math.max(outer.t1, tEnd ?? outer.t1, outer.t0 + 1);
      const outerH = Math.max(0, outer.top - outer.bot);
      const innerH = cand.height;
      if (!(outerH > 0) || !(innerH > 0)) return false;
      if (innerH >= outerH * 0.98) return false;
      if (cand.r.bot < outer.bot - outerH * 0.001) return false;
      if (cand.r.top > outer.top + outerH * 0.001) return false;
      if (cand.r.t0 < outer.t0 - 1) return false;
      if (cand.r.t0 > outerEnd + 1) return false;
      return true;
    });
    if (!nested) kept.push(cand.r);
  }

  return kept.sort((a, b) => a.t1 - b.t1 || a.t0 - b.t0);
}

/**
 * ICT dealing ranges — multi-scale minor→major, confirm on H↔L (default).
 */
export function computeIctConfirmedRanges(
  bars: readonly OrcaBar[],
  opts: Pick<
    MultiTfDealingRangesOptions,
    | "pivotLeft"
    | "pivotRight"
    | "breakOnWick"
    | "minRangePct"
    | "maxRanges"
    | "fromDate"
    | "toDate"
    | "lookbackDays"
    | "requireBosConfirm"
    | "smartScales"
    | "scalesText"
    | "handbook"
  > & { readonly hideNested?: boolean },
  nowSec = Math.floor(Date.now() / 1000),
): ConfirmedDealingRange[] {
  const toSec = parseDateEndSec(opts.toDate) ?? nowSec;
  const fromSec =
    parseDateStartSec(opts.fromDate) ??
    toSec - Math.max(1, opts.lookbackDays) * 86_400;

  const scales = resolveStructureScales({
    smartScales: opts.smartScales !== false,
    scalesText: opts.scalesText || DEFAULT_STRUCTURE_SCALES.join(","),
    single: Math.max(opts.pivotLeft, opts.pivotRight),
  });

  // Prefer larger-scale (major) ranges when two boxes nearly overlap.
  const byKey = new Map<string, ConfirmedDealingRange & { scale: number }>();
  for (const scale of scales) {
    const tier = computeIctConfirmedRangesAtScale(
      bars,
      opts,
      scale,
      scale,
      scale,
    );
    const strength = scaleStrength(scale, scales);
    for (const dr of tier) {
      // Coarse key so near-identical majors/minors collapse to the major.
      const topK = Math.round(dr.top * 1e5) / 1e5;
      const botK = Math.round(dr.bot * 1e5) / 1e5;
      const key = `${dr.bullish ? "B" : "S"}|${dr.t0}|${topK}|${botK}`;
      const prev = byKey.get(key);
      if (!prev || scale > prev.scale) {
        byKey.set(key, { ...dr, scale });
      }
      void strength;
    }
  }

  let completed = [...byKey.values()]
    .map(({ scale: _s, ...dr }) => dr)
    .filter((r) => r.t1 >= fromSec && r.t1 <= toSec)
    .sort((a, b) => a.t1 - b.t1);

  const maxN = Math.max(1, Math.min(20, Math.floor(opts.maxRanges)));
  if (opts.handbook === true) {
    // Drop boxes inside a larger range first, then keep the newest survivors.
    completed = filterNestedDealingRanges(completed, opts.hideNested !== false, toSec);
    completed = completed.slice(-maxN);
    // The range on screen runs to the current candle. Its borders include every
    // candle from its start through that candle, on whichever timeframe this is.
    if (completed.length > 0) {
      const last = completed.length - 1;
      completed[last] = coverActiveRange(completed[last]!, bars);
    }
    return completed;
  }
  completed = completed.slice(-maxN);
  return filterNestedDealingRanges(completed, opts.hideNested !== false, toSec);
}

/** Gold line at equilibrium, drawn from the candle that came back to 50%. */
const EQ_RETURN_COLOR = "#F5C451";

/**
 * First bar after the range is complete that trades the 50% level.
 * The impulse from one extreme to the other crosses 50% and is not a return.
 * A later bar that reaches it is the place price can reject and go back.
 */
export function equilibriumReturnTime(
  bars: readonly OrcaBar[],
  dr: Pick<ConfirmedDealingRange, "t1" | "mid">,
): number | null {
  const mid = dr.mid;
  if (!Number.isFinite(mid)) return null;
  let prevSide: -1 | 0 | 1 = 0;
  for (const bar of bars) {
    if (bar.time <= dr.t1) {
      if (bar.close > mid) prevSide = 1;
      else if (bar.close < mid) prevSide = -1;
      continue;
    }
    if (bar.low <= mid && bar.high >= mid) return bar.time;
    const side: -1 | 0 | 1 = bar.close > mid ? 1 : bar.close < mid ? -1 : 0;
    if (side !== 0 && prevSide !== 0 && side !== prevSide) return bar.time;
    if (side !== 0) prevSide = side;
  }
  return null;
}

/**
 * Paint one confirmed DR — professional ICT box:
 *   • 0 → 0.5 (bot → mid) = green
 *   • 0.5 → 1 (mid → top) = red
 *   • levels drawn: 0 / 0.5 / 1 only (fibs optional)
 *   • solid 50% line from the first return to equilibrium
 */
export function dealingRangeHalfCmds(
  dr: ConfirmedDealingRange,
  style: DealingRangesStyle,
  opts: { readonly tEnd: number; readonly tfLabel: string; readonly bars?: readonly OrcaBar[] },
): DrawCmd[] {
  const discount = normalizeHex(style.discountColor, MULTI_TF_DR_DEFAULTS.discountColor);
  const premium = normalizeHex(style.premiumColor, MULTI_TF_DR_DEFAULTS.premiumColor);
  const midColor = normalizeHex(style.midColor, MULTI_TF_DR_DEFAULTS.midColor);
  const edgeColor = normalizeHex(style.zeroOneColor, MULTI_TF_DR_DEFAULTS.zeroOneColor);
  const fib618 = normalizeHex(style.fib618Color, MULTI_TF_DR_DEFAULTS.fib618Color);
  const fib786 = normalizeHex(style.fib786Color, MULTI_TF_DR_DEFAULTS.fib786Color);
  const alpha = Math.max(0.06, Math.min(0.35, Number(style.fillOpacity) / 100));
  const t0 = dr.t0;
  const t2 = Math.max(opts.tEnd, dr.t1, t0 + 1);
  const tf = (opts.tfLabel || "").trim();
  const level = (n: string) => (style.showLabels ? (tf ? `${tf} ${n}` : n) : undefined);
  const cmds: DrawCmd[] = [];

  if (style.showPremium !== false) {
    cmds.push({
      kind: "rect",
      t1: t0,
      p1: dr.top,
      t2,
      p2: dr.mid,
      color: premium,
      fill: premium,
      fillAlpha: alpha,
      borderWidth: 0,
      style: "solid",
    });
  }
  if (style.showDiscount !== false) {
    cmds.push({
      kind: "rect",
      t1: t0,
      p1: dr.mid,
      t2,
      p2: dr.bot,
      color: discount,
      fill: discount,
      fillAlpha: alpha,
      borderWidth: 0,
      style: "solid",
    });
  }

  if (style.showZeroOne) {
    cmds.push({
      kind: "line",
      t1: t0,
      p1: dr.top,
      t2,
      p2: dr.top,
      color: edgeColor,
      width: 1,
      style: "solid",
      text: level("1"),
    });
  }

  if (style.showMid) {
    cmds.push({
      kind: "line",
      t1: t0,
      p1: dr.mid,
      t2,
      p2: dr.mid,
      color: midColor,
      width: Math.max(1, Math.min(3, Math.floor(style.midWidth))),
      style: "dashed",
      text: level("0.5"),
    });
  }

  const returnedAt = opts.bars ? equilibriumReturnTime(opts.bars, dr) : null;
  if (returnedAt != null) {
    const span = Math.max(60, dr.t1 - dr.t0);
    const right = Math.max(t2, returnedAt + Math.floor(span * 0.2));
    cmds.push({
      kind: "line",
      t1: returnedAt,
      p1: dr.mid,
      t2: right,
      p2: dr.mid,
      color: EQ_RETURN_COLOR,
      width: 2,
      style: "solid",
      text: level("50%"),
      hAlign: "left",
    });
  }

  if (style.showZeroOne) {
    cmds.push({
      kind: "line",
      t1: t0,
      p1: dr.bot,
      t2,
      p2: dr.bot,
      color: edgeColor,
      width: 1,
      style: "solid",
      text: level("0"),
    });
  }

  if (style.showFibs) {
    cmds.push({
      kind: "line",
      t1: t0,
      p1: dr.ote618,
      t2,
      p2: dr.ote618,
      color: fib618,
      width: 1,
      style: "dotted",
      text: style.showLabels ? "0.618" : undefined,
    });
    cmds.push({
      kind: "line",
      t1: t0,
      p1: dr.ote786,
      t2,
      p2: dr.ote786,
      color: fib786,
      width: 1,
      style: "dotted",
      text: style.showLabels ? "0.786" : undefined,
    });
  }

  return cmds;
}

function toMarketBar(bar: OrcaBar): Bar {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume ?? 0,
  };
}

function fromMarketBar(bar: Bar): OrcaBar {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  };
}

/** Clock-aligned rollup. The parent time is the bucket open, not the first child. */
function rollClockBars(bars: readonly OrcaBar[], stepSec: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of bars) {
    const start = Math.floor(bar.time / stepSec) * stepSec;
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start, volume: bar.volume ?? 0 };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
        volume: (cur.volume ?? 0) + (bar.volume ?? 0),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** One candle per New York session day. Parent time is the session open. */
function rollSessionDaily(bars: readonly OrcaBar[], openHour: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of bars) {
    const start = alignFxSessionDailyTime(bar.time, openHour);
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start, volume: bar.volume ?? 0 };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
        volume: (cur.volume ?? 0) + (bar.volume ?? 0),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

function nyWeekday(timeSec: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
  }).format(new Date(timeSec * 1000));
}

/** FX week opens on the Sunday session. */
function sessionWeekOpen(timeSec: number, openHour: number): number {
  let day = alignFxSessionDailyTime(timeSec, openHour);
  for (let i = 0; i < 7; i += 1) {
    if (nyWeekday(day) === "Sun") return day;
    day = alignFxSessionDailyTime(day - 12 * 3600, openHour);
  }
  return alignFxSessionDailyTime(timeSec, openHour);
}

function rollSessionWeek(bars: readonly OrcaBar[], openHour: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of bars) {
    const start = sessionWeekOpen(bar.time, openHour);
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start, volume: bar.volume ?? 0 };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
        volume: (cur.volume ?? 0) + (bar.volume ?? 0),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Higher-timeframe candles for a dealing range.
 * 15m and 1H stay on the clock. 4H, daily, and weekly use the broker session
 * when the symbol has one, so the range borders match the chart candles.
 */
function rollDealingBars(
  bars: readonly OrcaBar[],
  htf: DrHtfPreset,
  opts: MultiTfDealingRangesOptions,
): OrcaBar[] {
  const hour = opts.sessionOpenHour;
  if (hour != null && htf === "240") {
    return aggregateSessionBars(bars.map(toMarketBar), 4 * 3600, hour).map(fromMarketBar);
  }
  if (hour != null && htf === "1D") return rollSessionDaily(bars, hour);
  if (hour != null && htf === "1W") return rollSessionWeek(bars, hour);
  if (htf === "1M") {
    return aggregateHtfBars(
      bars.map((bar) => ({ ...toMarketBar(bar) })),
      "1M",
      opts.dailyOpenMode,
      opts.timezoneOffset,
    ).map((bar) => fromMarketBar(bar));
  }
  return rollClockBars(bars, htfSeconds(htf));
}

/**
 * Detect ICT DRs on the chart TF and enabled higher TFs; paint green/red halves.
 */
export function computeMultiTfDealingRanges(
  chartBars: readonly OrcaBar[],
  chartInterval: string,
  opts: MultiTfDealingRangesOptions,
): DrawCmd[] {
  if (chartBars.length < 20) return [];
  const chartSec = intervalSeconds(chartInterval);
  const lastT = chartBars[chartBars.length - 1]!.time;
  const cmds: DrawCmd[] = [];

  const handbook = opts.handbook === true;
  const pushRanges = (
    ranges: readonly ConfirmedDealingRange[],
    tfLabel: string,
    source: readonly OrcaBar[],
  ) => {
    for (const dr of ranges) {
      const end = opts.extendToLast ? lastT : Math.max(dr.t1, dr.t0 + 1);
      cmds.push(
        ...dealingRangeHalfCmds(dr, opts, {
          tEnd: end,
          tfLabel,
          bars: handbook ? source : undefined,
        }),
      );
    }
  };

  if (opts.showChartTf) {
    pushRanges(computeIctConfirmedRanges(chartBars, opts), chartTfLabel(chartInterval), chartBars);
  }

  const seen = new Set<number>();
  if (opts.showChartTf) seen.add(chartSec);

  for (const slot of opts.slots) {
    if (!slot.enable) continue;
    const sec = htfSeconds(slot.htf);
    if (sec <= chartSec) continue;
    if (seen.has(sec)) continue;
    seen.add(sec);

    const orcaBars = handbook
      ? rollDealingBars(chartBars, slot.htf, opts)
      : aggregateHtfBars(
          chartBars.map((bar) => ({ ...toMarketBar(bar) })),
          slot.htf,
          opts.dailyOpenMode,
          opts.timezoneOffset,
        ).map((bar) => fromMarketBar(bar));
    if (orcaBars.length < 20) continue;
    pushRanges(computeIctConfirmedRanges(orcaBars, opts), htfLabel(slot.htf), orcaBars);
  }

  return cmds;
}

export function computeStyledDealingRanges(
  bars: readonly OrcaBar[],
  chartInterval: string,
  opts: MultiTfDealingRangesOptions,
): DrawCmd[] {
  return computeMultiTfDealingRanges(bars, chartInterval, opts);
}
