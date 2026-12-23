/**
 * Gold Forge liquidity, from handbook lesson 3.3.
 *
 * Resting levels only. A level leaves once a later candle trades through it.
 * The map is the previous completed day, week, and month, the previous 4H
 * candle, the last completed Asia, London, and New York sessions, the nearest
 * unswept higher-timeframe swing, and nearby equal highs or lows. Prices that
 * match share one line and keep every name.
 *
 * The latest collection is one mark: Sweep when the wick takes the level and
 * the close comes back, Taken when the close accepts beyond it.
 * In a bullish profile the highs are the draw and the lows are the fuel.
 * In a bearish profile the lows are the draw and the highs are the fuel.
 */

import { intervalSeconds, type Bar } from "@/domain";
import { aggregateSessionBars } from "@/infrastructure/market-data/broker-session";
import { alignFxSessionDailyTime } from "@/infrastructure/market-data/cp-chart-history";
import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { goldStructurePivot, type MarketProfile } from "./structure";

export type LiquiditySide = "buy" | "sell";
export type LiquidityKind = "month" | "week" | "daily" | "4h" | "session" | "htf" | "equal";
export type LiquidityRole = "draw" | "fuel" | "pool";
export type LiquidityTouch = "sweep" | "taken";

export interface LiquidityLevel {
  readonly side: LiquiditySide;
  readonly kind: LiquidityKind;
  readonly price: number;
  readonly time: number;
  readonly role: LiquidityRole;
  /** Handbook names that share this price, highest period first. */
  readonly names: readonly string[];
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
): readonly OrcaBar[] {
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

const NY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const SESSIONS = [
  { name: "Asia", start: 20 * 60, end: 24 * 60 },
  { name: "London", start: 3 * 60, end: 12 * 60 },
  { name: "NY", start: 8 * 60, end: 17 * 60 },
] as const;

interface NyClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly minutes: number;
}

function nyClock(timeSec: number): NyClock {
  const parts = NY.formatToParts(new Date(timeSec * 1000));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  let hour = Number(pick("hour"));
  if (hour === 24) hour = 0;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(pick("weekday"));
  return {
    year: Number(pick("year")),
    month: Number(pick("month")),
    day: Number(pick("day")),
    weekday,
    minutes: hour * 60 + Number(pick("minute")),
  };
}

function dateAfter(a: NyClock, b: NyClock): boolean {
  if (a.year !== b.year) return a.year > b.year;
  if (a.month !== b.month) return a.month > b.month;
  return a.day > b.day;
}

function sameDate(a: NyClock, b: NyClock): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

function weekKey(timeSec: number): string {
  const ny = nyClock(timeSec);
  const sunday = new Date(Date.UTC(ny.year, ny.month - 1, ny.day) - ny.weekday * 86_400_000);
  return `${sunday.getUTCFullYear()}-${sunday.getUTCMonth() + 1}-${sunday.getUTCDate()}`;
}

function monthKey(timeSec: number, sessionOpenHour: number | null): string {
  const ny = nyClock(timeSec);
  // A broker candle opening on the final evening of the month belongs to
  // the next trading date. Do not mix its high/low into the prior month.
  const date = new Date(Date.UTC(ny.year,ny.month-1,ny.day + (sessionOpenHour != null && ny.minutes >= sessionOpenHour*60 ? 1:0)));
  return `${date.getUTCFullYear()}-${date.getUTCMonth()+1}`;
}

interface PeriodExtreme {
  readonly high: number;
  readonly low: number;
  readonly time: number;
  readonly fromTime: number;
}

/** Previous completed group. The last group is still forming and is not a level. */
function previousGroup(candles: readonly OrcaBar[], keyOf: (time: number) => string): PeriodExtreme | null {
  if (candles.length < 2) return null;
  const groups: { key: string; high: number; low: number; time: number }[] = [];
  for (const candle of candles) {
    const key = keyOf(candle.time);
    const last = groups[groups.length - 1];
    if (!last || last.key !== key) {
      groups.push({ key, high: candle.high, low: candle.low, time: candle.time });
    } else {
      groups[groups.length - 1] = {
        key,
        high: Math.max(last.high, candle.high),
        low: Math.min(last.low, candle.low),
        time: last.time,
      };
    }
  }
  if (groups.length < 2) return null;
  const prev = groups[groups.length - 2]!;
  return { high: prev.high, low: prev.low, time: prev.time, fromTime: groups[groups.length - 1]!.time };
}

interface SessionExtreme {
  readonly name: string;
  readonly high: number;
  readonly low: number;
  readonly highTime: number;
  readonly lowTime: number;
  readonly fromTime: number;
}

