import { isFxDailyBreak, type Bar, type Interval, type SymbolInfo } from "@/domain";
import { alignSessionBarTime, intradaySessionOpenHour } from "./broker-session";
import { fillSingleHourGaps } from "./hour-gaps";
import { collapseDailyBars } from "./session-bars";
import { repairRevertedCloses } from "./candle-repair";
import { closePriceGaps } from "./tick-shadow";
import { dropClosedSessionBars, mergeSessionBars } from "./session-fill";
import { exactBrokerEnabled } from "./exact-broker-live";

/**
 * Prepare candles for the chart.
 *
 * Aligns stamps and merges prints that share a slot. Every slot the feed did
 * not send stays empty: holidays, early closes, the New York 17:00–18:00
 * break and the weekend are gaps, never generated candles.
 */
/** Runs at least this long of one copied close are the dashed line, not quiet trading. */
const COPIED_RUN = 3;

/** True when the candle opens and ends inside the 17:00–18:00 New York break. */
function barEndsInDailyBreak(timeSec: number, stepSec: number): boolean {
  if (!isFxDailyBreak(timeSec)) return false;
  const span = Math.max(1, Math.floor(stepSec));
  return isFxDailyBreak(timeSec + span - 1);
}

function isFlat(bar: Bar): boolean {
  const scale = Math.max(Math.abs(bar.close), 1);
  return bar.high - bar.low < Math.max(1e-8, scale * 1e-8) && Math.abs(bar.open - bar.close) <= scale * 1e-8;
}

/**
 * A long run of copied closes (open = high = low = close) draws as a dash.
 * One or two flat bars are a quiet print or a skipped slot; deleting them
 * left a hole in the middle of 5m and 15m. The last bar may still be forming.
 */
export function dropCopiedFlats(bars: readonly Bar[]): Bar[] {
  if (bars.length < 2) return [...bars];
  const out: Bar[] = [];
  let i = 0;
  while (i < bars.length) {
    const bar = bars[i]!;
    if (!isFlat(bar) || i === bars.length - 1) {
      out.push(bar);
      i += 1;
      continue;
    }
    let j = i;
    while (j < bars.length - 1 && isFlat(bars[j]!) && bars[j]!.close === bar.close) j += 1;
    if (j - i < COPIED_RUN) out.push(...bars.slice(i, j));
    i = j;
  }
  return out;
}

export function presentCandleSeries(
  symbol: SymbolInfo,
  resolution: Interval | string,
  bars: readonly Bar[],
  stepSec: number,
): Bar[] {
  // Broker snapshots are already complete OHLC. Do not repair, align or bridge their prices.
  if (exactBrokerEnabled(symbol, String(resolution))) return [...bars].sort((a,b)=>a.time-b.time);
  const collapsed = collapseDailyBars(symbol, resolution, bars);
  if (symbol.exchange.toUpperCase() === "TSE") return collapsed;
  const sessionOpen = intradaySessionOpenHour(symbol.exchange, symbol.ticker, String(resolution));
  const align = sessionOpen == null ? undefined : (time: number) => alignSessionBarTime(time, stepSec, sessionOpen);
  const aligned = fillSingleHourGaps(collapsed, stepSec, 0, align);
  if (stepSec <= 0 || stepSec >= 86_400) return aligned;
  const nowSec = Math.floor(Date.now() / 1000);
  const sessionWall = sessionOpen == null ? undefined : alignSessionBarTime(nowSec, stepSec, sessionOpen);
  const filled = mergeSessionBars(aligned, stepSec, sessionWall);
  const session = (symbol.session || "").toLowerCase();
  const traded = dropClosedSessionBars(symbol, filled, stepSec);
  const fxBook = session.startsWith("1800-1700") || session.startsWith("1700-1700");
  // Metals and FX halt 17:00–18:00. A longer candle that only opens in that
  // hour still trades after 18:00. Index books that open at 17:00 keep the hour.
  const haltsAt1700 = session.startsWith("1800-1700");
  const openSession = haltsAt1700 ? traded.filter((bar) => !barEndsInDailyBreak(bar.time, stepSec)) : traded;
  // Gold's fallback feed prints a close the next session rejects. Drop that
  // print before the chart draws it. Real wicks and real moves stay.
  const repaired = fxBook ? repairRevertedCloses(openSession) : openSession;
  // Every broker, every symbol. A hole between two session candles is a
  // missed print, not a different market.
  return dropCopiedFlats(closePriceGaps(repaired, stepSec));
}
