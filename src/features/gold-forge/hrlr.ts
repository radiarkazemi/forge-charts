/**
 * High-resistance and low-resistance liquidity runs on the latest dealing range.
 *
 * The run with the market profile, started from the correct half of the range,
 * is low resistance when no unfilled opposing fair value gap sits between
 * price and that edge. The run against the profile is high resistance.
 * Chasing from the wrong half, or through an unfilled opposing gap, is also
 * high resistance. Both edges are labeled. A clean market shows one LR and one HR.
 */

import { computeIctConfirmedRanges, type MultiTfDealingRangesOptions } from "@/features/dealing-ranges/runtime";
import type { ConfirmedDealingRange, DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import type { MarketProfile } from "./structure";

export type Resistance = "LR" | "HR";

export interface ResistanceMark {
  readonly edge: "high" | "low";
  readonly resistance: Resistance;
  readonly price: number;
}

export interface ResistancePair {
  readonly high: ResistanceMark;
  readonly low: ResistanceMark;
}

const LR_COLOR = "#089981";
const HR_COLOR = "#F23645";

interface Gap {
  readonly opposingUp: boolean;
  readonly top: number;
  readonly bot: number;
}

function opposingGaps(bars: readonly OrcaBar[]): Gap[] {
  const gaps: Gap[] = [];
  for (let i = 2; i < bars.length; i += 1) {
    const first = bars[i - 2]!;
    const third = bars[i]!;
    if (third.low > first.high) {
      const bot = first.high;
      const top = third.low;
      const filled = bars.slice(i + 1).some((bar) => bar.low <= bot);
      if (!filled) gaps.push({ opposingUp: false, top, bot });
    } else if (third.high < first.low) {
      const top = first.low;
      const bot = third.high;
      const filled = bars.slice(i + 1).some((bar) => bar.high >= top);
      if (!filled) gaps.push({ opposingUp: true, top, bot });
    }
  }
  return gaps;
}

function pathBlocked(gaps: readonly Gap[], close: number, target: number, goingUp: boolean): boolean {
  const lower = Math.min(close, target);
  const upper = Math.max(close, target);
  return gaps.some((gap) => {
    if (goingUp !== gap.opposingUp) return false;
    return gap.bot < upper && gap.top > lower;
  });
}

function drawIsUp(profile: MarketProfile | null, range: ConfirmedDealingRange): boolean {
  if (profile === "Bullish") return true;
  if (profile === "Bearish") return false;
  return range.bullish;
}

/**
 * LR only on the profile's edge, and only from the correct half with a clear path.
 * Discount (at or below equilibrium) for a run up. Premium (at or above equilibrium) for a run down.
 */
export function classifyRangeResistance(
  bars: readonly OrcaBar[],
  range: ConfirmedDealingRange,
  profile: MarketProfile | null,
): ResistancePair {
  const close = bars.length > 0 ? bars[bars.length - 1]!.close : range.mid;
  const up = drawIsUp(profile, range);
  const gaps = opposingGaps(bars);
  const wrongHalf = up ? close > range.mid : close < range.mid;
  const blocked = pathBlocked(gaps, close, up ? range.top : range.bot, up);
  const withTrend: Resistance = wrongHalf || blocked ? "HR" : "LR";
  return {
    high: { edge: "high", resistance: up ? withTrend : "HR", price: range.top },
    low: { edge: "low", resistance: up ? "HR" : withTrend, price: range.bot },
  };
}

export function detectGoldHrlr(
  bars: readonly OrcaBar[],
  opts: MultiTfDealingRangesOptions,
  profile: MarketProfile | null,
): ResistancePair | null {
  if (bars.length < 2 || !opts.showChartTf) return null;
  const now = bars[bars.length - 1]!.time + 1;
  const ranges = computeIctConfirmedRanges(bars, opts, now);
  const range = ranges[ranges.length - 1];
  if (!range) return null;
  return classifyRangeResistance(bars, range, profile);
}

export function hrlrDrawCmds(pair: ResistancePair, lastTime: number): DrawCmd[] {
  return [pair.high, pair.low].map((mark) => {
    const color = mark.resistance === "LR" ? LR_COLOR : HR_COLOR;
    return {
      kind: "label" as const,
      t1: lastTime,
      p1: mark.price,
      color,
      fill: color,
      text: mark.resistance,
    };
  });
}
