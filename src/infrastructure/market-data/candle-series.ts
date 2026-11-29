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
/** A copied close (open = high = low = close) draws as a dash. The last bar may still be forming. */
export function dropCopiedFlats(bars: readonly Bar[]): Bar[] {
  if (bars.length < 2) return [...bars];
  const last = bars[bars.length - 1]!.time;
  return bars.filter((bar) => {
    if (bar.time === last) return true;
    const scale = Math.max(Math.abs(bar.close), 1);
    const flat = bar.high - bar.low < Math.max(1e-8, scale * 1e-8) && Math.abs(bar.open - bar.close) <= scale * 1e-8;
    return !flat;
  });
}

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
  const openSession =
    session.startsWith("1800-1700") || session.startsWith("1700-1700")
      ? traded.filter((bar) => !isFxDailyBreak(bar.time))
      : traded;
  return dropCopiedFlats(openSession);
}
