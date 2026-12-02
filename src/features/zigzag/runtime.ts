/**
 * Zigzag, matching TradingView's Zigzag indicator.
 *
 * Pivot legs are split in half, rounding down. A high must beat every bar on
 * the left and be at least as high as every bar on the right. A low is the
 * opposite. An opposite pivot is kept when the move is at least the deviation
 * percent. A later pivot in the same direction replaces the last point when
 * it is more extreme. The dashed leg is only the current unconfirmed pivot.
 */

import type { EntityId, IChartWidgetApi } from "@/infrastructure/tradingview";
import { barStepSeconds, candleCenterTime, pinTextOnPoint } from "@/features/chart/candle-anchor";

export interface ZigzagBar {
  readonly time: number;
  readonly high: number;
  readonly low: number;
  readonly volume?: number;
}

export interface ZigzagInputs {
  readonly deviationPct: number;
  readonly depth: number;
  readonly project: boolean;
  readonly showPrice: boolean;
  readonly showVolume: boolean;
  readonly showChange: boolean;
  readonly changeMode: "Absolute" | "Percent";
  readonly lineColor: string;
  readonly lineWidth: number;
}

export const ZIGZAG_DEFAULTS: ZigzagInputs = {
  deviationPct: 1.5,
  depth: 5,
  project: true,
  showPrice: true,
  showVolume: true,
  showChange: true,
  changeMode: "Absolute",
  lineColor: "#2962FF",
  lineWidth: 1,
};

export interface ZigzagPoint {
  readonly index: number;
  readonly time: number;
  readonly price: number;
  readonly isHigh: boolean;
  readonly volume: number;
  readonly projected: boolean;
}

export type ZigzagDrawCmd =
  | {
      readonly kind: "line";
      readonly t1: number;
      readonly p1: number;
      readonly t2: number;
      readonly p2: number;
      readonly color: string;
      readonly width: number;
      readonly dashed: boolean;
    }
  | {
      readonly kind: "label";
      readonly t1: number;
      readonly p1: number;
      readonly text: string;
      readonly color: string;
      readonly above: boolean;
    };

export function pivotLeg(depth: number): number {
  return Math.max(1, Math.floor(Math.max(2, depth) / 2));
}

function reversalReached(from: number, to: number, deviationPct: number): boolean {
  if (!(Math.abs(from) > 0)) return true;
  return (Math.abs(to - from) / Math.abs(from)) * 100 >= deviationPct;
}

function legVolume(bars: readonly ZigzagBar[], fromIndex: number, toIndex: number): number {
  const start = Math.max(0, Math.min(fromIndex, toIndex));
  const end = Math.min(bars.length - 1, Math.max(fromIndex, toIndex));
  let sum = 0;
  for (let i = start; i <= end; i += 1) sum += bars[i]?.volume ?? 0;
  return sum;
}

interface RawPivot {
  readonly index: number;
  readonly time: number;
  readonly price: number;
  readonly isHigh: boolean;
}

function windowOk(bars: readonly ZigzagBar[], index: number, leg: number, side: "left" | "right"): boolean {
  if (side === "left") return index - leg >= 0;
  return index + leg < bars.length;
}

/** Confirmed pivots use a full right side. Projected ones only need the bars that exist. */
function isPivot(
  bars: readonly ZigzagBar[],
  index: number,
  leg: number,
  isHigh: boolean,
  confirmed: boolean,
): boolean {
  if (!windowOk(bars, index, leg, "left")) return false;
  const rightEnd = confirmed ? leg : Math.min(leg, bars.length - 1 - index);
  if (confirmed && rightEnd < leg) return false;
  const mid = bars[index]!;
  for (let j = 1; j <= leg; j += 1) {
    const left = bars[index - j]!;
    if (isHigh ? !(mid.high > left.high) : !(mid.low < left.low)) return false;
  }
  for (let j = 1; j <= rightEnd; j += 1) {
    const right = bars[index + j]!;
    if (isHigh ? !(mid.high >= right.high) : !(mid.low <= right.low)) return false;
  }
  return true;
}

