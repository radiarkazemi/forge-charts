/**
 * Gold Forge liquidity.
 *
 * Resting pools only, so the chart stays readable:
 * the previous completed session day's high and low, and the previous
 * completed 4H candle's high and low. A level leaves once a later candle
 * trades through it. The latest collection is one mark: Sweep when the
 * wick takes it and the close comes back, Taken when the close accepts beyond.
 *
 * In a bullish profile the highs are the draw and the lows are the fuel.
 * In a bearish profile the lows are the draw and the highs are the fuel.
 * Equal highs and lows, or the nearest unswept swing, show only when that
 * side has no daily and no 4H pool left.
 */

import { intervalSeconds, type Bar } from "@/domain";
import { aggregateSessionBars } from "@/infrastructure/market-data/broker-session";
import { alignFxSessionDailyTime } from "@/infrastructure/market-data/cp-chart-history";
import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { goldStructurePivot, type MarketProfile } from "./structure";

export type LiquiditySide = "buy" | "sell";
export type LiquidityKind = "daily" | "4h" | "equal" | "swing";
export type LiquidityRole = "draw" | "fuel" | "pool";
export type LiquidityTouch = "sweep" | "taken";

export interface LiquidityLevel {
  readonly side: LiquiditySide;
  readonly kind: LiquidityKind;
  readonly price: number;
  readonly time: number;
  readonly role: LiquidityRole;
  /** A second pool at the same price, folded into this line. */
  readonly also: readonly ("4h" | "equal")[];
}

export interface LiquidityEvent {
  readonly side: LiquiditySide;
  readonly kind: LiquidityKind;
  readonly price: number;
  readonly time: number;
  readonly touch: LiquidityTouch;
}

export interface LiquidityMap {
  readonly levels: readonly LiquidityLevel[];
  readonly event: LiquidityEvent | null;
}

const FOUR_H = 4 * 3600;
const DAY = 86_400;
const BUY_COLOR = "#26C6DA";
const SELL_COLOR = "#F06292";

interface Candle {
  readonly time: number;
  readonly high: number;
  readonly low: number;
}

interface TouchHit {
  readonly side: LiquiditySide;
  readonly kind: LiquidityKind;
  readonly price: number;
  readonly time: number;
  readonly touch: LiquidityTouch;
}

function toBar(bar: OrcaBar): Bar {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume ?? 0,
  };
}

function fromBar(bar: Bar): OrcaBar {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  };
}

function rollClock(bars: readonly OrcaBar[], stepSec: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of bars) {
    const start = Math.floor(bar.time / stepSec) * stepSec;
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start, volume: bar.volume ?? 0 };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
        volume: (cur.volume ?? 0) + (bar.volume ?? 0),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

function rollSessionDaily(bars: readonly OrcaBar[], openHour: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of bars) {
    const start = alignFxSessionDailyTime(bar.time, openHour);
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start, volume: bar.volume ?? 0 };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
        volume: (cur.volume ?? 0) + (bar.volume ?? 0),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

function higherCandles(
  bars: readonly OrcaBar[],
  stepSec: number,
  sessionOpenHour: number | null,
): OrcaBar[] {
  if (sessionOpenHour == null) return rollClock(bars, stepSec);
  if (stepSec >= DAY) return rollSessionDaily(bars, sessionOpenHour);
  return aggregateSessionBars(bars.map(toBar), stepSec, sessionOpenHour).map(fromBar);
}

/**
 * Completed candles of a higher timeframe. The last bucket is still open and is not a pool.
 * A chart already on that timeframe uses its own candles.
 * A higher chart cannot rebuild a lower candle, so that pool is skipped.
 */
function rolledCandles(
  bars: readonly OrcaBar[],
  chartSec: number,
  targetSec: number,
  sessionOpenHour: number | null,
): OrcaBar[] {
  if (chartSec > targetSec || bars.length < 2) return [];
  const candles = chartSec === targetSec ? bars : higherCandles(bars, targetSec, sessionOpenHour);
  return candles.length < 2 ? [] : candles;
}

function referenceFrom(
  candles: readonly OrcaBar[],
  index: number,
): { candle: Candle; fromTime: number } | null {
  const candle = candles[index];
  const next = candles[index + 1];
  if (!candle || !next) return null;
  return {
    candle: { time: candle.time, high: candle.high, low: candle.low },
    fromTime: next.time,
  };
}

function traded(bar: OrcaBar, side: LiquiditySide, price: number): boolean {
  return side === "buy" ? bar.high > price + 1e-4 : bar.low < price - 1e-4;
}

function touchOf(bar: OrcaBar, side: LiquiditySide, price: number): LiquidityTouch {
  if (side === "buy") return bar.close < price ? "sweep" : "taken";
  return bar.close > price ? "sweep" : "taken";
}

