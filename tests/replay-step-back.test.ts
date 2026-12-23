import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bar } from "@/domain";
import type { IChartingLibraryWidget } from "@/infrastructure/tradingview";
import type { TradingViewDatafeed } from "@/infrastructure/tradingview/datafeed";
import { BarReplayController } from "@/features/chart/bar-replay/bar-replay-controller";

function candle(time: number, close: number): Bar {
  return { time, open: close - 1, high: close + 1, low: close - 2, close, volume: 1 };
}

describe("replay step back", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops the played candle and reloads so play can draw it again", async () => {
    vi.stubGlobal("window", {
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
    });
    const base = 1_700_000_000 - (1_700_000_000 % 300);
    const bars = [0, 1, 2, 3, 4].map((i) => candle(base + i * 300, 100 + i));
    const cutoffs: number[] = [];
    const reloads: number[] = [];
    const ranges: Array<{ from: number; to: number }> = [];
    const picks: Array<(time: number) => void> = [];

    const chart = {
      resolution: () => "5",
      symbol: () => "FOREXCOM:XAUUSD",
      cancelSelectBar() {},
      requestSelectBar: () => new Promise<number>((resolve) => picks.push(resolve)),
      exportData: async () => ({ data: [], schema: [] }),
      resetData() {
        reloads.push(reloads.length + 1);
      },
      setVisibleRange(range: { from: number; to: number }) {
        ranges.push(range);
      },
      createShape: async () => "marker",
      removeEntity() {},
    };
    const widget = {
      activeChart: () => chart,
      resetCache() {
        reloads.push(reloads.length + 1);
      },
      applyOverrides() {},
    };
    const datafeed = {
      beginReplay() {},
      endReplay() {},
      setReplayBuffer() {},
      setReplayCutoff(time: number) {
        cutoffs.push(time);
      },
      setReplayClock() {},
      setReplayPushTarget() {},
      pushReplayBar() {},
      fetchReplayBuffer: async (_ticker: string, resolution: string) => (resolution === "5" ? bars : []),
      fetchReplayBufferBefore: async () => bars,
    };

    const controller = new BarReplayController();
    controller.attach(widget as unknown as IChartingLibraryWidget, datafeed as unknown as TradingViewDatafeed);
    await controller.enter();
    picks[0]!(bars[2]!.time);
    await until(() => controller.state.get().cursorIndex === 2);

    expect(controller.state.get().cursorIndex).toBe(2);

    await controller.stepForward();
    expect(controller.state.get().cursorIndex).toBe(3);

    const reloadsBeforeBack = reloads.length;
    await controller.stepBackward();

    expect(controller.state.get().cursorIndex).toBe(2);
    expect(cutoffs.at(-1)).toBe(bars[2]!.time);
    expect(reloads.length).toBeGreaterThan(reloadsBeforeBack);
    expect(ranges.at(-1)?.to).toBe(bars[2]!.time + 300);

    await controller.play();
    expect(controller.state.get().phase).toBe("playing");
    await controller.stepBackward();
    expect(controller.state.get().cursorIndex).toBe(2);
    expect(controller.state.get().phase).toBe("ready");
    expect(cutoffs.at(-1)).toBe(bars[2]!.time);

    await controller.stepBackward();
    expect(controller.state.get().cursorIndex).toBe(1);
    expect(cutoffs.at(-1)).toBe(bars[1]!.time);
  });

  it("keeps the replay place when the timeframe changes and ignores a stale switch", async () => {
    vi.stubGlobal("window", {
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
    });
    const base = 1_700_000_000 - (1_700_000_000 % 900);
    const five = [0, 1, 2, 3, 4, 5].map((i) => candle(base + i * 300, 100 + i));
    const fifteen = [0, 1, 2, 3].map((i) => candle(base + i * 900, 200 + i));
    const hour = [-1, 0, 1, 2].map((i) => candle(base + i * 3600, 300 + i));
    const reloads: number[] = [];
    const resolutions: string[] = [];
    let releaseFifteen: ((bars: Bar[]) => void) | null = null;

    const chart = {
      resolution: () => "5",
      symbol: () => "FOREXCOM:XAUUSD",
      cancelSelectBar() {},
      requestSelectBar: () => Promise.resolve(five[4]!.time),
      exportData: async () => ({ data: [], schema: [] }),
      resetData() {
        reloads.push(1);
      },
      setVisibleRange() {},
      createShape: async () => "marker",
      removeEntity() {},
    };
    const widget = {
      activeChart: () => chart,
      resetCache() {
        reloads.push(1);
      },
      applyOverrides() {},
    };
    const datafeed = {
      beginReplay() {},
      endReplay() {},
      setReplayBuffer(_bars: readonly Bar[], resolution?: string) {
        if (resolution) resolutions.push(resolution);
      },
      setReplayCutoff() {},
      setReplayClock() {},
      setReplayPushTarget() {},
      pushReplayBar() {},
      fetchReplayBuffer: ( _ticker: string, resolution: string ) => {
        if (resolution === "15") {
          return new Promise<Bar[]>((resolve) => {
            releaseFifteen = resolve;
          });
        }
        if (resolution === "60") return Promise.resolve(hour);
        return Promise.resolve(five);
      },
      fetchReplayBufferBefore: async () => [],
    };

    const controller = new BarReplayController();
    controller.attach(widget as unknown as IChartingLibraryWidget, datafeed as unknown as TradingViewDatafeed);
    await controller.enter();
    await until(() => controller.state.get().cursorIndex >= 0);
    const reloadsAtSelection = reloads.length;

    const stalled = controller.onResolutionChanged("15");
    const switched = controller.onResolutionChanged("60");
    await switched;
    releaseFifteen?.(fifteen);
    await stalled;

    expect(controller.state.get().resolution).toBe("60");
    expect(controller.state.get().cursorIndex).toBe(0);
    expect(resolutions.at(-1)).toBe("60");
    expect(reloads.length).toBe(reloadsAtSelection);
  });

  it("puts a drawing back on its time after the replay timeframe changes", async () => {
    vi.stubGlobal("window", {
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
    });
    const base = 1_700_000_000 - (1_700_000_000 % 900);
    const five = [0, 1, 2, 3, 4].map((i) => candle(base + i * 300, 100 + i));
    const hour = [0, 1, 2].map((i) => candle(base + i * 3600, 300 + i));
    const drawn = [{ time: five[2]!.time, price: 111 }];
    let points = drawn.map((point) => ({ ...point }));

    const chart = {
      resolution: () => "5",
      symbol: () => "FOREXCOM:US30",
      cancelSelectBar() {},
      requestSelectBar: () => Promise.resolve(five[2]!.time),
      exportData: async () => ({ data: [], schema: [] }),
      resetData() {},
      setVisibleRange() {},
      createShape: async () => "marker",
      removeEntity() {},
      getAllShapes: () => [{ id: "user-line", name: "trend_line" }],
      getShapeById: () => ({
        getPoints: () => points,
        setPoints(next: Array<{ time: number; price: number }>) {
          points = next.map((point) => ({ ...point }));
        },
        getProperties: () => ({}),
      }),
    };
    const widget = {
      activeChart: () => chart,
      resetCache() {},
      applyOverrides() {},
    };
    const datafeed = {
      beginReplay() {},
      endReplay() {},
      setReplayBuffer() {},
      setReplayCutoff() {},
      setReplayClock() {},
      setReplayPushTarget() {},
      pushReplayBar() {},
      fetchReplayBuffer: async (_ticker: string, resolution: string) => {
        if (resolution === "60") {
          points = [{ time: 1, price: 1 }];
          return hour;
        }
        return five;
      },
      fetchReplayBufferBefore: async () => [],
    };

    const controller = new BarReplayController();
    controller.attach(widget as unknown as IChartingLibraryWidget, datafeed as unknown as TradingViewDatafeed);
    await controller.enter();
    await until(() => controller.state.get().cursorIndex >= 0);
    points = drawn.map((point) => ({ ...point }));

    await controller.onResolutionChanged("60");

    expect(points).toEqual(drawn);
  });

  it("steps the other window when the selected window plays", async () => {
    vi.stubGlobal("window", {
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
    });
    const base = 1_700_000_000 - (1_700_000_000 % 300);
    const five = [0, 1, 2, 3, 4].map((i) => candle(base + i * 300, 100 + i));
    const one = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((i) =>
      candle(base + i * 60, 80 + i),
    );
    const pushed: Array<{ resolution?: string; time: number }> = [];
    const followerResets: number[] = [];

    const driver = {
      resolution: () => "5",
      symbol: () => "FOREXCOM:US30",
      cancelSelectBar() {},
      requestSelectBar: () => Promise.resolve(five[1]!.time),
      exportData: async () => ({ data: [], schema: [] }),
      resetData() {},
      setVisibleRange() {},
      createShape: async () => "marker",
      removeEntity() {},
    };
    const follower = {
      resolution: () => "1",
      symbol: () => "FOREXCOM:US30",
      resetData() {
        followerResets.push(1);
      },
      setVisibleRange() {},
      cancelSelectBar() {},
      exportData: async () => ({ data: [], schema: [] }),
      createShape: async () => "marker-2",
      removeEntity() {},
    };
    const driverWidget = {
      activeChart: () => driver,
      resetCache() {},
      applyOverrides() {},
    };
    const followerWidget = {
      activeChart: () => follower,
      resetCache() {
        followerResets.push(1);
      },
    };
    const datafeed = {
      beginReplay() {},
      endReplay() {},
      setReplayBuffer() {},
      setReplaySeries() {},
      setReplayCutoff() {},
      setReplayClock() {},
      setReplayPushTarget() {},
      pushReplayBar(bar: Bar, resolution?: string) {
        pushed.push({ resolution, time: bar.time });
      },
      fetchReplayBuffer: async (_ticker: string, resolution: string) => (resolution === "1" ? one : five),
      fetchReplayBufferBefore: async () => [],
    };

    const controller = new BarReplayController();
    controller.registerPane(0, driverWidget as unknown as IChartingLibraryWidget);
    controller.registerPane(1, followerWidget as unknown as IChartingLibraryWidget);
    controller.attach(driverWidget as unknown as IChartingLibraryWidget, datafeed as unknown as TradingViewDatafeed);
    await controller.enter();
    await until(() => controller.state.get().cursorIndex >= 0);
    expect(followerResets.length).toBeGreaterThan(0);

    pushed.length = 0;
    await controller.stepForward();

    expect(pushed.some((bar) => bar.resolution === "1")).toBe(true);
    expect(pushed.some((bar) => bar.resolution == null)).toBe(true);
    const followerTimes = pushed.filter((bar) => bar.resolution === "1").map((bar) => bar.time);
    for (let i = 1; i < followerTimes.length; i += 1) {
      expect(followerTimes[i]! - followerTimes[i - 1]!).toBeLessThanOrEqual(120);
    }
  });

  it("moves the unselected window from the first play tick and stops at the cursor", async () => {
    vi.stubGlobal("window", {
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
    });
    const base = 1_700_000_000 - (1_700_000_000 % 300);
    const one = Array.from({ length: 30 }, (_, i) => candle(base + i * 60, 50 + i));
    const five = Array.from({ length: 40 }, (_, i) => candle(base + i * 300, 50 + i));
    const cursor = one[4]!.time;
    const series: Bar[][] = [];
    const followerResets: number[] = [];
    const pushed: number[] = [];

    const driver = {
      resolution: () => "1",
      symbol: () => "FOREXCOM:US30",
      cancelSelectBar() {},
      requestSelectBar: () => Promise.resolve(cursor),
      exportData: async () => ({ data: [], schema: [] }),
      resetData() {},
      setVisibleRange() {},
      createShape: async () => "marker",
      removeEntity() {},
      getShapeById() {
        return { setPoints() {} };
      },
    };
    const follower = {
      resolution: () => "5",
      symbol: () => "FOREXCOM:US 30",
      resetData() {
        followerResets.push(1);
      },
      setVisibleRange() {},
      cancelSelectBar() {},
      exportData: async () => ({ data: [], schema: [] }),
      createShape: async () => "marker-2",
      removeEntity() {},
    };
    const driverWidget = {
      activeChart: () => driver,
      resetCache() {},
      applyOverrides() {},
    };
    const followerWidget = {
      activeChart: () => follower,
      resetCache() {
        followerResets.push(1);
      },
    };
    const datafeed = {
      beginReplay() {},
      endReplay() {},
      setReplayBuffer() {},
      setReplaySeries(_resolution: string, bars: readonly Bar[]) {
        series.push([...bars]);
      },
      setReplayCutoff() {},
      setReplayClock() {},
      setReplayPushTarget() {},
      pushReplayBar(bar: Bar, resolution?: string) {
        if (resolution === "5") pushed.push(bar.time);
      },
      fetchReplayBuffer: async (_ticker: string, resolution: string) => {
        if (resolution === "1") return one;
        if (resolution === "5") return five;
        return [];
      },
      fetchReplayBufferBefore: async () => [],
    };

    const controller = new BarReplayController();
    controller.registerPane(0, driverWidget as unknown as IChartingLibraryWidget);
    controller.attach(driverWidget as unknown as IChartingLibraryWidget, datafeed as unknown as TradingViewDatafeed);
    await controller.enter();
    await until(() => controller.state.get().cursorIndex >= 0);
    expect(followerResets).toHaveLength(0);

    controller.registerPane(1, followerWidget as unknown as IChartingLibraryWidget);
    await controller.play();

    expect(followerResets.length).toBeGreaterThan(0);
    const loaded = series.at(-1) ?? [];
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.every((bar) => bar.time < cursor + 60)).toBe(true);
    for (let i = 1; i < loaded.length; i += 1) {
      expect(loaded[i]!.time - loaded[i - 1]!.time).toBe(300);
    }
    expect(pushed.every((time) => time < cursor + 300)).toBe(true);
  });
});

async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("replay did not reach the selected bar");
}
