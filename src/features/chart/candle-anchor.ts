/**
 * Chart candles are drawn from their open time across one bar.
 * A mark placed on the open time sits on the left edge, so it reads as the
 * neighboring candle. The center of the slot is the candle itself.
 */

export function barStepSeconds(bars: readonly { readonly time: number }[]): number {
  const deltas: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const delta = bars[i]!.time - bars[i - 1]!.time;
    if (delta > 0) deltas.push(delta);
  }
  if (deltas.length === 0) return 60;
  deltas.sort((a, b) => a - b);
  const mid = deltas[Math.floor((deltas.length - 1) / 2)]!;
  // Weekend and session gaps must not drag a mark off its candle.
  const regular = deltas.filter((delta) => delta <= mid * 3);
  const pool = regular.length > 0 ? regular : deltas;
  pool.sort((a, b) => a - b);
  return pool[Math.floor((pool.length - 1) / 2)]!;
}

/** Time coordinate at the middle of the candle that owns `index`. */
export function candleCenterTime(
  bars: readonly { readonly time: number }[],
  index: number,
  step = barStepSeconds(bars),
): number {
  const time = bars[index]?.time;
  if (time == null || !Number.isFinite(time)) return 0;
  return time + Math.floor(Math.max(0, step) / 2);
}

/** Text tools default to a top-left anchor. Pin the glyph on the point. */
export function pinTextOnPoint(
  chart: { getShapeById?: (id: unknown) => { setProperties?: (props: object) => void } },
  id: unknown,
  vertLabelsAlign: "middle" | "top" | "bottom" = "middle",
): void {
  try {
    chart.getShapeById?.(id)?.setProperties?.({
      horzLabelsAlign: "center",
      vertLabelsAlign,
    });
  } catch {
    /* shape already gone */
  }
}
