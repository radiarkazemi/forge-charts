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
 * back. TP is the nearest draw in front of price: resting liquidity, another
 * dealing range, an important high or low, or the far external liquidity.
 */

import type { ConfirmedDealingRange, DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { computeIctConfirmedRanges } from "@/features/dealing-ranges/runtime";
import { detectGoldLiquidity, type LiquidityKind, type LiquidityMap } from "./liquidity";
import { goldStructurePivot, type MarketProfile } from "./structure";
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
  /** Broker day open, so daily and session liquidity use the same clock as the chart. */
  readonly sessionOpenHour?: number | null;
  readonly profile?: MarketProfile | null;
}

export interface PricePlace {
  readonly price: number;
  readonly name: string;
  /** A high is a ceiling. A low is a floor. */
  readonly side: "high" | "low";
  readonly rank: number;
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

const LIQUIDITY_RANK: Record<LiquidityKind, number> = {
  month: 90,
  week: 80,
  daily: 70,
  "4h": 60,
  htf: 50,
  session: 40,
  equal: 30,
};

const SWEEP_NAME: Record<LiquidityKind, readonly [string, string]> = {
  month: ["PMH", "PML"],
  week: ["PWH", "PWL"],
  daily: ["PDH", "PDL"],
  "4h": ["4H High", "4H Low"],
  htf: ["HTF High", "HTF Low"],
  session: ["Session High", "Session Low"],
  equal: ["EQH", "EQL"],
};

function inZone(price: number, band: Band, span: number): boolean {
  const pad = Math.max(span * 0.12, Math.abs(price) * 0.0002);
  return price >= band.lo - pad && price <= band.hi + pad;
}

function swingPlaces(bars: readonly OrcaBar[], wing: number): PricePlace[] {
  const found: { price: number; time: number; side: "high" | "low" }[] = [];
  const width = Math.max(1, wing);
  for (let mid = width; mid < bars.length - width; mid += 1) {
    const bar = bars[mid]!;
    let high = true;
    let low = true;
    for (let j = mid - width; j <= mid + width; j += 1) {
      if (j === mid) continue;
      if (bars[j]!.high >= bar.high) high = false;
      if (bars[j]!.low <= bar.low) low = false;
    }
    if (high) found.push({ price: bar.high, time: bar.time, side: "high" });
    if (low) found.push({ price: bar.low, time: bar.time, side: "low" });
  }
  let maxClose = -Infinity;
  let minClose = Infinity;
  const after = bars.map(() => ({ maxClose: -Infinity, minClose: Infinity }));
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    after[i] = { maxClose, minClose };
    maxClose = Math.max(maxClose, bars[i]!.close);
    minClose = Math.min(minClose, bars[i]!.close);
  }
  const timeAt = new Map(bars.map((bar, index) => [bar.time, index]));
  return found
    .filter((place) => {
      const later = after[timeAt.get(place.time) ?? bars.length - 1];
      if (!later) return true;
      return place.side === "high" ? later.maxClose <= place.price : later.minClose >= place.price;
    })
    .map((place) => ({
      price: place.price,
      name: place.side === "high" ? "High" : "Low",
      side: place.side,
      rank: 45,
    }));
}

function liquidityPlaces(map: LiquidityMap): PricePlace[] {
  const places: PricePlace[] = map.levels.map((level) => ({
    price: level.price,
    name: level.names[0] ?? (level.side === "buy" ? "High" : "Low"),
    side: level.side === "buy" ? "high" as const : "low" as const,
    rank: LIQUIDITY_RANK[level.kind],
  }));
  const event = map.event;
  if (event?.touch === "sweep") {
    const names = SWEEP_NAME[event.kind];
    places.push({
      price: event.price,
      name: event.side === "buy" ? names[0] : names[1],
      side: event.side === "buy" ? "high" : "low",
      rank: 75,
    });
  }
  return places;
}

function rangePlaces(ranges: readonly ConfirmedDealingRange[], active: number): PricePlace[] {
  const places: PricePlace[] = [];
  ranges.forEach((range, index) => {
    if (index === active) return;
    places.push({ price: range.top, name: "DR High", side: "high", rank: 55 });
    places.push({ price: range.bot, name: "DR Low", side: "low", rank: 55 });
  });
  return places;
}

/** The floor or ceiling inside the internal band that the entry is reacting to. */
export function chooseEntryPlace(bullish: boolean, band: Band, span: number, places: readonly PricePlace[]): PricePlace | null {
  const side = bullish ? "low" : "high";
  const hits = places.filter((place) => place.side === side && inZone(place.price, band, span));
  hits.sort((a, b) => b.rank - a.rank || a.price - b.price);
  return hits[0] ?? null;
}

/**
 * Nearest ceiling above a long, or floor below a short.
 * A dealing-range edge, a liquidity pool, or an important swing wins when it
 * is the closer draw. Otherwise the target stays the external liquidity.
 */
export function chooseTargetPlace(
  bullish: boolean,
  entryPrice: number,
  external: number,
  places: readonly PricePlace[],
): { price: number; name: string } {
  const side = bullish ? "high" : "low";
  const room = Math.max(Math.abs(external - entryPrice) * 0.12, Math.abs(entryPrice) * 0.0002);
  const ahead = places.filter((place) => {
    if (place.side !== side) return false;
    const distance = bullish ? place.price - entryPrice : entryPrice - place.price;
    return distance > room;
  });
  ahead.sort((a, b) => Math.abs(a.price - entryPrice) - Math.abs(b.price - entryPrice) || b.rank - a.rank);
  const externalName = bullish ? "ERL+" : "ERL−";
  const best = ahead[0];
  if (!best) return { price: external, name: externalName };
  const externalDistance = Math.abs(external - entryPrice);
  if (Math.abs(best.price - entryPrice) <= externalDistance * 1.25) return { price: best.price, name: best.name };
  return { price: external, name: externalName };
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
  sessionOpenHour: number | null,
  profile: MarketProfile | null,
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
  const liquidity = detectGoldLiquidity(bars, resolution, sessionOpenHour, profile);
  const swings = swingPlaces(bars, wing);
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
    const span = Math.max(range.top - range.bot, Math.abs(range.top) * 0.0002);
    const places = [...liquidityPlaces(liquidity), ...rangePlaces(ranges, index), ...swings];
    const floor = chooseEntryPlace(range.bullish, band, span, places);
    const entryPrice = floor
      ? Math.min(band.hi, Math.max(band.lo, floor.price))
      : range.bullish ? band.lo : band.hi;
    const external = range.bullish ? range.top : range.bot;
    const aimAt = chooseTargetPlace(range.bullish, entryPrice, external, places);
    const aim = aimAt.price;
    const middle = (range.top + range.bot) / 2;
    cmds.push({
      kind: "arrow",
      t1: hit.time,
      p1: entryPrice,
      color,
      dir: range.bullish ? 1 : -1,
      text: floor
        ? `${chart ? "Entry" : `${name.trim()} Entry`} · ${floor.name}`
        : chart ? "Entry" : `${name.trim()} Entry`,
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
      text: chart ? `TP ${aimAt.name}` : `${name.trim()} TP ${aimAt.name}`,
    });
    entry = range.bullish ? "Long" : "Short";
    target = aimAt.name;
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
      source.sessionOpenHour ?? null,
      source.profile ?? null,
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
