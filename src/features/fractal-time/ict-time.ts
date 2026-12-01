/**
 * "ICT Fractal & Time Alignment" (Pine v6) on the continuous 17:00 NY grid.
 * Every rule here mirrors the Pine source bar for bar so the chart, the
 * dashboard and the setup scanner agree with TradingView.
 */

import { nyClock } from "./engine";

const DAY = 86_400;

export type IctMode = "phase" | "sameQ";
export type IctQ = "Q1" | "Q2" | "Q3" | "Q4";
export type IctMacro = "London 1" | "London 2" | "NY 1" | "NY 2";
export type IctTuesdayRule = "rollover" | "midnight";

export type IctTimeInputs = {
  mode: IctMode;
  useYear: boolean;
  wantYear: IctQ | "Q3–Q4";
  useMonth: boolean;
  wantMonth: "W1" | "W2" | "W3" | "W4+" | "W3–W4+";
  useWeek: boolean;
  wantWeek: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Wed–Thu";
  useDay: boolean;
  wantDay: IctQ;
  useH4: boolean;
  wantH4: IctQ;
  useH1: boolean;
  wantH1: IctQ;
  useMacro: boolean;
  wantMacro: IctMacro | "Any";
  tuesdayRule: IctTuesdayRule;
};

export const ICT_TIME_DEFAULTS: IctTimeInputs = {
  mode: "phase",
  useYear: false,
  wantYear: "Q3–Q4",
  useMonth: true,
  wantMonth: "W3–W4+",
  useWeek: true,
  wantWeek: "Wed–Thu",
  useDay: false,
  wantDay: "Q3",
  useH4: true,
  wantH4: "Q2",
  useH1: false,
  wantH1: "Q1",
  useMacro: true,
  wantMacro: "NY 2",
  tuesdayRule: "rollover",
};

/** NY minute windows, end exclusive. */
export const ICT_MACROS: readonly { name: IctMacro; start: number; end: number }[] = [
  { name: "London 1", start: 150, end: 180 },
  { name: "London 2", start: 240, end: 270 },
  { name: "NY 1", start: 530, end: 550 },
  { name: "NY 2", start: 590, end: 610 },
];

export const LONDON_START = 2 * 60;
export const LONDON_END = 5 * 60;
const ASIA_OPEN = 19 * 60;

const DOW_TEXT = ["Weekend", "Mon", "Tue", "Wed", "Thu", "Fri", "Weekend"] as const;
const PHASE = ["—", "Accumulation", "Manipulation", "Distribution", "Expansion / reversal"] as const;

export type IctClock = {
  /** Trading date as UTC midnight seconds (rolls at 17:00 NY). */
  tradeDate: number;
  nyDate: number;
  localMinute: number;
  nyMinute: number;
  tradeYear: number;
  tradeMonth: number;
  /** 0 Sun … 6 Sat of the trading date. */
  tradeDow: number;
  tradeWeekday: boolean;
  tradeWeek: number;
  yearQ: number;
  monthInQ: number;
  monthW: number;
  monthQ: number;
  weekQ: number;
  dayQ: number;
  block: number;
  h4Q: number;
  h1Q: number;
  fromRollover: number;
  macro: IctMacro | null;
};

const q = (minutesFromStart: number, span: number) => Math.floor(minutesFromStart / span) + 1;
const qText = (n: number) => `Q${n}`;

/** Pine weekBucket: W1 starts on the first Monday; an opening weekend does not count. */
export function monthWeekBucket(tradeDate: number): number {
  const d = new Date(tradeDate * 1000);
  const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  const firstDow = new Date(first * 1000).getUTCDay();
  const mondayOffset = (firstDow + 6) % 7;
  const openingWeekend = firstDow === 6 || firstDow === 0 ? 1 : 0;
  return Math.max(1, Math.floor(((tradeDate - first) / DAY + mondayOffset) / 7) + 1 - openingWeekend);
}

