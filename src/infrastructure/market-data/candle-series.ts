import { isFxDailyBreak, type Bar, type Interval, type SymbolInfo } from "@/domain";
import { fillSingleHourGaps } from "./hour-gaps";
import { collapseDailyBars } from "./session-bars";
import { densifySessionBars, dropClosedSessionBars } from "./session-fill";

/**
 * Prepare candles for the chart.
 *
 * Aligns stamps. A one-bar skip can keep the previous close. A longer hole
 * stays empty here; the price feed inserts the real candles. The New York
 * 17:00–18:00 break and the weekend stay empty.
 */
export function presentCandleSeries(
  symbol: SymbolInfo,
  resolution: Interval | string,
  bars: readonly Bar[],
  stepSec: number,
): Bar[] {
  const collapsed = collapseDailyBars(symbol, resolution, bars);
  if (symbol.exchange.toUpperCase() === "TSE") return collapsed;
  const aligned = fillSingleHourGaps(collapsed, stepSec);
  if (stepSec <= 0 || stepSec >= 86_400) return aligned;
  const filled = densifySessionBars(symbol, aligned, stepSec);
  const session = (symbol.session || "").toLowerCase();
  const traded = dropClosedSessionBars(symbol, filled);
  if (!session.startsWith("1800-1700") && !session.startsWith("1700-1700")) return traded;
  return traded.filter((bar) => !isFxDailyBreak(bar.time));
}
