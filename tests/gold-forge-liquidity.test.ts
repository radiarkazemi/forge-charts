import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import { detectGoldLiquidity, liquidityDrawCmds } from "../src/features/gold-forge/liquidity";
import { aggregateSessionBars, alignSessionBarTime } from "../src/infrastructure/market-data/broker-session";
import { alignFxSessionDailyTime } from "../src/infrastructure/market-data/cp-chart-history";

function hour(time: number, high: number, low: number, close: number): OrcaBar {
  return { time, open: close, high, low, close };
}

describe("Gold Forge liquidity", () => {
  it("keeps the previous session day and the previous 4H candle, and names the trend side", () => {
    const dayOpen = alignFxSessionDailyTime(1_796_376_600, 18);
    const prevOpen = alignFxSessionDailyTime(dayOpen - 12 * 3600, 18);
    const bars: OrcaBar[] = [];
    for (let time = prevOpen; time < dayOpen + 8 * 3600; time += 3600) {
      const inPreviousDay = time < dayOpen;
      const inPreviousFour = time >= dayOpen && time < dayOpen + 4 * 3600;
      const high = inPreviousDay && time === prevOpen + 5 * 3600 ? 2100 : inPreviousFour ? 2050 : 2010;
      const low = inPreviousDay && time === prevOpen + 10 * 3600 ? 1900 : inPreviousFour ? 1960 : 1975;
      bars.push(hour(time, high, low, 2000));
    }

    const map = detectGoldLiquidity(bars, "60", 18, "Bearish");
    const dailyHigh = map.levels.find((level) => level.kind === "daily" && level.side === "buy");
    const dailyLow = map.levels.find((level) => level.kind === "daily" && level.side === "sell");
    const fourHigh = map.levels.find((level) => level.kind === "4h" && level.side === "buy");
    const fourLow = map.levels.find((level) => level.kind === "4h" && level.side === "sell");

    expect(dailyHigh?.price).toBe(2100);
    expect(dailyHigh?.time).toBe(prevOpen);
    expect(dailyHigh?.role).toBe("fuel");
    expect(dailyHigh?.names).toContain("PDH");
    expect(dailyLow?.price).toBe(1900);
    expect(dailyLow?.role).toBe("draw");
    expect(dailyLow?.names).toContain("PDL");
    expect(fourHigh?.price).toBe(2050);
    expect(fourLow?.price).toBe(1960);
    expect(map.levels.some((level) => level.price === 2002 && level.kind === "daily")).toBe(false);

    const four = aggregateSessionBars(
      bars.map((bar) => ({ ...bar, volume: 0 })),
      4 * 3600,
      18,
    );
    expect(fourHigh?.price).toBe(four[four.length - 2]!.high);
    expect(fourHigh?.time).toBe(four[four.length - 2]!.time);
    expect(alignSessionBarTime(fourHigh!.time, 4 * 3600, 18)).toBe(fourHigh!.time);

    const cmds = liquidityDrawCmds(map, bars[bars.length - 1]!.time, 3600);
    expect(cmds.filter((cmd) => cmd.style === "dashed").length).toBeGreaterThanOrEqual(4);
    expect(cmds.some((cmd) => cmd.text?.includes("PDH") && cmd.text.includes("Fuel"))).toBe(true);
    expect(cmds.some((cmd) => cmd.text?.includes("PDL") && cmd.text.includes("Draw"))).toBe(true);
  });

  it("marks a wick that closes back as a sweep and takes the level off", () => {
    const dayOpen = alignFxSessionDailyTime(1_796_376_600, 18);
    const prevOpen = alignFxSessionDailyTime(dayOpen - 12 * 3600, 18);
    const bars: OrcaBar[] = [];
    for (let time = prevOpen; time < dayOpen + 8 * 3600; time += 3600) {
      const inPreviousDay = time < dayOpen;
      const inPreviousFour = time >= dayOpen && time < dayOpen + 4 * 3600;
      const high = inPreviousDay && time === prevOpen + 5 * 3600 ? 2100 : inPreviousFour ? 2050 : 2010;
      const low = inPreviousDay && time === prevOpen + 10 * 3600 ? 1900 : inPreviousFour ? 1960 : 1975;
      bars.push(hour(time, high, low, 2000));
    }
    const sweepAt = dayOpen + 7 * 3600;
    bars[bars.findIndex((bar) => bar.time === sweepAt)] = hour(sweepAt, 2060, 1975, 2040);
    const sweptFour = detectGoldLiquidity(bars, "60", 18, "Bullish");
    expect(sweptFour.levels.some((level) => level.price === 2050)).toBe(false);
    expect(sweptFour.levels.some((level) => level.price === 2100)).toBe(true);
    expect(sweptFour.event).toMatchObject({ kind: "4h", side: "buy", price: 2050, touch: "sweep" });

    bars.push(hour(dayOpen + 7 * 3600 + 1800, 2110, 1975, 2080));
    const sweptDay = detectGoldLiquidity(bars, "60", 18, "Bullish");
    expect(sweptDay.levels.some((level) => level.price === 2100)).toBe(false);
    expect(sweptDay.event).toMatchObject({ kind: "daily", side: "buy", price: 2100, touch: "sweep" });
    const cmds = liquidityDrawCmds(sweptDay, bars[bars.length - 1]!.time, 3600);
    expect(cmds.filter((cmd) => cmd.text === "Sweep · PDH")).toHaveLength(1);
  });

  it("does not invent a 4H pool on a daily chart", () => {
    const bars: OrcaBar[] = [];
    for (let i = 0; i < 5; i += 1) {
      bars.push(hour(1_700_000_000 + i * 86_400, 100 + i, 90 + i, 95 + i));
    }
    const map = detectGoldLiquidity(bars, "1D", null, null);
    expect(map.levels.every((level) => level.kind === "daily")).toBe(true);
    expect(map.levels.find((level) => level.side === "buy")).toBeUndefined();
    expect(map.levels.find((level) => level.side === "sell")?.price).toBe(93);
    expect(map.event).toMatchObject({ kind: "daily", side: "buy", price: 103, touch: "sweep" });
  });

  it("shows equal highs from nearby swings even without a higher pool", () => {
    const start = Math.floor(1_700_000_000 / 86_400) * 86_400;
    const rows: OrcaBar[] = [];
    const push = (n: number, high: number, low: number, close: number) => {
      for (let i = 0; i < n; i += 1) {
        rows.push({
          time: start + rows.length * 300,
          open: close,
          high,
          low,
          close,
        });
      }
    };
    push(6, 120, 112, 116);
    rows.push({ time: start + rows.length * 300, open: 116, high: 150, low: 114, close: 118 });
    push(8, 130, 118, 124);
    rows.push({ time: start + rows.length * 300, open: 124, high: 150.02, low: 122, close: 126 });
    push(8, 128, 116, 122);
    const map = detectGoldLiquidity(rows, "5", null, "Bullish");
    const eq = map.levels.find((level) => level.kind === "equal" && level.side === "buy");
    expect(eq?.price).toBe(150.02);
    expect(eq?.role).toBe("draw");
    expect(map.levels.some((level) => level.kind === "daily" || level.kind === "4h")).toBe(false);
  });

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
      bars.push(hour(day, weekHigh, weekLow, 2000));
      bars.push(hour(day + 3600, weekHigh - 10, weekLow + 10, 2000));
    }
    const map = detectGoldLiquidity(bars, "60", 18, null);
    expect(map.levels.find((level) => level.names.includes("PWH"))?.price).toBe(2300);
    expect(map.levels.find((level) => level.names.includes("PWL"))?.price).toBe(1700);
    expect(map.levels.some((level) => level.names.includes("PWH") && level.price === 2200)).toBe(false);
  });

  it("keeps the previous completed Asia high and low", () => {
    let asia = 1_796_400_000;
    for (let i = 0; i < 48; i += 1) {
      const clock = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(asia * 1000));
      const hourOf = Number(clock.find((part) => part.type === "hour")?.value);
      if (hourOf === 21) break;
      asia += 3600;
    }
    const bars: OrcaBar[] = [];
    for (let step = 0; step < 8; step += 1) {
      const time = asia + step * 3600;
      bars.push(hour(time, step === 1 ? 2222 : 2000, step === 2 ? 1888 : 1950, 1980));
    }
    const map = detectGoldLiquidity(bars, "60", 18, null);
    expect(map.levels.find((level) => level.names.includes("Asia High"))?.price).toBe(2222);
    expect(map.levels.find((level) => level.names.includes("Asia Low"))?.price).toBe(1888);
  });
});

