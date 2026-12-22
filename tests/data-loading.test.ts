import { loadNativeMarket } from "./live-market";
import { afterEach, describe, expect, it, vi } from "vitest";
import { intervalSeconds, isMarketSessionOpen, parseInterval, resampleBars, type Bar, type SymbolInfo } from "@/domain";
import { MarketDataService } from "@/application";
import type { MarketDataProvider } from "@/application";
import { alignFxSessionDailyTime } from "@/infrastructure/market-data/cp-chart-history";
import { brokerNowSec, noteBrokerTime, resetBrokerClock, setBrokerOffset } from "@/infrastructure/market-data/broker-clock";
import { alignSessionBarTime } from "@/infrastructure/market-data/broker-session";
import { adoptBrokerCandle } from "@/infrastructure/market-data/session-bars";
import { mergeSessionBars } from "@/infrastructure/market-data/session-fill";
import {
  cappedMultiMonthRange,
  clampMultiMonthRequest,
  firstHistoryPage,
  historyFetchLimit,
  historyPageReaches,
  multiMonthViewport,
} from "@/infrastructure/market-data/history-page";
import {
  aggregateBars,
  liveSecondUpdate,
  presentSecondBars,
  synthesizeFromMinuteBars,
  synthesizeSecondsFromMinute,
} from "@/infrastructure/market-data/synthesize-seconds";
import { canonicalInterval, intervalFromLabel } from "@/features/chart/tv-layers-header";
import { StaticSymbolRepository } from "@/infrastructure/symbols/static-symbol-repository";
import { TradingViewDatafeed } from "@/infrastructure/tradingview/datafeed";
import type { LibrarySymbolInfo, PeriodParams } from "@/infrastructure/tradingview/types";

const SATURDAY = Date.parse("2026-11-28T16:00:30Z");
const OPEN_SESSION = Date.parse("2026-12-02T16:00:30Z");
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); resetBrokerClock(); });

function bar(time: number, open: number, high: number, low: number, close: number, volume = 1): Bar {
  return { time, open, high, low, close, volume };
}

function assertOhlc(rows: readonly Bar[], step: number): void {
  const times = rows.map((row) => row.time);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(new Set(times).size).toBe(times.length);
  for (const row of rows) {
    expect(row.time % step).toBe(0);
    expect(row.high).toBeGreaterThanOrEqual(row.low);
    expect(row.high).toBeGreaterThanOrEqual(Math.max(row.open, row.close));
    expect(row.low).toBeLessThanOrEqual(Math.min(row.open, row.close));
  }
}

const gold: SymbolInfo = {
  ticker: "XAUUSD",
  name: "Gold Spot / U.S. Dollar",
  exchange: "FOREXCOM",
  type: "forex",
  pricePrecision: 2,
  session: "1800-1700",
  timezone: "America/New_York",
};

describe("interval parsing", () => {
  it("keeps 30 seconds distinct from 30 minutes and 1M as one month", () => {
    expect(parseInterval("30S").seconds).toBe(30);
    expect(parseInterval("30s").seconds).toBe(30);
    expect(parseInterval("30").seconds).toBe(1_800);
    expect(parseInterval("1").seconds).toBe(60);
    expect(parseInterval("1M").unit).toBe("months");
    expect(intervalSeconds("5")).toBe(300);
    expect(intervalSeconds("240")).toBe(14_400);
  });

  it("routes a 30-second menu label to seconds and a bare 30 to minutes", () => {
    expect(intervalFromLabel("30 seconds")).toBe("30S");
    expect(intervalFromLabel("30s")).toBe("30S");
    expect(intervalFromLabel("15 seconds")).toBe("15S");
    expect(canonicalInterval("30")).toBe("30");
    expect(canonicalInterval("30S")).toBe("30S");
    expect(canonicalInterval("30s")).toBe("30S");
    expect(intervalFromLabel("30 minutes")).toBe("30");
    expect(intervalFromLabel("1m")).toBe("1");
  });
});

