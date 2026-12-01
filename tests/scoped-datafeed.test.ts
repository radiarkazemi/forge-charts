import { describe, expect, it } from "vitest";
import { scopeDatafeed } from "@/infrastructure/tradingview/scoped-datafeed";
import type { IBasicDataFeed } from "@/infrastructure/tradingview/types";

function fakeFeed() {
  const subs = new Map<string, string>();
  const feed = {
    onReady() {},
    searchSymbols() {},
    resolveSymbol() {},
    getBars() {},
    subscribeBars(_s: unknown, resolution: string, _cb: unknown, guid: string) {
      subs.delete(guid);
      subs.set(guid, resolution);
    },
    unsubscribeBars(guid: string) {
      subs.delete(guid);
    },
  } as unknown as IBasicDataFeed;
  return { feed, subs };
}

describe("one datafeed shared by every pane", () => {
  it("keeps the first pane live when the second opens on the same timeframe and then moves", () => {
    const { feed, subs } = fakeFeed();
    const left = scopeDatafeed(feed);
    const right = scopeDatafeed(feed);
    const symbol = {} as Parameters<IBasicDataFeed["subscribeBars"]>[0];
    const noop = () => {};
    left.subscribeBars(symbol, "15" as never, noop, "XAUUSD_#_15", noop);
    right.subscribeBars(symbol, "15" as never, noop, "XAUUSD_#_15", noop);
    right.unsubscribeBars("XAUUSD_#_15");
    right.subscribeBars(symbol, "1" as never, noop, "XAUUSD_#_1", noop);
    expect([...subs.values()].sort()).toEqual(["1", "15"]);
  });
});