describe("live gold liquidity", () => {
  it("matches the previous session day and the previous 4H candle", async () => {
    const response = await fetch(
      "https://forgechart.ir/crypto-chart/history?symbol=xauusd&interval=60&timeframe=1h&group=1&limit=240",
    );
    expect(response.ok).toBe(true);
    const body = (await response.json()) as { bars?: number[][] };
    const bars: OrcaBar[] = [];
    for (const row of body.bars ?? []) {
      const bar = {
        time: Number(row[0]) > 1e12 ? Math.floor(Number(row[0]) / 1000) : Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
      };
      if (![bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) continue;
      if (bars.length > 0 && bars[bars.length - 1]!.time === bar.time) bars[bars.length - 1] = bar;
      else bars.push(bar);
    }
    bars.sort((a, b) => a.time - b.time);
    expect(bars.length).toBeGreaterThan(40);

    const map = detectGoldLiquidity(bars, "60", 18, "Bearish");
    expect(map.levels.length).toBeGreaterThan(0);
    expect(map.levels.length).toBeLessThanOrEqual(18);

    const four = aggregateSessionBars(
      bars.map((bar) => ({ ...bar, volume: 0 })),
      4 * 3600,
      18,
    );
    const prev4 = four[four.length - 2]!;
    const forming4 = four[four.length - 1]!.time;
    for (const level of map.levels) {
      const later = bars.filter((bar) => bar.time > level.time);
      if (level.side === "buy") {
        expect(later.some((bar) => bar.high > level.price + 1e-4)).toBe(false);
      } else {
        expect(later.some((bar) => bar.low < level.price - 1e-4)).toBe(false);
      }
    }
    const buy4 = map.levels.find((level) => level.kind === "4h" && level.side === "buy");
    const sell4 = map.levels.find((level) => level.kind === "4h" && level.side === "sell");
    const fourSweptHigh = bars.some((bar) => bar.time >= forming4 && bar.high > prev4.high + 1e-4);
    const fourSweptLow = bars.some((bar) => bar.time >= forming4 && bar.low < prev4.low - 1e-4);
    if (!fourSweptHigh) expect(buy4?.price).toBe(prev4.high);
    else if (buy4) expect(buy4.price).toBeGreaterThan(prev4.high);
    if (!fourSweptLow) expect(sell4?.price).toBe(prev4.low);
    else if (sell4) expect(sell4.price).toBeLessThan(prev4.low);

    if (map.event?.touch === "sweep") {
      const candle = bars.find((bar) => bar.time === map.event!.time);
      expect(candle).toBeTruthy();
      if (map.event.side === "buy") {
        expect(candle!.high).toBeGreaterThan(map.event.price);
        expect(candle!.close).toBeLessThan(map.event.price);
      } else {
        expect(candle!.low).toBeLessThan(map.event.price);
        expect(candle!.close).toBeGreaterThan(map.event.price);
      }
    }
  }, 30_000);
});