function firstTouch(
  bars: readonly OrcaBar[],
  fromTime: number,
  side: LiquiditySide,
  price: number,
  kind: LiquidityKind,
): TouchHit | null {
  for (const bar of bars) {
    if (bar.time < fromTime) continue;
    if (!traded(bar, side, price)) continue;
    return { side, kind, price, time: bar.time, touch: touchOf(bar, side, price) };
  }
  return null;
}

function samePrice(a: number, b: number): boolean {
  const tol = Math.max(Math.abs(a) * 0.00015, 0.05);
  return Math.abs(a - b) <= tol;
}

interface Swing {
  readonly index: number;
  readonly time: number;
  readonly price: number;
}

function swings(bars: readonly OrcaBar[], wing: number, side: LiquiditySide): Swing[] {
  const out: Swing[] = [];
  for (let i = wing * 2; i < bars.length; i += 1) {
    const mid = i - wing;
    const price = side === "buy" ? bars[mid]!.high : bars[mid]!.low;
    let ok = true;
    for (let j = mid - wing; j <= mid + wing; j += 1) {
      if (j === mid) continue;
      const other = side === "buy" ? bars[j]!.high : bars[j]!.low;
      if (side === "buy" ? other >= price : other <= price) {
        ok = false;
        break;
      }
    }
    if (ok) out.push({ index: mid, time: bars[mid]!.time, price });
  }
  return out;
}

function equalPool(
  bars: readonly OrcaBar[],
  side: LiquiditySide,
  wing: number,
): { price: number; time: number; fromTime: number } | null {
  const found = swings(bars, wing, side);
  for (let i = found.length - 1; i >= 1; i -= 1) {
    const later = found[i]!;
    for (let j = i - 1; j >= 0; j -= 1) {
      const earlier = found[j]!;
      if (!samePrice(earlier.price, later.price)) continue;
      const price = side === "buy" ? Math.max(earlier.price, later.price) : Math.min(earlier.price, later.price);
      const brokenBetween = bars.some(
        (bar) => bar.time > earlier.time && bar.time < later.time && traded(bar, side, price),
      );
      if (brokenBetween) continue;
      const fromTime = bars[later.index + 1]?.time ?? later.time + 1;
      return { price, time: earlier.time, fromTime };
    }
  }
  return null;
}

function nearestSwing(
  bars: readonly OrcaBar[],
  side: LiquiditySide,
  wing: number,
  lastClose: number,
): { price: number; time: number; fromTime: number } | null {
  const found = swings(bars, wing, side).filter((swing) =>
    side === "buy" ? swing.price > lastClose : swing.price < lastClose,
  );
  let best: Swing | null = null;
  for (const swing of found) {
    const fromTime = bars[swing.index + 1]?.time ?? swing.time + 1;
    if (firstTouch(bars, fromTime, side, swing.price, "swing")) continue;
    if (!best || Math.abs(swing.price - lastClose) < Math.abs(best.price - lastClose)) best = swing;
  }
  if (!best) return null;
  return {
    price: best.price,
    time: best.time,
    fromTime: bars[best.index + 1]?.time ?? best.time + 1,
  };
}

function roleFor(side: LiquiditySide, profile: MarketProfile | null): LiquidityRole {
  if (profile === "Bullish") return side === "buy" ? "draw" : "fuel";
  if (profile === "Bearish") return side === "sell" ? "draw" : "fuel";
  return "pool";
}

function pushSide(
  levels: LiquidityLevel[],
  side: LiquiditySide,
  profile: MarketProfile | null,
  daily: { price: number; time: number } | null,
  four: { price: number; time: number } | null,
  equal: { price: number; time: number } | null,
  swing: { price: number; time: number } | null,
): void {
  const role = roleFor(side, profile);
  if (daily) {
    const also: ("4h" | "equal")[] = [];
    if (four && samePrice(four.price, daily.price)) also.push("4h");
    if (equal && samePrice(equal.price, daily.price)) also.push("equal");
    levels.push({ side, kind: "daily", price: daily.price, time: daily.time, role, also });
  }
  if (four && !(daily && samePrice(four.price, daily.price))) {
    const also: ("4h" | "equal")[] = [];
    if (equal && samePrice(equal.price, four.price)) also.push("equal");
    levels.push({ side, kind: "4h", price: four.price, time: four.time, role, also });
  }
  const htf = daily != null || four != null;
  if (htf) return;
  if (equal) {
    levels.push({ side, kind: "equal", price: equal.price, time: equal.time, role, also: [] });
    return;
  }
  if (swing) {
    levels.push({ side, kind: "swing", price: swing.price, time: swing.time, role, also: [] });
  }
}

