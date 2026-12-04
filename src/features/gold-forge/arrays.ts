/**
 * Fair value gap, inversion, balanced price range, and order block.
 *
 * A fair value gap is the untraded space between candle 1 and candle 3 after
 * a real displacement. It stays only while price has not traded through it.
 * A close through the far side inverts it. The overlap of a bullish gap and a
 * bearish gap is the balanced price range. The order block is the last candle
 * of a delivery whose open is closed through.
 *
 * Only the live ones are drawn: one open gap each side, one inversion, one
 * balance, and one order block each side.
 */

import { OB_CISD_DEFAULTS, detectOrderBlockCisd } from "@/features/order-block-cisd/runtime";
import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";

export type ArrayKind = "FVG" | "IFVG" | "BPR" | "OB";

export interface ArrayZone {
  readonly kind: ArrayKind;
  /** 1 demand, -1 supply. A balanced range has no side. */
  readonly dir: 1 | -1 | 0;
  readonly t0: number;
  readonly hi: number;
  readonly lo: number;
}

const MIN_GAP_ATR = 0.15;
const DISPLACEMENT = 0.3;
const BULL_FVG = "#26C6DA";
const BEAR_FVG = "#EC407A";
const IFVG_COLOR = "#7E57C2";
const BPR_COLOR = "#FFB300";
const BULL_OB = "#26A69A";
const BEAR_OB = "#42A5F5";

interface Gap {
  readonly dir: 1 | -1;
  readonly i2: number;
  readonly t0: number;
  readonly lo: number;
  readonly hi: number;
  state: "open" | "filled" | "inverted" | "done";
}

function atrAt(bars: readonly OrcaBar[], index: number): number {
  const start = Math.max(0, index - 13);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= index; i += 1) {
    const bar = bars[i]!;
    const prev = i > 0 ? bars[i - 1]!.close : bar.close;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
    count += 1;
  }
  const atr = count > 0 ? sum / count : 0;
  return Math.max(atr, Math.abs(bars[index]!.close) * 1e-5);
}

function gapsOf(bars: readonly OrcaBar[]): Gap[] {
  const gaps: Gap[] = [];
  for (let i = 2; i < bars.length; i += 1) {
    const first = bars[i - 2]!;
    const mid = bars[i - 1]!;
    const third = bars[i]!;
    const atr = atrAt(bars, i);
    if (Math.abs(mid.close - mid.open) < atr * DISPLACEMENT) continue;
    if (third.low - first.high >= atr * MIN_GAP_ATR) {
      gaps.push({ dir: 1, i2: i, t0: first.time, lo: first.high, hi: third.low, state: "open" });
    } else if (first.low - third.high >= atr * MIN_GAP_ATR) {
      gaps.push({ dir: -1, i2: i, t0: first.time, lo: third.high, hi: first.low, state: "open" });
    }
  }
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    for (const gap of gaps) {
      if (i <= gap.i2 || gap.state === "filled" || gap.state === "done") continue;
      if (gap.state === "open") {
        const closedThrough = gap.dir === 1 ? bar.close < gap.lo : bar.close > gap.hi;
        const wickedThrough = gap.dir === 1 ? bar.low <= gap.lo : bar.high >= gap.hi;
        if (closedThrough) gap.state = "inverted";
        else if (wickedThrough) gap.state = "filled";
      } else if (gap.dir === 1 ? bar.close > gap.hi : bar.close < gap.lo) {
        gap.state = "done";
      }
    }
  }
  return gaps;
}

function overlaps(a: Pick<ArrayZone, "lo" | "hi">, b: Pick<ArrayZone, "lo" | "hi">): boolean {
  const lo = Math.max(a.lo, b.lo);
  const hi = Math.min(a.hi, b.hi);
  if (!(hi > lo)) return false;
  const shared = hi - lo;
  const smaller = Math.min(a.hi - a.lo, b.hi - b.lo);
  return shared >= smaller * 0.7;
}

