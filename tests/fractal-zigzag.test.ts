import { describe, expect, it } from "vitest";
import { barStepSeconds, candleCenterTime } from "@/features/chart/candle-anchor";
import { arrowTriangle, computeFractal, detectFractalsAtScale, FRACTAL_DEFAULTS, markerOffsetAtr } from "@/features/fractal/runtime";
import { buildZigzagPoints, pivotLeg, ZIGZAG_DEFAULTS } from "@/features/zigzag/runtime";

function bar(time: number, high: number, low: number, volume = 1) {
  return { time, open: (high + low) / 2, high, low, close: (high + low) / 2, volume };
}

describe("fractal marks on the candle", () => {
  it("puts H and L on the wick at the middle of that candle", () => {
    const bars = [
      bar(0, 10, 8),
      bar(60, 11, 9),
      bar(120, 14, 7),
      bar(180, 12, 9),
      bar(240, 11, 8),
    ];
    const high = detectFractalsAtScale(bars, 1).find((marker) => marker.kind === "high");
    const low = detectFractalsAtScale(bars, 1).find((marker) => marker.kind === "low");
    expect(high).toMatchObject({ time: 120, price: 14 });
    expect(low).toMatchObject({ time: 120, price: 7 });

    const cmds = computeFractal(bars, {
      ...FRACTAL_DEFAULTS,
      periods: 1,
      smartScales: false,
      offsetAtr: 0.15,
      displayMode: 0,
    });
    const letters = cmds.filter((cmd) => cmd.kind === "label");
    expect(letters.map((cmd) => cmd.p1).sort((a, b) => a - b)).toEqual([7, 14]);
    expect(letters.every((cmd) => cmd.t1 === 150)).toBe(true);
    expect(markerOffsetAtr(0.15)).toBe(0);
  });

  it("ignores a weekend gap when finding the candle center", () => {
    const bars = [bar(0, 1, 0), bar(60, 1, 0), bar(120, 1, 0), bar(120 + 86_400 * 2, 1, 0)];
    expect(barStepSeconds(bars)).toBe(60);
    expect(candleCenterTime(bars, 2)).toBe(150);
  });

  it("centers the Williams arrow on the candle high or low", () => {
    const bars = [
      bar(0, 10, 8),
      bar(60, 11, 9),
      bar(120, 14, 7),
      bar(180, 12, 9),
      bar(240, 11, 8),
    ];
    const cmds = computeFractal(bars, {
      ...FRACTAL_DEFAULTS,
      periods: 1,
      smartScales: false,
      offsetAtr: 0,
      displayMode: 3,
    });
    const triangles = cmds.filter((cmd) => cmd.kind === "triangle");
    expect(triangles).toHaveLength(2);
    for (const cmd of triangles) {
      if (cmd.kind !== "triangle") continue;
      const time = cmd.points.reduce((sum, point) => sum + point.time, 0) / 3;
      const price = cmd.points.reduce((sum, point) => sum + point.price, 0) / 3;
      expect(time).toBe(150);
      expect(price === 14 || price === 7).toBe(true);
    }
    const down = arrowTriangle(150, 14, 60, 1, -1);
    expect(down.reduce((sum, point) => sum + point.price, 0) / 3).toBeCloseTo(14);
    expect(down.reduce((sum, point) => sum + point.time, 0) / 3).toBe(150);
    expect(down[2]!.price).toBeLessThan(14);
  });
});

describe("zigzag", () => {
  it("uses half the pivot legs, rounded down", () => {
    expect(pivotLeg(10)).toBe(5);
    expect(pivotLeg(2)).toBe(1);
  });

  it("keeps a reversal past the deviation and dashes the unconfirmed leg", () => {
    const bars = [bar(0, 100, 100), bar(60, 110, 110), bar(120, 100, 100), bar(180, 90, 90), bar(240, 100, 100)];
    const points = buildZigzagPoints(bars, { ...ZIGZAG_DEFAULTS, depth: 2, deviationPct: 5, project: true });
    expect(points.map((point) => [point.price, point.projected])).toEqual([
      [110, false],
      [90, false],
      [100, true],
    ]);
  });

  it("matches the TradingView swing fixture", () => {
    const highs = [105, 104, 102, 104, 107, 110, 109, 108, 109, 112, 114, 112, 110, 108, 109, 110];
    const lows = [103, 102, 100, 102, 105, 108, 107, 106, 107, 110, 112, 110, 108, 106, 107, 108];
    const bars = highs.map((high, index) => bar(index * 86_400, high, lows[index]!));
    const points = buildZigzagPoints(bars, { ...ZIGZAG_DEFAULTS, depth: 4, deviationPct: 5, project: false });
    expect(points.map((point) => [point.index, point.price, point.isHigh])).toEqual([
      [2, 100, false],
      [10, 114, true],
      [13, 106, false],
    ]);
  });
});
