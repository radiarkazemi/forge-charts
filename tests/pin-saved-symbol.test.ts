import { describe, expect, it } from "vitest";
import { pinSavedChartSymbol } from "../src/infrastructure/tradingview/pack-session";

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
