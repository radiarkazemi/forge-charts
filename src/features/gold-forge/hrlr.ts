/**
 * HRLR and LRLR from the handbook, lesson 3.6.
 *
 * Two consecutive swings on the same side of the chart timeframe:
 * - HRLR: price trades through the earlier swing and closes back to its prior side.
 *   A close that stays beyond and keeps going is a continuation, not a high-resistance run.
 * - LRLR: the next swing turns before it reaches the earlier one.
 *   A lower high or a higher low is that swing failure.
 *
 * The labels apply to both directions. Only confirmed swings are used, and only
 * the latest few of each kind are drawn.
 */

import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { goldStructurePivot } from "./structure";

export type RunKind = "HRLR" | "LRLR";
export type RunSide = "buy" | "sell";

export interface RunMark {
  readonly kind: RunKind;
  readonly side: RunSide;
  readonly price: number;
  readonly time: number;
}

const HRLR_COLOR = "#F23645";
const LRLR_COLOR = "#089981";
const KEEP = 3;

interface Swing {
  readonly index: number;
  readonly time: number;
  readonly price: number;
}

function tolerance(price: number): number {
  return Math.max(Math.abs(price) * 0.00015, 0.05);
}

function swings(bars: readonly OrcaBar[], wing: number, side: RunSide): Swing[] {
  const out: Swing[] = [];
  for (let i = wing * 2; i < bars.length; i += 1) {
    const mid = i - wing;
    const price = side === "buy" ? bars[mid]!.high : bars[mid]!.low;
    let ok = true;
    for (let j = mid - wing; j <= mid + wing; j += 1) {
      if (j === mid) continue;
      const other = side === "buy" ? bars[j]!.high : bars[j]!.low;
      if (side === "buy" ? other >= price : other <= price) {
        ok = false;
        break;
      }
    }
    if (ok) out.push({ index: mid, time: bars[mid]!.time, price });
  }
  return out;
}

/**
 * The first reclaim after a pierce. Two closes beyond the level, without a
 * close back, are a continuation and are left unmarked.
 */
function sweepBack(
  bars: readonly OrcaBar[],
  fromIndex: number,
  endIndex: number,
  side: RunSide,
  level: number,
): { price: number; time: number } | null {
  const tol = tolerance(level);
  let extreme: { price: number; time: number } | null = null;
  let pierced = false;
  let closesBeyond = 0;
  const last = Math.min(endIndex, bars.length - 1);
  for (let i = fromIndex + 1; i <= last; i += 1) {
    const bar = bars[i]!;
    const beyond = side === "buy" ? bar.high > level + tol : bar.low < level - tol;
    if (beyond) {
      pierced = true;
      const price = side === "buy" ? bar.high : bar.low;
      if (!extreme || (side === "buy" ? price > extreme.price : price < extreme.price)) {
        extreme = { price, time: bar.time };
      }
    }
    if (!pierced) continue;
    const closedBeyond = side === "buy" ? bar.close > level : bar.close < level;
    const closedBack = side === "buy" ? bar.close < level : bar.close > level;
    if (closedBack) return extreme;
    if (closedBeyond) {
      closesBeyond += 1;
      if (closesBeyond >= 2) return null;
    } else {
      closesBeyond = 0;
    }
  }
  return null;
}

function marksFor(bars: readonly OrcaBar[], found: readonly Swing[], side: RunSide): RunMark[] {
  const marks: RunMark[] = [];
  for (let i = 1; i < found.length; i += 1) {
    const earlier = found[i - 1]!;
    const later = found[i]!;
    const end = found[i + 1]?.index ?? bars.length - 1;
    const swept = sweepBack(bars, earlier.index, end, side, earlier.price);
    if (swept) {
      marks.push({ kind: "HRLR", side, price: swept.price, time: swept.time });
      continue;
    }
    const tol = tolerance(earlier.price);
    const failed = side === "buy"
      ? later.price < earlier.price - tol
      : later.price > earlier.price + tol;
    if (failed) {
      marks.push({ kind: "LRLR", side, price: later.price, time: later.time });
    }
  }
  return marks;
}

export function detectGoldHrlr(bars: readonly OrcaBar[], interval: string): RunMark[] {
  if (bars.length < 8) return [];
  const wing = goldStructurePivot(interval);
  if (bars.length < wing * 2 + 3) return [];
  const marks = [
    ...marksFor(bars, swings(bars, wing, "buy"), "buy"),
    ...marksFor(bars, swings(bars, wing, "sell"), "sell"),
  ].sort((a, b) => a.time - b.time || a.price - b.price);
  const kept: RunMark[] = [];
  for (const kind of ["HRLR", "LRLR"] as const) {
    const ofKind = marks.filter((mark) => mark.kind === kind);
    kept.push(...ofKind.slice(-KEEP));
  }
  return kept.sort((a, b) => a.time - b.time || a.price - b.price);
}

export function hrlrDrawCmds(marks: readonly RunMark[]): DrawCmd[] {
  return marks.map((mark) => {
    const color = mark.kind === "HRLR" ? HRLR_COLOR : LRLR_COLOR;
    return {
      kind: "label" as const,
      t1: mark.time,
      p1: mark.price,
      color,
      fill: color,
      text: mark.kind,
    };
  });
}
