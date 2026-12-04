import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import { detectGoldHrlr, hrlrDrawCmds } from "../src/features/gold-forge/hrlr";
import { detectGoldLiquidity } from "../src/features/gold-forge/liquidity";
import { alignFxSessionDailyTime } from "../src/infrastructure/market-data/cp-chart-history";

function bar(time: number, high: number, low: number, close: number): OrcaBar {
  return { time, open: close, high, low, close };
}

/** Daily pivot width is 3. Peaks sit far enough apart to each be one swing. */
function peaked(peaks: Array<{ index: number; high?: number; low?: number; close?: number }>): OrcaBar[] {
  const last = Math.max(...peaks.map((peak) => peak.index)) + 4;
  const rows: OrcaBar[] = [];
  for (let index = 0; index < last; index += 1) {
    const peak = peaks.find((item) => item.index === index);
    rows.push(bar(1_700_000_000 + index * 86_400, peak?.high ?? 10, peak?.low ?? 6, peak?.close ?? 8));
  }
  return rows;
}

describe("HRLR and LRLR", () => {
  it("marks a lower high that never reaches the previous high as LRLR", () => {
    const bars = peaked([
      { index: 3, high: 20 },
      { index: 10, high: 16 },
    ]);
    const marks = detectGoldHrlr(bars, "1D");
    const lowResistance = marks.filter((mark) => mark.kind === "LRLR" && mark.side === "buy");
    expect(lowResistance.some((mark) => mark.price === 16)).toBe(true);
    expect(lowResistance.some((mark) => mark.price === 20)).toBe(false);
  });

  it("marks a higher low that turns before the previous low as LRLR", () => {
    const bars = peaked([
      { index: 3, low: 1 },
      { index: 10, low: 3 },
    ]);
    const marks = detectGoldHrlr(bars, "1D");
    expect(marks.some((mark) => mark.kind === "LRLR" && mark.side === "sell" && mark.price === 3)).toBe(true);
  });

  it("marks a sweep that closes back as HRLR, and leaves a continuation unmarked", () => {
    const swept = peaked([
      { index: 3, high: 20, close: 8 },
      { index: 10, high: 22, close: 8 },
    ]);
    const sweptMarks = detectGoldHrlr(swept, "1D");
    expect(sweptMarks.some((mark) => mark.kind === "HRLR" && mark.price === 22)).toBe(true);
    expect(sweptMarks.some((mark) => mark.kind === "LRLR" && mark.price === 22)).toBe(false);

    const continued = peaked([
      { index: 3, high: 20, close: 8 },
      { index: 10, high: 24, close: 22 },
      { index: 11, high: 12, close: 21 },
      { index: 12, high: 12, close: 21 },
    ]);
    const continuedMarks = detectGoldHrlr(continued, "1D");
    expect(continuedMarks.some((mark) => mark.kind === "HRLR")).toBe(false);
  });

  it("draws both names", () => {
    const cmds = hrlrDrawCmds([
      { kind: "HRLR", side: "buy", price: 10, time: 1 },
      { kind: "LRLR", side: "sell", price: 4, time: 2 },
    ]);
    expect(cmds.map((cmd) => cmd.text)).toEqual(["HRLR", "LRLR"]);
  });
});

describe("handbook liquidity levels", () => {
  it("uses the previous completed week, not the week still forming", () => {
    const open = alignFxSessionDailyTime(1_796_376_600, 18);
    let cursor = open;
    const dayOpens: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      dayOpens.unshift(cursor);
      cursor = alignFxSessionDailyTime(cursor - 12 * 3600, 18);
    }
    const forming = new Set(dayOpens.slice(-3));
    const bars: OrcaBar[] = [];
    for (const day of dayOpens) {
      const weekHigh = forming.has(day) ? 2200 : 2300;
      const weekLow = forming.has(day) ? 1850 : 1700;
      bars.push(bar(day, weekHigh, weekLow, 2000));
      bars.push(bar(day + 3600, weekHigh - 10, weekLow + 10, 2000));
    }
    const map = detectGoldLiquidity(bars, "60", 18, null);
    const weekHigh = map.levels.find((level) => level.names.includes("PWH"));
    const weekLow = map.levels.find((level) => level.names.includes("PWL"));
    expect(weekHigh?.price).toBe(2300);
    expect(weekLow?.price).toBe(1700);
    expect(map.levels.some((level) => level.names.includes("PWH") && level.price === 2200)).toBe(false);
  });

  it("keeps the previous completed Asia high and low", () => {
    const probe = 1_796_400_000;
    let asia = probe;
    for (let i = 0; i < 48; i += 1) {
      const clock = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(asia * 1000));
      const hour = Number(clock.find((part) => part.type === "hour")?.value);
      if (hour === 21) break;
      asia += 3600;
    }
    const bars: OrcaBar[] = [];
    for (let step = 0; step < 8; step += 1) {
      const time = asia + step * 3600;
      const high = step === 1 ? 2222 : 2000;
      const low = step === 2 ? 1888 : 1950;
      bars.push(bar(time, high, low, 1980));
    }
    const map = detectGoldLiquidity(bars, "60", 18, null);
    const high = map.levels.find((level) => level.names.includes("Asia High"));
    const low = map.levels.find((level) => level.names.includes("Asia Low"));
    expect(high?.price).toBe(2222);
    expect(low?.price).toBe(1888);
  });
});