describe("seconds history synthesized from 1m", () => {
  const parent = bar(1_700_000_040, 3460, 3470, 3450, 3466, 60);

  it("builds a 60-second path that starts at the open and ends at the close", () => {
    const seconds = synthesizeSecondsFromMinute(parent);
    expect(seconds).toHaveLength(60);
    expect(seconds[0]?.open).toBe(parent.open);
    expect(seconds[59]?.close).toBe(parent.close);
    expect(Math.max(...seconds.map((row) => row.high))).toBe(parent.high);
    expect(Math.min(...seconds.map((row) => row.low))).toBe(parent.low);
    assertOhlc(seconds, 1);
  });

  it("rolls each minute into two 30s candles whose last close is the 1m close", () => {
    const bars = synthesizeFromMinuteBars([parent], 30);
    expect(bars.map((row) => row.time)).toEqual([parent.time, parent.time + 30]);
    expect(bars[1]?.close).toBe(parent.close);
    assertOhlc(bars, 30);
  });

  it("drops seconds that have not happened and paints the live bucket at the 1m close", () => {
    const now = parent.time + 10;
    const shown = presentSecondBars([parent], 30, now);
    expect(shown.map((row) => row.time)).toEqual([parent.time]);
    expect(shown.every((row) => row.time <= now)).toBe(true);
    expect(shown[0]?.close).toBe(parent.close);
    assertOhlc(shown, 30);
  });

  it("keeps the finished 30s slice and moves only the open slice to the live close", () => {
    const now = parent.time + 40;
    const shown = presentSecondBars([parent], 30, now);
    const path = synthesizeFromMinuteBars([parent], 30);
    expect(shown).toHaveLength(2);
    expect(shown[0]).toEqual(path[0]);
    expect(shown[1]?.time).toBe(parent.time + 30);
    expect(shown[1]?.close).toBe(parent.close);
    assertOhlc(shown, 30);
  });

  it("updates the open seconds bucket to the parent close immediately", () => {
    const early = liveSecondUpdate(parent, 15, parent.time + 4, -1);
    expect(early).toHaveLength(1);
    expect(early[0]?.time).toBe(parent.time);
    expect(early[0]?.close).toBe(parent.close);
    const later = liveSecondUpdate(parent, 30, parent.time + 35, parent.time);
    expect(later[later.length - 1]?.close).toBe(parent.close);
    expect(later.every((row) => row.time <= parent.time + 35)).toBe(true);
  });

  it("aggregates OHLC without mixing buckets", () => {
    const rolled = aggregateBars(
      [bar(0, 10, 12, 9, 11, 1), bar(60, 11, 15, 8, 14, 2), bar(120, 14, 14, 13, 13, 3)],
      120,
    );
    expect(rolled).toEqual([
      bar(0, 10, 15, 8, 14, 3),
      bar(120, 14, 14, 13, 13, 3),
    ]);
  });
});

describe("session merge", () => {
  it("does not emit a candle after the current bucket", () => {
    vi.spyOn(Date, "now").mockReturnValue(SATURDAY);
    const now = Math.floor(SATURDAY / 1000);
    const step = 30;
    const wall = now - (now % step);
    const rows = mergeSessionBars(
      [bar(wall - 60, 10, 12, 9, 11), bar(wall + 90, 11, 20, 11, 19)],
      step,
    );
    expect(rows.every((row) => row.time <= wall)).toBe(true);
    expect(new Set(rows.map((row) => row.time)).size).toBe(rows.length);
    expect(rows[rows.length - 1]?.close).toBe(19);
    vi.restoreAllMocks();
  });
});

