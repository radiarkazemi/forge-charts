import type { IBasicDataFeed } from "./types";

let nextScope = 0;

/**
 * The library names a bar subscription `ticker_#_resolution`, unique only
 * inside one widget. Every pane shares one datafeed, so two panes on the same
 * symbol and timeframe used one name: the second replaced the first, and when
 * it moved to its own timeframe the unsubscribe removed the first pane's feed.
 * Give each widget its own names.
 */
export function scopeDatafeed(datafeed: IBasicDataFeed): IBasicDataFeed {
  nextScope += 1;
  const scope = `w${nextScope}|`;
  return new Proxy(datafeed, {
    get(target, prop) {
      if (prop === "subscribeBars") {
        return (...args: Parameters<IBasicDataFeed["subscribeBars"]>) => {
          const [symbolInfo, resolution, onTick, listenerGuid, onResetCacheNeeded] = args;
          target.subscribeBars(symbolInfo, resolution, onTick, scope + listenerGuid, onResetCacheNeeded);
        };
      }
      if (prop === "unsubscribeBars") {
        return (listenerGuid: string) => target.unsubscribeBars(scope + listenerGuid);
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
