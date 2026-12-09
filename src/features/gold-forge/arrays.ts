/**
 * Fair value gap, inversion, balanced price range, order block, and CISD.
 *
 * A fair value gap is the untraded space between candle 1 and candle 3 after
 * a real displacement. It stays only while price has not traded through it.
 * A close through the far side inverts it. The overlap of a bullish gap and a
 * bearish gap is the balanced price range.
 *
 * An order block is the last candle of a run before the move that closes past
 * that candle's whole range within twelve candles. It holds until a close goes
 * through its far side. The two holding blocks nearest to price on each side
 * are drawn, and a block that overlaps a nearer one on its side is skipped.
 *
 * CISD follows handbook lesson 4.2: the open of the first candle in the run of
 * opposite candles that made the turn. A close past that open, within twelve
 * candles and before the run's extreme is taken, is the change in delivery.
 * The order block of that same turn approves the CISD. While that block still
 * holds, it is the IOF, and the CISD stays drawn when a later shift would
 * otherwise replace it, so a pullback to the level is visible.
 */

import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { goldStructurePivot } from "./structure";

export type ArrayKind = "FVG" | "IFVG" | "BPR";

export interface ArrayZone {
  readonly kind: ArrayKind;
  /** 1 demand, -1 supply. A balanced range has no side. */
  readonly dir: 1 | -1 | 0;
  readonly t0: number;
  readonly hi: number;
  readonly lo: number;
}

export interface OrderBlock {
  readonly dir: 1 | -1;
  readonly index: number;
  readonly t0: number;
  readonly hi: number;
  readonly lo: number;
  readonly confirmIndex: number;
}

export interface CisdLevel {
  readonly dir: 1 | -1;
  readonly price: number;
  /** First candle of the opposite run. */
  readonly t0: number;
  /** Candle whose close went past the level. */
  readonly t1: number;
  /** Low of the down run for CISD+, high of the up run for CISD−. */
  readonly extreme: number;
}

export interface GoldArrays {
  readonly zones: readonly ArrayZone[];
  /** Order blocks no close has gone through, the two nearest to price on each side. */
  readonly blocks: readonly OrderBlock[];
  /**
   * The order block that approved a CISD and is still holding. Drawn even when
   * nearer blocks would otherwise take both slots on that side.
   */
  readonly iof: readonly OrderBlock[];
  /** The latest CISD on each side, plus a CISD whose IOF price just respected. */
  readonly cisd: readonly CisdLevel[];
}

const MIN_GAP_ATR = 0.15;
const DISPLACEMENT = 0.3;
const OB_BODY_ATR = 0.25;
const CONFIRM_BARS = 12;
const HOLDING_PER_SIDE = 2;
const GAP_RECENT_BARS = 150;
const BULL_FVG = "#26C6DA";
const BEAR_FVG = "#EC407A";
const IFVG_COLOR = "#7E57C2";
const BPR_COLOR = "#FFB300";
const BULL_OB = "#26A69A";
const BEAR_OB = "#42A5F5";
const BULL_CISD = "#089981";
const BEAR_CISD = "#F23645";

interface Gap {
  readonly dir: 1 | -1;
  readonly i2: number;
  readonly t0: number;
  readonly lo: number;
  readonly hi: number;
  state: "open" | "filled" | "inverted" | "done";
}