function completedSessions(bars: readonly OrcaBar[]): SessionExtreme[] {
  const lastBar = bars[bars.length - 1];
  if (!lastBar) return [];
  const lastNy = nyClock(lastBar.time);
  const open = new Map<string, {
    name: string;
    date: NyClock;
    high: number;
    low: number;
    highTime: number;
    lowTime: number;
    lastTime: number;
  }>();
  for (const bar of bars) {
    const ny = nyClock(bar.time);
    for (const session of SESSIONS) {
      if (ny.minutes < session.start || ny.minutes >= session.end) continue;
      const id = `${session.name}|${ny.year}-${ny.month}-${ny.day}`;
      const cur = open.get(id);
      if (!cur) {
        open.set(id, {
          name: session.name,
          date: ny,
          high: bar.high,
          low: bar.low,
          highTime: bar.time,
          lowTime: bar.time,
          lastTime: bar.time,
        });
      } else {
        if (bar.high >= cur.high) {
          cur.high = bar.high;
          cur.highTime = bar.time;
        }
        if (bar.low <= cur.low) {
          cur.low = bar.low;
          cur.lowTime = bar.time;
        }
        cur.lastTime = bar.time;
      }
    }
  }
  const latest = new Map<string, SessionExtreme & { lastTime: number }>();
  for (const occ of open.values()) {
    const session = SESSIONS.find((item) => item.name === occ.name);
    if (!session) continue;
    const done = dateAfter(lastNy, occ.date) || (sameDate(lastNy, occ.date) && lastNy.minutes >= session.end);
    if (!done) continue;
    const prev = latest.get(occ.name);
    if (prev && prev.lastTime >= occ.lastTime) continue;
    latest.set(occ.name, {
      name: occ.name,
      high: occ.high,
      low: occ.low,
      highTime: occ.highTime,
      lowTime: occ.lowTime,
      fromTime: occ.lastTime + 1,
      lastTime: occ.lastTime,
    });
  }
  return [...latest.values()];
}

function htfSeries(
  bars: readonly OrcaBar[],
  chartSec: number,
  sessionOpenHour: number | null,
): readonly OrcaBar[] {
  if (chartSec <= 60) return rolledCandles(bars, chartSec, 15 * 60, sessionOpenHour);
  if (chartSec <= 5 * 60) return rolledCandles(bars, chartSec, 60 * 60, sessionOpenHour);
  if (chartSec <= 15 * 60) return rolledCandles(bars, chartSec, FOUR_H, sessionOpenHour);
  if (chartSec <= 60 * 60) return rolledCandles(bars, chartSec, DAY, sessionOpenHour);
  if (chartSec <= FOUR_H) {
    const days = rolledCandles(bars, chartSec, DAY, sessionOpenHour);
    return groupCandles(days.length > 1 ? days : bars, weekKey);
  }
  if (chartSec <= DAY) return groupCandles(bars, time=>monthKey(time,sessionOpenHour));
  return [];
}

function groupCandles(candles: readonly OrcaBar[], keyOf: (time: number) => string): OrcaBar[] {
  const out: OrcaBar[] = [];
  for (const candle of candles) {
    const key = keyOf(candle.time);
    const last = out[out.length - 1];
    if (!last || keyOf(last.time) !== key) {
      out.push({ ...candle });
      continue;
    }
    out[out.length - 1] = {
      time: last.time,
      open: last.open,
      high: Math.max(last.high, candle.high),
      low: Math.min(last.low, candle.low),
      close: candle.close,
      volume: (last.volume ?? 0) + (candle.volume ?? 0),
    };
  }
  return out;
}

const KIND_RANK: Record<LiquidityKind, number> = {
  month: 7,
  week: 6,
  daily: 5,
  "4h": 4,
  htf: 3,
  session: 2,
  equal: 1,
};

function roleFor(side: LiquiditySide, profile: MarketProfile | null): LiquidityRole {
  if (profile === "Bullish") return side === "buy" ? "draw" : "fuel";
  if (profile === "Bearish") return side === "sell" ? "draw" : "fuel";
  return "pool";
}

interface DraftLevel {
  side: LiquiditySide;
  kind: LiquidityKind;
  price: number;
  time: number;
  role: LiquidityRole;
  names: string[];
}

