import { describe, expect, it } from "vitest";
import { isMarketSessionOpen, type Bar, type SymbolInfo } from "@/domain";
import { repairRevertedCloses } from "@/infrastructure/market-data/candle-repair";
import { presentCandleSeries } from "@/infrastructure/market-data/candle-series";
import { dropClosedSessionBars } from "@/infrastructure/market-data/session-fill";
import { packLibrarySessionJson } from "@/infrastructure/tradingview/pack-session";

function bar(time: number, open: number, high: number, low: number, close: number, volume = 1): Bar {
  return { time, open, high, low, close, volume };
}

function at(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

const gold: SymbolInfo = {
  ticker: "XAUUSD",
  name: "Gold",
  exchange: "FOREXCOM",
  type: "forex",
  pricePrecision: 2,
  session: "1800-1700",
  timezone: "America/New_York",
};

const iranGold: SymbolInfo = {
  ticker: "G18",
  name: "گرم طلا ۱۸",
  exchange: "IRAN",
  type: "commodity",
  pricePrecision: 0,
  session: "0900-2200:1234567",
  timezone: "Asia/Tehran",
};

const tse: SymbolInfo = {
  ticker: "فولاد",
  name: "فولاد",
  exchange: "TSE",
  type: "stock",
  pricePrecision: 0,
  session: "0900-1230:71234",
  timezone: "Asia/Tehran",
};

const crypto: SymbolInfo = {
  ticker: "BTCUSDT",
  name: "Bitcoin",
  exchange: "BINANCE",
  type: "crypto",
  pricePrecision: 2,
  session: "24x7",
  timezone: "Etc/UTC",
};

function assertOrderedOhlc(rows: readonly Bar[]): void {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    expect(row.high).toBeGreaterThanOrEqual(row.low);
    expect(row.high).toBeGreaterThanOrEqual(Math.max(row.open, row.close));
    expect(row.low).toBeLessThanOrEqual(Math.min(row.open, row.close));
    expect(Number.isFinite(row.time)).toBe(true);
    if (i > 0) expect(row.time).toBeGreaterThan(rows[i - 1]!.time);
  }
}