describe("history page size", () => {
  it("asks for enough 4h bars to fill the viewport and a short page for seconds", () => {
    expect(firstHistoryPage(30)).toBe(240);
    expect(firstHistoryPage(60)).toBe(400);
    expect(firstHistoryPage(300)).toBe(480);
    expect(firstHistoryPage(1_800)).toBe(400);
    expect(firstHistoryPage(14_400)).toBe(800);
    expect(firstHistoryPage(86_400)).toBe(600);
    expect(firstHistoryPage(30 * 86_400)).toBe(2_000);
    expect(firstHistoryPage(3 * 30 * 86_400)).toBe(667);
    expect(firstHistoryPage(6 * 30 * 86_400)).toBe(334);
    expect(firstHistoryPage(12 * 30 * 86_400)).toBe(167);
    expect(historyFetchLimit(300, 14_400)).toBe(800);
    expect(historyFetchLimit(12, 3 * 30 * 86_400)).toBe(667);
  });

  it("drops an older page that stops a week before the candles already on the chart", () => {
    const end = Date.parse("2026-12-13T21:23:00-05:00") / 1000;
    const lastWeek = Date.parse("2026-12-04T16:59:00-05:00") / 1000;
    const fridayClose = Date.parse("2026-12-11T16:59:00-05:00") / 1000;
    expect(historyPageReaches(lastWeek, end)).toBe(false);
    expect(historyPageReaches(fridayClose, end)).toBe(true);
    expect(historyPageReaches(end - 60, end)).toBe(true);
  });

  it("asks a monthly chart for the whole broker series", () => {
    const now = 1_800_000_000;
    expect(multiMonthViewport("3M", now)).toBeNull();
    expect(multiMonthViewport("15", now)).toBeNull();
    expect(cappedMultiMonthRange("3M", 0, now, now)).toBeNull();
    const series = clampMultiMonthRequest(3 * 30 * 86_400, 0, now, 5_000);
    expect(series.countBack).toBe(667);
    expect(series.from).toBe(0);
    const page = clampMultiMonthRequest(300, now - 86_400, now, 300);
    expect(page).toEqual({ from: now - 86_400, to: now, countBack: 300 });
  });
});

describe("timeframe cache", () => {
  it("does not let 30s history replace the real 1m or 30m candles", async () => {
    const start = 1_700_000_000;
    const minutes = Array.from({ length: 40 }, (_, i) =>
      bar(start + i * 60, 100 + i, 101 + i, 99 + i, 100.5 + i),
    );
    const seconds = minutes.flatMap((row) => [
      bar(row.time, 999, 999, 999, 999),
      bar(row.time + 30, 999, 999, 999, 999),
    ]);
    const halfHours = [bar(start, 100, 140, 99, 139.5, 40)];
    const calls: string[] = [];
    const provider: MarketDataProvider = {
      id: "fake",
      isSynthetic: false,
      supports: () => true,
      nativeIntervals: () => ["1", "30", "30S"],
      fetchBars: async (_symbol, interval) => {
        calls.push(interval);
        if (interval === "30S") return seconds;
        if (interval === "1") return minutes;
        if (interval === "30") return halfHours;
        return [];
      },
      subscribeBars: () => () => undefined,
    };
    const service = new MarketDataService([provider], { warn: () => undefined });
    const range = { from: start, to: start + 40 * 60, countBack: 40 };
    await service.fetchHistory(gold, "1", range);
    await service.fetchHistory(gold, "30S", { ...range, to: range.to + 30 });
    const again = await service.fetchHistory(gold, "1", { ...range, to: range.to + 40 });
    expect(again.bars.some((row) => row.close === 999)).toBe(false);
    expect(again.bars[again.bars.length - 1]?.close).toBe(minutes[minutes.length - 1]?.close);
    expect(calls.filter((interval) => interval === "1").length).toBeGreaterThanOrEqual(1);

    const half = await service.fetchHistory(gold, "30", { from: start, to: start + 3_600, countBack: 10 });
    expect(half.bars.some((row) => row.close === 999)).toBe(false);
    expect(half.bars[half.bars.length - 1]?.close).toBe(139.5);
  });
});

