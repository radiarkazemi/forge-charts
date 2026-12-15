import type { Bar } from "@/domain";
import { adoptBrokerCandle } from "./session-bars";

/**
 * One quote in a fast market can sit far from the price that is actually
 * trading. The candle used to keep that print as a wick. A print inside the
 * high and low already on the candle is the oscillation and is drawn. A print
 * may step a short way past that wick. Anything further has to show up again
 * before it can move the candle. The step does not grow with the range, so a
 * wide oscillation cannot ratchet a shadow out on one quote.
 */
export interface ShadowGuard {
  pendingPrice: number;
  pendingCount: number;
  pendingTs: number;
}

export function emptyShadowGuard(): ShadowGuard {
  return { pendingPrice: Number.NaN, pendingCount: 0, pendingTs: 0 };
}

function scaleFloor(price: number): number {
  const scale = Math.max(Math.abs(price), 1);
  if (scale >= 80) return Math.max(scale * 0.00045, 0.6);
  return Math.max(scale * 0.00045, scale * 0.0001);
}

/** How far one new print may step past the wick before it is held back. */
export function shadowLimit(bar: Pick<Bar, "close">): number {
  return scaleFloor(bar.close) * 2;
}

function pastWick(bar: Pick<Bar, "high" | "low">, price: number): number {
  if (price > bar.high) return price - bar.high;
  if (price < bar.low) return bar.low - price;
  return 0;
}

export function allowPrint(guard: ShadowGuard, bar: Pick<Bar, "high" | "low" | "close">, price: number, ts: number): boolean {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(bar.close)) return false;
  if (pastWick(bar, price) <= shadowLimit(bar)) {
    guard.pendingCount = 0;
    guard.pendingPrice = Number.NaN;
    guard.pendingTs = 0;
    return true;
  }
  const replay = ts > 0 && ts === guard.pendingTs && price === guard.pendingPrice;
  if (replay) return false;
  const sameDirection =
    guard.pendingCount > 0 && Math.sign(price - bar.close) === Math.sign(guard.pendingPrice - bar.close);
  guard.pendingTs = ts;
  if (!sameDirection) {
    guard.pendingPrice = price;
    guard.pendingCount = 1;
    return false;
  }
  guard.pendingPrice = price;
  guard.pendingCount += 1;
  if (guard.pendingCount < 3) return false;
  guard.pendingCount = 0;
  guard.pendingPrice = Number.NaN;
  guard.pendingTs = 0;
  return true;
}

/**
 * How far a broker wick may sit from the price that is trading.
 * One live quote uses {@link shadowLimit}. The broker candle is the whole
 * bar, so it keeps a sweep inside this room. Gold's hourly shadow is that
 * sweep on the 5-minute candle that printed it; a tighter room cut the
 * shadow off the lower timeframe and left it on the hour. A print from
 * another market still sits further out and is cut.
 */
export function brokerWickRoom(price: number): number {
  const scale = Math.max(Math.abs(price), 1);
  return Math.max(30, scale * 0.02);
}

/**
 * While live prints are arriving, a broker wick from another market is the
 * same glitch. A wick the broker actually traded is kept, so the 1m candle
 * stays connected to its neighbors. The broker candle can still replace a
 * wick it does not have.
 */
export function clipFreshBrokerWick(live: Bar, broker: Bar): Bar {
  const adopted = adoptBrokerCandle(live, broker);
  const limit = brokerWickRoom(adopted.close);
  // The live 5m candle can still be inside the body when the broker already
  // printed the sweep. Measure the room from that body as well as the live
  // wick, so the shadow is on this timeframe and on the hour that contains it.
  const highCap = Math.max(live.high, adopted.open, adopted.close) + limit;
  const lowCap = Math.min(live.low, adopted.open, adopted.close) - limit;
  let high = Math.min(adopted.high, highCap);
  let low = Math.max(adopted.low, lowCap);
  high = Math.max(high, adopted.open, adopted.close);
  low = Math.min(low, adopted.open, adopted.close);
  if (low > high) low = high;
  return { ...adopted, high, low };
}

/**
 * Two candles with a hole between their wicks. The broker's own 1m series
 * does not do this during a session. The daily break is a long time gap and
 * is left alone.
 */
export function candlesLeavePriceGap(prev: Pick<Bar, "time" | "high" | "low" | "close">, next: Pick<Bar, "time" | "high" | "low" | "close">, stepSec: number): boolean {
  if (!(stepSec >= 60 && stepSec <= 3_600)) return false;
  const dt = next.time - prev.time;
  if (!(dt > 0) || dt > stepSec * 3) return false;
  const scale = Math.max(Math.abs(next.close), Math.abs(prev.close), 1);
  const slack = Math.max(scale * 0.00005, 0.05);
  return next.low > prev.high + slack || prev.low > next.high + slack;
}

/**
 * A session candle opens where the previous one closed. A broker minute that
 * skipped that print draws a hole the other books do not have. The next
 * candle takes the previous close as its open and keeps the prices it did
 * print. The weekend and the New York break are more than three bars apart,
 * so those stay empty. No candle is added.
 */
/** The session candle just before `time`, when it is close enough to be the same session. */
export function previousSessionBar(bars: Iterable<Bar>, time: number, stepSec: number): Bar | null {
  if (!(stepSec >= 60 && stepSec <= 3_600)) return null;
  let prev: Bar | null = null;
  for (const bar of bars) {
    if (!(bar.time < time) || time - bar.time > stepSec * 3) continue;
    if (!prev || bar.time > prev.time) prev = bar;
  }
  return prev;
}

/**
 * The live candle is still the last bar, so its wick can be pulled back to
 * the previous close. A broker update that shortens that wick is what opens
 * the hole. The weekend and the New York break are left open.
 */
export function joinLiveCandle(prev: Bar | null, bar: Bar, stepSec: number): Bar {
  if (!prev) return { ...bar };
  return closePriceGaps([prev, bar], stepSec)[1] ?? { ...bar };
}

export function closePriceGaps(bars: readonly Bar[], stepSec: number): Bar[] {
  if (bars.length < 2 || !(stepSec >= 60 && stepSec <= 3_600)) {
    return bars.map((bar) => ({ ...bar }));
  }
  const out = bars.map((bar) => ({ ...bar }));
  for (let i = 1; i < out.length; i += 1) {
    const prev = out[i - 1]!;
    const next = out[i]!;
    if (!candlesLeavePriceGap(prev, next, stepSec)) continue;
    const open = prev.close;
    next.open = open;
    next.high = Math.max(next.high, open);
    next.low = Math.min(next.low, open);
  }
  return out;
}
