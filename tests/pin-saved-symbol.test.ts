import { describe, expect, it } from "vitest";
import { isBrokerClose, markBrokerClose, releaseAfterClose } from "../src/infrastructure/market-data/session-bars";
import { pinSavedChartSymbol } from "../src/infrastructure/tradingview/pack-session";

describe("releaseAfterClose", () => {
  it("updates the closed candle before the next one starts", () => {
    const closed = markBrokerClose({
      time: 100,
      open: 10,
      high: 14,
      low: 9,
      close: 11,
      volume: 3,
    });
    expect(isBrokerClose(closed)).toBe(true);
    const next = { time: 160, open: 11, high: 12, low: 10, close: 12, volume: 1 };
    expect(releaseAfterClose(100, closed, next).map((bar) => bar.time)).toEqual([100, 160]);
  });

  it("does not move a closed candle onto the live one", () => {
    const closed = { time: 100, open: 10, high: 14, low: 9, close: 11, volume: 1 };
    const next = { time: 160, open: 11, high: 12, low: 10, close: 12, volume: 1 };
    expect(releaseAfterClose(160, closed, next).map((bar) => bar.time)).toEqual([160]);
  });
});

describe("pinSavedChartSymbol", () => {
  it("keeps the open symbol when a saved chart still says US30", () => {
    const pinned = pinSavedChartSymbol(
      {
        charts: [
          {
            panes: [
              {
                sources: [
                  { type: "MainSeries", state: { symbol: "FOREXCOM:US30", shortName: "US30", interval: "15" } },
                  { type: "Study", state: { symbol: "FOREXCOM:US30" } },
                ],
              },
            ],
          },
        ],
      },
      "FOREXCOM:XAUUSD",
    ) as {
      charts: Array<{ panes: Array<{ sources: Array<{ type: string; state: { symbol: string; shortName?: string } }> }> }>;
    };
    const sources = pinned.charts[0]!.panes[0]!.sources;
    expect(sources[0]!.state.symbol).toBe("FOREXCOM:XAUUSD");
    expect(sources[0]!.state.shortName).toBe("XAUUSD");
    expect(sources[1]!.state.symbol).toBe("FOREXCOM:US30");
  });

  it("leaves a gold chart alone so its drawings stay attached", () => {
    const pinned = pinSavedChartSymbol(
      {
        charts: [
          {
            panes: [
              {
                sources: [
                  { type: "MainSeries", state: { symbol: "FOREXCOM:XAUUSD", shortName: "XAUUSD", interval: "15" } },
                ],
              },
            ],
          },
        ],
      },
      "XAUUSD",
    ) as {
      charts: Array<{ panes: Array<{ sources: Array<{ state: { symbol: string } }> }> }>;
    };
    expect(pinned.charts[0]!.panes[0]!.sources[0]!.state.symbol).toBe("FOREXCOM:XAUUSD");
  });
});
