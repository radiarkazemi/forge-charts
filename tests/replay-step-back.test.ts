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
    const hour = [0, 1, 2].map((i) => candle(base + i * 3600, 300 + i));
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
});

async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("replay did not reach the selected bar");
}