function latestBpr(bars: readonly OrcaBar[], gaps: readonly Gap[]): ArrayZone | null {
  for (let i = gaps.length - 1; i >= 0; i -= 1) {
    const gap = gaps[i]!;
    for (let j = i - 1; j >= 0; j -= 1) {
      const older = gaps[j]!;
      if (older.dir === gap.dir) continue;
      if (gap.i2 - older.i2 > 80) break;
      const lo = Math.max(gap.lo, older.lo);
      const hi = Math.min(gap.hi, older.hi);
      const atr = atrAt(bars, gap.i2);
      if (hi - lo < atr * MIN_GAP_ATR * 0.5) continue;
      const left = bars.slice(gap.i2 + 1).some((bar) => bar.close > hi || bar.close < lo);
      if (left) continue;
      return { kind: "BPR", dir: 0, t0: bars[gap.i2]!.time, hi, lo };
    }
  }
  return null;
}

export function detectGoldArrays(bars: readonly OrcaBar[]): ArrayZone[] {
  if (bars.length < 3) return [];
  const gaps = gapsOf(bars);
  const zones: ArrayZone[] = [];
  const balance = latestBpr(bars, gaps);
  if (balance) zones.push(balance);

  const inverted = [...gaps].reverse().find((gap) => gap.state === "inverted");
  if (inverted && !zones.some((zone) => overlaps(zone, inverted))) {
    zones.push({ kind: "IFVG", dir: inverted.dir === 1 ? -1 : 1, t0: inverted.t0, hi: inverted.hi, lo: inverted.lo });
  }

  for (const dir of [1, -1] as const) {
    const open = [...gaps].reverse().find((gap) => gap.dir === dir && gap.state === "open");
    if (!open || zones.some((zone) => overlaps(zone, open))) continue;
    zones.push({ kind: "FVG", dir, t0: open.t0, hi: open.hi, lo: open.lo });
  }

  const blocks = detectOrderBlockCisd(bars, { ...OB_CISD_DEFAULTS, showMitigated: false, maxZones: 40, projectBars: 1 });
  for (const dir of [1, -1] as const) {
    const block = [...blocks].reverse().find((zone) => zone.dir === dir && !zone.mitigated);
    if (!block) continue;
    const zone: ArrayZone = { kind: "OB", dir, t0: block.t0, hi: block.hi, lo: block.lo };
    const sameGap = zones.some((drawn) => drawn.kind === "FVG" && drawn.dir === dir && overlaps(drawn, zone));
    if (!sameGap) zones.push(zone);
  }
  return zones;
}

function colorOf(zone: ArrayZone): string {
  if (zone.kind === "BPR") return BPR_COLOR;
  if (zone.kind === "IFVG") return IFVG_COLOR;
  if (zone.kind === "OB") return zone.dir === 1 ? BULL_OB : BEAR_OB;
  return zone.dir === 1 ? BULL_FVG : BEAR_FVG;
}

function labelOf(zone: ArrayZone): string {
  if (zone.kind === "BPR") return "BPR";
  const side = zone.dir === 1 ? "+" : "−";
  return `${zone.kind}${side}`;
}

export function arrayDrawCmds(zones: readonly ArrayZone[], lastTime: number): DrawCmd[] {
  const cmds: DrawCmd[] = [];
  for (const zone of zones) {
    const color = colorOf(zone);
    cmds.push({
      kind: "rect",
      t1: zone.t0,
      p1: zone.hi,
      t2: Math.max(lastTime, zone.t0 + 1),
      p2: zone.lo,
      color,
      fill: color,
      fillAlpha: 0.14,
      borderWidth: 1,
    });
    cmds.push({
      kind: "label",
      t1: lastTime,
      p1: (zone.hi + zone.lo) / 2,
      color,
      fill: color,
      text: labelOf(zone),
    });
  }
  return cmds;
}
