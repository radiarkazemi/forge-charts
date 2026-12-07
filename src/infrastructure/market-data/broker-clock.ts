/**
 * The chart countdown is (candle open + length) − server time. The library
 * asks for that server time once. Returning the computer clock makes a PC
 * that is a few seconds fast show ~52s left at the moment the broker opens
 * the new minute, and the candle rolls early.
 *
 * The page's own server is on the same minute as the broker series. Sync to
 * its Date header and keep every live bucket on that clock.
 *
 * The header has to come from this host. The Iran history URL used to answer
 * it, and while that host is down the request hangs, the candle never rolls,
 * and the price-scale countdown stays blank.
 */

let offsetSec = 0;
let ready = false;
let pending: Promise<void> | null = null;

export function brokerClockReady(): boolean {
  return ready;
}

/** Seconds to add to the computer clock. Negative when the computer is fast. */
export function brokerTimeOffsetSec(): number {
  return offsetSec;
}

export function setBrokerOffset(deltaSec: number): void {
  if (!Number.isFinite(deltaSec) || Math.abs(deltaSec) > 120) return;
  offsetSec = deltaSec;
  ready = true;
}

export function resetBrokerClock(): void {
  offsetSec = 0;
  ready = false;
  pending = null;
}

/**
 * A fresh quote time. Minute-aligned stamps are candle opens, and anything
 * more than 20s from this computer is a bar time, not the clock.
 */
export function noteBrokerTime(brokerSec: number, localMs = Date.now()): void {
  if (!Number.isFinite(brokerSec) || brokerSec <= 0) return;
  const broker = brokerSec > 1e12 ? brokerSec / 1000 : brokerSec;
  if (Math.floor(broker) % 60 === 0) return;
  const delta = broker - localMs / 1000;
  if (Math.abs(delta) > 20) return;
  // The Date-header sync owns the first offset. A quote must not lock the
  // clock before that, or the countdown stays on the computer time.
  if (!ready) return;
  offsetSec = offsetSec * 0.85 + delta * 0.15;
}

/** Unix seconds on the broker clock. The computer clock until the first sync. */
export function brokerNowSec(localMs = Date.now()): number {
  const local = localMs / 1000;
  if (!ready) return Math.floor(local);
  return Math.floor(local + offsetSec);
}

async function readServerOffset(): Promise<void> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_200);
  try {
    // Same origin, answered here. A history request would wait on the Iran host.
    const response = await fetch("/", { method: "HEAD", cache: "no-store", signal: controller.signal });
    const end = Date.now();
    const header = response.headers.get("Date");
    const serverMs = header ? Date.parse(header) : Number.NaN;
    if (!Number.isFinite(serverMs)) return;
    // Date is truncated to a whole second. Use the middle of that second, and
    // the middle of the round trip, so the offset is not a full second late.
    const delta = (serverMs + 500 - (start + end) / 2) / 1000;
    setBrokerOffset(delta);
  } finally {
    clearTimeout(timer);
  }
}

/** One in-flight sync. A failure still marks the clock ready so candles move. */
export function ensureBrokerClock(): Promise<void> {
  if (ready) return Promise.resolve();
  if (pending) return pending;
  pending = readServerOffset()
    .catch(() => undefined)
    .finally(() => {
      ready = true;
      pending = null;
    });
  return pending;
}
