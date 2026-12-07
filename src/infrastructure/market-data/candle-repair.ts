import type { Bar } from "@/domain";

/**
 * A print that closes far from the candle around it, then the next candle
 * opens back with the previous close, did not trade. Yahoo's gold feed does
 * this on the Friday settlement minute: the close and the low jump tens of
 * dollars, and Sunday opens at the price that was actually trading.
 *
 * A wick whose close stays with its neighbors is a real sweep and is kept.
 * A move the next candle continues is a real move and is kept. Nothing is
 * inserted for a missing minute, the weekend, or the New York break.
 */
export function repairRevertedCloses(bars: readonly Bar[]): Bar[] {
  if (bars.length < 3) return bars.map((bar) => ({ ...bar }));
  const out = bars.map((bar) => ({ ...bar }));
  for (let i = 0; i < out.length - 1; i += 1) {
    const prev = i > 0 ? bars[i - 1]!.close : bars[i]!.open;
    const next = bars[i + 1]!.open;
    const mid = (prev + next) / 2;
    const tol = Math.max(12, Math.abs(mid) * 0.0035);
    if (!Number.isFinite(mid) || Math.abs(prev - next) > tol) continue;
    const bar = out[i]!;
    let open = bar.open;
    let high = bar.high;
    let low = bar.low;
    let close = bar.close;
    const near = (price: number) => Math.abs(price - mid) <= tol;
    const samePrint = (price: number, outlier: number) => Math.abs(price - outlier) <= Math.max(1, tol * 0.25);
    let changed = false;
    if (!near(close) && near(open)) {
      const outlier = close;
      close = open;
      changed = true;
      if (!near(low) && samePrint(low, outlier)) low = Math.min(open, close);
      if (!near(high) && samePrint(high, outlier)) high = Math.max(open, close);
    } else if (!near(open) && near(close)) {
      const outlier = open;
      open = close;
      changed = true;
      if (!near(low) && samePrint(low, outlier)) low = Math.min(open, close);
      if (!near(high) && samePrint(high, outlier)) high = Math.max(open, close);
    }
    if (!changed) continue;
    high = Math.max(open, high, low, close);
    low = Math.min(open, high, low, close);
    out[i] = { ...bar, open, high, low, close };
  }
  return out;
}
