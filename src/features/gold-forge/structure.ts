/**
 * Gold Forge structure on the chart timeframe.
 *
 * BOS continues the current direction (close through a swing with the trend).
 * MSS is the close that shifts direction. That close is the only reason the
 * market profile changes.
 * False MSS is a shift that does not hold: a wick through the protected swing
 * that closes back inside, or a real MSS whose level is reclaimed by a close
 * before the new direction prints a continuation BOS.
 *
 * One pivot width is chosen from the chart timeframe, so each break is drawn
 * once and the user does not tune settings when they change timeframe.
 */

import { intervalSeconds } from "@/domain";
import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";

export type StructureKind = "BOS+" | "BOS-" | "MSS+" | "MSS-" | "False MSS+" | "False MSS-";
export type MarketProfile = "Bullish" | "Bearish";
export type FalseReason = "wick" | "reclaim";

export interface StructureEvent {
  readonly kind: StructureKind;
  /** Swing candle time. */
  readonly t1: number;
  /** Candle that broke or failed. */
  readonly t2: number;
  readonly price: number;
  readonly reason?: FalseReason;
}

export interface StructureResult {
  readonly events: readonly StructureEvent[];
  /** Direction after the last close. A false MSS does not leave a flipped profile. */
  readonly profile: MarketProfile | null;
}

type PendingShift = {
  readonly side: 1 | -1;
  readonly price: number;
  readonly swingTime: number;
  readonly breakIndex: number;
};

function pivotHigh(bars: readonly OrcaBar[], i: number, wing: number): number | null {
  const mid = i - wing;
  if (mid < wing || i >= bars.length) return null;
  const high = bars[mid]!.high;
  for (let j = mid - wing; j <= mid + wing; j += 1) {
    if (j === mid) continue;
    if (bars[j]!.high >= high) return null;
  }
  return high;
}

function pivotLow(bars: readonly OrcaBar[], i: number, wing: number): number | null {
  const mid = i - wing;
  if (mid < wing || i >= bars.length) return null;
  const low = bars[mid]!.low;
  for (let j = mid - wing; j <= mid + wing; j += 1) {
    if (j === mid) continue;
    if (bars[j]!.low <= low) return null;
  }
  return low;
}

/**
 * Pivot width for the chart timeframe. Lower timeframes use a wider swing so
 * noise is not a break. Daily and higher use a shorter swing so the few
 * candles still show structure.
 */
export function goldStructurePivot(interval: string): number {
  const sec = intervalSeconds(interval);
  if (sec <= 60) return 8;
  if (sec <= 60 * 60) return 5;
  if (sec <= 4 * 60 * 60) return 4;
  return 3;
}

