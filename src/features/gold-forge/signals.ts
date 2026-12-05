/**
 * Gold Forge long / short signals, built only from the other Gold Forge parts.
 *
 * Long (short is the mirror):
 *  1. Time: the CISD confirms inside the London (02:00–05:00 NY) or New York
 *     (07:00–10:00 NY) kill zone on a weekday.
 *  2. Liquidity: the run behind the CISD wicked below sell-side liquidity that
 *     was known before the run (previous day low, London low, Asia low, or an
 *     untaken fractal swing low) and the confirming close is back above it.
 *  3. Alignment: the ITF profile is Bullish and the HTF profile is not
 *     Bearish, read only from candles closed before the entry.
 *  4. Entry at the CISD+ confirming close. Stop 0.1 ATR below the sweep low.
 *  5. Target: the nearest untaken buy-side liquidity at 2R or more, else 2R.
 *  6. One trade at a time and one per kill zone. Flat at 12:00 NY.
 * Outcomes are walked candle by candle; a candle that touches both the stop
 * and the target counts as a stop.
 */

import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { nyWallToUtc } from "@/features/fractal-time/ict-time";
import { detectCisd } from "./arrays";
import { goldStructurePivot } from "./structure";
import { killZoneAt, nyMinuteOf, type GoldHudRow, type KillZone, type ProfileTimeline } from "./time";

const DAY = 86_400;
const MIN_RR = 2;
const STOP_ATR = 0.1;
const MIN_RISK_ATR = 0.25;
const MAX_RISK_ATR = 4;
const SWING_LOOKBACK = 288;
const FLAT_MINUTE = 12 * 60;
const HISTORY = 3;
const LONG_COLOR = "#089981";
const SHORT_COLOR = "#F23645";

export type SignalOutcome = "tp" | "sl" | "time" | "open";

export interface GoldSignal {
  readonly dir: 1 | -1;
  readonly zone: KillZone;
  /** Liquidity the run swept, e.g. "PDL" or "London High". */
  readonly swept: string;
  readonly entryTime: number;
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly targetName: string;
  readonly outcome: SignalOutcome;
  readonly exitTime: number | null;
  readonly exitPrice: number | null;
  /** Result in R, or the open result at the last close. */
  readonly r: number;
}

export interface SignalContext {
  readonly chartSec: number;
  readonly itf: ProfileTimeline | null;
  readonly htf: ProfileTimeline | null;
}

interface Level {
  readonly name: string;
  readonly price: number;
  /** First candle time after the level was complete. */
  readonly from: number;
}

function atrAt(bars: readonly OrcaBar[], index: number): number {
  const start = Math.max(0, index - 13);
  let sum = 0;
  for (let i = start; i <= index; i += 1) {
    const bar = bars[i]!;
    const prev = i > 0 ? bars[i - 1]!.close : bar.close;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
  }
  return Math.max(sum / (index - start + 1), Math.abs(bars[index]!.close) * 1e-5);
}

