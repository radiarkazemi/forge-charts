import { describe, expect, it } from "vitest";
import {
  computeIctConfirmedRanges,
  computeMultiTfDealingRanges,
  equilibriumReturnTime,
  MULTI_TF_DR_DEFAULTS,
  type MultiTfDealingRangesOptions,
} from "../src/features/dealing-ranges/runtime";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import { aggregateSessionBars, alignSessionBarTime } from "../src/infrastructure/market-data/broker-session";
import { alignFxSessionDailyTime } from "../src/infrastructure/market-data/cp-chart-history";
import { DEALING_RANGES_DEFAULTS, dealingRangesOptionsFromMap } from "../src/features/chart/dealing-ranges-indicator";
import { GOLD_FORGE_DEFAULTS, goldForgeOptionsFromMap } from "../src/features/chart/gold-forge-indicator";
import type { ConfirmedDealingRange } from "../src/features/pine/orca-runtime";

function opts(patch: Partial<MultiTfDealingRangesOptions> = {}): MultiTfDealingRangesOptions {
  return {
    ...MULTI_TF_DR_DEFAULTS,
    smartScales: false,
    pivotLeft: 2,
    pivotRight: 2,
    minRangePct: 0,
    hideNested: true,
    maxRanges: 4,
    lookbackDays: 400,
    requireBosConfirm: false,
    handbook: true,
    ...patch,
  };
}

function bars(points: Array<[number, number]>, start = 1_700_000_000, step = 300): OrcaBar[] {
  return points.map(([high, low], index) => {
    const close = (high + low) / 2;
    return { time: start + index * step, open: close, high, low, close };
  });
}

/** Bearish swing high, then a swing low, with a deeper wick between them. */
function bearishHeld(): OrcaBar[] {
  const points: Array<[number, number]> = [];
  const push = (n: number, high: number, low: number) => {
    for (let i = 0; i < n; i += 1) points.push([high, low]);
  };
  push(5, 114, 108);
  points[3] = [110, 105];
  points[4] = [116, 110];
  points.push([120, 112]);
  push(6, 108, 100);
  points[8] = [107, 88];
  points[9] = [106, 88];
  points.push([102, 90]);
  push(6, 108, 96);
  return bars(points);
}

describe("dealing range borders", () => {
  it("uses the wick high and wick low, and puts bearish OTE in premium", () => {
    const series = bearishHeld();
    const ranges = computeIctConfirmedRanges(series, opts(), series[series.length - 1]!.time + 1);
    const dr = ranges.find((range) => !range.bullish);
    expect(dr).toBeTruthy();
    expect(dr.top).toBe(120);
    expect(dr.bot).toBe(88);
    expect(dr.mid).toBe(104);
    expect(dr.ote618).toBeGreaterThan(dr.mid);
    expect(dr.ote786).toBeGreaterThan(dr.ote618);
    expect(dr.ote618).toBeCloseTo(88 + (120 - 88) * 0.618, 6);
    expect(dr.top).toBe(Math.max(...series.map((bar) => bar.high)));
    expect(dr.bot).toBe(Math.min(...series.map((bar) => bar.low)));
  });

  it("puts bullish OTE in discount", () => {
    const points: Array<[number, number]> = [];
    for (let i = 0; i < 5; i += 1) points.push([112, 108]);
    points.push([110, 100]);
    for (let i = 0; i < 6; i += 1) points.push([120, 112]);
    points.push([140, 130]);
    for (let i = 0; i < 6; i += 1) points.push([132, 124]);
    const series = bars(points);
    const ranges = computeIctConfirmedRanges(series, opts(), series[series.length - 1]!.time + 1);
    expect(ranges).toHaveLength(1);
    const dr = ranges[0]!;
    expect(dr.bullish).toBe(true);
    expect(dr.bot).toBe(100);
    expect(dr.top).toBe(140);
    expect(dr.mid).toBe(120);
    expect(dr.ote618).toBeLessThan(dr.mid);
    expect(dr.ote786).toBeLessThan(dr.ote618);
  });

  it("includes a wick that is still extending the active range", () => {
    const series = bearishHeld();
    const last = series[series.length - 1]!;
    series.push({
      time: last.time + 300,
      open: 90,
      high: 96,
      low: 87,
      close: 91,
    });
    const now = series[series.length - 1]!.time + 1;
    const ranges = computeIctConfirmedRanges(series, opts(), now);
    const dr = ranges.find((range) => !range.bullish && range.top === 120);
    expect(dr).toBeTruthy();
    expect(dr!.bot).toBe(87);
    expect(dr!.t1).toBe(series[series.length - 1]!.time);
    assertWickRange(series, dr!);
  });

  it("keeps the larger range when a newer one sits inside it", () => {
    const points: Array<[number, number]> = [];
    for (let i = 0; i < 5; i += 1) points.push([130, 124]);
    points.push([140, 132]);
    for (let i = 0; i < 6; i += 1) points.push([120, 112]);
    points.push([110, 100]);
    for (let i = 0; i < 6; i += 1) points.push([122, 114]);
    points.push([125, 118]);
    for (let i = 0; i < 6; i += 1) points.push([122, 117]);
    points.push([118, 115]);
    for (let i = 0; i < 6; i += 1) points.push([122, 116]);
    const series = bars(points);
    const now = series[series.length - 1]!.time + 1;
    const kept = computeIctConfirmedRanges(series, opts({ maxRanges: 1 }), now);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.top).toBe(140);
    expect(kept[0]!.bot).toBe(100);
  });
});

