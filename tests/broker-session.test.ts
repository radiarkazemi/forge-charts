import { describe, expect, it } from "vitest";
import { aggregateSessionBars, alignSessionBarTime, brokerIntradayOpenHour } from "@/infrastructure/market-data/broker-session";
import { StaticSymbolRepository } from "@/infrastructure/symbols/static-symbol-repository";

function utc(y: number, m: number, d: number, hh: number, mm = 0): number {
  return Math.floor(Date.UTC(y, m - 1, d, hh, mm) / 1000);
}

describe("broker session 4H", () => {
  it("puts FOREXCOM gold on 18:00 New York, not the UTC floor", () => {
    const ts = utc(2026, 12, 2, 7, 30);
    expect(alignSessionBarTime(ts, 4 * 3600, 18)).toBe(utc(2026, 12, 2, 7, 0));
    expect(Math.floor(ts / (4 * 3600)) * (4 * 3600)).toBe(utc(2026, 12, 2, 4, 0));
  });

  it("puts OANDA gold on 17:00 New York", () => {
    const ts = utc(2026, 12, 2, 7, 30);
    expect(alignSessionBarTime(ts, 4 * 3600, 17)).toBe(utc(2026, 12, 2, 6, 0));
  });

  it("keeps the summer session on the same New York hour", () => {
    const ts = utc(2026, 7, 2, 23, 30);
    expect(alignSessionBarTime(ts, 4 * 3600, 18)).toBe(utc(2026, 7, 2, 22, 0));
  });

  it("rolls four clock hours into the session candle", () => {
    const start = utc(2026, 12, 2, 7, 0);
    const bars = [0, 1, 2, 3].map((h) => ({
      time: start + h * 3600,
      open: 10 + h,
      high: 20 + h,
      low: 5 + h,
      close: 15 + h,
      volume: 1,
    }));
    const [bar] = aggregateSessionBars(bars, 4 * 3600, 18);
    expect(bar).toMatchObject({ time: start, open: 10, high: 23, low: 5, close: 18, volume: 4 });
  });

  it("picks the measured open hour per broker", () => {
    expect(brokerIntradayOpenHour("FOREXCOM", "XAUUSD")).toBe(18);
    expect(brokerIntradayOpenHour("FXPRO", "XAGUSD")).toBe(18);
    expect(brokerIntradayOpenHour("OANDA", "XAUUSD")).toBe(17);
    expect(brokerIntradayOpenHour("PEPPERSTONE", "EURUSD")).toBe(17);
    expect(brokerIntradayOpenHour("FOREXCOM", "USOIL")).toBeNull();
    expect(brokerIntradayOpenHour("PEPPERSTONE", "NAS100")).toBe(18);
    expect(brokerIntradayOpenHour("FOREXCOM", "US30")).toBe(17);
    const symbols = new StaticSymbolRepository();
    expect(symbols.findByTicker("US30", "FOREXCOM")?.session).toBe("1700-1700:123456");
    expect(symbols.findByTicker("XAUUSD", "FOREXCOM")?.session).toBe("1800-1700:123456");
    expect(symbols.findByTicker("US30", "PEPPERSTONE")?.session).toBe("1800-1700:123456");
    expect(brokerIntradayOpenHour("BINANCE", "BTCUSDT")).toBeNull();
    expect(brokerIntradayOpenHour("IRAN", "G18")).toBeNull();
  });
});