function place(
  levels: DraftLevel[],
  side: LiquiditySide,
  kind: LiquidityKind,
  name: string,
  price: number,
  time: number,
  profile: MarketProfile | null,
): void {
  const found = levels.find((level) => level.side === side && samePrice(level.price, price));
  if (found) {
    if (!found.names.includes(name)) found.names.push(name);
    if (KIND_RANK[kind] > KIND_RANK[found.kind]) found.kind = kind;
    if (time < found.time) found.time = time;
    return;
  }
  levels.push({
    side,
    kind,
    price,
    time,
    role: roleFor(side, profile),
    names: [name],
  });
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
  const week = previousGroup(dailyCandles, weekKey);
  const month = previousGroup(dailyCandles,time=>monthKey(time,sessionOpenHour));
  const sessions = chartSec <= 60 * 60 ? completedSessions(bars) : [];
  const higher = htfSeries(bars, chartSec, sessionOpenHour);
  const wing = goldStructurePivot(interval);
  const drafts: DraftLevel[] = [];
  const touches: TouchHit[] = [];

  const consider = (
    side: LiquiditySide,
    kind: LiquidityKind,
    name: string,
    price: number,
    time: number,
    fromTime: number,
  ) => {
    const hit = firstTouch(bars, fromTime, side, price, kind);
    if (hit) {
      touches.push(hit);
      return;
    }
    if (side === "buy" && price <= lastClose) return;
    if (side === "sell" && price >= lastClose) return;
    place(drafts, side, kind, name, price, time, profile);
  };

  for (const side of ["buy", "sell"] as const) {
    const pick = (extreme: { high: number; low: number }) => (side === "buy" ? extreme.high : extreme.low);
    if (month) {
      consider(side, "month", side === "buy" ? "PMH" : "PML", pick(month), month.time, month.fromTime);
    }
    if (week) {
      consider(side, "week", side === "buy" ? "PWH" : "PWL", pick(week), week.time, week.fromTime);
    }
    if (dailyRef) {
      const price = side === "buy" ? dailyRef.candle.high : dailyRef.candle.low;
      consider(side, "daily", side === "buy" ? "PDH" : "PDL", price, dailyRef.candle.time, dailyRef.fromTime);
    }

    let fourHit: TouchHit | null = null;
    let fourResting: { price: number; time: number } | null = null;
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
    if (fourResting) {
      place(drafts, side, "4h", side === "buy" ? "4H High" : "4H Low", fourResting.price, fourResting.time, profile);
    }

    for (const session of sessions) {
      const price = side === "buy" ? session.high : session.low;
      const time = side === "buy" ? session.highTime : session.lowTime;
      consider(
        side,
        "session",
        side === "buy" ? `${session.name} High` : `${session.name} Low`,
        price,
        time,
        session.fromTime,
      );
    }

    const htfSwings = swings(higher, 2, side);
    let htfBest: Swing | null = null;
    for (const swing of htfSwings) {
      if (side === "buy" ? swing.price <= lastClose : swing.price >= lastClose) continue;
      const fromTime = higher[swing.index + 1]?.time ?? swing.time + 1;
      const hit = firstTouch(bars, fromTime, side, swing.price, "htf");
      if (hit) {
        touches.push(hit);
        continue;
      }
      if (!htfBest || Math.abs(swing.price - lastClose) < Math.abs(htfBest.price - lastClose)) htfBest = swing;
    }
    if (htfBest) {
      place(drafts, side, "htf", side === "buy" ? "HTF High" : "HTF Low", htfBest.price, htfBest.time, profile);
    }

    const equal = equalPool(bars, side, wing);
    if (equal) {
      consider(side, "equal", side === "buy" ? "EQH" : "EQL", equal.price, equal.time, equal.fromTime);
    }
  }

  let event: LiquidityEvent | null = null;
  for (const hit of touches) {
    const newer = !event || hit.time > event.time;
    const samePool = event != null
      && hit.time === event.time
      && samePrice(hit.price, event.price)
      && KIND_RANK[hit.kind] > KIND_RANK[event.kind];
    if (newer || samePool) {
      event = { side: hit.side, kind: hit.kind, price: hit.price, time: hit.time, touch: hit.touch };
    }
  }
  return {
    levels: drafts.map((level) => ({ ...level, names: [...level.names] })),
    event,
  };
}

function eventName(event: Pick<LiquidityEvent, "side" | "kind">): string {
  if (event.kind === "month") return event.side === "buy" ? "PMH" : "PML";
  if (event.kind === "week") return event.side === "buy" ? "PWH" : "PWL";
  if (event.kind === "daily") return event.side === "buy" ? "PDH" : "PDL";
  if (event.kind === "4h") return event.side === "buy" ? "4H High" : "4H Low";
  if (event.kind === "htf") return event.side === "buy" ? "HTF High" : "HTF Low";
  if (event.kind === "session") return event.side === "buy" ? "Session High" : "Session Low";
  return event.side === "buy" ? "EQH" : "EQL";
}

function levelText(level: LiquidityLevel): string {
  const role = level.role === "draw" ? "Draw" : level.role === "fuel" ? "Fuel" : "";
  return [...level.names, role].filter(Boolean).join(" · ");
}

function eventText(event: LiquidityEvent): string {
  return event.touch === "sweep" ? `Sweep · ${eventName(event)}` : `Taken · ${eventName(event)}`;
}

/** One line per resting price, plus the latest collection. */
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
