import type { IBasicDataFeed, IChartingLibraryWidget } from "@/infrastructure/tradingview";

/**
 * A skipped candle used to reload the whole pane. That reload looked like a
 * page refresh and ran while the drawings were not on the chart yet, so the
 * next save stored the chart without them.
 */
export function watchHistoryGaps(_datafeed: IBasicDataFeed, _widget: IChartingLibraryWidget): () => void {
  return () => {};
}
