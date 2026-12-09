/**
 * Gold Forge, fractal by fractal.
 *
 * Each swing-to-swing leg is its own fractal. The outer high and low are
 * external range liquidity. The pullback band inside that leg is internal
 * range liquidity. When price is trading that band and has not closed through
 * the other side, the setup is still forming and that is the entry.
 * The chart fractal keeps its last few legs. The intermediate and higher
 * fractals add the leg that is active now. A 1M chart also reads the 5M and
 * 15M entries from those candles, so a 1M close does not cancel them.
 * From an entry, EQ is the middle of the leg, where price can stall and pull
 * back. TP is the far external liquidity.
 */

import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { computeIctConfirmedRanges } from "@/features/dealing-ranges/runtime";
import { goldStructurePivot } from "./structure";
import type { GoldHudRow } from "./time";

const BULL = "#2962FF";
const BEAR = "#F23645";
const TP = "#089981";
const EQ = "#B2B5BE";
const CHART_FRACTALS = 3;
const HIGHER_FRACTALS = 1;
const ENTRY_BARS = 6;

export interface FractalSource {
  readonly label: string;
  readonly resolution: string;
  readonly bars: readonly OrcaBar[];
  /** Chart candles, so a higher fractal entry sits on a candle this chart has. */
  readonly chartBars?: readonly OrcaBar[];
  /** Decide the entry on this fractal's own candles. Used for 5M and 15M. */
  readonly ownEntry?: boolean;
}

interface Band {
  readonly lo: number;
  readonly hi: number;
}

function bandOf(top: number, bot: number, bullish: boolean): Band {
  const span = top - bot;
  const deep = bullish ? top - span * 0.786 : bot + span * 0.618;
  const near = bullish ? top - span * 0.618 : bot + span * 0.786;
  return { lo: Math.min(deep, near), hi: Math.max(deep, near) };
}

function overlaps(bar: OrcaBar, band: Band): boolean {
  return bar.high >= band.lo && bar.low <= band.hi;
}

function failed(bars: readonly OrcaBar[], from: number, bullish: boolean, band: Band): boolean {
  for (const bar of bars) {
    if (bar.time <= from) continue;
    if (bullish && bar.close < band.lo) return true;
    if (!bullish && bar.close > band.hi) return true;
  }
  return false;
}

function formingEntry(bars: readonly OrcaBar[], from: number, band: Band, bullish: boolean): OrcaBar | null {
  const start = Math.max(0, bars.length - ENTRY_BARS);
  for (let i = bars.length - 1; i >= start; i -= 1) {
    const bar = bars[i]!;
    if (bar.time < from || !overlaps(bar, band)) continue;
    const held = bullish ? bar.close >= band.lo : bar.close <= band.hi;
    if (held) return bar;
  }
  return null;
}

function prefix(label: string, chart: boolean): string {
  return chart ? "" : `${label} `;
}

