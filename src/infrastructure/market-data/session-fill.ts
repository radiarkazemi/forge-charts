import { isMarketSessionOpen, type Bar, type SymbolInfo } from "@/domain";

/**
 * Order the candles and merge two prints that share a slot. A slot the feed
 * did not send stays empty: a holiday, an early close, or a dropped print is
 * a gap on the chart, never a copied candle.
 */
export function mergeSessionBars(bars: readonly Bar[], stepSec: number, wallSec?: number): Bar[] {
  if (bars.length < 2 || stepSec < 1) return [...bars];
  // Daily and higher keep the candles the feed sent. Copying the previous
  // close onto a missing day is the flat candle on the daily chart.
  if (stepSec >= 86_400) return [...bars].sort((a, b) => a.time - b.time);
  const ordered = [...bars].sort((a, b) => a.time - b.time);
  const out: Bar[] = [];
  const nowSec = Math.floor(Date.now() / 1000);
  // Callers on a New York session pass that candle's open. A UTC floor
  // sits before the session open for the first hour of several 4H candles
  // and would pull the live candle back onto a closed window.
  const wall = wallSec ?? Math.floor(nowSec / stepSec) * stepSec;
  const lastAllowed = Math.min(ordered[ordered.length - 1]!.time, wall);

  for (let i = 0; i < ordered.length; i += 1) {
    const raw = ordered[i]!;
    const bar = raw.time > lastAllowed ? { ...raw, time: lastAllowed } : raw;
    const prev = out[out.length - 1];
    if (prev && bar.time <= prev.time) {
      out[out.length - 1] = {
        time: prev.time,
        open: prev.open,
        high: Math.max(prev.high, bar.high),
        low: Math.min(prev.low, bar.low),
        close: bar.close,
        volume: Math.max(prev.volume, bar.volume),
      };
      continue;
    }
    if (bar.time <= lastAllowed) out.push(bar);
  }
  return out;
}

/**
 * A candle may exist only while that book is trading.
 * Crypto (24x7) keeps every print. FX, metals, and cash sessions drop
 * Saturday, the Friday close, Sunday before 18:00 New York, and the
 * 17:00–18:00 break so a closed market cannot grow a new candle.
 */
/**
 * A candle is closed only when the session is shut for its whole length.
 * The FOREXCOM 4h index candle opens at 17:00 New York, inside the daily
 * break, and trades from 18:00. Dropping it on the open stamp removed that
 * candle and left a price gap the broker does not have. A 1h bar that sits
 * entirely inside 17:00–18:00 is still closed.
 */
export function dropClosedSessionBars(symbol: SymbolInfo, bars: readonly Bar[], stepSec = 0): Bar[] {
  const session = (symbol.session || "").trim().toLowerCase();
  if (!session || session === "24x7") return [...bars];
  const span = Math.floor(stepSec);
  return bars.filter((bar) => {
    if (isMarketSessionOpen(symbol, bar.time * 1000)) return true;
    if (span <= 60) return false;
    return isMarketSessionOpen(symbol, (bar.time + span - 1) * 1000);
  });
}