describe("chart history and the live candle", () => {
  const librarySymbol = {
    ticker: "FOREXCOM:XAUUSD",
    name: "XAUUSD",
    exchange: "FOREXCOM",
    type: "forex",
    session: "1800-1700",
    timezone: "America/New_York",
    minmov: 1,
    pricescale: 100,
    has_intraday: true,
    has_seconds: true,
    description: "Gold",
    format: "price",
  } as LibrarySymbolInfo;

  function feed(history: Bar[], live: { push: (bar: Bar) => void }) {
    const provider: MarketDataProvider = {
      id: "fake",
      isSynthetic: false,
      supports: () => true,
      nativeIntervals: () => ["1", "30S"],
      fetchBars: async () => history,
      subscribeBars: (_symbol, _interval, onBar) => {
        live.push = onBar;
        return () => undefined;
      },
    };
    return new TradingViewDatafeed(
      new MarketDataService([provider], { warn: () => undefined }),
      new StaticSymbolRepository(),
    );
  }

  function load(datafeed: TradingViewDatafeed, resolution: string, to: number): Promise<Bar[]> {
    const params = { from: 0, to, countBack: 50, firstDataRequest: true } as PeriodParams;
    return new Promise((resolve, reject) => {
      datafeed.getBars(
        librarySymbol,
        resolution as never,
        params,
        (bars) => resolve(bars as unknown as Bar[]),
        (reason) => reject(new Error(reason)),
      );
    });
  }

  it("keeps the gold 4H candle on the session open so the countdown is still running", async () => {
    resetBrokerClock();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-03T10:05:00Z"));
    const now = Math.floor(Date.now() / 1000);
    const open = alignSessionBarTime(now, 14_400, 18);
    const utcFloor = now - (now % 14_400);
    expect(open).toBeLessThan(utcFloor);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(open, 3681.68, 3718.39, 3647.96, 3716.09)], live);
    const bars = await load(datafeed, "240", open + 14_400);
    expect(bars.at(-1)?.time).toBe(open * 1000);
    const left = open + 14_400 - now;
    expect(left).toBeGreaterThan(0);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "240" as never, (bar) => ticks.push(bar as unknown as Bar), "gold-4h");
    live.push(bar(open, 3681.68, 3718.39, 3647.96, 3716.2));
    expect(ticks.at(-1)?.time).toBe(open * 1000);
    expect(ticks.at(-1)?.time).not.toBe(utcFloor * 1000);
    vi.restoreAllMocks();
    resetBrokerClock();
  });

  it("does not return a candle past the current bucket", async () => {
    vi.spyOn(Date, "now").mockReturnValue(OPEN_SESSION);
    const now = Math.floor(OPEN_SESSION / 1000);
    const wall = now - (now % 30);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(wall - 60, 10, 11, 9, 10.5), bar(wall + 120, 50, 80, 40, 70)], live);
    const bars = await load(datafeed, "30S", wall + 300);
    expect(bars.length).toBeGreaterThan(0);
    expect(bars.every((row) => row.time / 1000 <= wall)).toBe(true);
    vi.restoreAllMocks();
  });

  it("walks a 30s gap so the left chart can accept the live price", async () => {
    vi.spyOn(Date, "now").mockReturnValue(OPEN_SESSION);
    const now = Math.floor(OPEN_SESSION / 1000);
    const wall = now - (now % 30);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed(
      [bar(wall - 120, 10, 11, 9, 10), bar(wall - 90, 10, 11, 9, 10.2), bar(wall - 60, 10.2, 11, 10, 10.4)],
      live,
    );
    await load(datafeed, "30S", wall + 120);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "30S" as never, (bar) => ticks.push(bar as unknown as Bar), "pane-left");
    live.push(bar(wall, 10.4, 12, 10.4, 11.5));
    const times = ticks.map((row) => row.time / 1000);
    expect(times).toContain(wall - 30);
    expect(times[times.length - 1]).toBe(wall);
    expect(ticks[ticks.length - 1]?.close).toBe(11.5);
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i]! - times[i - 1]!).toBeLessThanOrEqual(30);
    }
    vi.restoreAllMocks();
  });

  it("lets the first history page replace a tick that arrived too early", async () => {
    vi.spyOn(Date, "now").mockReturnValue(OPEN_SESSION);
    const now = Math.floor(OPEN_SESSION / 1000);
    const wall = now - (now % 30);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(wall - 90, 10, 11, 9, 10), bar(wall - 60, 10, 11, 9, 10.4)], live);
    const early: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "30S" as never, (bar) => early.push(bar as unknown as Bar), "early");
    live.push(bar(wall, 10, 11, 9, 11));
    expect(early[early.length - 1]?.time).toBe(wall * 1000);
    await load(datafeed, "30S", wall + 120);
    const before = early.length;
    live.push(bar(wall, 10, 12, 9, 11.25));
    const ticks = early.slice(before);
    // The chart already accepted the early candle. A later history page must
    // not walk backward — the library would ignore every price after that.
    expect(ticks.every((row) => row.time / 1000 >= wall)).toBe(true);
    expect(ticks[ticks.length - 1]?.time).toBe(wall * 1000);
    expect(ticks[ticks.length - 1]?.close).toBe(11.25);
    vi.restoreAllMocks();
  });

  it("keeps daily ticks on the same UTC trading-day label required by Charting Library", async () => {
    const clock = Date.parse("2026-11-26T07:40:00Z");
    vi.spyOn(Date, "now").mockReturnValue(clock);
    const sessionOpen = alignFxSessionDailyTime(Math.floor(clock / 1000), 18);
    const utcMidnight = Math.floor(clock / 1000) - (Math.floor(clock / 1000) % 86_400);
    expect(sessionOpen).not.toBe(utcMidnight);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(sessionOpen, 3560, 3580, 3550, 3570)], live);
    await load(datafeed, "1D", sessionOpen + 86_400);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1D" as never, (bar) => ticks.push(bar as unknown as Bar), "daily");
    live.push(bar(sessionOpen, 3560, 3582, 3550, 3573.6));
    live.push(bar(utcMidnight, 3573.6, 3574, 3573, 3574.2));
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.every((row) => row.time === utcMidnight * 1000)).toBe(true);
    expect(ticks[ticks.length - 1]?.close).toBe(3574.2);
    expect(ticks[ticks.length - 1]?.open).toBe(3560);
    vi.restoreAllMocks();
  });

  it("paints a late quote on the open candle instead of an older one", async () => {
    vi.spyOn(Date, "now").mockReturnValue(OPEN_SESSION);
    const now = Math.floor(OPEN_SESSION / 1000);
    const wall = now - (now % 60);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(wall, 3460, 3462, 3458, 3461)], live);
    await load(datafeed, "1", wall + 120);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1" as never, (bar) => ticks.push(bar as unknown as Bar), "one-minute");
    live.push(bar(wall - 60, 3450, 3455, 3440, 3452));
    expect(ticks).toHaveLength(1);
    expect(ticks[0]?.time).toBe(wall * 1000);
    expect(ticks[0]?.close).toBe(3452);
    expect(ticks[0]?.open).toBe(3460);
    expect(ticks[0]?.high).toBeGreaterThanOrEqual(3462);
    expect(ticks[0]?.low).toBeLessThanOrEqual(3452);
    vi.restoreAllMocks();
  });

  it("replaces a spike wick when the broker candle for that bucket arrives", async () => {
    const wednesday = Date.parse("2026-12-02T16:00:30Z");
    vi.spyOn(Date, "now").mockReturnValue(wednesday);
    const now = Math.floor(wednesday / 1000);
    const wall = now - (now % 60);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(wall, 3606, 3679, 3570, 3660)], live);
    await load(datafeed, "1", wall + 120);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1" as never, (bar) => ticks.push(bar as unknown as Bar), "spike");
    live.push(bar(wall, 3699, 3720, 3570, 3660));
    live.push(bar(wall, 3606, 3679, 3570, 3660));
    const last = ticks[ticks.length - 1];
    expect(last?.time).toBe(wall * 1000);
    expect(ticks.every((row) => row.time === wall * 1000)).toBe(true);
    expect(last?.open).toBe(3606);
    expect(last?.high).toBe(3679);
    expect(last?.low).toBe(3570);
    expect(last?.close).toBe(3660);
    vi.restoreAllMocks();
  });

  it("keeps a quote two minutes ahead on the current candle", async () => {
    const wednesday = Date.parse("2026-12-02T16:00:30Z");
    vi.spyOn(Date, "now").mockReturnValue(wednesday);
    const now = Math.floor(wednesday / 1000);
    const wall = now - (now % 60);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(wall, 100, 102, 99, 101)], live);
    await load(datafeed, "1", wall + 180);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1" as never, (bar) => ticks.push(bar as unknown as Bar), "ahead");
    live.push(bar(wall + 120, 100, 500, 90, 110));
    expect(ticks).toHaveLength(1);
    expect(ticks[0]?.time).toBe(wall * 1000);
    expect(ticks[0]?.close).toBe(110);
    expect(ticks[0]?.high).toBe(110);
    expect(ticks[0]?.open).toBe(100);
    vi.restoreAllMocks();
  });

  it("does not open the next minute while the broker minute still has time", async () => {
    // Computer clock is 8 seconds fast: local 16:00:08, broker still at 16:00:00.
    const local = Date.parse("2026-12-02T16:00:08Z");
    vi.spyOn(Date, "now").mockReturnValue(local);
    setBrokerOffset(-8);
    const now = Math.floor(local / 1000);
    const brokerMinute = brokerNowSec(local) - (brokerNowSec(local) % 60);
    expect(brokerMinute + 60 - brokerNowSec(local)).toBe(60);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(brokerMinute, 100, 102, 99, 101)], live);
    await load(datafeed, "1", brokerMinute + 180);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1" as never, (bar) => ticks.push(bar as unknown as Bar), "clock");
    live.push(bar(brokerMinute + 60, 101, 130, 101, 120));
    expect(ticks).toHaveLength(1);
    expect(ticks[0]?.time).toBe(brokerMinute * 1000);
    expect(ticks[0]?.close).toBe(120);
    expect(ticks[0]?.high).toBe(120);
    resetBrokerClock();
    vi.restoreAllMocks();
  });

  it("ignores a candle-open stamp when learning the broker clock", () => {
    resetBrokerClock();
    setBrokerOffset(0);
    noteBrokerTime(1_700_000_040, 1_700_000_048_000);
    expect(brokerNowSec(1_700_000_048_000)).toBe(1_700_000_048);
    noteBrokerTime(1_700_000_043.5, 1_700_000_048_000);
    expect(brokerNowSec(1_700_000_048_000)).toBeLessThan(1_700_000_048);
    resetBrokerClock();
  });

  it("drops a live wick the broker candle does not have", () => {
    const live = bar(1_700_000_000, 3699, 3720, 3570, 3660);
    const broker = bar(1_700_000_000, 3606, 3679, 3570, 3660);
    const next = adoptBrokerCandle(live, broker);
    expect(next.open).toBe(3606);
    expect(next.high).toBe(3679);
    expect(next.low).toBe(3570);
    expect(next.close).toBe(3660);
  });

  it("does not collapse the forming candle when a quote is a single price", () => {
    const live = bar(1_700_000_000, 3766, 3768, 3758, 3756);
    const quote = bar(1_700_000_000, 3756, 3756, 3756, 3756);
    const next = adoptBrokerCandle(live, quote);
    expect(next.open).toBe(3766);
    expect(next.high).toBe(3768);
    expect(next.low).toBe(3756);
    expect(next.close).toBe(3756);
  });

  it("keeps the broker range on the forming candle when a tick arrives", async () => {
    const wednesday = Date.parse("2026-12-02T16:00:30Z");
    vi.spyOn(Date, "now").mockReturnValue(wednesday);
    setBrokerOffset(0);
    const now = Math.floor(wednesday / 1000);
    const wall = now - (now % 60);
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(wall, 3766, 3768, 3758, 3762)], live);
    await load(datafeed, "1", wall + 120);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1" as never, (row) => ticks.push(row as unknown as Bar), "smooth");
    live.push(bar(wall, 3756, 3756, 3756, 3756));
    const last = ticks[ticks.length - 1];
    expect(last?.time).toBe(wall * 1000);
    expect(last?.open).toBe(3766);
    expect(last?.high).toBe(3768);
    expect(last?.low).toBe(3756);
    expect(last?.close).toBe(3756);
    resetBrokerClock();
    vi.restoreAllMocks();
  });

  it("reloads history when a closed candle does not match the broker bar", async () => {
    const wednesday = Date.parse("2026-12-02T16:01:10Z");
    vi.spyOn(Date, "now").mockReturnValue(wednesday);
    setBrokerOffset(0);
    const now = Math.floor(wednesday / 1000);
    const wall = now - (now % 60);
    const closed = wall - 60;
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed([bar(closed, 100, 110, 90, 105)], live);
    await load(datafeed, "1", wall + 120);
    const ticks: Bar[] = [];
    datafeed.subscribeBars(librarySymbol, "1" as never, (row) => ticks.push(row as unknown as Bar), "drift");
    const reloaded = new Promise<string>((resolve) => {
      datafeed.onHistoryGap((gap) => resolve(gap.resolution));
    });
    vi.useFakeTimers();
    live.push(bar(wall, 105, 108, 104, 107));
    await vi.advanceTimersByTimeAsync(1_200); // new candle has actually reached the widget
    expect(ticks.at(-1)?.time).toBe(wall * 1000);
    live.push(bar(closed, 100, 140, 80, 105));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await reloaded).toBe("1");
    resetBrokerClock();
    vi.restoreAllMocks();
  });

  it("reloads 15m history when an older candle is missing the broker high", async () => {
    const at = Date.parse("2026-12-09T21:16:00Z");
    vi.spyOn(Date, "now").mockReturnValue(at);
    setBrokerOffset(0);
    const now = Math.floor(at / 1000);
    const wall = now - (now % 900);
    const spike = wall - 4 * 3_600;
    const live = { push: (_bar: Bar) => undefined };
    const datafeed = feed(
      [bar(spike, 3785.84, 3800, 3770, 3790), bar(wall, 3790, 3794, 3788, 3792)],
      live,
    );
    await load(datafeed, "15", wall + 120);
    datafeed.subscribeBars(librarySymbol, "15" as never, () => undefined, "spike15");
    const reloaded = new Promise<string>((resolve) => {
      datafeed.onHistoryGap((gap) => resolve(gap.resolution));
    });
    live.push(bar(spike, 3785.84, 3854.33, 3770, 3790));
    expect(await reloaded).toBe("15");
    resetBrokerClock();
    vi.restoreAllMocks();
  });
});