function drawFractal(
  cmds: DrawCmd[],
  bars: readonly OrcaBar[],
  resolution: string,
  label: string,
  chart: boolean,
  limit: number,
  chartBars: readonly OrcaBar[] | undefined,
  ownEntry: boolean,
): { entry: string | null; target: string | null; tone: GoldHudRow["tone"] } {
  if (bars.length < 20) return { entry: null, target: null, tone: "muted" };
  const wing = goldStructurePivot(resolution);
  const lastTime = (chartBars ?? bars)[Math.max(0, (chartBars ?? bars).length - 1)]!.time;
  const ranges = computeIctConfirmedRanges(
    bars,
    {
      pivotLeft: wing,
      pivotRight: wing,
      breakOnWick: false,
      minRangePct: 0.12,
      maxRanges: limit,
      fromDate: "",
      toDate: "",
      lookbackDays: 60,
      requireBosConfirm: false,
      smartScales: false,
      scalesText: String(wing),
      handbook: true,
      hideNested: false,
    },
    bars[bars.length - 1]!.time,
  );
  let entry: string | null = null;
  let target: string | null = null;
  let tone: GoldHudRow["tone"] = "muted";
  const name = prefix(label, chart);
  ranges.forEach((range, index) => {
    const active = index === ranges.length - 1;
    const end = active ? Math.max(lastTime, range.t1) : range.t1;
    const color = range.bullish ? BULL : BEAR;
    const band = bandOf(range.top, range.bot, range.bullish);
    const tag = (text: string) => (active ? text : "");
    cmds.push({
      kind: "line",
      t1: range.t0,
      p1: range.top,
      t2: end,
      p2: range.top,
      color,
      width: 1,
      style: "solid",
      hAlign: "right",
      text: tag(`${name}ERL+`),
    });
    cmds.push({
      kind: "line",
      t1: range.t0,
      p1: range.bot,
      t2: end,
      p2: range.bot,
      color,
      width: 1,
      style: "solid",
      hAlign: "right",
      text: tag(`${name}ERL−`),
    });
    cmds.push({
      kind: "rect",
      t1: range.t0,
      p1: band.hi,
      t2: end,
      p2: band.lo,
      color,
      fill: color,
      fillAlpha: 0.14,
      borderWidth: 1,
    });
    cmds.push({
      kind: "label",
      t1: end,
      p1: (band.hi + band.lo) / 2,
      color,
      fill: color,
      text: tag(`${name}IRL`),
      fontSize: 11,
      hAlign: "right",
    });
    const probe = ownEntry ? bars : (chartBars ?? bars);
    if (failed(probe, range.t1, range.bullish, band)) return;
    const hit = formingEntry(probe, range.t1, band, range.bullish);
    if (!hit) return;
    const entryPrice = range.bullish ? band.lo : band.hi;
    const aim = range.bullish ? range.top : range.bot;
    const middle = (range.top + range.bot) / 2;
    cmds.push({
      kind: "arrow",
      t1: hit.time,
      p1: entryPrice,
      color,
      dir: range.bullish ? 1 : -1,
      text: chart ? "Entry" : `${name.trim()} Entry`,
    });
    const between = range.bullish ? middle > entryPrice && middle < aim : middle < entryPrice && middle > aim;
    if (between) {
      cmds.push({
        kind: "line",
        t1: hit.time,
        p1: middle,
        t2: end,
        p2: middle,
        color: EQ,
        width: 1,
        style: "dotted",
        hAlign: "right",
        text: chart ? "EQ" : `${name.trim()} EQ`,
      });
    }
    cmds.push({
      kind: "line",
      t1: hit.time,
      p1: aim,
      t2: end,
      p2: aim,
      color: TP,
      width: 1,
      style: "dashed",
      hAlign: "right",
      text: chart ? "TP" : `${name.trim()} TP`,
    });
    entry = range.bullish ? "Long" : "Short";
    target = range.bullish ? "ERL+" : "ERL−";
    tone = range.bullish ? "bull" : "bear";
  });
  return { entry, target, tone };
}

export function fractalSetup(chart: FractalSource, higher: readonly FractalSource[]): { cmds: DrawCmd[]; row: GoldHudRow } {
  const cmds: DrawCmd[] = [];
  const parts: string[] = [];
  let tone: GoldHudRow["tone"] = "muted";
  const take = (source: FractalSource, chartFrame: boolean, limit: number) => {
    const result = drawFractal(
      cmds,
      source.bars,
      source.resolution,
      source.label,
      chartFrame,
      limit,
      chartFrame ? undefined : source.chartBars ?? chart.bars,
      source.ownEntry === true,
    );
    if (!result.entry) return;
    const aim = result.target ? ` · TP ${result.target}` : "";
    parts.push(`${source.label} ${result.entry} entry${aim}`);
    tone = result.tone;
  };
  take(chart, true, CHART_FRACTALS);
  for (const frame of higher) take(frame, false, HIGHER_FRACTALS);
  const row = parts.length
    ? { name: "Fractal", value: parts.join(" · "), tone }
    : { name: "Fractal", value: "Waiting for a fractal to reach its internal liquidity", tone: "muted" as const };
  return { cmds, row };
}
