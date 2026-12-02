import { describe, expect, it } from "vitest";
import { barStepSeconds, candleCenterTime } from "@/features/chart/candle-anchor";
import { computeFractal, detectFractalsAtScale, detectWilliamsFractals, FRACTAL_DEFAULTS, markerOffsetAtr } from "@/features/fractal/runtime";
import { buildZigzagPoints, pivotLeg, zigzagDrawCmds, zigzagLabel, ZIGZAG_DEFAULTS } from "@/features/zigzag/runtime";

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
    const arrows = cmds.filter((cmd) => cmd.kind === "label");
    expect(arrows).toHaveLength(2);
    const high = arrows.find((cmd) => cmd.kind === "label" && cmd.text === "▲");
    const low = arrows.find((cmd) => cmd.kind === "label" && cmd.text === "▼");
    expect(high).toMatchObject({ t1: 150, p1: 14, align: "above", text: "▲" });
    expect(low).toMatchObject({ t1: 150, p1: 7, align: "below", text: "▼" });
  });

  it("keeps a Williams high when an older bar ties it", () => {
    const highs = [1, 2, 5, 5, 3, 2, 1];
    const bars = highs.map((high, index) => bar(index * 60, high, high - 1));
    const marks = detectWilliamsFractals(bars, 2);
    expect(marks.some((mark) => mark.kind === "high" && mark.index === 3 && mark.price === 5)).toBe(true);
    expect(detectFractalsAtScale(bars, 2).some((mark) => mark.kind === "high")).toBe(false);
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

  it("prints price and change on one line and volume under it", () => {
    const prev = { index: 0, time: 0, price: 3615.95, isHigh: false, volume: 0, projected: false };
    const point = { index: 4, time: 240, price: 3704.61, isHigh: true, volume: 185063, projected: false };
    expect(zigzagLabel(point, prev, ZIGZAG_DEFAULTS)).toBe("3704.61 (+88.66)\n185.063K");
    expect(ZIGZAG_DEFAULTS.deviationPct).toBe(1.5);
    expect(ZIGZAG_DEFAULTS.depth).toBe(5);
    const bars = [bar(0, 100, 90, 1000), bar(60, 120, 100, 2000), bar(120, 110, 95, 500)];
    const label = zigzagDrawCmds(bars, { ...ZIGZAG_DEFAULTS, depth: 2, deviationPct: 5, project: false }).find(
      (cmd) => cmd.kind === "label",
    );
    expect(label).toMatchObject({ kind: "label", p1: 120, above: true });
  });
});