describe("50% return", () => {
  it("starts a solid line at the first bar that comes back to equilibrium", () => {
    const points: Array<[number, number]> = [];
    for (let i = 0; i < 5; i += 1) points.push([112, 108]);
    points.push([110, 100]);
    for (let i = 0; i < 6; i += 1) points.push([120, 112]);
    points.push([140, 130]);
    for (let i = 0; i < 10; i += 1) points.push([136, 128]);
    const held = bars(points, Math.floor(Date.now() / 1000) - 86_400);
    const now = held[held.length - 1]!.time + 1;
    const before = computeIctConfirmedRanges(held, opts(), now);
    const bull = before.find((range) => range.bullish);
    expect(bull).toBeTruthy();
    expect(equilibriumReturnTime(held, bull!)).toBeNull();
    const quiet = computeMultiTfDealingRanges(held, "5", opts({ slots: [] }));
    expect(quiet.some((cmd) => cmd.color === "#F5C451" && cmd.p1 === bull!.mid)).toBe(false);

    const last = held[held.length - 1]!;
    const returned = [
      ...held,
      { time: last.time + 300, open: 126, high: 127, low: 118, close: 121 },
    ];
    const touch = returned[returned.length - 1]!.time;
    const after = computeIctConfirmedRanges(returned, opts(), touch + 1).find((range) => range.bullish);
    expect(after).toBeTruthy();
    expect(equilibriumReturnTime(returned, after!)).toBe(touch);
    const cmds = computeMultiTfDealingRanges(returned, "5", opts({ slots: [], extendToLast: true }));
    const line = cmds.find((cmd) => cmd.style === "solid" && cmd.p1 === after!.mid && cmd.color === "#F5C451");
    expect(line).toBeTruthy();
    expect(line!.t1).toBe(touch);
    expect(line!.p2).toBe(after!.mid);
    expect(line!.text).toContain("50%");
    expect(line!.t1).toBeGreaterThan(after!.t1);
  });

  it("does not treat the move that built the range as a return to 50%", () => {
    const series = bearishHeld();
    const dr = computeIctConfirmedRanges(series, opts(), series[series.length - 1]!.time + 1).find(
      (range) => !range.bullish,
    );
    expect(dr).toBeTruthy();
    const touch = equilibriumReturnTime(series, dr!);
    expect(touch).not.toBeNull();
    expect(touch!).toBeGreaterThan(dr!.t1);
    const between = series.filter((bar) => bar.time > dr!.t0 && bar.time <= dr!.t1);
    expect(between.some((bar) => bar.low <= dr!.mid && bar.high >= dr!.mid)).toBe(true);
  });
});