describe("closed market does not grow candles", () => {
  const fridayOpen = at("2026-11-27T21:00:00Z"); // 16:00 New York
  const fridayClose = at("2026-11-27T22:00:00Z"); // 17:00 New York
  const saturday = at("2026-11-28T16:00:00Z");
  const sundayMorning = at("2026-11-29T08:50:00Z");
  const sundayOpen = at("2026-11-29T23:30:00Z"); // 18:30 New York

  it("knows the metal session across the weekend", () => {
    expect(isMarketSessionOpen(gold, fridayOpen * 1000)).toBe(true);
    expect(isMarketSessionOpen(gold, fridayClose * 1000)).toBe(false);
    expect(isMarketSessionOpen(gold, saturday * 1000)).toBe(false);
    expect(isMarketSessionOpen(gold, sundayMorning * 1000)).toBe(false);
    expect(isMarketSessionOpen(gold, sundayOpen * 1000)).toBe(true);
    expect(isMarketSessionOpen(crypto, sundayMorning * 1000)).toBe(true);
  });

  it("adds no gold candle between Friday and the Sunday open", () => {
    const shown = presentCandleSeries(
      gold,
      "60",
      [bar(fridayOpen, 4100, 4110, 4090, 4105), bar(sundayOpen, 4106, 4112, 4101, 4110)],
      3600,
    );
    expect(shown.map((row) => row.time)).toEqual([fridayOpen, sundayOpen - (sundayOpen % 3600)]);
    assertOrderedOhlc(shown);
  });

  it("drops a Sunday daily and a Saturday hour from gold, and keeps crypto", () => {
    const rows = [
      bar(fridayOpen, 4100, 4120, 4090, 4110),
      bar(saturday, 4110, 4110, 4110, 4110),
      bar(sundayMorning, 4112, 4115, 4111, 4114),
    ];
    const shown = presentCandleSeries(gold, "60", rows, 3600);
    expect(shown.map((row) => row.time)).toEqual([fridayOpen]);
    expect(dropClosedSessionBars(crypto, rows)).toHaveLength(3);
    assertOrderedOhlc(shown);
  });

  it("keeps every in-session gold print and refuses a future Sunday bar", () => {
    const series = presentCandleSeries(
      gold,
      "60",
      [
        bar(fridayOpen - 3600, 4090, 4100, 4080, 4095),
        bar(fridayOpen, 4095, 4110, 4092, 4108),
        bar(sundayMorning, 4108, 4108, 4108, 4108),
      ],
      3600,
    );
    expect(series.at(-1)?.time).toBe(fridayOpen);
    expect(series.every((row) => row.time <= fridayOpen)).toBe(true);
    assertOrderedOhlc(series);
  });

  it("leaves Iran gold, Tehran stocks, and bitcoin on their own sessions", () => {
    const sundayNoonTehran = at("2026-11-29T08:30:00Z");
    const sundayNightTehran = at("2026-11-29T19:30:00Z");
    const saturdayMorningTehran = at("2026-11-28T06:30:00Z");
    const fridayTehran = at("2026-11-27T07:00:00Z");
    expect(isMarketSessionOpen(iranGold, sundayNoonTehran * 1000)).toBe(true);
    expect(isMarketSessionOpen(iranGold, sundayNightTehran * 1000)).toBe(false);
    expect(dropClosedSessionBars(iranGold, [bar(sundayNoonTehran, 100, 101, 99, 100), bar(sundayNightTehran, 100, 100, 100, 100)]).map((row) => row.time)).toEqual([
      sundayNoonTehran,
    ]);
    expect(isMarketSessionOpen(tse, saturdayMorningTehran * 1000)).toBe(true);
    expect(isMarketSessionOpen(tse, fridayTehran * 1000)).toBe(false);
    const tseShown = presentCandleSeries(
      tse,
      "60",
      [bar(saturdayMorningTehran, 10, 11, 9, 10), bar(fridayTehran, 10, 10, 10, 10)],
      3600,
    );
    expect(tseShown.map((row) => row.time)).toEqual([saturdayMorningTehran, fridayTehran]);
    expect(isMarketSessionOpen(crypto, sundayNoonTehran * 1000)).toBe(true);
  });

  it("closes a one-minute hole with the previous close and leaves the weekend open", () => {
    const minute = at("2026-12-14T10:17:00Z");
    const shown = presentCandleSeries(
      gold,
      "1",
      [
        bar(minute, 3688.295, 3688.37, 3687.395, 3687.45),
        bar(minute + 60, 3685.36, 3685.46, 3685.25, 3685.32),
        bar(minute + 50 * 3600, 3680, 3682, 3678, 3681),
      ],
      60,
    );
    expect(shown[1]).toMatchObject({ open: 3687.45, high: 3687.45, low: 3685.25, close: 3685.32 });
    expect(shown[2]).toMatchObject({ open: 3680, high: 3682, low: 3678, close: 3681 });
    expect(shown).toHaveLength(3);
  });

  it("does not draw the last gold price across a missing afternoon", () => {
    const before = at("2026-11-26T19:25:00Z");
    const after = at("2026-11-26T23:00:00Z");
    const shown = presentCandleSeries(
      gold,
      "5",
      [bar(before, 3565, 3566.89, 3565.75, 3566.51), bar(after, 3566.51, 3566.88, 3563.05, 3566.02)],
      300,
    );
    expect(shown.map((row) => row.time)).toEqual([before, after]);
  });

  it("keeps the FX session on a saved layout", () => {
    const saved = JSON.stringify({ session: "1800-1700:123456", cash: "0900-1230" });
    expect(packLibrarySessionJson(saved)).toBe(saved);
    const layout = {
      charts: [
        { panes: [{ sources: [{ state: { symbol: "FOREXCOM:XAUUSD", session: "24x7" } }] }] },
        { panes: [{ sources: [{ state: { symbol: "BINANCE:BTCUSDT", session: "24x7" } }] }] },
      ],
    };
    const packed = JSON.parse(packLibrarySessionJson(JSON.stringify(layout))) as {
      charts: Array<{ panes: Array<{ sources: Array<{ state: { session: string } }> }> }>;
    };
    expect(packed.charts[0]?.panes[0]?.sources[0]?.state.session).toBe("1800-1700:23456");
    expect(packed.charts[1]?.panes[0]?.sources[0]?.state.session).toBe("24x7");
    const dowLayout = {
      charts: [
        { panes: [{ sources: [{ state: { symbol: "FOREXCOM:US30", session: "1700-1700:123456" } }] }] },
        { panes: [{ sources: [{ state: { symbol: "PEPPERSTONE:US30", session: "1800-1700:123456" } }] }] },
      ],
    };
    const dowPacked = JSON.parse(packLibrarySessionJson(JSON.stringify(dowLayout))) as {
      charts: Array<{ panes: Array<{ sources: Array<{ state: { session: string } }> }> }>;
    };
    expect(dowPacked.charts[0]?.panes[0]?.sources[0]?.state.session).toBe("1700-1700:23456");
    expect(dowPacked.charts[1]?.panes[0]?.sources[0]?.state.session).toBe("1800-1700:23456");
  });

  it("opens a saved 3M chart on the daily candles", () => {
    const layout = {
      charts: [
        {
          panes: [{ sources: [{ state: { interval: "3M", symbol: "FOREXCOM:XAUUSD" } }] }],
          timeScale: { m_barSpacing: 0.02, m_rightOffset: 9000, weights: { type: "computed" } },
        },
      ],
    };
    const packed = JSON.parse(packLibrarySessionJson(JSON.stringify(layout))) as {
      charts: Array<{
        panes: Array<{ sources: Array<{ state: { interval: string } }> }>;
        timeScale: { m_barSpacing: number; m_rightOffset: number; weights?: unknown };
      }>;
    };
    expect(packed.charts[0]?.panes[0]?.sources[0]?.state.interval).toBe("1D");
    expect(packed.charts[0]?.timeScale).toEqual({ m_barSpacing: 6, m_rightOffset: 10 });
  });
});

