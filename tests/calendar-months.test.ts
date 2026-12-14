import { describe, expect, it } from "vitest";
import { alignToInterval, type Bar } from "@/domain";
import { aggregateMonthBars, alignMonthBar, chartPeriodOpen } from "@/infrastructure/market-data/calendar-bars";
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

  it("places session-open daily and monthly bars on the trading day", () => {
    const day = 86_400;
    const month = 2_592_000;
    // Gold FOREXCOM: 22:00 UTC is 18:00 EDT, 23:00 UTC is 18:00 EST.
    expect(chartPeriodOpen(sec(2026, 6, 30, 22), month)).toBe(sec(2026, 7, 1));
    expect(chartPeriodOpen(sec(2026, 8, 2, 22), month)).toBe(sec(2026, 8, 1));
    expect(chartPeriodOpen(sec(2026, 8, 31, 22), month)).toBe(sec(2026, 9, 1));
    expect(chartPeriodOpen(sec(2026, 9, 30, 22), month)).toBe(sec(2026, 10, 1));
    expect(chartPeriodOpen(sec(2026, 11, 1, 23), month)).toBe(sec(2026, 11, 1));
    expect(chartPeriodOpen(sec(2026, 11, 30, 23), month)).toBe(sec(2026, 12, 1));
    // Sunday 18:00 EST is Monday's session.
    expect(chartPeriodOpen(sec(2026, 12, 13, 23), day)).toBe(sec(2026, 12, 14));
    // Thursday 18:00 EST is Friday.
    expect(chartPeriodOpen(sec(2026, 12, 10, 23), day)).toBe(sec(2026, 12, 11));
    // Weekly stamp is the Sunday evening open; the week starts Monday.
    expect(chartPeriodOpen(sec(2026, 12, 13, 23), day * 7)).toBe(sec(2026, 12, 14));
    // Midnight UTC is already the trading day. Intraday stamps stay put.
    expect(chartPeriodOpen(sec(2026, 7, 1), day)).toBe(sec(2026, 7, 1));
    expect(chartPeriodOpen(sec(2026, 6, 30, 22), 300)).toBe(sec(2026, 6, 30, 22));
  });

  it("rolls a June 30 session-open month into the third quarter", () => {
    const july = {
      time: sec(2026, 6, 30, 22),
      open: 4007.41,
      high: 4100,
      low: 3990,
      close: 4043.21,
      volume: 1,
    };
    expect(aggregateMonthBars([july], 3)).toEqual([
      { ...july, time: sec(2026, 7, 1) },
    ]);
  });

  it("asks the server for daily bars, not a 90-day epoch bucket", () => {
    expect(mongoHistoryPlan("3M")).toEqual({ timeframe: "1d", group: 1 });
    expect(mongoHistoryPlan("6M")).toEqual({ timeframe: "1d", group: 1 });
    expect(mongoHistoryPlan("12M")).toEqual({ timeframe: "1d", group: 1 });
    expect(mongoHistoryPlan("1M")).toEqual({ timeframe: "1d", group: 30 });
  });
});