const offsetByHour = new Map<number, number>();

/** NY wall clock as seconds since 1970 in "local UTC"; offsets cached per UTC hour. */
export function nyLocalSec(timeSec: number): number {
  const hourKey = Math.floor(timeSec / 3_600);
  let off = offsetByHour.get(hourKey);
  if (off == null) {
    const probe = hourKey * 3_600;
    const ny = nyClock(probe);
    off = Date.UTC(ny.year, ny.month - 1, ny.day, ny.hour, ny.minute) / 1000 - probe;
    if (offsetByHour.size > 50_000) offsetByHour.clear();
    offsetByHour.set(hourKey, off);
  }
  return timeSec + off;
}

/** UTC seconds of a NY wall-clock minute on `nyDate` (UTC midnight seconds). */
export function nyWallToUtc(nyDate: number, minute: number): number {
  const guess = nyDate + minute * 60;
  const first = guess - (nyLocalSec(guess) - guess);
  return guess - (nyLocalSec(first) - first);
}

export function ictClock(timeSec: number, smallChart: boolean): IctClock {
  const local = nyLocalSec(timeSec);
  const localMinute = Math.floor((((local % DAY) + DAY) % DAY) / 60);
  const nyDate = local - (((local % DAY) + DAY) % DAY);
  const ny = { minute: localMinute % 60 };
  const tradeDate = nyDate + (localMinute >= 17 * 60 ? DAY : 0);
  const td = new Date(tradeDate * 1000);
  const tradeYear = td.getUTCFullYear();
  const tradeMonth = td.getUTCMonth() + 1;
  const tradeDow = td.getUTCDay();
  const tradeWeekday = tradeDow >= 1 && tradeDow <= 5;
  const monthW = monthWeekBucket(tradeDate);
  const fromRollover = (localMinute - 17 * 60 + 1440) % 1440;
  let macro: IctMacro | null = null;
  if (smallChart && tradeWeekday) {
    for (const m of ICT_MACROS) if (localMinute >= m.start && localMinute < m.end) macro = m.name;
  }
  return {
    tradeDate,
    nyDate,
    localMinute,
    nyMinute: ny.minute,
    tradeYear,
    tradeMonth,
    tradeDow,
    tradeWeekday,
    tradeWeek: tradeDate - ((tradeDow + 6) % 7) * DAY,
    yearQ: q(tradeMonth - 1, 3),
    monthInQ: ((tradeMonth - 1) % 3) + 1,
    monthW,
    monthQ: Math.min(monthW, 4),
    weekQ: tradeDow === 1 ? 1 : tradeDow === 2 ? 2 : tradeDow === 3 || tradeDow === 4 ? 3 : tradeDow === 5 ? 4 : 0,
    dayQ: q(fromRollover, 360),
    block: q(fromRollover, 240),
    h4Q: q(fromRollover % 240, 60),
    h1Q: q(ny.minute, 15),
    fromRollover,
    macro,
  };
}

export type IctChartKind = { barMinutes: number; intraday: boolean; daily: boolean };

export function ictChartKind(barSec: number): IctChartKind {
  const intraday = barSec > 0 && barSec < DAY && barSec % 60 === 0;
  return { barMinutes: intraday ? barSec / 60 : 0, intraday, daily: barSec === DAY };
}

export type IctLayerRow = { layer: string; current: string; status: string; pass: boolean };

export type IctAlignment = {
  clock: IctClock;
  aligned: boolean;
  selected: number;
  eligible: number;
  matched: number;
  commonQ: number | null;
  status: string;
  rows: IctLayerRow[];
};

