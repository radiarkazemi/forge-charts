import { describe, expect, it } from "vitest";
import type { ConfirmedDealingRange, OrcaBar } from "../src/features/pine/orca-runtime";
import { classifyRangeResistance, detectGoldHrlr, hrlrDrawCmds } from "../src/features/gold-forge/hrlr";
import { MULTI_TF_DR_DEFAULTS } from "../src/features/dealing-ranges/runtime";
import { goldForgeOptionsFromMap, GOLD_FORGE_DEFAULTS } from "../src/features/chart/gold-forge-indicator";

function range(): ConfirmedDealingRange {
  return {
    bullish: true,
    name: "Bullish DR",
    top: 200,
    bot: 100,
    mid: 150,
    ote618: 138.2,
    ote786: 121.4,
    t0: 1,
    t1: 2,
    confirmBar: 1,
  };
}

function bar(time: number, high: number, low: number, close: number): OrcaBar {
  return { time, open: close, high, low, close };
}

describe("HR / LR", () => {
  it("marks the profile side low resistance from discount, and the other side high resistance", () => {
    const bars = [bar(10, 145, 135, 140)];
    const pair = classifyRangeResistance(bars, range(), "Bullish");
    expect(pair.high).toMatchObject({ resistance: "LR", price: 200 });
    expect(pair.low).toMatchObject({ resistance: "HR", price: 100 });
    const cmds = hrlrDrawCmds(pair, 10);
    expect(cmds.map((cmd) => cmd.text)).toEqual(["LR", "HR"]);
  });

  it("marks a bearish run down from premium as low resistance", () => {
    const bars = [bar(10, 175, 165, 170)];
    const pair = classifyRangeResistance(bars, range(), "Bearish");
    expect(pair.low.resistance).toBe("LR");
    expect(pair.high.resistance).toBe("HR");
  });

  it("treats a chase from the wrong half as high resistance on both edges", () => {
    const bars = [bar(10, 175, 165, 170)];
    const pair = classifyRangeResistance(bars, range(), "Bullish");
    expect(pair.high.resistance).toBe("HR");
    expect(pair.low.resistance).toBe("HR");
  });

  it("blocks the low-resistance run when an unfilled opposing gap is in the path", () => {
    const bars = [
      bar(10, 190, 180, 185),
      bar(11, 175, 160, 170),
      bar(12, 168, 155, 160),
      bar(13, 150, 140, 145),
    ];
    expect(bars[2]!.high).toBeLessThan(bars[0]!.low);
    const blocked = classifyRangeResistance(bars, range(), "Bullish");
    expect(blocked.high.resistance).toBe("HR");
    expect(blocked.low.resistance).toBe("HR");

    bars.push(bar(14, 182, 150, 148));
    const cleared = classifyRangeResistance(bars, range(), "Bullish");
    expect(cleared.high.resistance).toBe("LR");
    expect(cleared.low.resistance).toBe("HR");
  });

  it("ignores a gap that is already behind price", () => {
    const bars = [
      bar(10, 130, 120, 125),
      bar(11, 128, 110, 118),
      bar(12, 116, 100, 112),
      bar(13, 148, 140, 145),
    ];
    const pair = classifyRangeResistance(bars, range(), "Bullish");
    expect(pair.high.resistance).toBe("LR");
  });

  it("uses the latest chart-timeframe range", () => {
    const points: Array<[number, number]> = [];
    for (let i = 0; i < 5; i += 1) points.push([130, 124]);
    points.push([140, 132]);
    for (let i = 0; i < 6; i += 1) points.push([120, 112]);
    points.push([110, 100]);
    for (let i = 0; i < 6; i += 1) points.push([122, 114]);
    points.push([125, 118]);
    for (let i = 0; i < 6; i += 1) points.push([122, 117]);
    points.push([118, 115]);
    for (let i = 0; i < 8; i += 1) points.push([116, 108]);
    const start = Math.floor(Date.now() / 1000) - 86_400;
    const bars = points.map(([high, low], index) => bar(start + index * 300, high, low, (high + low) / 2));
    const opts = goldForgeOptionsFromMap(new Map(Object.entries(GOLD_FORGE_DEFAULTS)));
    const withPivot = { ...opts, pivotLeft: 2, pivotRight: 2, minRangePct: 0, smartScales: false };
    const pair = detectGoldHrlr(bars, withPivot, "Bearish");
    expect(pair).toBeTruthy();
    expect(pair!.high.price).toBeGreaterThan(pair!.low.price);
    expect(pair!.high.resistance).toBe("HR");
    expect(["LR", "HR"]).toContain(pair!.low.resistance);
    expect(MULTI_TF_DR_DEFAULTS.handbook).toBe(false);
  });
});
