import { describe, expect, it } from "vitest";
import { alignToInterval, type Bar } from "@/domain";
import { aggregateMonthBars, alignMonthBar } from "@/infrastructure/market-data/calendar-bars";
import { mongoHistoryPlan } from "@/infrastructure/market-data/cp-chart-history";

const sec = (year: number, month: number, day: number, hour = 0): number =>
  Math.floor(Date.UTC(year, month - 1, day, hour) / 1000);

describe("calendar month candles", () => {
  it("snaps 3M, 6M, and 12M onto quarter, half, and year starts", () => {
    const may = sec(2026, 5, 15, 12);
    expect(alignMonthBar(may, 1)).toBe(sec(2026, 5, 1));
    expect(alignMonthBar(may, 3)).toBe(sec(2026, 4, 1));
    expect(alignMonthBar(may, 6)).toBe(sec(2026, 1, 1));
    expect(alignMonthBar(may, 12)).toBe(sec(2026, 1, 1));
    expect(alignToInterval(may, "3M")).toBe(sec(2026, 4, 1));
    expect(alignToInterval(may, "6M")).toBe(sec(2026, 1, 1));
    expect(alignToInterval(may, "12M")).toBe(sec(2026, 1, 1));
    expect(alignToInterval(may, "1M")).toBe(sec(2026, 5, 1));
  });

  it("rolls daily bars into one quarter with the real open, high, low, and close", () => {
    const daily: Bar[] = [
      { time: sec(2026, 1, 2), open: 10, high: 12, low: 9, close: 11, volume: 1 },
      { time: sec(2026, 2, 3), open: 11, high: 15, low: 8, close: 14, volume: 2 },
      { time: sec(2026, 3, 20), open: 14, high: 16, low: 13, close: 15, volume: 3 },
      { time: sec(2026, 4, 2), open: 15, high: 18, low: 14, close: 17, volume: 4 },
    ];
    const quarters = aggregateMonthBars(daily, 3);
    expect(quarters).toEqual([
      { time: sec(2026, 1, 1), open: 10, high: 16, low: 8, close: 15, volume: 6 },
      { time: sec(2026, 4, 1), open: 15, high: 18, low: 14, close: 17, volume: 4 },
    ]);
  });

  it("asks the server for daily bars, not a 90-day epoch bucket", () => {
    expect(mongoHistoryPlan("3M")).toEqual({ timeframe: "1d", group: 1 });
    expect(mongoHistoryPlan("6M")).toEqual({ timeframe: "1d", group: 1 });
    expect(mongoHistoryPlan("12M")).toEqual({ timeframe: "1d", group: 1 });
    expect(mongoHistoryPlan("1M")).toEqual({ timeframe: "1d", group: 30 });
  });
});