export function ictAlignment(timeSec: number, inputs: IctTimeInputs, chart: IctChartKind): IctAlignment {
  const m = chart.barMinutes;
  const hasMacroData = chart.intraday && (m === 1 || m === 5);
  const hasHourGrid = chart.intraday && m <= 60 && 60 % Math.max(m, 1) === 0;
  const hasMinuteGrid = chart.intraday && m <= 15 && 15 % Math.max(m, 1) === 0;
  const dateOk = chart.intraday || chart.daily;
  const c = ictClock(timeSec, hasMacroData);
  const sameMode = inputs.mode === "sameQ";
  const smallChart = hasMacroData && c.tradeWeekday;
  const dowText = DOW_TEXT[c.tradeDow]!;

  const enabled = [
    inputs.useYear,
    inputs.useMonth,
    inputs.useWeek,
    inputs.useDay,
    inputs.useH4,
    inputs.useH1,
    inputs.useMacro && !sameMode,
  ];
  const available = [
    dateOk,
    dateOk,
    dateOk && c.tradeWeekday,
    hasHourGrid && c.tradeWeekday,
    hasHourGrid && c.tradeWeekday,
    hasMinuteGrid && c.tradeWeekday,
    smallChart,
  ];
  const phasePass = [
    inputs.wantYear === qText(c.yearQ) || (inputs.wantYear === "Q3–Q4" && c.yearQ >= 3),
    inputs.wantMonth === `W${c.monthW}` ||
      (inputs.wantMonth === "W4+" && c.monthW >= 4) ||
      (inputs.wantMonth === "W3–W4+" && c.monthW >= 3),
    inputs.wantWeek === dowText || (inputs.wantWeek === "Wed–Thu" && c.weekQ === 3),
    inputs.wantDay === qText(c.dayQ),
    inputs.wantH4 === qText(c.h4Q),
    inputs.wantH1 === qText(c.h1Q),
    c.macro != null && (inputs.wantMacro === "Any" || inputs.wantMacro === c.macro),
  ];
  const quarters = [c.yearQ, c.monthQ, c.weekQ, c.dayQ, c.h4Q, c.h1Q, 0];

  let selected = 0;
  let eligible = 0;
  let matched = 0;
  let commonQ: number | null = null;
  for (let i = 0; i < 7; i += 1) {
    if (!enabled[i]) continue;
    selected += 1;
    if (!available[i]) continue;
    eligible += 1;
    if (sameMode && commonQ == null) commonQ = quarters[i]!;
    if (sameMode ? quarters[i] === commonQ : phasePass[i]) matched += 1;
  }
  const aligned = selected >= 2 && eligible === selected && matched === selected;

  const yearPhase = c.yearQ >= 3 ? "Distribution" : PHASE[c.yearQ]!;
  const monthPhase = c.monthW >= 3 ? "Expansion" : PHASE[c.monthW]!;
  const values = [
    `${qText(c.yearQ)} · M${c.monthInQ} · ${yearPhase}`,
    `W${c.monthW} · ${monthPhase}`,
    `${dowText} · ${PHASE[c.weekQ] ?? "—"}`,
    chart.intraday && c.tradeWeekday ? `${qText(c.dayQ)} · 6-hour blocks` : "N/A",
    chart.intraday && c.tradeWeekday ? `C${c.block} · ${qText(c.h4Q)}` : "N/A",
    hasMinuteGrid && c.tradeWeekday ? `${qText(c.h1Q)} · 15-minute blocks` : "N/A",
    hasMacroData ? (c.macro ?? "Outside windows") : "Use 1m / 5m",
  ];
  const names = ["Year", "Month", "Week", "Day", "H4", "H1", "Macro"];
  const rows: IctLayerRow[] = names.map((layer, i) => {
    const pass = sameMode ? commonQ != null && quarters[i] === commonQ : phasePass[i]!;
    const status = !enabled[i]
      ? "—"
      : !available[i]
        ? "N/A"
        : sameMode
          ? `${qText(quarters[i]!)}${pass ? "" : " ≠"}`
          : pass
            ? "Match"
            : "Waiting";
    return { layer, current: values[i]!, status, pass: enabled[i]! && available[i]! && pass };
  });

  const status =
    selected < 2
      ? "Select 2+ layers"
      : eligible < selected
        ? "Data unavailable"
        : aligned
          ? sameMode
            ? `Aligned · ${qText(commonQ ?? 0)}`
            : "Aligned"
          : "Waiting";
  return { clock: c, aligned, selected, eligible, matched, commonQ, status, rows };
}