function rawPivots(bars: readonly ZigzagBar[], leg: number): RawPivot[] {
  const out: RawPivot[] = [];
  if (bars.length < leg * 2 + 1) return out;
  for (let i = leg; i < bars.length - leg; i += 1) {
    const mid = bars[i]!;
    if (isPivot(bars, i, leg, true, true)) {
      out.push({ index: i, time: mid.time, price: mid.high, isHigh: true });
    }
    if (isPivot(bars, i, leg, false, true)) {
      out.push({ index: i, time: mid.time, price: mid.low, isHigh: false });
    }
  }
  return out;
}

function oppositePrice(bar: ZigzagBar, lastIsHigh: boolean): number {
  return lastIsHigh ? bar.low : bar.high;
}

function sameDirectionExtreme(bar: ZigzagBar, lastIsHigh: boolean): number {
  return lastIsHigh ? bar.high : bar.low;
}

/** A later same-direction extreme arrived before a large enough reversal. */
function pointInvalidated(bars: readonly ZigzagBar[], last: ZigzagPoint, deviationPct: number): boolean {
  for (let i = last.index + 1; i < bars.length; i += 1) {
    const bar = bars[i]!;
    if (reversalReached(last.price, oppositePrice(bar, last.isHigh), deviationPct)) return false;
    const extreme = sameDirectionExtreme(bar, last.isHigh);
    const beyond = last.isHigh ? extreme > last.price : extreme < last.price;
    if (beyond) return true;
  }
  return false;
}

function projectedPivot(bars: readonly ZigzagBar[], last: ZigzagPoint, leg: number, deviationPct: number): RawPivot | null {
  let best: RawPivot | null = null;
  for (let i = Math.max(last.index + 1, leg); i < bars.length; i += 1) {
    if (bars.length - 1 - i >= leg) continue;
    const wantHigh = !last.isHigh;
    if (!isPivot(bars, i, leg, wantHigh, false)) continue;
    const price = wantHigh ? bars[i]!.high : bars[i]!.low;
    if (!reversalReached(last.price, price, deviationPct)) continue;
    const better =
      !best || (wantHigh ? price > best.price || (price === best.price && i > best.index) : price < best.price || (price === best.price && i > best.index));
    if (!better) continue;
    best = { index: i, time: bars[i]!.time, price, isHigh: wantHigh };
  }
  return best;
}

export function buildZigzagPoints(bars: readonly ZigzagBar[], inputs: ZigzagInputs): ZigzagPoint[] {
  const leg = pivotLeg(inputs.depth);
  const deviation = Math.max(0, Math.min(100, inputs.deviationPct));
  const points: ZigzagPoint[] = [];

  const pushPoint = (pivot: RawPivot, projected: boolean) => {
    const prev = points[points.length - 1];
    const from = prev ? prev.index : 0;
    points.push({
      ...pivot,
      volume: legVolume(bars, from, pivot.index),
      projected,
    });
  };

  for (const pivot of rawPivots(bars, leg)) {
    if (points.length === 0) {
      pushPoint(pivot, false);
      continue;
    }
    const last = points[points.length - 1]!;
    if (pivot.isHigh === last.isHigh) {
      const moreExtreme = pivot.isHigh ? pivot.price > last.price : pivot.price < last.price;
      if (moreExtreme) {
        points.pop();
        pushPoint(pivot, false);
      }
      continue;
    }
    if (!reversalReached(last.price, pivot.price, deviation)) continue;
    pushPoint(pivot, false);
  }

  if (inputs.project) {
    while (points.length > 0 && pointInvalidated(bars, points[points.length - 1]!, deviation)) {
      points.pop();
    }
    const last = points[points.length - 1];
    if (last) {
      const projected = projectedPivot(bars, last, leg, deviation);
      if (projected && !points.some((point) => point.index === projected.index)) pushPoint(projected, true);
    }
  }

  const cap = 500;
  return points.length > cap ? points.slice(-cap) : points;
}

function priceDigits(value: number): number {
  const abs = Math.abs(value);
  if (abs >= 100) return 2;
  if (abs >= 1) return 4;
  return 6;
}

function formatPrice(value: number, digits = priceDigits(value)): string {
  return value.toFixed(digits);
}

function formatVolume(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(3)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(3)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(3)}K`;
  return Math.round(value).toString();
}

function changeText(point: ZigzagPoint, prev: ZigzagPoint, inputs: ZigzagInputs): string {
  const diff = point.price - prev.price;
  if (inputs.changeMode === "Percent") {
    const pct = prev.price !== 0 ? (diff / Math.abs(prev.price)) * 100 : 0;
    return `(${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
  }
  const digits = Math.max(priceDigits(point.price), priceDigits(prev.price));
  return `(${diff >= 0 ? "+" : ""}${diff.toFixed(digits)})`;
}

