import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bar, BarRange } from "@/domain";
import { MarketDataService, type MarketDataProvider } from "@/application";
import { dropCopiedFlats } from "@/infrastructure/market-data/candle-series";
import { StaticSymbolRepository } from "@/infrastructure/symbols/static-symbol-repository";
import { TradingViewDatafeed } from "@/infrastructure/tradingview/datafeed";
import type { LibrarySymbolInfo, PeriodParams } from "@/infrastructure/tradingview/types";

const STEP = 900;
// Tuesday 2026-10-20 12:00 UTC, mid-session.
const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const NOW_SEC = NOW / 1000;

const gold = {
  name: "XAUUSD",
  ticker: "FOREXCOM:XAUUSD",
  exchange: "FOREXCOM",
} as LibrarySymbolInfo;

function bar(time: number, open: number, high: number, low: number, close: number): Bar {
  return { time, open, high, low, close, volume: 1 };
}

function tradedSeries(from: number, to: number): Bar[] {
  const out: Bar[] = [];
  for (let t = from; t < to; t += STEP) {
    const ny = new Date((t - 4 * 3600) * 1000);
    const day = ny.getUTCDay();
    const hour = ny.getUTCHours();
    if (day === 6 || (day === 5 && hour >= 17) || (day === 0 && hour < 18) || hour === 17) continue;
    const p = 3500 + ((t / STEP) % 40);
    out.push(bar(t, p, p + 2, p - 2, p + 1));
  }
  return out;
}

/** Newest `countBack` bars before `to`, like `/ohlc/` with `end`. Ignores `from`. */
function pagedProvider(all: Bar[], calls: BarRange[]): MarketDataProvider {
  return {
    id: "paged",
    isSynthetic: false,
    supports: () => true,
    nativeIntervals: () => ["15"],
    fetchBars: async (_symbol, _interval, range) => {
      calls.push(range);
      return all.filter((b) => b.time < range.to).slice(-Math.max(1, range.countBack));
    },
    subscribeBars: () => () => undefined,
  };
}

function getBars(datafeed: TradingViewDatafeed, params: PeriodParams): Promise<Bar[]> {
  return new Promise((resolve, reject) => {
    datafeed.getBars(
      gold,
      "15" as never,
      params,
      (bars) => resolve((bars as unknown as Bar[]).map((b) => ({ ...b, time: b.time / 1000 }))),
      (reason) => reject(new Error(reason)),
    );
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("older history pages", () => {
  it("covers the whole range the chart asked for, not only countBack bars", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const start = NOW_SEC - 40 * 86_400;
    const all = tradedSeries(start, NOW_SEC);
    const calls: BarRange[] = [];
    const datafeed = new TradingViewDatafeed(
      new MarketDataService([pagedProvider(all, calls)], { warn: () => undefined }),
      new StaticSymbolRepository(),
    );
    const to = NOW_SEC - 10 * 86_400;
    const from = to - 8 * 86_400;
    const bars = await getBars(datafeed, { from, to, countBack: 200, firstDataRequest: false });

    expect(bars[0]!.time).toBeLessThanOrEqual(from + STEP);
    const want = all.filter((b) => b.time >= from && b.time < to).map((b) => b.time);
    const got = new Set(bars.map((b) => b.time));
    expect(want.filter((t) => !got.has(t))).toEqual([]);
    expect(calls.length).toBeGreaterThan(1);
  });

  it("stops paging when the feed has nothing older", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const all = tradedSeries(NOW_SEC - 2 * 86_400, NOW_SEC);
    const calls: BarRange[] = [];
    const datafeed = new TradingViewDatafeed(
      new MarketDataService([pagedProvider(all, calls)], { warn: () => undefined }),
      new StaticSymbolRepository(),
    );
    const bars = await getBars(datafeed, {
      from: NOW_SEC - 30 * 86_400,
      to: NOW_SEC - 86_400,
      countBack: 50,
      firstDataRequest: false,
    });
    expect(bars.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThanOrEqual(8);
  });
});

describe("flat candles", () => {
  const base = 1_800_000_000;

  it("keeps one or two quiet flat candles", () => {
    const bars = [
      bar(base, 10, 11, 9, 10),
      bar(base + 300, 10, 10, 10, 10),
      bar(base + 600, 10, 10, 10, 10),
      bar(base + 900, 10, 12, 9, 11),
    ];
    expect(dropCopiedFlats(bars).map((b) => b.time)).toEqual(bars.map((b) => b.time));
  });

  it("drops a long run of one copied close", () => {
    const bars = [
      bar(base, 10, 11, 9, 10),
      bar(base + 300, 10, 10, 10, 10),
      bar(base + 600, 10, 10, 10, 10),
      bar(base + 900, 10, 10, 10, 10),
      bar(base + 1200, 10, 12, 9, 11),
      bar(base + 1500, 11, 11, 11, 11),
    ];
    expect(dropCopiedFlats(bars).map((b) => b.time)).toEqual([base, base + 1200, base + 1500]);
  });
});

describe("live stream gaps", () => {
  it("asks the pane to reload when traded candles were skipped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    let push: (b: Bar) => void = () => undefined;
    const all = tradedSeries(NOW_SEC - 86_400, NOW_SEC - 4 * STEP);
    const provider: MarketDataProvider = {
      ...pagedProvider(all, []),
      subscribeBars: (_s, _i, onBar) => {
        push = onBar;
        return () => undefined;
      },
    };
    const datafeed = new TradingViewDatafeed(
      new MarketDataService([provider], { warn: () => undefined }),
      new StaticSymbolRepository(),
    );
    const loaded = getBars(datafeed, { from: 0, to: NOW_SEC + 60, countBack: 300, firstDataRequest: true });
    await vi.runAllTimersAsync();
    await loaded;
    const gaps: string[] = [];
    datafeed.onHistoryGap((gap) => gaps.push(`${gap.ticker}|${gap.resolution}`));
    const reset = vi.fn();
    datafeed.subscribeBars(gold, "15" as never, () => undefined, "pane-0", reset);
    const wall = NOW_SEC - (NOW_SEC % STEP);
    push(bar(wall, 3500, 3502, 3499, 3501));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reset).toHaveBeenCalled();
    expect(gaps).toEqual(["FOREXCOM:XAUUSD|15"]);
    vi.useRealTimers();
  });
});