export type IctBar = { time: number; open: number; high: number; low: number; close: number };

export type IctSegment = { t1: number; t2: number; price: number };

export type IctLevels = {
  londonHigh: IctSegment[];
  londonLow: IctSegment[];
  asiaOpen: IctSegment[];
  midnightOpen: IctSegment[];
  aprilOpen: IctSegment[];
  w2Open: IctSegment[];
  tuesdayOpen: IctSegment[];
  /** Latest values for the dashboard. */
  last: {
    londonHigh: number | null;
    londonLow: number | null;
    londonState: "Complete" | "Building" | "—";
    asiaOpen: number | null;
    midnightOpen: number | null;
    aprilOpen: number | null;
    w2Open: number | null;
    tuesdayOpen: number | null;
  };
  /** Bars where a confirmed alignment starts (Pine matchStart). */
  matchStarts: number[];
};

class SegmentTrack {
  readonly out: IctSegment[] = [];
  private open: IctSegment | null = null;

  set(price: number | null, time: number): void {
    if (this.open && (price == null || price !== this.open.price)) {
      this.out.push(this.open);
      this.open = null;
    }
    if (price != null && !this.open) this.open = { t1: time, t2: time, price };
  }

  extend(time: number): void {
    if (this.open) this.open.t2 = time;
  }

  finish(): IctSegment[] {
    if (this.open) this.out.push(this.open);
    this.open = null;
    return this.out;
  }
}

