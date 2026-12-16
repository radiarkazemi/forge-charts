import { describe, expect, it } from "vitest";
import type { Bar } from "@/domain";
import { allowPrint, brokerWickRoom, candlesLeavePriceGap, closePriceGaps, clipFreshBrokerWick, emptyShadowGuard, joinLiveCandle, previousSessionBar, shadowLimit } from "@/infrastructure/market-data/tick-shadow";

function candle(open: number, high: number, low: number, close: number): Bar {
  return { time: 1_700_000_000, open, high, low, close, volume: 1 };
}

describe("live candle shadow", () => {
  it("draws a print inside a fast market and holds one that jumps past it", () => {
    const bar = candle(3760, 3770, 3750, 3764);
    const guard = emptyShadowGuard();
    expect(shadowLimit(bar)).toBeCloseTo(3.39, 1);
    expect(allowPrint(guard, bar, 3748, 10)).toBe(true);
    expect(allowPrint(guard, bar, 3900, 11)).toBe(false);
    expect(allowPrint(guard, bar, 3902, 12)).toBe(false);
    expect(allowPrint(guard, bar, 3762, 13)).toBe(true);
    expect(guard.pendingCount).toBe(0);
  });

  it("accepts a move that keeps printing and ignores a replay of the same quote", () => {
    const bar = candle(3760, 3762, 3759, 3761);
    const guard = emptyShadowGuard();
    expect(allowPrint(guard, bar, 3790, 20)).toBe(false);
    expect(allowPrint(guard, bar, 3790, 20)).toBe(false);
    expect(guard.pendingCount).toBe(1);
    expect(allowPrint(guard, bar, 3794, 21)).toBe(false);
    expect(allowPrint(guard, bar, 3798, 22)).toBe(true);
  });

  it("does not let a fresh broker bar add a shadow the live candle never traded", () => {
    const live = candle(3760, 3768, 3758, 3764);
    const broker = candle(3760, 3920, 3600, 3764);
    const next = clipFreshBrokerWick(live, broker);
    const room = brokerWickRoom(3764);
    expect(next.high).toBeCloseTo(3768 + room, 2);
    expect(next.low).toBeCloseTo(3758 - room, 2);
    expect(next.close).toBe(3764);
  });

  it("keeps a broker sweep the live 5m candle missed", () => {
    const live = candle(3700, 3708, 3696, 3704);
    const broker = candle(3700, 3752, 3690, 3704);
    const next = clipFreshBrokerWick(live, broker);
    expect(next.high).toBe(3752);
    expect(next.low).toBe(3690);
    expect(next.close).toBe(3704);
  });

  it("keeps the broker wick that joins the 1m candles", () => {
    const live = candle(4204, 4208, 4200, 4202);
    const broker = candle(4204, 4206, 4188, 4194);
    const next = clipFreshBrokerWick(live, broker);
    expect(next.low).toBe(4188);
    expect(next.high).toBe(4206);
    expect(next.close).toBe(4202);
  });

  it("does not let one print jump an oscillating candle by its whole range", () => {
    const bar = candle(4180, 4195, 4170, 4182);
    const guard = emptyShadowGuard();
    expect(allowPrint(guard, bar, 4188, 1)).toBe(true);
    expect(allowPrint(guard, bar, 4210, 2)).toBe(false);
    expect(allowPrint(guard, bar, 4196, 3)).toBe(true);
  });

  it("still drops a live wick the broker candle does not have", () => {
    const live = candle(3699, 3720, 3570, 3660);
    const broker = candle(3606, 3679, 3570, 3660);
    const next = clipFreshBrokerWick(live, broker);
    expect(next.open).toBe(3606);
    expect(next.high).toBe(3679);
    expect(next.low).toBe(3570);
  });

  it("flags a 1m price hole and leaves the daily break alone", () => {
    const prev = { time: 1_700_000_000, high: 4208, low: 4200, close: 4204 };
    const gapped = { time: prev.time + 60, high: 4190, low: 4182, close: 4186 };
    const joined = { time: prev.time + 60, high: 4202, low: 4194, close: 4198 };
    const afterBreak = { time: prev.time + 3600, high: 4190, low: 4182, close: 4186 };
    expect(candlesLeavePriceGap(prev, gapped, 60)).toBe(true);
    expect(candlesLeavePriceGap(prev, joined, 60)).toBe(false);
    expect(candlesLeavePriceGap(prev, afterBreak, 60)).toBe(false);
  });

  it("opens the next session candle where the previous one closed", () => {
    const prev = candle(3688.295, 3688.37, 3687.395, 3687.45);
    prev.time = 1_700_000_000;
    const next = candle(3685.36, 3685.46, 3685.25, 3685.32);
    next.time = prev.time + 60;
    const weekend = candle(3680, 3682, 3678, 3681);
    weekend.time = prev.time + 50 * 3600;
    const [kept, closed, later] = closePriceGaps([prev, next, weekend], 60);
    expect(kept).toMatchObject({ open: 3688.295, high: 3688.37, low: 3687.395, close: 3687.45 });
    expect(closed).toMatchObject({ open: 3687.45, high: 3687.45, low: 3685.25, close: 3685.32 });
    expect(later).toMatchObject({ open: 3680, high: 3682, low: 3678, close: 3681 });
    expect(candlesLeavePriceGap(kept!, closed!, 60)).toBe(false);
  });

  it("keeps a shortened live candle touching the one before it", () => {
    const prev = candle(3710, 3712, 3708, 3709);
    prev.time = 1_700_000_000;
    const shortened = candle(3702, 3704, 3700, 3701);
    shortened.time = prev.time + 60;
    const joined = joinLiveCandle(prev, shortened, 60);
    expect(joined.low).toBeLessThanOrEqual(prev.high);
    expect(joined.open).toBe(prev.close);
    expect(prev.low).toBe(3708);
    expect(joinLiveCandle(previousSessionBar([prev, shortened], shortened.time, 60), shortened, 60).open).toBe(3709);
  });

  it("leaves a candle that already touches, and a break, unchanged", () => {
    const prev = candle(3710, 3712, 3708, 3709);
    prev.time = 1_700_000_000;
    const touching = candle(3709, 3711, 3707, 3710);
    touching.time = prev.time + 60;
    expect(joinLiveCandle(prev, touching, 60)).toMatchObject({ open: 3709, high: 3711, low: 3707, close: 3710 });
    const afterBreak = candle(3680, 3682, 3678, 3681);
    afterBreak.time = prev.time + 4 * 3600;
    expect(previousSessionBar([prev], afterBreak.time, 60)).toBeNull();
    expect(joinLiveCandle(null, afterBreak, 60)).toMatchObject({ open: 3680, close: 3681 });
  });
});
