import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import {
  arrayDrawCmds,
  chainLabel,
  chainOrderBlocks,
  detectCisd,
  detectGoldArrays,
  detectOrderBlocks,
  goldFlowFrom,
} from "../src/features/gold-forge/arrays";

function bar(time: number, open: number, high: number, low: number, close: number): OrcaBar {
  return { time, open, high, low, close };
}

function fixture(): OrcaBar[] {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/gold-5m-dec04.json", import.meta.url), "utf8")) as {
    bars: number[][];
  };
  return raw.bars.map(([time, open, high, low, close]) => bar(time!, open!, high!, low!, close!));
}

function nyTime(time: number): string {
  return new Date(time * 1000).toLocaleTimeString("en-GB", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
  });
}

describe("FVG, IFVG, and BPR", () => {
  it("keeps one open bullish gap and drops it after a wick trades through", () => {
    const bars = [
      bar(1, 100, 101, 99, 100),
      bar(2, 101, 112, 101, 111),
      bar(3, 111, 113, 108, 112),
      bar(4, 112, 114, 110, 113),
    ];
    const open = detectGoldArrays(bars, "5").zones;
    expect(open.find((zone) => zone.kind === "FVG" && zone.dir === 1)).toMatchObject({ lo: 101, hi: 108 });

    bars.push(bar(5, 112, 113, 100, 110));
    const filled = detectGoldArrays(bars, "5").zones;
    expect(filled.some((zone) => zone.kind === "FVG" || zone.kind === "IFVG")).toBe(false);
  });

  it("turns a gap into one inversion when a later close goes through it", () => {
    const bars = [
      bar(1, 100, 101, 99, 100),
      bar(2, 101, 112, 101, 111),
      bar(3, 111, 113, 108, 112),
      bar(4, 112, 114, 110, 113),
      bar(5, 110, 111, 98, 99),
    ];
    const zones = detectGoldArrays(bars, "5").zones;
    expect(zones.find((zone) => zone.kind === "IFVG")).toMatchObject({ dir: -1, lo: 101, hi: 108 });
    bars.push(bar(6, 100, 116, 99, 115));
    expect(detectGoldArrays(bars, "5").zones.some((zone) => zone.kind === "IFVG")).toBe(false);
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
    const balance = detectGoldArrays(bars, "5").zones.find((zone) => zone.kind === "BPR");
    expect(balance).toBeTruthy();
    expect(balance!.lo).toBeGreaterThanOrEqual(101);
    expect(balance!.hi).toBeLessThanOrEqual(108);
  });
});

describe("order block chains on the Dec 4 gold session", () => {
  const bars = fixture();
  const chains = chainOrderBlocks(bars, detectOrderBlocks(bars));

  it("finds the six-block supply chain under the 3789.9 highs and its break at 16:35", () => {
    const supply = chains.find((chain) => chain.dir === -1 && nyTime(chain.t0) === "14:20");
    expect(supply).toBeTruthy();
    expect(supply!.members.map((member) => nyTime(member.t0)).sort()).toEqual([
      "14:20",
      "15:00",
      "15:15",
      "15:35",
      "15:45",
      "15:55",
    ]);
    expect(supply!.hi).toBe(3789.875);
    expect(nyTime(supply!.brokenAt!)).toBe("16:35");
    const breakBar = bars.find((item) => item.time === supply!.brokenAt)!;
    expect(breakBar.close).toBeGreaterThan(supply!.hi);
    for (const item of bars) {
      if (item.time <= supply!.members[supply!.members.length - 1]!.t0 || item.time >= supply!.brokenAt!) continue;
      expect(item.close).toBeLessThanOrEqual(supply!.hi);
    }
  });

  it("keeps the five-block demand chain under the range as holding", () => {
    const demand = chains.find((chain) => chain.dir === 1 && nyTime(chain.t0) === "14:30");
    expect(demand).toBeTruthy();
    expect(demand!.members).toHaveLength(5);
    expect(demand!.lo).toBe(3776.555);
    expect(demand!.brokenAt).toBeNull();
    const firstConfirm = Math.min(...demand!.members.map((member) => member.confirmIndex));
    expect(bars.slice(firstConfirm + 1).every((item) => item.close >= demand!.lo)).toBe(true);
  });

  it("confirms each block with a close past its whole candle", () => {
    for (const block of detectOrderBlocks(bars)) {
      const close = bars[block.confirmIndex]!.close;
      if (block.dir === 1) expect(close).toBeGreaterThan(block.hi);
      else expect(close).toBeLessThan(block.lo);
      expect(block.confirmIndex - block.index).toBeLessThanOrEqual(13);
    }
  });

  it("clears an old supply block once price closes above it", () => {
    const old = chains.find((chain) => chain.dir === -1 && nyTime(chain.t0) === "12:20");
    expect(old?.brokenAt).not.toBeNull();
  });
});

describe("CISD on the Dec 4 gold session", () => {
  const bars = fixture();
  const levels = detectCisd(bars, 5);

  it("uses the open of the first candle of the turning run", () => {
    const bearish = levels.find((level) => level.dir === -1 && nyTime(level.t1) === "16:00");
    expect(bearish).toMatchObject({ price: 3783.845 });
    expect(nyTime(bearish!.t0)).toBe("15:55");
    const bullish = levels.find((level) => level.dir === 1 && nyTime(level.t1) === "16:30");
    expect(bullish).toMatchObject({ price: 3786.36 });
    expect(nyTime(bullish!.t0)).toBe("16:00");
    for (const level of levels) {
      const confirm = bars.find((item) => item.time === level.t1)!;
      const first = bars.find((item) => item.time === level.t0)!;
      expect(first.open).toBe(level.price);
      if (level.dir === 1) expect(confirm.close).toBeGreaterThan(level.price);
      else expect(confirm.close).toBeLessThan(level.price);
    }
  });

  it("prints no bearish CISD at the 14:20 top, because the whole rally was up closes", () => {
    expect(levels.some((level) => level.dir === -1 && nyTime(level.t0) >= "13:45" && nyTime(level.t0) <= "14:20")).toBe(false);
  });
});

describe("what Gold Forge draws for the Dec 4 session", () => {
  const bars = fixture();
  const arrays = detectGoldArrays(bars, "5");
  const cmds = arrayDrawCmds(arrays, bars[bars.length - 1]!.time);

  it("draws the holding demand chain, the broken supply chain, and both CISD levels", () => {
    expect(arrays.chains.map(chainLabel)).toContain("Demand ×5");
    expect(arrays.chains.filter((chain) => chain.dir === 1).length).toBeLessThanOrEqual(2);
    expect(arrays.broken && chainLabel(arrays.broken)).toBe("Supply ×6");
    expect(cmds.some((cmd) => cmd.text === "Supply ×6 broken")).toBe(true);
    expect(cmds.filter((cmd) => cmd.text === "CISD+" || cmd.text === "CISD−")).toHaveLength(2);
    expect(cmds.length).toBeLessThanOrEqual(24);
  });

  it("fills the table with delivery and order blocks", () => {
    const flow = goldFlowFrom(arrays);
    expect(flow.delivery).toEqual({ dir: 1, price: 3786.36 });
    expect(flow.demand).toBe("Demand ×5");
    expect(flow.broken).toBe("Supply ×6 broken");
  });
});