/** London range, reference opens and alignment starts, walked bar by bar like Pine. */
export function ictLevels(bars: readonly IctBar[], barSec: number, inputs: IctTimeInputs): IctLevels {
  const chart = ictChartKind(barSec);
  const hasMacroData = chart.intraday && (chart.barMinutes === 1 || chart.barMinutes === 5);
  const dateOk = chart.intraday || chart.daily;
  const tracks = {
    londonHigh: new SegmentTrack(),
    londonLow: new SegmentTrack(),
    asiaOpen: new SegmentTrack(),
    midnightOpen: new SegmentTrack(),
    aprilOpen: new SegmentTrack(),
    w2Open: new SegmentTrack(),
    tuesdayOpen: new SegmentTrack(),
  };
  let londonHigh: number | null = null;
  let londonLow: number | null = null;
  let londonIntact = false;
  let londonComplete = false;
  let aprilOpen: number | null = null;
  let w2Open: number | null = null;
  let tuesdayOpen: number | null = null;
  let asiaOpen: number | null = null;
  let midnightOpen: number | null = null;
  let prev: { c: IctClock; inLondon: boolean; aligned: boolean; macro: IctMacro | null; time: number; obsYear: number; obsMonth: number } | null =
    null;
  const matchStarts: number[] = [];

  for (const bar of bars) {
    const a = ictAlignment(bar.time, inputs, chart);
    const c = a.clock;
    const smallChart = hasMacroData && c.tradeWeekday;
    const inLondon = smallChart && c.localMinute >= LONDON_START && c.localMinute < LONDON_END;
    const newTradeDate = prev != null && c.tradeDate !== prev.c.tradeDate;
    const monthKey = c.tradeYear * 12 + c.tradeMonth;
    const newMonth = prev != null && monthKey !== prev.c.tradeYear * 12 + prev.c.tradeMonth;
    const newWeek = prev != null && c.tradeWeek !== prev.c.tradeWeek;
    const newMonthBucket = prev != null && (newMonth || c.monthW !== prev.c.monthW);

    if (newTradeDate) {
      londonHigh = null;
      londonLow = null;
      londonIntact = false;
      londonComplete = false;
    }
    if (inLondon) {
      if (c.localMinute === LONDON_START) {
        londonHigh = bar.high;
        londonLow = bar.low;
        londonIntact = true;
        londonComplete = false;
      } else {
        londonIntact = londonIntact && prev != null && prev.inLondon && bar.time === prev.time + barSec;
        if (londonIntact) {
          londonHigh = Math.max(londonHigh ?? bar.high, bar.high);
          londonLow = Math.min(londonLow ?? bar.low, bar.low);
        }
      }
      if (londonIntact && c.localMinute + barSec / 60 === LONDON_END) londonComplete = true;
    }

    const ny = new Date(c.nyDate * 1000);
    const obsYear = chart.intraday ? ny.getUTCFullYear() : c.tradeYear;
    const obsMonth = chart.intraday ? ny.getUTCMonth() + 1 : c.tradeMonth;
    if (prev && obsYear !== prev.obsYear) aprilOpen = null;
    if (dateOk && prev && obsMonth === 4 && prev.obsMonth !== 4) aprilOpen = bar.open;
    if (newMonth) w2Open = null;
    if (dateOk && newMonthBucket && c.monthW === 2 && c.tradeWeekday) w2Open = bar.open;
    if (newWeek) tuesdayOpen = null;
    const rolloverTuesday = inputs.tuesdayRule === "rollover" && dateOk && newTradeDate;
    const midnightTuesday = inputs.tuesdayRule === "midnight" && hasMacroData && c.localMinute === 0;
    if (c.tradeDow === 2 && (rolloverTuesday || midnightTuesday)) tuesdayOpen = bar.open;
    if (newTradeDate) {
      asiaOpen = null;
      midnightOpen = null;
    }
    if (smallChart && c.localMinute === ASIA_OPEN) asiaOpen = bar.open;
    if (smallChart && c.localMinute === 0) midnightOpen = bar.open;

    const showRange = smallChart && londonComplete && !inLondon;
    tracks.londonHigh.set(showRange ? londonHigh : null, bar.time);
    tracks.londonLow.set(showRange ? londonLow : null, bar.time);
    tracks.asiaOpen.set(smallChart ? asiaOpen : null, bar.time);
    tracks.midnightOpen.set(smallChart ? midnightOpen : null, bar.time);
    tracks.aprilOpen.set(dateOk ? aprilOpen : null, bar.time);
    tracks.w2Open.set(dateOk ? w2Open : null, bar.time);
    tracks.tuesdayOpen.set(dateOk ? tuesdayOpen : null, bar.time);
    for (const t of Object.values(tracks)) t.extend(bar.time + barSec);

    const useMacroRule = inputs.useMacro && inputs.mode !== "sameQ";
    const newMacroEvent = useMacroRule && prev != null && (newTradeDate || c.macro !== prev.macro);
    if (prev && a.aligned && (!prev.aligned || newMacroEvent)) matchStarts.push(bar.time);

    prev = { c, inLondon, aligned: a.aligned, macro: c.macro, time: bar.time, obsYear, obsMonth };
  }

  const lastClock = prev?.c;
  const lastInLondon = prev?.inLondon ?? false;
  return {
    londonHigh: tracks.londonHigh.finish(),
    londonLow: tracks.londonLow.finish(),
    asiaOpen: tracks.asiaOpen.finish(),
    midnightOpen: tracks.midnightOpen.finish(),
    aprilOpen: tracks.aprilOpen.finish(),
    w2Open: tracks.w2Open.finish(),
    tuesdayOpen: tracks.tuesdayOpen.finish(),
    last: {
      londonHigh: londonIntact ? londonHigh : null,
      londonLow: londonIntact ? londonLow : null,
      londonState: !lastClock ? "—" : londonComplete ? "Complete" : lastInLondon && londonIntact ? "Building" : "—",
      asiaOpen,
      midnightOpen,
      aprilOpen,
      w2Open,
      tuesdayOpen,
    },
    matchStarts,
  };
}
