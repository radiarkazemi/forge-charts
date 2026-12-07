import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import {
  arrayDrawCmds,
  detectCisd,
  detectGoldArrays,
  detectOrderBlocks,
  goldFlowFrom,
  holdingOrderBlocks,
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

describe("order blocks on the Dec 4 gold session", () => {
  const bars = fixture();
  const blocks = detectOrderBlocks(bars);

  it("finds the six supply blocks under the 3789.9 highs", () => {
    const supply = blocks.filter((block) => block.dir === -1).map((block) => nyTime(block.t0));
    expect(supply).toEqual(expect.arrayContaining(["14:20", "15:00", "15:15", "15:35", "15:45", "15:55"]));
  });

  it("confirms each block with a close past its whole candle", () => {
    for (const block of blocks) {
      const close = bars[block.confirmIndex]!.close;
      if (block.dir === 1) expect(close).toBeGreaterThan(block.hi);
      else expect(close).toBeLessThan(block.lo);
      expect(block.confirmIndex - block.index).toBeLessThanOrEqual(13);
    }
  });

  it("drops every supply block once the 16:35 close goes above them", () => {
    const holding = holdingOrderBlocks(bars, blocks);
    expect(holding.some((block) => block.dir === -1)).toBe(false);
    for (const block of holding) {
      expect(bars.slice(block.confirmIndex + 1).every((item) => item.close >= block.lo)).toBe(true);
    }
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

  it("draws only single order blocks and the two CISD levels, without chains", () => {
    expect(arrays.blocks.map((block) => nyTime(block.t0))).toEqual(["16:40", "16:25"]);
    for (const [index, block] of arrays.blocks.entries()) {
      for (const other of arrays.blocks.slice(index + 1)) {
        if (other.dir === block.dir) expect(other.lo > block.hi || other.hi < block.lo).toBe(true);
      }
    }
    const labels = cmds.map((cmd) => cmd.text).filter(Boolean);
    expect(labels.filter((text) => text === "OB+")).toHaveLength(1);
    expect(labels.filter((text) => text === "IOF+")).toEqual(["IOF+"]);
    expect(arrays.iof.map((block) => nyTime(block.t0))).toEqual(["16:25"]);
    expect(labels.some((text) => /Demand|Supply|broken/.test(text!))).toBe(false);
    expect(labels.filter((text) => text === "CISD+" || text === "CISD−")).toHaveLength(2);
    expect(cmds.length).toBeLessThanOrEqual(24);
  });

  it("puts the latest CISD in the table", () => {
    expect(goldFlowFrom(arrays)).toEqual({ delivery: { dir: 1, price: 3786.36 } });
  });
});

describe("a CISD stays when its order block is the IOF price pulls back to", () => {
  it("keeps the earlier CISD and draws that order block after a later shift", () => {
    const rows: Array<[number, number, number, number]> = [
      [110, 111, 100, 101],
      [101, 102, 98, 99],
      [99, 100, 96, 97],
      [97, 98, 95, 96],
      [96, 97, 94, 95],
      [104, 119, 103.05, 118],
      [118, 118.5, 100, 101],
    ];
    const bars: OrcaBar[] = rows.map((row, index) => bar(1_700_000_000 + index * 300, row[0], row[1], row[2], row[3]));
    const push = (open: number, high: number, low: number, close: number) => {
      bars.push(bar(bars[bars.length - 1]!.time + 300, open, high, low, close));
    };
    for (let i = 0; i < 75; i += 1) {
      const base = 100 + (i % 3);
      push(base, base + 1, base - 1, base - 0.4);
    }
    push(106, 109, 105, 108);
    push(108, 108.4, 102, 104);
    push(108, 112, 107, 105);

    expect(detectCisd(bars, 5).some((level) => level.dir === -1 && level.price === 106)).toBe(true);
    const arrays = detectGoldArrays(bars, "5");
    expect(arrays.cisd.some((level) => level.dir === -1 && level.price === 104)).toBe(true);
    expect(arrays.iof.filter((block) => block.dir === -1)).toEqual([
      expect.objectContaining({ lo: 103.05, hi: 119 }),
    ]);
    const labels = arrayDrawCmds(arrays, bars[bars.length - 1]!.time).map((cmd) => cmd.text);
    expect(labels).toContain("IOF−");
    expect(labels).toContain("CISD−");
  });
});
