import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import { arrayDrawCmds, detectGoldArrays } from "../src/features/gold-forge/arrays";

function bar(time: number, open: number, high: number, low: number, close: number): OrcaBar {
  return { time, open, high, low, close };
}

describe("FVG, IFVG, BPR, and order block", () => {
  it("keeps one open bullish gap and drops it after a wick trades through", () => {
    const bars = [
      bar(1, 100, 101, 99, 100),
      bar(2, 101, 112, 101, 111),
      bar(3, 111, 113, 108, 112),
      bar(4, 112, 114, 110, 113),
    ];
    const open = detectGoldArrays(bars);
    const gap = open.find((zone) => zone.kind === "FVG" && zone.dir === 1);
    expect(gap).toMatchObject({ lo: 101, hi: 108 });
    expect(open.filter((zone) => zone.kind === "FVG")).toHaveLength(1);

    bars.push(bar(5, 112, 113, 100, 110));
    const filled = detectGoldArrays(bars);
    expect(filled.some((zone) => zone.kind === "FVG")).toBe(false);
    expect(filled.some((zone) => zone.kind === "IFVG")).toBe(false);
  });

  it("turns a gap into one inversion when a later close goes through it", () => {
    const bars = [
      bar(1, 100, 101, 99, 100),
      bar(2, 101, 112, 101, 111),
      bar(3, 111, 113, 108, 112),
      bar(4, 112, 114, 110, 113),
      bar(5, 110, 111, 98, 99),
    ];
    const zones = detectGoldArrays(bars);
    expect(zones.some((zone) => zone.kind === "FVG")).toBe(false);
    expect(zones.find((zone) => zone.kind === "IFVG")).toMatchObject({ dir: -1, lo: 101, hi: 108 });

    bars.push(bar(6, 100, 116, 99, 115));
    const mitigated = detectGoldArrays(bars);
    expect(mitigated.some((zone) => zone.kind === "IFVG")).toBe(false);
  });

  it("draws the overlap of a bullish gap and a bearish gap once", () => {
    const bars = [
      bar(1, 100, 101, 99, 100),
      bar(2, 101, 112, 101, 111),
      bar(3, 111, 114, 108, 113),
      bar(4, 113, 116, 109, 110),
      bar(5, 110, 111, 100, 101),
      bar(6, 101, 104, 100, 103),
    ];
    const zones = detectGoldArrays(bars);
    const balance = zones.find((zone) => zone.kind === "BPR");
    expect(balance).toBeTruthy();
    expect(balance!.lo).toBeGreaterThanOrEqual(101);
    expect(balance!.hi).toBeLessThanOrEqual(108);
    expect(balance!.hi).toBeGreaterThan(balance!.lo);
    expect(zones.filter((zone) => zone.kind === "FVG").some((zone) => zone.lo < balance!.hi && zone.hi > balance!.lo)).toBe(false);
    const cmds = arrayDrawCmds(zones, 6);
    expect(cmds.filter((cmd) => cmd.kind === "rect").length).toBe(zones.length);
    expect(cmds.some((cmd) => cmd.text === "BPR")).toBe(true);
  });

  it("keeps the latest unmitigated order block on a side", () => {
    const bars: OrcaBar[] = [];
    for (let i = 0; i < 6; i += 1) bars.push(bar(i + 1, 100, 101, 99, 100));
    bars.push(bar(7, 100, 100, 88, 90));
    bars.push(bar(8, 90, 90, 78, 80));
    bars.push(bar(9, 80, 96, 79, 95));
    const zones = detectGoldArrays(bars);
    const block = zones.find((zone) => zone.kind === "OB" && zone.dir === 1);
    expect(block).toMatchObject({ lo: 78, hi: 90 });
  });
});
