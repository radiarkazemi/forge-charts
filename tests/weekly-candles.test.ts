import { describe, expect, it } from "vitest";
import { aggregateWeekBars, chartPeriodOpen, seriesStampIsStale } from "@/infrastructure/market-data/calendar-bars";
import type { Bar } from "@/domain";

const sec = (year: number, month: number, day: number, hour = 0): number =>
  Math.floor(Date.UTC(year, month - 1, day, hour) / 1000);

const bar = (time: number, open: number, high: number, low: number, close: number): Bar => ({
  time,
  open,
  high,
  low,
  close,
  volume: 0,
});

describe("trading-week candles", () => {
  it("rolls FOREXCOM gold dailies into the broker week, not a Thursday epoch bucket", () => {
    const dailies: Bar[] = [
      bar(sec(2026, 12, 3, 23), 3733.9, 3796.765, 3630.8, 3795.535),
      bar(sec(2026, 12, 6, 23), 3795.535, 3823.23, 3747.525, 3781.19),
      bar(sec(2026, 12, 7, 23), 3781.19, 3801.425, 3754.95, 3759.42),
      bar(sec(2026, 12, 8, 23), 3759.42, 3854.33, 3718.03, 3832.9),
      bar(sec(2026, 12, 9, 23), 3832.9, 3842.93, 3681.685, 3682.995),
      bar(sec(2026, 12, 10, 23), 3682.995, 3740.165, 3641.57, 3730.835),
      bar(sec(2026, 12, 13, 23), 3730.835, 3747.7, 3654.395, 3665.9),
      bar(sec(2026, 12, 14, 23), 3665.9, 3712.955, 3652.6, 3682.98),
    ];
    const weeks = aggregateWeekBars(dailies);
    const current = weeks[weeks.length - 1]!;
    const previous = weeks[weeks.length - 2]!;
    expect(current).toEqual(bar(sec(2026, 12, 14), 3730.835, 3747.7, 3652.6, 3682.98));
    expect(previous).toEqual(bar(sec(2026, 12, 7), 3795.535, 3854.33, 3641.57, 3730.835));
  });

  it("keeps a broker weekly candle's OHLC and moves Sunday 18:00 onto Monday", () => {
    const native = bar(sec(2026, 12, 13, 23), 3730.835, 3747.7, 3652.6, 3682.22);
    expect(aggregateWeekBars([native])).toEqual([{ ...native, time: sec(2026, 12, 14) }]);
    expect(chartPeriodOpen(sec(2026, 12, 14), 604_800)).toBe(sec(2026, 12, 14));
  });

  it("leaves a Binance Monday weekly candle on that Monday", () => {
    const week = bar(sec(2026, 12, 14), 47601.21, 48031.87, 43675, 45507.11);
    expect(aggregateWeekBars([week])).toEqual([week]);
  });

  it("treats the open weekly candle as current and an older week as stale", () => {
    const tuesday = sec(2026, 12, 15, 14);
    expect(seriesStampIsStale(sec(2026, 12, 13, 23), tuesday, 604_800)).toBe(false);
    expect(seriesStampIsStale(sec(2026, 12, 6, 23), tuesday, 604_800)).toBe(true);
    expect(seriesStampIsStale(tuesday - 2 * 3_600, tuesday, 900)).toBe(false);
    expect(seriesStampIsStale(tuesday - 4 * 3_600, tuesday, 900)).toBe(true);
  });
});