describe("FOREXCOM native gold history", () => {
  async function load(interval: string, limit: number): Promise<Bar[]> {
    return loadNativeMarket("XAUUSD", interval, limit);
  }

  function problems(rows: readonly Bar[], step: number, label: string): string[] {
    const issues: string[] = [];
    if (rows.length < 10) issues.push(`${label}: only ${rows.length} bars`);
    const now = Math.floor(Date.now() / 1000);
    let previous = 0;
    for (const row of rows) {
      if (!(row.high >= row.low && row.high >= row.open && row.high >= row.close && row.low <= row.open && row.low <= row.close)) {
        issues.push(`${label}: broken OHLC at ${row.time} o${row.open} h${row.high} l${row.low} c${row.close}`);
      }
      if (row.close < 500 || row.close > 20_000) issues.push(`${label}: gold close ${row.close} at ${row.time}`);
      if ((step === 14_400 ? alignSessionBarTime(row.time, step, 18) !== row.time : row.time % step !== 0)) issues.push(`${label}: ${row.time} is off the ${step}s grid`);
      if (previous && row.time <= previous) issues.push(`${label}: time went backwards at ${row.time}`);
      if (row.time > now + step) issues.push(`${label}: future bar ${row.time}`);
      previous = row.time;
    }
    const last = rows[rows.length - 1];
    if (last && isMarketSessionOpen(gold, now * 1000) && now - last.time > step * 3) {
      issues.push(`${label}: last bar is ${now - last.time}s behind the clock`);
    }
    return issues;
  }

  it("serves a fresh, ordered, OHLC-valid gold series for 1m, 5m, 30m, 1h and 4h", async () => {
    vi.restoreAllMocks();
    const [one, five, thirty, hour, four] = await Promise.all([
      load("1", 600),
      load("5", 80),
      load("30", 48),
      load("60", 48),
      load("240", 40),
    ]);
    const issues = [
      ...problems(one, 60, "1m"),
      ...problems(five, 300, "5m"),
      ...problems(thirty, 1_800, "30m"),
      ...problems(hour, 3_600, "1h"),
      ...problems(four, 14_400, "4h"),
    ];
    const complete = (rows: readonly Bar[], step: number) => rows.filter((row) =>
      row.time + step <= (one.at(-1)?.time ?? 0) && row.time + step <= Math.floor(Date.now() / 1000) && row.time >= (one[0]?.time ?? Infinity));
    for (const [rows, step, label] of [
      [five, 300, "5m"], [thirty, 1_800, "30m"], [hour, 3_600, "1h"], [four, 14_400, "4h"],
    ] as const) {
      let checked = 0;
      for (const bucket of complete(rows, step)) {
        const inside = one.filter((row) => row.time >= bucket.time && row.time < bucket.time + step);
        if (inside.length !== step / 60) continue;
        checked++;
        const expected = {
          open: inside[0]!.open, high: Math.max(...inside.map(row => row.high)),
          low: Math.min(...inside.map(row => row.low)), close: inside.at(-1)!.close,
        };
        for (const key of ["open", "high", "low", "close"] as const) {
          if (Math.abs(expected[key] - bucket[key]) > 0.001) {
            issues.push(`${label} ${key}: ${bucket[key]} vs exact M1 roll ${expected[key]} at ${bucket.time}`);
          }
        }
      }
      if (!checked) issues.push(`${label}: no fully covered closed bar to compare`);
    }
    let previous = one[0]?.time ?? 0;
    for (const row of one.slice(1)) {
      let missing = 0;
      for (let t = previous + 60; t < row.time && missing < 3; t += 60) {
        if (isMarketSessionOpen(gold, t * 1000)) missing++;
      }
      if (missing >= 3) issues.push(`1m hole of ${row.time - previous}s before ${row.time}`);
      previous = row.time;
    }
    expect(issues).toEqual([]);
  });
});

describe("resample", () => {
  it("rolls five 1m candles into one 5m candle", () => {
    const start = 1_700_000_100;
    const minutes = [0, 1, 2, 3, 4].map((i) => bar(start + i * 60, 10 + i, 20, 5, 12 + i, 1));
    const rolled = resampleBars(minutes, 300);
    expect(rolled).toEqual([bar(start, 10, 20, 5, 16, 5)]);
  });
});