interface Run {
  readonly dir: 1 | -1;
  readonly start: number;
  readonly end: number;
  readonly hi: number;
  readonly lo: number;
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

function candleDir(bar: OrcaBar): 1 | -1 | 0 {
  if (bar.close > bar.open) return 1;
  if (bar.close < bar.open) return -1;
  return 0;
}

/** Runs of same-direction closes. A doji stays in the run it sits in. */
function runsOf(bars: readonly OrcaBar[]): Run[] {
  const runs: Run[] = [];
  let dir: 1 | -1 | 0 = 0;
  let start = 0;
  let hi = -Infinity;
  let lo = Infinity;
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    const d = candleDir(bar);
    if (dir === 0 || d === 0 || d === dir) {
      if (dir === 0 && d !== 0) {
        dir = d;
        start = i;
        hi = bar.high;
        lo = bar.low;
        continue;
      }
      if (dir === 0) continue;
      hi = Math.max(hi, bar.high);
      lo = Math.min(lo, bar.low);
      continue;
    }
    runs.push({ dir, start, end: i - 1, hi, lo });
    dir = d;
    start = i;
    hi = bar.high;
    lo = bar.low;
  }
  if (dir !== 0) runs.push({ dir, start, end: bars.length - 1, hi, lo });
  return runs;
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

function gapZones(bars: readonly OrcaBar[]): ArrayZone[] {
  const recentFrom = bars.length - GAP_RECENT_BARS;
  const gaps = gapsOf(bars).filter((gap) => gap.i2 >= recentFrom);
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
  return zones;
}

function blockCandle(bars: readonly OrcaBar[], run: Run): number {
  for (let i = run.end; i >= run.start; i -= 1) {
    const bar = bars[i]!;
    if (candleDir(bar) !== run.dir) continue;
    if (Math.abs(bar.close - bar.open) >= atrAt(bars, i) * OB_BODY_ATR) return i;
  }
  return run.end;
}

export function detectOrderBlocks(bars: readonly OrcaBar[]): OrderBlock[] {
  const blocks: OrderBlock[] = [];
  for (const run of runsOf(bars)) {
    if (run.end >= bars.length - 1) continue;
    const index = blockCandle(bars, run);
    const candle = bars[index]!;
    const dir: 1 | -1 = run.dir === -1 ? 1 : -1;
    const last = Math.min(bars.length - 1, run.end + CONFIRM_BARS);
    for (let k = run.end + 1; k <= last; k += 1) {
      const close = bars[k]!.close;
      if (dir === 1 ? close < candle.low : close > candle.high) break;
      if (dir === 1 ? close > candle.high : close < candle.low) {
        blocks.push({ dir, index, t0: candle.time, hi: candle.high, lo: candle.low, confirmIndex: k });
        break;
      }
    }
  }
  return blocks.sort((a, b) => a.confirmIndex - b.confirmIndex || a.index - b.index);
}

/**
 * Bullish CISD: a run of down closes that made a fresh low against the prior
 * `wing` candles, then a close above the run's first open.
 */
export function detectCisd(bars: readonly OrcaBar[], wing: number): CisdLevel[] {
  const out: CisdLevel[] = [];
  for (const run of runsOf(bars)) {
    if (run.end >= bars.length - 1) continue;
    const from = Math.max(0, run.start - wing);
    if (from === run.start) continue;
    const prior = bars.slice(from, run.start);
    const freshExtreme = run.dir === -1
      ? run.lo <= Math.min(...prior.map((bar) => bar.low))
      : run.hi >= Math.max(...prior.map((bar) => bar.high));
    if (!freshExtreme) continue;
    const level = bars[run.start]!.open;
    const dir: 1 | -1 = run.dir === -1 ? 1 : -1;
    const last = Math.min(bars.length - 1, run.end + CONFIRM_BARS);
    for (let k = run.end + 1; k <= last; k += 1) {
      const close = bars[k]!.close;
      if (dir === 1 ? close < run.lo : close > run.hi) break;
      if (dir === 1 ? close > level : close < level) {
        out.push({
          dir,
          price: level,
          t0: bars[run.start]!.time,
          t1: bars[k]!.time,
          extreme: dir === 1 ? run.lo : run.hi,
        });
        break;
      }
    }
  }
  return out.sort((a, b) => a.t1 - b.t1);
}

/** How far back a pullback can reach the IOF and still keep that CISD on the chart. */
const IOF_LOOKBACK = 72;

/**
 * The IOF is the last order block of the CISD's own turn whose near edge is
 * the CISD open. A block from a different swing does not approve it.
 */
function approvingBlock(
  bars: readonly OrcaBar[],
  level: CisdLevel,
  blocks: readonly OrderBlock[],
): OrderBlock | null {
  const start = bars.findIndex((bar) => bar.time === level.t0);
  const confirm = bars.findIndex((bar) => bar.time === level.t1);
  if (start < 0 || confirm < 0) return null;
  let chosen: OrderBlock | null = null;
  for (const block of blocks) {
    if (block.dir !== level.dir) continue;
    if (block.index < start || block.index > confirm || block.confirmIndex > confirm) continue;
    const span = Math.max(block.hi - block.lo, Math.abs(level.price) * 1e-5);
    const inside = level.price >= block.lo && level.price <= block.hi;
    const edge = level.dir === -1 ? block.lo : block.hi;
    if (!inside && Math.abs(edge - level.price) > span * 0.15) continue;
    if (!chosen || block.index > chosen.index) chosen = block;
  }
  return chosen;
}

/** Bars since this IOF was rejected: a wick into it that closed back out. */
function rejectionAge(bars: readonly OrcaBar[], block: OrderBlock): number | null {
  const from = Math.max(block.confirmIndex + 1, bars.length - IOF_LOOKBACK);
  let age: number | null = null;
  for (let k = from; k < bars.length; k += 1) {
    const bar = bars[k]!;
    if (bar.high < block.lo || bar.low > block.hi) continue;
    const rejected = block.dir === -1 ? bar.close < block.lo : bar.close > block.hi;
    if (rejected) age = bars.length - 1 - k;
  }
  return age;
}

/** Order blocks with no close past their far side after they confirmed. */
export function holdingOrderBlocks(bars: readonly OrcaBar[], blocks: readonly OrderBlock[]): OrderBlock[] {
  return blocks.filter((block) => {
    for (let k = block.confirmIndex + 1; k < bars.length; k += 1) {
      const close = bars[k]!.close;
      if (block.dir === 1 ? close < block.lo : close > block.hi) return false;
    }
    return true;
  });
}

export function detectGoldArrays(bars: readonly OrcaBar[], interval: string): GoldArrays {
  if (bars.length < 3) return { zones: [], blocks: [], iof: [], cisd: [] };
  const zones = gapZones(bars);
  const found = detectOrderBlocks(bars);
  const holding = holdingOrderBlocks(bars, found);
  const close = bars[bars.length - 1]!.close;
  const distance = (block: OrderBlock) =>
    close > block.hi ? close - block.hi : close < block.lo ? block.lo - close : 0;
  const blocks: OrderBlock[] = [];
  for (const dir of [1, -1] as const) {
    const picked: OrderBlock[] = [];
    const nearest = holding
      .filter((block) => block.dir === dir)
      .sort((a, b) => distance(a) - distance(b) || b.index - a.index);
    for (const block of nearest) {
      if (picked.length >= HOLDING_PER_SIDE) break;
      if (picked.some((item) => block.lo <= item.hi && block.hi >= item.lo)) continue;
      picked.push(block);
    }
    blocks.push(...picked);
  }
  const all = detectCisd(bars, goldStructurePivot(interval));
  const cisd: CisdLevel[] = [];
  for (const dir of [1, -1] as const) {
    const latest = [...all].reverse().find((level) => level.dir === dir);
    if (latest) cisd.push(latest);
  }
  const iof: OrderBlock[] = [];
  for (const dir of [1, -1] as const) {
    const approved = all
      .filter((level) => level.dir === dir)
      .map((level) => {
        const block = approvingBlock(bars, level, holding);
        return block ? { level, block, age: rejectionAge(bars, block) } : null;
      })
      .filter((item): item is { level: CisdLevel; block: OrderBlock; age: number | null } => item != null);
    const recent = bars.slice(-IOF_LOOKBACK);
    const extreme = dir === -1
      ? Math.max(...recent.map((bar) => bar.high))
      : Math.min(...recent.map((bar) => bar.low));
    // The pullback tagged this block: the recent high (or low) traded into it.
    const tagged = approved
      .filter((item) => extreme >= item.block.lo && extreme <= item.block.hi)
      .sort((a, b) => {
        const edge = (block: OrderBlock) => (dir === -1 ? block.lo : block.hi);
        return Math.abs(edge(a.block) - extreme) - Math.abs(edge(b.block) - extreme);
      });
    const respected = approved.filter((item) => item.age != null).sort((a, b) => a.age! - b.age!);
    const pick = tagged[0] ?? respected[0] ?? approved[approved.length - 1];
    if (!pick) continue;
    if (!cisd.some((level) => level.t0 === pick.level.t0 && level.t1 === pick.level.t1 && level.dir === pick.level.dir)) {
      cisd.push(pick.level);
    }
    iof.push(pick.block);
  }
  return { zones, blocks, iof, cisd: cisd.sort((a, b) => a.t1 - b.t1) };
}

function zoneColor(zone: ArrayZone): string {
  if (zone.kind === "BPR") return BPR_COLOR;
  if (zone.kind === "IFVG") return IFVG_COLOR;
  return zone.dir === 1 ? BULL_FVG : BEAR_FVG;
}

function zoneLabel(zone: ArrayZone): string {
  if (zone.kind === "BPR") return "BPR";
  return `${zone.kind}${zone.dir === 1 ? "+" : "−"}`;
}

export function arrayDrawCmds(arrays: GoldArrays, lastTime: number): DrawCmd[] {
  const cmds: DrawCmd[] = [];
  for (const zone of arrays.zones) {
    const color = zoneColor(zone);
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
    cmds.push({ kind: "label", t1: lastTime, p1: (zone.hi + zone.lo) / 2, color, fill: color, text: zoneLabel(zone) });
  }
  const iofKey = (block: OrderBlock) => `${block.dir}|${block.t0}`;
  const iofKeys = new Set(arrays.iof.map(iofKey));
  const drawBlock = (block: OrderBlock, label: string, fillAlpha: number) => {
    const color = block.dir === 1 ? BULL_OB : BEAR_OB;
    cmds.push({
      kind: "rect",
      t1: block.t0,
      p1: block.hi,
      t2: Math.max(lastTime, block.t0 + 1),
      p2: block.lo,
      color,
      fill: color,
      fillAlpha,
      borderWidth: 1,
    });
    cmds.push({
      kind: "label",
      t1: lastTime,
      p1: (block.hi + block.lo) / 2,
      color,
      fill: color,
      text: label,
    });
  };
  for (const block of arrays.blocks) {
    if (iofKeys.has(iofKey(block))) continue;
    drawBlock(block, block.dir === 1 ? "OB+" : "OB−", 0.12);
  }
  for (const block of arrays.iof) {
    drawBlock(block, block.dir === 1 ? "IOF+" : "IOF−", 0.18);
  }
  const newest = arrays.cisd[arrays.cisd.length - 1];
  const backed = (level: CisdLevel) =>
    arrays.iof.some((block) => {
      if (block.dir !== level.dir) return false;
      if (level.price >= block.lo && level.price <= block.hi) return true;
      const edge = level.dir === -1 ? block.lo : block.hi;
      return Math.abs(edge - level.price) <= Math.max(block.hi - block.lo, Math.abs(level.price) * 1e-5) * 0.2;
    });
  for (const level of arrays.cisd) {
    const color = level.dir === 1 ? BULL_CISD : BEAR_CISD;
    const extend = level === newest || backed(level);
    cmds.push({
      kind: "line",
      t1: level.t0,
      p1: level.price,
      t2: extend ? Math.max(lastTime, level.t1) : level.t1,
      p2: level.price,
      color,
      width: 1,
      style: "dashed",
      text: level.dir === 1 ? "CISD+" : "CISD−",
      hAlign: "right",
    });
  }
  return cmds;
}

export interface GoldFlowState {
  /** Direction of the latest CISD, and its level. */
  readonly delivery: { readonly dir: 1 | -1; readonly price: number } | null;
}

export function goldFlowFrom(arrays: GoldArrays): GoldFlowState {
  const newest = arrays.cisd[arrays.cisd.length - 1];
  return { delivery: newest ? { dir: newest.dir, price: newest.price } : null };
}

let flowState: GoldFlowState | null = null;
const flowListeners = new Set<() => void>();

export function publishGoldFlow(next: GoldFlowState | null): void {
  if (JSON.stringify(flowState) === JSON.stringify(next)) return;
  flowState = next;
  for (const listener of flowListeners) listener();
}

export function getGoldFlow(): GoldFlowState | null {
  return flowState;
}

export function subscribeGoldFlow(listener: () => void): () => void {
  flowListeners.add(listener);
  return () => {
    flowListeners.delete(listener);
  };
}