describe("multi-timeframe session candles", () => {
  const openHour = 18;
  const start = Date.UTC(2026, 0, 11, 23, 0, 0) / 1000;
  const fourH = 4 * 3600;

  function sessionSeries(): { bars: OrcaBar[]; spike: number; lowAt: number } {
    const per = fourH / 300;
    const highs = Array.from({ length: 24 }, (_, candle) => (candle === 8 ? 2100 : 2000 + candle * 4));
    const lows = Array.from({ length: 24 }, (_, candle) => (candle === 16 ? 1900 : 1960 + candle * 2));
    const out: OrcaBar[] = [];
    let spike = 0;
    let lowAt = 0;
    for (let candle = 0; candle < highs.length; candle += 1) {
      for (let step = 0; step < per; step += 1) {
        const time = start + candle * fourH + step * 300;
        const high = highs[candle]!;
        const low = lows[candle]!;
        const close = (high + low) / 2;
        out.push({ time, open: close, high, low, close });
        if (candle === 8 && step === 2) spike = time;
        if (candle === 16 && step === 2) lowAt = time;
      }
    }
    return { bars: out, spike, lowAt };
  }

  it("draws the 4H range on the broker session candle, not the UTC bucket", () => {
    const { bars: series, spike, lowAt } = sessionSeries();
    const base = opts({
      showChartTf: false,
      sessionOpenHour: openHour,
      extendToLast: false,
      slots: [{ enable: true, htf: "240" }],
    });
    const cmds = computeMultiTfDealingRanges(series, "5", base);
    const tops = cmds.filter((cmd) => cmd.kind === "line" && cmd.p1 === 2100);
    expect(tops.length).toBeGreaterThan(0);
    const sessionOpen = alignSessionBarTime(spike, fourH, openHour);
    const utcOpen = Math.floor(spike / fourH) * fourH;
    expect(sessionOpen).not.toBe(utcOpen);
    expect(tops.every((cmd) => cmd.t1 === sessionOpen)).toBe(true);
    const lowLine = cmds.find((cmd) => cmd.kind === "line" && cmd.p1 === 1900);
    expect(lowLine?.t1).toBe(sessionOpen);
    expect(lowLine?.t2).toBe(alignSessionBarTime(lowAt, fourH, openHour));

    const utc = computeMultiTfDealingRanges(series, "5", { ...base, sessionOpenHour: null });
    const utcOnSession = utc.find((cmd) => cmd.kind === "line" && cmd.p1 === 2100 && cmd.t1 === sessionOpen);
    expect(utcOnSession).toBeUndefined();
  });

  it("draws the daily range on the New York session day", () => {
    const days = 26;
    const series: OrcaBar[] = [];
    for (let day = 0; day < days; day += 1) {
      for (let hour = 0; hour < 24; hour += 1) {
        const time = start + day * 86_400 + hour * 3600;
        const high = day === 8 ? 2200 : 2000 + day;
        const low = day === 16 ? 1800 : 1980 + day;
        const close = (high + low) / 2;
        series.push({ time, open: close, high, low, close });
      }
    }
    const cmds = computeMultiTfDealingRanges(
      series,
      "60",
      opts({
        showChartTf: false,
        sessionOpenHour: openHour,
        extendToLast: false,
        slots: [{ enable: true, htf: "1D" }],
      }),
    );
    const top = cmds.find((cmd) => cmd.kind === "line" && cmd.p1 === 2200);
    const bot = cmds.find((cmd) => cmd.kind === "line" && cmd.p1 === 1800);
    expect(top).toBeTruthy();
    expect(bot).toBeTruthy();
    const highTime = start + 8 * 86_400;
    const lowTime = start + 16 * 86_400;
    expect(top!.t1).toBe(alignFxSessionDailyTime(highTime, openHour));
    expect(bot!.t1).toBe(top!.t1);
    expect(bot!.t2).toBe(alignFxSessionDailyTime(lowTime, openHour));
    const rolled = aggregateSessionBars(
      series.map((bar) => ({ ...bar, volume: 0 })),
      fourH,
      openHour,
    );
    expect(rolled.length).toBeGreaterThan(20);
    expect(rolled.every((bar) => alignSessionBarTime(bar.time, fourH, openHour) === bar.time)).toBe(true);
  });
});