/** `3704.61 (+88.66)` on the first line, volume such as `185.063K` on the second. */
export function zigzagLabel(point: ZigzagPoint, prev: ZigzagPoint | null, inputs: ZigzagInputs): string {
  const head: string[] = [];
  if (inputs.showPrice) head.push(formatPrice(point.price));
  if (inputs.showChange && prev) head.push(changeText(point, prev, inputs));
  const lines: string[] = [];
  if (head.length > 0) lines.push(head.join(" "));
  if (inputs.showVolume) lines.push(formatVolume(point.volume));
  return lines.join("\n");
}

function labelGap(bars: readonly ZigzagBar[], price: number): number {
  const ranges: number[] = [];
  for (const bar of bars) {
    const range = bar.high - bar.low;
    if (range > 0) ranges.push(range);
  }
  ranges.sort((a, b) => a - b);
  const median = ranges.length > 0 ? ranges[Math.floor((ranges.length - 1) / 2)]! : 0;
  return Math.max(median * 0.75, Math.abs(price) * 0.0015);
}

export function zigzagDrawCmds(
  bars: readonly ZigzagBar[],
  inputs: ZigzagInputs,
): ZigzagDrawCmd[] {
  const points = buildZigzagPoints(bars, inputs);
  const step = barStepSeconds(bars);
  const cmds: ZigzagDrawCmd[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i]!;
    const prev = i > 0 ? points[i - 1]! : null;
    if (prev) {
      cmds.push({
        kind: "line",
        t1: candleCenterTime(bars, prev.index, step),
        p1: prev.price,
        t2: candleCenterTime(bars, point.index, step),
        p2: point.price,
        color: inputs.lineColor,
        width: Math.max(1, Math.min(4, Math.round(inputs.lineWidth || 1))),
        dashed: point.projected,
      });
    }
    const text = zigzagLabel(point, prev, inputs);
    if (text) {
      const gap = labelGap(bars, point.price);
      cmds.push({
        kind: "label",
        t1: candleCenterTime(bars, point.index, step),
        p1: point.isHigh ? point.price + gap : point.price - gap,
        text,
        color: point.isHigh ? "#089981" : "#F23645",
        above: point.isHigh,
      });
    }
  }
  return cmds.length > 1000 ? cmds.slice(-1000) : cmds;
}

export async function paintZigzag(
  chart: IChartWidgetApi,
  cmds: readonly ZigzagDrawCmd[],
  options?: { readonly ownerStudyId?: EntityId },
): Promise<EntityId[]> {
  const ids: EntityId[] = [];
  const common = {
    lock: true,
    disableSelection: true,
    disableSave: true,
    disableUndo: true,
    showInObjectsTree: false,
    ownerStudyId: options?.ownerStudyId,
  } as const;

  for (let i = 0; i < cmds.length; i += 1) {
    const cmd = cmds[i]!;
    try {
      if (cmd.kind === "line") {
        const id = await chart.createMultipointShape(
          [
            { time: cmd.t1 as never, price: cmd.p1 },
            { time: cmd.t2 as never, price: cmd.p2 },
          ],
          {
            ...common,
            shape: "trend_line" as never,
            overrides: {
              linecolor: cmd.color,
              linewidth: cmd.width,
              linestyle: cmd.dashed ? 2 : 0,
            },
          },
        );
        if (id) ids.push(id);
      } else {
        const id = await chart.createShape(
          { time: cmd.t1 as never, price: cmd.p1 },
          {
            ...common,
            shape: "text" as never,
            text: cmd.text,
            overrides: {
              color: cmd.color,
              fontsize: 12,
              bold: false,
              fillBackground: false,
              drawBorder: false,
              horzLabelsAlign: "center",
              vertLabelsAlign: cmd.above ? "bottom" : "top",
            },
          },
        );
        if (id) {
          pinTextOnPoint(chart, id, cmd.above ? "bottom" : "top");
          ids.push(id);
        }
      }
    } catch {
      /* skip */
    }
    if (i > 0 && i % 8 === 0) {
      await new Promise<void>((r) => {
        window.setTimeout(r, 0);
      });
    }
  }
  return ids;
}