export function detectGoldStructure(bars: readonly OrcaBar[], pivot: number): StructureResult {
  const wing = Math.max(1, Math.min(50, Math.floor(pivot)));
  const events: StructureEvent[] = [];
  if (bars.length < wing * 2 + 3) return { events, profile: null };

  let lastSH: number | null = null;
  let lastSHBar: number | null = null;
  let lastSL: number | null = null;
  let lastSLBar: number | null = null;
  let brokenSHBar: number | null = null;
  let brokenSLBar: number | null = null;
  let falseSHBar: number | null = null;
  let falseSLBar: number | null = null;
  let structureDir: -1 | 0 | 1 = 0;
  let pending: PendingShift | null = null;

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    const ph = pivotHigh(bars, i, wing);
    const pl = pivotLow(bars, i, wing);

    if (ph != null) {
      const pivotBar = i - wing;
      const unbroken = brokenSHBar == null || brokenSHBar !== lastSHBar;
      if (
        lastSH == null
        || !unbroken
        || (structureDir >= 0 && ph > lastSH)
        || (structureDir < 0 && ph < lastSH)
      ) {
        lastSH = ph;
        lastSHBar = pivotBar;
      }
    }
    if (pl != null) {
      const pivotBar = i - wing;
      const unbroken = brokenSLBar == null || brokenSLBar !== lastSLBar;
      if (
        lastSL == null
        || !unbroken
        || (structureDir <= 0 && pl < lastSL)
        || (structureDir > 0 && pl > lastSL)
      ) {
        lastSL = pl;
        lastSLBar = pivotBar;
      }
    }

    if (pending != null && i > pending.breakIndex) {
      const reclaimed = pending.side === 1 ? bar.close < pending.price : bar.close > pending.price;
      if (reclaimed) {
        events.push({
          kind: pending.side === 1 ? "False MSS+" : "False MSS-",
          t1: pending.swingTime,
          t2: bar.time,
          price: pending.price,
          reason: "reclaim",
        });
        structureDir = pending.side === 1 ? -1 : 1;
        if (pending.side === 1) brokenSHBar = null;
        else brokenSLBar = null;
        pending = null;
      }
    }

    const preStructure = structureDir;
    let bullBreak =
      lastSH != null
      && lastSHBar != null
      && lastSHBar < i
      && bar.close > lastSH
      && (brokenSHBar == null || brokenSHBar !== lastSHBar);
    let bearBreak =
      lastSL != null
      && lastSLBar != null
      && lastSLBar < i
      && bar.close < lastSL
      && (brokenSLBar == null || brokenSLBar !== lastSLBar);
    if (bullBreak && bearBreak) {
      if (bar.close >= bar.open) bearBreak = false;
      else bullBreak = false;
    }

    if (structureDir > 0 && !bearBreak && lastSL != null && lastSLBar != null && lastSLBar < i) {
      const wicked = bar.low < lastSL && bar.close >= lastSL;
      if (wicked && falseSLBar !== lastSLBar) {
        events.push({
          kind: "False MSS-",
          t1: bars[lastSLBar]!.time,
          t2: bar.time,
          price: lastSL,
          reason: "wick",
        });
        falseSLBar = lastSLBar;
      }
    }
    if (structureDir < 0 && !bullBreak && lastSH != null && lastSHBar != null && lastSHBar < i) {
      const wicked = bar.high > lastSH && bar.close <= lastSH;
      if (wicked && falseSHBar !== lastSHBar) {
        events.push({
          kind: "False MSS+",
          t1: bars[lastSHBar]!.time,
          t2: bar.time,
          price: lastSH,
          reason: "wick",
        });
        falseSHBar = lastSHBar;
      }
    }

    if (bullBreak && lastSH != null && lastSHBar != null) {
      const isMss = preStructure === -1;
      events.push({
        kind: isMss ? "MSS+" : "BOS+",
        t1: bars[lastSHBar]!.time,
        t2: bar.time,
        price: lastSH,
      });
      brokenSHBar = lastSHBar;
      structureDir = 1;
      if (isMss) {
        pending = { side: 1, price: lastSH, swingTime: bars[lastSHBar]!.time, breakIndex: i };
      } else if (pending?.side === 1) {
        pending = null;
      }
    }

    if (bearBreak && lastSL != null && lastSLBar != null) {
      const isMss = preStructure === 1;
      events.push({
        kind: isMss ? "MSS-" : "BOS-",
        t1: bars[lastSLBar]!.time,
        t2: bar.time,
        price: lastSL,
      });
      brokenSLBar = lastSLBar;
      structureDir = -1;
      if (isMss) {
        pending = { side: -1, price: lastSL, swingTime: bars[lastSLBar]!.time, breakIndex: i };
      } else if (pending?.side === -1) {
        pending = null;
      }
    }
  }

  return {
    events,
    profile: structureDir === 1 ? "Bullish" : structureDir === -1 ? "Bearish" : null,
  };
}

const STRUCTURE_COLOR: Record<StructureKind, string> = {
  "BOS+": "#2962FF",
  "BOS-": "#E53935",
  "MSS+": "#00BCD4",
  "MSS-": "#FF9800",
  "False MSS+": "#90A4AE",
  "False MSS-": "#90A4AE",
};

/** Recent marks only. The profile is computed on the full series before this cap. */
export function structureDrawCmds(events: readonly StructureEvent[], maxEvents = 60): DrawCmd[] {
  const shown = events.length > maxEvents ? events.slice(events.length - maxEvents) : events;
  return shown.map((event) => ({
    kind: "line" as const,
    t1: event.t1,
    p1: event.price,
    t2: event.t2,
    p2: event.price,
    color: STRUCTURE_COLOR[event.kind],
    width: event.kind.startsWith("MSS") ? 2 : 1,
    style: event.kind.startsWith("False") ? "dotted" as const : event.kind.startsWith("MSS") ? "dashed" as const : "solid" as const,
    text: event.kind,
  }));
}

export interface GoldProfileState {
  readonly profile: MarketProfile;
  readonly interval: string;
}

let profileState: GoldProfileState | null = null;
const profileListeners = new Set<() => void>();

export function publishGoldProfile(next: GoldProfileState | null): void {
  if (
    profileState?.profile === next?.profile
    && profileState?.interval === next?.interval
  ) {
    return;
  }
  profileState = next;
  for (const listener of profileListeners) listener();
}

export function getGoldProfile(): GoldProfileState | null {
  return profileState;
}

export function subscribeGoldProfile(listener: () => void): () => void {
  profileListeners.add(listener);
  return () => {
    profileListeners.delete(listener);
  };
}