function tehran(sec: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(sec * 1000));
}

function assertWickRange(source: readonly OrcaBar[], range: ConfirmedDealingRange): void {
  const from = Math.min(range.t0, range.t1);
  const to = Math.max(range.t0, range.t1);
  const window = source.filter((bar) => bar.time >= from && bar.time <= to);
  expect(window.length).toBeGreaterThan(1);
  expect(range.top).toBe(Math.max(...window.map((bar) => bar.high)));
  expect(range.bot).toBe(Math.min(...window.map((bar) => bar.low)));
  expect(range.mid).toBe((range.top + range.bot) / 2);
  expect(window.some((bar) => bar.time === range.t0)).toBe(true);
  expect(window.some((bar) => bar.time === range.t1)).toBe(true);
  if (range.bullish) {
    expect(range.ote618).toBeLessThan(range.mid);
    expect(range.ote786).toBeLessThan(range.ote618);
    expect(range.ote618).toBeCloseTo(range.top - (range.top - range.bot) * 0.618, 6);
  } else {
    expect(range.ote618).toBeGreaterThan(range.mid);
    expect(range.ote786).toBeGreaterThan(range.ote618);
    expect(range.ote618).toBeCloseTo(range.bot + (range.top - range.bot) * 0.618, 6);
  }
}

async function loadGold(interval: string, timeframe: string, limit: number): Promise<OrcaBar[]> {
  const url =
    `https://forgechart.ir/crypto-chart/history?symbol=xauusd&interval=${interval}` +
    `&timeframe=${timeframe}&group=1&limit=${limit}`;
  const response = await fetch(url);
  expect(response.ok).toBe(true);
  const body = (await response.json()) as { bars?: number[][] };
  const parsed = (body.bars ?? [])
    .map((row) => ({
      time: Number(row[0]) > 1e12 ? Math.floor(Number(row[0]) / 1000) : Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
    }))
    .filter((bar) => [bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite))
    .sort((a, b) => a.time - b.time);
  const out: OrcaBar[] = [];
  for (const bar of parsed) {
    if (out.length > 0 && out[out.length - 1]!.time === bar.time) out[out.length - 1] = bar;
    else out.push(bar);
  }
  return out;
}

