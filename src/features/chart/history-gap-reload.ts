import type { HistoryGap, IBasicDataFeed, IChartingLibraryWidget } from "@/infrastructure/tradingview";

type GapSource = { onHistoryGap(listener: (gap: HistoryGap) => void): () => void };

function hasGapSource(feed: IBasicDataFeed): feed is IBasicDataFeed & GapSource {
  return typeof (feed as Partial<GapSource>).onHistoryGap === "function";
}

function sameTicker(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

/** Reload this pane's candles when its live stream skipped traded bars. */
export function watchHistoryGaps(datafeed: IBasicDataFeed, widget: IChartingLibraryWidget): () => void {
  if (!hasGapSource(datafeed)) return () => {};
  return datafeed.onHistoryGap((gap) => {
    try {
      const chart = widget.activeChart();
      if (!sameTicker(chart.symbol(), gap.ticker) || String(chart.resolution()) !== gap.resolution) return;
      chart.resetData();
    } catch {
      /* widget torn down */
    }
  });
}