export function detectGoldLiquidity(
  bars: readonly OrcaBar[],
  interval: string,
  sessionOpenHour: number | null,
  profile: MarketProfile | null,
): LiquidityMap {
  if (bars.length < 2) return { levels: [], event: null };
  const chartSec = intervalSeconds(interval);
  const lastClose = bars[bars.length - 1]!.close;
  const dailyCandles = rolledCandles(bars, chartSec, DAY, sessionOpenHour);
  const fourCandles = rolledCandles(bars, chartSec, FOUR_H, sessionOpenHour);
  const dailyRef = referenceFrom(dailyCandles, dailyCandles.length - 2);
  const wing = goldStructurePivot(interval);

  const levels: LiquidityLevel[] = [];
  const touches: TouchHit[] = [];

  for (const side of ["buy", "sell"] as const) {
    const dailyPrice = dailyRef ? (side === "buy" ? dailyRef.candle.high : dailyRef.candle.low) : null;
    const dailyTouch = dailyRef && dailyPrice != null
      ? firstTouch(bars, dailyRef.fromTime, side, dailyPrice, "daily")
      : null;
    if (dailyTouch) touches.push(dailyTouch);

    let fourResting: { price: number; time: number } | null = null;
    let fourHit: TouchHit | null = null;
    const oldest = Math.max(0, fourCandles.length - 1 - 6);
    for (let i = fourCandles.length - 2; i >= oldest; i -= 1) {
      const ref = referenceFrom(fourCandles, i);
      if (!ref) continue;
      const price = side === "buy" ? ref.candle.high : ref.candle.low;
      const hit = firstTouch(bars, ref.fromTime, side, price, "4h");
      if (hit) {
        if (!fourHit || hit.time >= fourHit.time) fourHit = hit;
        continue;
      }
      if (side === "buy" && price <= lastClose) continue;
      if (side === "sell" && price >= lastClose) continue;
      if (!fourResting) fourResting = { price, time: ref.candle.time };
    }
    if (fourHit) touches.push(fourHit);

    const equal = equalPool(bars, side, wing);
    const equalTouch = equal ? firstTouch(bars, equal.fromTime, side, equal.price, "equal") : null;
    if (equalTouch) touches.push(equalTouch);
    const equalResting = equal && !equalTouch ? equal : null;
    const swing = nearestSwing(bars, side, wing, lastClose);

    pushSide(
      levels,
      side,
      profile,
      dailyRef && dailyPrice != null && !dailyTouch ? { price: dailyPrice, time: dailyRef.candle.time } : null,
      fourResting,
      equalResting,
      swing,
    );
  }

  const rank: Record<LiquidityKind, number> = { daily: 3, "4h": 2, equal: 1, swing: 0 };
  let event: LiquidityEvent | null = null;
  for (const hit of touches) {
    const newer = !event || hit.time > event.time;
    const samePool = event != null
      && hit.time === event.time
      && samePrice(hit.price, event.price)
      && rank[hit.kind] > rank[event.kind];
    if (newer || samePool) {
      event = { side: hit.side, kind: hit.kind, price: hit.price, time: hit.time, touch: hit.touch };
    }
  }
  return { levels, event };
}

function poolName(level: Pick<LiquidityLevel, "side" | "kind">): string {
  if (level.kind === "daily") return level.side === "buy" ? "Daily High" : "Daily Low";
  if (level.kind === "4h") return level.side === "buy" ? "4H High" : "4H Low";
  if (level.kind === "equal") return level.side === "buy" ? "EQH" : "EQL";
  return level.side === "buy" ? "Swing High" : "Swing Low";
}

function levelText(level: LiquidityLevel): string {
  const extra = [
    level.also.includes("4h") ? "4H" : "",
    level.also.includes("equal") ? (level.side === "buy" ? "EQH" : "EQL") : "",
  ].filter(Boolean);
  const role = level.role === "draw" ? "Draw" : level.role === "fuel" ? "Fuel" : "";
  return [poolName(level), ...extra, role].filter(Boolean).join(" · ");
}

function eventText(event: LiquidityEvent): string {
  const name = poolName(event);
  return event.touch === "sweep" ? `Sweep · ${name}` : `Taken · ${name}`;
}

/** At most four resting lines and one collection mark. */
export function liquidityDrawCmds(
  map: LiquidityMap,
  lastTime: number,
  barSec: number,
): DrawCmd[] {
  const cmds: DrawCmd[] = [];
  for (const level of map.levels) {
    const color = level.side === "buy" ? BUY_COLOR : SELL_COLOR;
    cmds.push({
      kind: "line",
      t1: level.time,
      p1: level.price,
      t2: Math.max(lastTime, level.time + barSec),
      p2: level.price,
      color,
      width: 1,
      style: "dashed",
      text: levelText(level),
      hAlign: "right",
    });
  }
  if (map.event) {
    const span = Math.max(barSec, barSec * 8);
    cmds.push({
      kind: "line",
      t1: map.event.time,
      p1: map.event.price,
      t2: Math.min(lastTime, map.event.time + span),
      p2: map.event.price,
      color: map.event.side === "buy" ? BUY_COLOR : SELL_COLOR,
      width: 1,
      style: "dotted",
      text: eventText(map.event),
      hAlign: "left",
    });
  }
  return cmds;
}