function rollClock(source: readonly OrcaBar[], stepSec: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of source) {
    const start = Math.floor(bar.time / stepSec) * stepSec;
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

function rollDaily(source: readonly OrcaBar[], openHour: number): OrcaBar[] {
  const out: OrcaBar[] = [];
  let cur: OrcaBar | null = null;
  let bucket = -1;
  for (const bar of source) {
    const start = alignFxSessionDailyTime(bar.time, openHour);
    if (!cur || start !== bucket) {
      if (cur) out.push(cur);
      bucket = start;
      cur = { ...bar, time: start };
    } else {
      cur = {
        time: start,
        open: cur.open,
        high: Math.max(cur.high, bar.high),
        low: Math.min(cur.low, bar.low),
        close: bar.close,
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

describe("live FOREXCOM gold", () => {
  it("matches real 1H, 4H, and daily wicks", async () => {
    const hourly = await loadGold("60", "1h", 900);
    expect(hourly.length).toBeGreaterThan(200);
    const now = hourly[hourly.length - 1]!.time + 1;
    const settings = opts({
      smartScales: true,
      pivotLeft: 5,
      pivotRight: 5,
      minRangePct: 0.15,
      maxRanges: 20,
      sessionOpenHour: 18,
    });

    const hourRanges = computeIctConfirmedRanges(hourly, settings, now);
    expect(hourRanges.length).toBeGreaterThan(0);
    for (const range of hourRanges) assertWickRange(hourly, range);

    const session4h = aggregateSessionBars(
      hourly.map((bar) => ({ ...bar, volume: 0 })),
      4 * 3600,
      18,
    ).map((bar) => ({ ...bar }));
    expect(session4h.every((bar) => alignSessionBarTime(bar.time, 4 * 3600, 18) === bar.time)).toBe(true);
    const fourRanges = computeIctConfirmedRanges(session4h, settings, now);
    expect(fourRanges.length).toBeGreaterThan(0);
    for (const range of fourRanges) {
      assertWickRange(session4h, range);
      expect(alignSessionBarTime(range.t0, 4 * 3600, 18)).toBe(range.t0);
      expect(alignSessionBarTime(range.t1, 4 * 3600, 18)).toBe(range.t1);
    }

    const daily = rollDaily(hourly, 18);
    expect(daily.length).toBeGreaterThan(20);
    const dayRanges = computeIctConfirmedRanges(daily, settings, now);
    expect(dayRanges.length).toBeGreaterThan(0);
    for (const range of dayRanges) {
      assertWickRange(daily, range);
      expect(alignFxSessionDailyTime(range.t0, 18)).toBe(range.t0);
      expect(alignFxSessionDailyTime(range.t1, 18)).toBe(range.t1);
    }

    const painted = computeMultiTfDealingRanges(
      hourly,
      "60",
      opts({
        ...settings,
        showChartTf: true,
        extendToLast: false,
        slots: [
          { enable: true, htf: "240" },
          { enable: true, htf: "1D" },
        ],
      }),
    );
    const paintedPrices = new Set(
      painted.filter((cmd) => cmd.kind === "line").map((cmd) => cmd.p1),
    );
    for (const range of [...hourRanges, ...fourRanges, ...dayRanges].slice(-12)) {
      expect(paintedPrices.has(range.top)).toBe(true);
      expect(paintedPrices.has(range.bot)).toBe(true);
    }
    const returns = painted.filter((cmd) => cmd.color === "#F5C451");
    expect(returns.length).toBeGreaterThan(0);
    const mids = new Set([...hourRanges, ...fourRanges, ...dayRanges].map((range) => range.mid));
    for (const line of returns) {
      expect(line.style).toBe("solid");
      expect(mids.has(line.p1)).toBe(true);
      expect(String(line.text ?? "")).toContain("50%");
    }

    const show = (label: string, ranges: readonly ConfirmedDealingRange[]) => {
      const last = ranges[ranges.length - 1];
      if (!last) return;
      console.log(
        `${label} ${last.bullish ? "bull" : "bear"} ${last.bot} → ${last.top} eq ${last.mid} ` +
          `${tehran(last.t0)} → ${tehran(last.t1)}`,
      );
    };
    show("1H", hourRanges);
    show("4H", fourRanges);
    show("1D", dayRanges);
  }, 30_000);

  it("matches real 5m and 15m wicks", async () => {
    const one = await loadGold("1", "1m", 2000);
    expect(one.length).toBeGreaterThan(400);
    const five = rollClock(one, 5 * 60);
    const now = five[five.length - 1]!.time + 1;
    const settings = opts({
      smartScales: true,
      pivotLeft: 5,
      pivotRight: 5,
      minRangePct: 0.15,
      maxRanges: 20,
    });
    const fiveRanges = computeIctConfirmedRanges(five, settings, now);
    expect(fiveRanges.length).toBeGreaterThan(0);
    for (const range of fiveRanges) assertWickRange(five, range);

    const fifteen = rollClock(one, 15 * 60);
    const fifteenRanges = computeIctConfirmedRanges(fifteen, settings, now);
    expect(fifteenRanges.length).toBeGreaterThan(0);
    for (const range of fifteenRanges) {
      assertWickRange(fifteen, range);
      expect(range.t0 % (15 * 60)).toBe(0);
      expect(range.t1 % (15 * 60)).toBe(0);
    }
    const last = fifteenRanges[fifteenRanges.length - 1]!;
    console.log(
      `15m ${last.bullish ? "bull" : "bear"} ${last.bot} → ${last.top} eq ${last.mid} ` +
        `${tehran(last.t0)} → ${tehran(last.t1)}`,
    );
  }, 30_000);
});

describe("Gold Forge module", () => {
  it("draws only the latest range on the chart timeframe", () => {
    const map = new Map<string, unknown>([
      ...Object.entries(GOLD_FORGE_DEFAULTS),
      ["htf1Enable", true],
      ["htf2Enable", true],
      ["htf3Enable", true],
      ["htf4Enable", true],
      ["maxRanges", 6],
      ["showChartTf", false],
    ]);
    const next = goldForgeOptionsFromMap(map);
    expect(next.showChartTf).toBe(true);
    expect(next.maxRanges).toBe(1);
    expect(next.hideNested).toBe(false);
    expect(next.smartScales).toBe(false);
    expect(next.handbook).toBe(true);
    expect(next.slots.every((slot) => slot.enable === false)).toBe(true);

    const points: Array<[number, number]> = [];
    for (let i = 0; i < 5; i += 1) points.push([130, 124]);
    points.push([140, 132]);
    for (let i = 0; i < 6; i += 1) points.push([120, 112]);
    points.push([110, 100]);
    for (let i = 0; i < 6; i += 1) points.push([122, 114]);
    points.push([125, 118]);
    for (let i = 0; i < 6; i += 1) points.push([122, 117]);
    points.push([118, 115]);
    for (let i = 0; i < 6; i += 1) points.push([122, 116]);
    const series = bars(points, Math.floor(Date.now() / 1000) - 86_400);
    const now = series[series.length - 1]!.time + 1;
    const paintOpts = { ...next, pivotLeft: 2, pivotRight: 2 };
    const all = computeIctConfirmedRanges(series, { ...paintOpts, maxRanges: 20 }, now);
    const latest = computeIctConfirmedRanges(series, paintOpts, now);
    expect(all.length).toBeGreaterThan(1);
    expect(latest).toHaveLength(1);
    expect(latest[0]!.t1).toBe(all[all.length - 1]!.t1);
    expect(latest[0]!.top).toBe(all[all.length - 1]!.top);
    const painted = computeMultiTfDealingRanges(series, "15", paintOpts);
    const solidTops = painted.filter((cmd) => cmd.kind === "line" && cmd.style === "solid" && cmd.p1 === latest[0]!.top);
    expect(solidTops.length).toBeGreaterThan(0);
    expect(painted.some((cmd) => cmd.kind === "line" && cmd.style === "solid" && cmd.p1 === 140)).toBe(false);
  });

  it("turns every dealing-range slot off when the module is off", () => {
    const map = new Map<string, unknown>([
      ["moduleDr", false],
      ["htf1Enable", true],
      ["htf1", "15"],
      ["showChartTf", true],
    ]);
    const next = goldForgeOptionsFromMap(map);
    expect(next.showChartTf).toBe(false);
    expect(next.handbook).toBe(true);
    expect(next.slots.every((slot) => slot.enable === false)).toBe(true);
  });
});

describe("Dealing Ranges indicator", () => {
  it("keeps the original swing borders and does not draw the 50% return line", () => {
    const ict = dealingRangesOptionsFromMap(new Map(Object.entries(DEALING_RANGES_DEFAULTS)));
    expect(ict.handbook).toBeFalsy();
    const series = bearishHeld();
    const now = series[series.length - 1]!.time + 1;
    const shared = { smartScales: false, pivotLeft: 2, pivotRight: 2, minRangePct: 0, maxRanges: 4, lookbackDays: 400 };
    const original = computeIctConfirmedRanges(series, { ...ict, ...shared }, now).find((range) => !range.bullish);
    const handbook = computeIctConfirmedRanges(series, opts(), now).find((range) => !range.bullish);
    expect(handbook!.bot).toBe(88);
    expect(original!.bot).not.toBe(88);
    expect(original!.ote618).toBeCloseTo(original!.top - (original!.top - original!.bot) * 0.618, 6);
    const painted = computeMultiTfDealingRanges(series, "5", { ...ict, ...shared, showChartTf: true, slots: [] });
    expect(painted.some((cmd) => cmd.color === "#F5C451")).toBe(false);
  });
});
