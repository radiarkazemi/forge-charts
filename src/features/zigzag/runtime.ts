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
  readonly close?: number;
}

export interface ZigzagInputs {
  readonly deviationPct: number;
  readonly adaptive?: boolean;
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
  lineWidth: 2,
};

/** Trailing, robust relative range measured only before the candidate pivot.
 * Appending new candles cannot reclassify earlier accepted reversals.
 */
function adaptiveDeviationAt(bars: readonly ZigzagBar[], index: number): number {
  const start = Math.max(0, index - 120);
  const ranges = bars.slice(start, index).map((bar, i) => {
    const reference = Math.abs((bar.high + bar.low) / 2);
    const prev = bars[start + i - 1];
    const previousClose = prev?.close ?? (prev ? (prev.high + prev.low) / 2 : (bar.high + bar.low) / 2);
    return reference > 0 ? Math.max(bar.high - bar.low, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose)) / reference * 100 : 0;
  }).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const typical = ranges[Math.floor(ranges.length / 2)] ?? 0.1;
  return Math.max(0.003, Math.min(4, typical * 1.35));
}

/** No manual setup. Scale reversal and pivot depth to candle volatility/timeframe. */
export function automaticZigzagInputs(bars: readonly ZigzagBar[]): ZigzagInputs {
  return { ...ZIGZAG_DEFAULTS, adaptive: true, depth: barStepSeconds(bars) >= 14_400 ? 6 : 4,
    deviationPct: adaptiveDeviationAt(bars, Math.max(0, bars.length - 1)), showVolume: false, showPrice: false, showChange: false, project: true };
}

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
  const deviationAt = (index: number) => inputs.adaptive ? adaptiveDeviationAt(bars, index) : Math.max(0, Math.min(100, inputs.deviationPct));
  const points: ZigzagPoint[] = [];
  // TradingView adds volume[leg] on the confirmation bar, then stores that sum on the pivot.
  let sumVol = 0;

  const accept = (pivot: RawPivot, projected: boolean) => {
    const last = points[points.length - 1];
    if (!last) {
      points.push({ ...pivot, volume: sumVol, projected });
      sumVol = 0;
      return;
    }
    if (pivot.isHigh === last.isHigh) {
      const moreExtreme = pivot.isHigh ? pivot.price > last.price : pivot.price < last.price;
      if (!moreExtreme) return;
      points[points.length - 1] = { ...pivot, volume: last.volume + sumVol, projected: false };
      sumVol = 0;
      return;
    }
    if (!reversalReached(last.price, pivot.price, deviationAt(pivot.index))) return;
    points.push({ ...pivot, volume: sumVol, projected });
    sumVol = 0;
  };

  for (let i = 0; i < bars.length; i += 1) {
    if (i >= leg) sumVol += bars[i - leg]?.volume ?? 0;
    if (i < leg * 2) continue;
    const index = i - leg;
    const bar = bars[index]!;
    const high = isPivot(bars, index, leg, true, true);
    const low = isPivot(bars, index, leg, false, true);
    if (inputs.adaptive && high && low) {
      // A wide outside bar can be both extrema. OHLC does not reveal the order
      // inside it, so never draw a vertical, invented intrabar swing.
      const last = points[points.length - 1];
      const priorMid = (bars[index - 1]!.high + bars[index - 1]!.low) / 2;
      const wantHigh = last
        ? (reversalReached(last.price, oppositePrice(bar, last.isHigh), deviationAt(index)) ? !last.isHigh : last.isHigh)
        : (bar.high - priorMid >= priorMid - bar.low);
      accept({ index, time: bar.time, price: wantHigh ? bar.high : bar.low, isHigh: wantHigh }, false);
    } else {
      if (high) accept({ index, time: bar.time, price: bar.high, isHigh: true }, false);
      if (low) accept({ index, time: bar.time, price: bar.low, isHigh: false }, false);
    }
  }

  if (inputs.project && !inputs.adaptive) {
    // Preserve the legacy configurable algorithm for non-native callers.
    while (points.length > 0 && pointInvalidated(bars, points[points.length - 1]!, deviationAt(points[points.length - 1]!.index))) {
      points.pop();
    }
    const last = points[points.length - 1];
    if (last) {
      const projected = projectedPivot(bars, last, leg, deviationAt(last.index));
      if (projected && !points.some((point) => point.index === projected.index)) accept(projected, true);
    }
  } else if (inputs.project) {
    // A one-way move has no confirmed pivot yet. Draw only a provisional leg,
    // never manufacture a confirmed swing, while the history is warming.
    if (inputs.adaptive && points.length === 0 && bars.length >= leg * 2 + 1) {
      const first = bars[0]!, last = bars[bars.length - 1]!;
      const rising = last.high + last.low >= first.high + first.low;
      const from = rising ? first.low : first.high;
      let extreme = { index: 0, time: first.time, price: from, isHigh: rising };
      for (let i = 1; i < bars.length; i++) {
        const bar = bars[i]!, price = rising ? bar.high : bar.low;
        if (rising ? price >= extreme.price : price <= extreme.price)
          extreme = { index: i, time: bar.time, price, isHigh: rising };
      }
      if (extreme.index > 0 && extreme.price !== from) {
        points.push({ index: 0, time: first.time, price: from, isHigh: !rising, volume: 0, projected: true });
        points.push({ ...extreme, volume: sumVol, projected: true });
        return points;
      }
    }
    // Preserve historical confirmed legs and extend the current direction until a
    // real reversal is present. The last leg is deliberately dashed and may move.
    const last = points[points.length - 1];
    if (last && last.index < bars.length - 1) {
      let continuation: RawPivot | null = null;
      if (pointInvalidated(bars, last, deviationAt(last.index))) {
        for (let i = last.index + 1; i < bars.length; i++) {
          const price = sameDirectionExtreme(bars[i]!, last.isHigh);
          const reference = continuation?.price ?? last.price;
          if (last.isHigh ? price > reference : price < reference) {
            continuation = { index: i, time: bars[i]!.time, price, isHigh: last.isHigh };
          }
        }
      }
      if (continuation && points.length > 1) {
        points[points.length - 1] = { ...continuation, volume: last.volume + sumVol, projected: true };
      } else {
        // A live leg is useful before the reversal threshold/right-side window
        // is met. Its extreme is a projection, never a confirmed pivot.
        let projected = projectedPivot(bars, last, leg, deviationAt(last.index));
        if (!projected) {
          for (let i = last.index + 1; i < bars.length; i++) {
            const price = oppositePrice(bars[i]!, last.isHigh);
            if (!projected || (last.isHigh ? price <= projected.price : price >= projected.price)) {
              projected = { index: i, time: bars[i]!.time, price, isHigh: !last.isHigh };
            }
          }
        }
        if (projected && !points.some((point) => point.index === projected!.index)) {
          points.push({ ...projected, volume: sumVol, projected: true });
        }
      }
    }
  }

  const cap = inputs.adaptive ? 121 : 500;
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
      cmds.push({
        kind: "label",
        t1: candleCenterTime(bars, point.index, step),
        p1: point.price,
        text,
        color: point.isHigh ? "#4CAF50" : "#FF5252",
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
  let paintedLegs = 0;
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
        if (id) { ids.push(id); paintedLegs += 1; }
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
  // A transient unavailable drawing API previously recorded the fingerprint even
  // though no leg was visible. Roll back labels and throw so the shared loop
  // retains the old drawing set and retries instead of locking a blank chart.
  if (cmds.some((cmd) => cmd.kind === "line") && paintedLegs === 0) {
    for (const id of ids) {
      try { chart.removeEntity(id, { disableUndo: true }); } catch { /* already removed */ }
    }
    throw new Error("Zigzag: no leg could be painted");
  }
  return ids;
}
