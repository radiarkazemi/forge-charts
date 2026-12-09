import { afterEach, describe, expect, it, vi } from "vitest";
import type { SymbolInfo } from "@/domain";
import { GermanyMarketProvider } from "@/infrastructure/market-data/germany-market-provider";

const gold: SymbolInfo = {
  ticker: "XAUUSD",
  name: "Gold",
  exchange: "FOREXCOM",
  type: "commodity",
  pricePrecision: 2,
  session: "1700-1700",
  timezone: "America/New_York",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("germany market symbol error", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads the broker book when the germany feed says it is offline", async () => {
    const now = Math.floor(Date.parse("2026-12-07T15:00:00Z") / 1000);
    const open = now - (now % 300);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const target = String(url);
      calls.push(target);
      if (target.includes("/crypto-chart/history")) return json({ bars: [] });
      if (target.includes("/ohlc/")) {
        return json({ source: "offline", detail: "germany-market offline for XAUUSD", bars: [] });
      }
      if (target.includes("/tv-history")) {
        return json({ bars: [[open - 300, 3780, 3790, 3775, 3788, 12]] });
      }
      return json({ detail: "missing" }, 404);
    });

    const bars = await new GermanyMarketProvider().fetchBars(gold, "5", {
      from: open - 86_400,
      to: now + 60,
      countBack: 20,
    });

    expect(bars.map((bar) => bar.close)).toEqual([3788]);
    expect(calls.some((url) => url.includes("/tv-history") && url.includes("symbol=FOREXCOM%3AXAUUSD"))).toBe(true);
    expect(calls.filter((url) => url.includes("/ohlc/"))).toHaveLength(2);
  });

  it("returns no data instead of throwing when every gold feed is empty", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const target = String(url);
      if (target.includes("/ohlc/")) return json({ source: "offline", detail: "germany-market offline", bars: [] });
      return json({ bars: [] });
    });

    const bars = await new GermanyMarketProvider().fetchBars(gold, "5", {
      from: 0,
      to: Math.floor(Date.parse("2026-12-07T15:00:00Z") / 1000),
      countBack: 20,
    });

    expect(bars).toEqual([]);
  });
});