describe("index 4h session candle", () => {
  const dow: SymbolInfo = {
    ticker: "US30",
    name: "US 30",
    exchange: "FOREXCOM",
    type: "index",
    pricePrecision: 2,
    session: "1700-1700",
    timezone: "America/New_York",
  };

  it("keeps the 17:00 New York hour, because that is when the FOREXCOM day opens", () => {
    const afternoon = at("2026-12-10T18:00:00Z");
    const sessionOpen = at("2026-12-10T22:00:00Z");
    const night = at("2026-12-11T02:00:00Z");
    const breakHour = at("2026-12-10T22:30:00Z");
    const shown = presentCandleSeries(
      dow,
      "240",
      [
        bar(afternoon, 49101.8, 49497.8, 49037.8, 49351.3),
        bar(sessionOpen, 49351.3, 49361.3, 48979.8, 49078.3),
        bar(night, 49078.3, 49120, 49010, 49090),
      ],
      14_400,
    );
    expect(shown.map((row) => row.time)).toEqual([afternoon, sessionOpen, night]);
    const minutes = presentCandleSeries(
      dow,
      "60",
      [
        bar(afternoon, 49101, 49200, 49050, 49180),
        bar(breakHour, 49180, 49180, 49180, 49180),
        bar(night, 49078, 49120, 49010, 49090),
      ],
      3600,
    );
    expect(minutes.map((row) => row.time)).toEqual([afternoon, sessionOpen, night]);
  });
});

describe("false gold prints", () => {
  it("drops a close the next session rejects and keeps a real wick", () => {
    const friday = at("2026-12-04T21:58:00Z");
    const rows = repairRevertedCloses([
      bar(friday - 60, 3820, 3821.3, 3819.2, 3820.1),
      bar(friday, 3820, 3821.3, 3783.3, 3783.3),
      bar(friday + 2 * 86400, 3820.8, 3833.5, 3819.5, 3832.8),
    ]);
    expect(rows[1]?.close).toBeCloseTo(3820, 1);
    expect(rows[1]?.low).toBeCloseTo(3820, 1);
    expect(rows[1]?.high).toBeCloseTo(3821.3, 1);
    const wick = repairRevertedCloses([
      bar(friday - 60, 3820, 3821, 3819, 3820),
      bar(friday, 3820, 3821, 3783, 3819),
      bar(friday + 60, 3819, 3822, 3818, 3821),
    ]);
    expect(wick[1]?.low).toBe(3783);
    expect(wick[1]?.close).toBe(3819);
  });

  it("keeps a move the next candle continues", () => {
    const t = at("2026-12-07T01:10:00Z");
    const rows = repairRevertedCloses([
      bar(t - 300, 3821, 3823, 3812, 3813),
      bar(t, 3813, 3814.3, 3781.7, 3790.5),
      bar(t + 300, 3790.5, 3804, 3786, 3802),
    ]);
    expect(rows[1]?.low).toBeCloseTo(3781.7, 1);
    expect(rows[1]?.close).toBeCloseTo(3790.5, 1);
  });

  it("does not draw the rejected close on the gold chart", () => {
    const friday = at("2026-12-04T21:58:00Z");
    const shown = presentCandleSeries(
      gold,
      "1",
      [
        bar(friday - 60, 3820, 3821.3, 3819.2, 3820.1),
        bar(friday, 3820, 3821.3, 3783.3, 3783.3),
        bar(at("2026-12-06T23:10:00Z"), 3820.8, 3833.5, 3819.5, 3832.8),
      ],
      60,
    );
    const bad = shown.find((row) => row.time === friday);
    expect(bad?.low).toBeGreaterThan(3810);
    expect(bad?.close).toBeGreaterThan(3810);
  });
});