function firstAtOrAfter(bars: readonly OrcaBar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function windowRange(bars: readonly OrcaBar[], from: number, to: number): { high: number; low: number } | null {
  let high = -Infinity;
  let low = Infinity;
  for (let i = firstAtOrAfter(bars, from); i < bars.length && bars[i]!.time < to; i += 1) {
    high = Math.max(high, bars[i]!.high);
    low = Math.min(low, bars[i]!.low);
  }
  return Number.isFinite(high) ? { high, low } : null;
}

/** Session and day levels that were complete before `before`, on the NY date of `time`. */
function timeLevels(bars: readonly OrcaBar[], time: number, before: number, side: 1 | -1): Level[] {
  const { date } = nyMinuteOf(time);
  const utc = (nyMinute: number) => nyWallToUtc(date, nyMinute);
  const out: Level[] = [];
  const pick = (range: { high: number; low: number }) => (side === 1 ? range.high : range.low);
  const suffix = side === 1 ? "High" : "Low";
  const asia = windowRange(bars, utc(-4 * 60), utc(0));
  if (asia && utc(0) <= before) out.push({ name: `Asia ${suffix}`, price: pick(asia), from: utc(0) });
  const london = windowRange(bars, utc(2 * 60), utc(5 * 60));
  if (london && utc(5 * 60) <= before) out.push({ name: `London ${suffix}`, price: pick(london), from: utc(5 * 60) });
  let dayEnd = utc(17 * 60) > time ? utc(-7 * 60) : utc(17 * 60);
  for (let back = 0; back < 4; back += 1) {
    const day = windowRange(bars, dayEnd - DAY, dayEnd);
    if (day) {
      out.push({ name: side === 1 ? "PDH" : "PDL", price: pick(day), from: dayEnd });
      break;
    }
    dayEnd -= DAY;
  }
  return out;
}

/** Fractal swings confirmed before index `before` and not traded through by then. */
function swingLevels(bars: readonly OrcaBar[], before: number, wing: number, side: 1 | -1): Level[] {
  const out: Level[] = [];
  const start = Math.max(wing, before - SWING_LOOKBACK);
  for (let mid = start; mid + wing < before; mid += 1) {
    const price = side === 1 ? bars[mid]!.high : bars[mid]!.low;
    let pivot = true;
    for (let j = mid - wing; j <= mid + wing && pivot; j += 1) {
      if (j === mid) continue;
      const other = side === 1 ? bars[j]!.high : bars[j]!.low;
      if (side === 1 ? other >= price : other <= price) pivot = false;
    }
    if (!pivot) continue;
    let taken = false;
    for (let j = mid + 1; j < before && !taken; j += 1) {
      if (side === 1 ? bars[j]!.high > price : bars[j]!.low < price) taken = true;
    }
    if (!taken) out.push({ name: side === 1 ? "Swing High" : "Swing Low", price, from: bars[mid + wing]!.time });
  }
  return out;
}

const NAME_RANK: Record<string, number> = {
  PDH: 4,
  PDL: 4,
  "London High": 3,
  "London Low": 3,
  "Asia High": 2,
  "Asia Low": 2,
  "Swing High": 1,
  "Swing Low": 1,
};

function untakenSince(bars: readonly OrcaBar[], level: Level, until: number, side: 1 | -1): boolean {
  for (let i = firstAtOrAfter(bars, level.from); i <= until && i < bars.length; i += 1) {
    if (side === 1 ? bars[i]!.high >= level.price : bars[i]!.low <= level.price) return false;
  }
  return true;
}

export function detectGoldSignals(bars: readonly OrcaBar[], interval: string, ctx: SignalContext): GoldSignal[] {
  if (bars.length < 30 || ctx.chartSec <= 0 || ctx.chartSec > 15 * 60) return [];
  const wing = goldStructurePivot(interval);
  const indexOf = new Map<number, number>();
  bars.forEach((bar, i) => indexOf.set(bar.time, i));
  const out: GoldSignal[] = [];
  let busyUntil = -1;
  const usedZones = new Set<string>();

  for (const cisd of detectCisd(bars, wing)) {
    const k = indexOf.get(cisd.t1);
    const s = indexOf.get(cisd.t0);
    if (k == null || s == null || k <= busyUntil || k >= bars.length) continue;
    const confirm = bars[k]!;
    const zone = killZoneAt(confirm.time);
    if (!zone) continue;
    const zoneKey = `${nyMinuteOf(confirm.time).date}|${zone}`;
    if (usedZones.has(zoneKey)) continue;
    const dir = cisd.dir;
    const now = confirm.time + ctx.chartSec;
    const want = dir === 1 ? "Bullish" : "Bearish";
    const against = dir === 1 ? "Bearish" : "Bullish";
    if (ctx.itf?.at(now) !== want) continue;
    if (ctx.htf?.at(now) === against) continue;

    const sweepSide = dir === 1 ? -1 : 1;
    const known = [
      ...timeLevels(bars, confirm.time, bars[s]!.time, sweepSide),
      ...swingLevels(bars, s, wing, sweepSide),
    ].filter((level) => untakenSince(bars, level, s - 1, sweepSide));
    const swept = known
      .filter((level) => (dir === 1
        ? cisd.extreme < level.price && confirm.close > level.price
        : cisd.extreme > level.price && confirm.close < level.price))
      .sort((a, b) => (NAME_RANK[b.name] ?? 0) - (NAME_RANK[a.name] ?? 0))[0];
    if (!swept) continue;

    const atr = atrAt(bars, k);
    const entry = confirm.close;
    const stop = dir === 1 ? cisd.extreme - STOP_ATR * atr : cisd.extreme + STOP_ATR * atr;
    const risk = Math.abs(entry - stop);
    if (risk < MIN_RISK_ATR * atr || risk > MAX_RISK_ATR * atr) continue;

    const targetSide = dir;
    const pools = [
      ...timeLevels(bars, confirm.time, now, targetSide),
      ...swingLevels(bars, k + 1, wing, targetSide),
    ]
      .filter((level) => untakenSince(bars, level, k, targetSide))
      .filter((level) => (dir === 1 ? level.price - entry : entry - level.price) >= MIN_RR * risk)
      .sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
    const pool = pools[0];
    const target = pool ? pool.price : entry + dir * MIN_RR * risk;
    const targetName = pool ? pool.name : `${MIN_RR}R`;

    const flatAt = nyWallToUtc(nyMinuteOf(confirm.time).date, FLAT_MINUTE);
    let outcome: SignalOutcome = "open";
    let exitTime: number | null = null;
    let exitPrice: number | null = null;
    let exitIndex = bars.length - 1;
    for (let i = k + 1; i < bars.length; i += 1) {
      const bar = bars[i]!;
      if (bar.time >= flatAt) {
        outcome = "time";
        exitTime = bar.time;
        exitPrice = bar.open;
        exitIndex = i;
        break;
      }
      const stopHit = dir === 1 ? bar.low <= stop : bar.high >= stop;
      const targetHit = dir === 1 ? bar.high >= target : bar.low <= target;
      if (stopHit || targetHit) {
        outcome = stopHit ? "sl" : "tp";
        exitTime = bar.time;
        exitPrice = stopHit ? stop : target;
        exitIndex = i;
        break;
      }
    }
    const mark = exitPrice ?? bars[bars.length - 1]!.close;
    out.push({
      dir,
      zone,
      swept: swept.name,
      entryTime: confirm.time,
      entry,
      stop,
      target,
      targetName,
      outcome,
      exitTime,
      exitPrice,
      r: (dir * (mark - entry)) / risk,
    });
    usedZones.add(zoneKey);
    busyUntil = outcome === "open" ? bars.length : exitIndex;
  }
  return out;
}

function signed(r: number): string {
  const text = Math.abs(r).toFixed(1);
  return r >= 0 ? `+${text}R` : `−${text}R`;
}

function side(signal: GoldSignal): string {
  return signal.dir === 1 ? "Long" : "Short";
}

function resultText(signal: GoldSignal): string {
  if (signal.outcome === "tp") return `TP ${signed(signal.r)}`;
  if (signal.outcome === "sl") return `SL ${signed(signal.r)}`;
  if (signal.outcome === "time") return `Flat 12:00 NY ${signed(signal.r)}`;
  return `Open ${signed(signal.r)}`;
}

/** The last trades that hit TP or SL, oldest first. */
export function lastResults(signals: readonly GoldSignal[], count = HISTORY): GoldSignal[] {
  return signals.filter((signal) => signal.outcome === "tp" || signal.outcome === "sl").slice(-count);
}

function winRate(signals: readonly GoldSignal[]): string {
  const wins = signals.filter((signal) => signal.outcome === "tp").length;
  return `${Math.round((wins / signals.length) * 100)}% win`;
}

/**
 * The open trade as a native long / short position. With `history`, also the
 * last three trades that hit TP or SL, each tagged with its result.
 */
export function signalDrawCmds(signals: readonly GoldSignal[], history = true): DrawCmd[] {
  const shown = new Set<GoldSignal>(history ? lastResults(signals) : []);
  const latest = signals[signals.length - 1];
  if (latest?.outcome === "open") shown.add(latest);
  const cmds: DrawCmd[] = [];
  for (const signal of signals.filter((item) => shown.has(item))) {
    const color = signal.dir === 1 ? LONG_COLOR : SHORT_COLOR;
    cmds.push({
      kind: "position",
      t1: signal.entryTime,
      p1: signal.entry,
      color,
      dir: signal.dir,
      profitPrice: signal.target,
      stopPrice: signal.stop,
      fill: "#089981",
      stopFill: "#F23645",
      fillAlpha: 0.2,
    });
    cmds.push({
      kind: "label",
      t1: signal.entryTime,
      p1: signal.stop,
      color,
      fill: color,
      vAlign: signal.dir === 1 ? "top" : "bottom",
      text: `${side(signal)} · ${signal.zone} · Sweep ${signal.swept} · ${resultText(signal)}`,
    });
  }
  return cmds;
}

export function signalRows(signals: readonly GoldSignal[], chartSec: number, history = true): GoldHudRow[] {
  if (chartSec > 15 * 60) return [{ name: "Signal", value: "Use 1M to 15M", tone: "muted" }];
  const latest = signals[signals.length - 1];
  const rows: GoldHudRow[] = [];
  if (latest?.outcome === "open") {
    rows.push({
      name: "Signal",
      value: `${side(latest)} open · Entry ${latest.entry.toFixed(2)} · SL ${latest.stop.toFixed(2)} · TP ${latest.target.toFixed(2)}`,
      tone: latest.dir === 1 ? "bull" : "bear",
    });
  } else if (latest) {
    rows.push({ name: "Signal", value: `Waiting · last ${side(latest)} ${resultText(latest)}`, tone: "muted" });
  } else {
    rows.push({ name: "Signal", value: "Waiting for a kill zone sweep and CISD", tone: "muted" });
  }
  const recent = lastResults(signals);
  if (history && recent.length) {
    const wins = recent.filter((signal) => signal.outcome === "tp").length;
    rows.push({
      name: `Last ${recent.length}`,
      value: `${recent.map((signal) => signal.outcome.toUpperCase()).join(" · ")} · ${winRate(recent)}`,
      tone: wins * 2 > recent.length ? "bull" : wins * 2 < recent.length ? "bear" : "muted",
    });
  }
  const decided = signals.filter((signal) => signal.outcome === "tp" || signal.outcome === "sl");
  const closed = signals.filter((signal) => signal.outcome !== "open");
  if (closed.length) {
    const total = closed.reduce((sum, signal) => sum + signal.r, 0);
    const tps = decided.filter((signal) => signal.outcome === "tp").length;
    const rate = decided.length ? ` · ${winRate(decided)}` : "";
    rows.push({
      name: "Record",
      value: `${tps} TP · ${decided.length - tps} SL${rate} · ${signed(total)}`,
      tone: total >= 0 ? "bull" : "bear",
    });
  }
  return rows;
}
