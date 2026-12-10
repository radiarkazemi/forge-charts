import { describe, expect, it } from "vitest";
import { clampSidePanelWidth, SIDE_PANEL_DEFAULT, SIDE_PANEL_MAX, SIDE_PANEL_MIN } from "@/features/layout/side-panel-width";
import { groupWatchlist, sessionChange } from "@/features/watchlist/watchlist-model";

describe("watchlist", () => {
  it("groups symbols in the TradingView section order", () => {
    const grouped = groupWatchlist([
      { type: "crypto" as const, ticker: "BTCUSD" },
      { type: "forex" as const, ticker: "EURUSD" },
      { type: "stock" as const, ticker: "AAPL" },
      { type: "forex" as const, ticker: "XAUUSD" },
      { type: "commodity" as const, ticker: "USOIL" },
    ]);
    expect(grouped.map((section) => section.type)).toEqual(["stock", "commodity", "forex", "crypto"]);
    expect(grouped.find((section) => section.type === "forex")?.rows.map((row) => row.ticker)).toEqual([
      "EURUSD",
      "XAUUSD",
    ]);
  });

  it("turns a percent move into the session change", () => {
    expect(sessionChange(3776.72, -1.45)).toBeCloseTo(-55.56, 1);
    expect(sessionChange(100, 0)).toBe(0);
  });

  it("keeps the dock narrow and inside the window", () => {
    expect(clampSidePanelWidth(Number.NaN, 1440)).toBe(SIDE_PANEL_DEFAULT);
    expect(clampSidePanelWidth(900, 1600)).toBe(SIDE_PANEL_MAX);
    expect(clampSidePanelWidth(900, 700)).toBe(Math.max(SIDE_PANEL_MIN, Math.floor(700 * 0.42)));
    expect(clampSidePanelWidth(100, 1440)).toBe(SIDE_PANEL_MIN);
  });
});
