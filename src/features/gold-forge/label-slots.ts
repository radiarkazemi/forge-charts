/**
 * Gold Forge draws many names on the same edge of the chart. Two names that
 * share a time and a price land on one another. This gives each name its own
 * price, in the same order, and leaves the level lines where they were.
 */

import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";

interface Slot {
  readonly group: DrawCmd[];
  readonly source: DrawCmd;
  readonly time: number;
  readonly price: number;
  readonly text: string;
  readonly fixed: boolean;
  placed: number;
}

function barStep(bars: readonly OrcaBar[]): number {
  const widths: number[] = [];
  const start = Math.max(1, bars.length - 24);
  for (let i = start; i < bars.length; i += 1) {
    const width = bars[i]!.time - bars[i - 1]!.time;
    if (width > 0) widths.push(width);
  }
  widths.sort((a, b) => a - b);
  return widths[Math.floor(widths.length / 2)] ?? 60;
}

function priceGap(bars: readonly OrcaBar[]): number {
  const recent = bars.slice(-80);
  let high = -Infinity;
  let low = Infinity;
  for (const bar of recent) {
    high = Math.max(high, bar.high);
    low = Math.min(low, bar.low);
  }
  const span = Number.isFinite(high) && high > low ? high - low : 0;
  const close = Math.abs(recent[recent.length - 1]?.close ?? 1);
  return Math.max(span * 0.045, close * 0.0003, 1e-8);
}

function anchorTime(cmd: DrawCmd): number {
  if (cmd.kind === "line" && cmd.hAlign === "right") return cmd.t2 ?? cmd.t1;
  return cmd.t1;
}

function collect(groups: DrawCmd[][]): Slot[] {
  const slots: Slot[] = [];
  for (const group of groups) {
    for (const cmd of group) {
      const text = (cmd.text ?? "").trim();
      if (!text) continue;
      if (cmd.kind !== "line" && cmd.kind !== "label" && cmd.kind !== "arrow") continue;
      slots.push({
        group,
        source: cmd,
        time: anchorTime(cmd),
        price: cmd.p1,
        text,
        fixed: cmd.kind === "arrow",
        placed: cmd.p1,
      });
    }
  }
  return slots;
}

function pack(slots: readonly Slot[], gap: number, bucket: number): void {
  const pending = [...slots].sort((a, b) => a.time - b.time || a.price - b.price);
  let cluster: Slot[] = [];
  const flush = () => {
    if (cluster.length < 2) {
      cluster = [];
      return;
    }
    const ordered = [...cluster].sort((a, b) => a.price - b.price || a.time - b.time);
    let prev = -Infinity;
    for (const slot of ordered) {
      let next = slot.fixed ? slot.price : Math.max(slot.price, prev + gap);
      if (!slot.fixed) {
        for (const other of ordered) {
          if (!other.fixed || Math.abs(next - other.price) >= gap) continue;
          next = other.price + gap;
        }
        if (next < prev + gap) next = prev + gap;
      }
      slot.placed = next;
      prev = Math.max(prev, next);
    }
    cluster = [];
  };
  for (const slot of pending) {
    const first = cluster[0];
    if (first && slot.time - first.time > bucket) flush();
    cluster.push(slot);
  }
  flush();
}

function apply(slots: readonly Slot[]): void {
  for (const slot of slots) {
    if (slot.fixed || slot.placed === slot.price && slot.source.kind === "label") continue;
    if (slot.source.kind === "line") {
      slot.source.text = undefined;
      slot.group.push({
        kind: "label",
        t1: slot.time,
        p1: slot.placed,
        color: slot.source.color,
        fill: slot.source.color,
        text: slot.text,
      });
      continue;
    }
    if (slot.source.kind === "label" && slot.placed !== slot.price) slot.source.p1 = slot.placed;
  }
}

/** Move Gold Forge names apart when they would draw on top of each other. */
export function separateGoldText(groups: DrawCmd[][], bars: readonly OrcaBar[]): void {
  if (bars.length < 2) return;
  const slots = collect(groups);
  if (slots.length < 2) return;
  pack(slots, priceGap(bars), barStep(bars) * 12);
  apply(slots);
}
