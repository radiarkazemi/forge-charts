import type { DrawCmd } from "@/features/pine/orca-runtime";
import { nyClock } from "./engine";
import { monthWeekBucket, nyWallToUtc, type IctBar } from "./ict-time";

export type FractalTimeOptions = {
  showSessions: boolean;
  showMacros: boolean;
  showDashboard: boolean;
  showTehran: boolean;
  historyDays: number;
  asiaColor: string;
  londonColor: string;
  nyColor: string;
  closeColor: string;
  macroColor: string;
};

export const FRACTAL_TIME_DEFAULTS: FractalTimeOptions = {
  showSessions: true,
  showMacros: true,
  showDashboard: true,
  showTehran: true,
  historyDays: 3,
  asiaColor: "#7E57C2",
  londonColor: "#2962FF",
  nyColor: "#089981",
  closeColor: "#F1BD75",
  macroColor: "#F1BD75",
};

export type FractalTimeDashboardRow = {
  layer: string;
  current: string;
  status: string;
  tone: "good" | "warn" | "muted" | "info";
};

export type FractalTimeClock = {
  zone: string;
  time: string;
};

export type FractalTimeWindow = {
  name: string;
  ny: string;
  tehran: string;
  role: string;
  active: boolean;
  color: string;
};

export type FractalTimeDashboardState = {
  title: string;
  subtitle: string;
  aligned: boolean;
  rows: FractalTimeDashboardRow[];
  clocks: FractalTimeClock[];
  killzones: FractalTimeWindow[];
  macros: FractalTimeWindow[];
};

let dash: FractalTimeDashboardState | null = null;
const dashSubs = new Set<() => void>();

export function publishFractalTimeDashboard(next: FractalTimeDashboardState | null): void {
  dash = next;
  for (const fn of dashSubs) fn();
}

export function getFractalTimeDashboard(): FractalTimeDashboardState | null {
  return dash;
}

export function subscribeFractalTimeDashboard(fn: () => void): () => void {
  dashSubs.add(fn);
  return () => {
    dashSubs.delete(fn);
  };
}

function rgba(hex: string, a: number): string {
  const h = hex.replace("#", "");
  const n = Number.parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

export function formatZone(timeSec: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timeSec * 1000));
}

export function formatTehran(timeSec: number): string {
  return formatZone(timeSec, "Asia/Tehran");
}

const CLOCKS = [
  { zone: "New York", timeZone: "America/New_York" },
  { zone: "Tehran", timeZone: "Asia/Tehran" },
  { zone: "London", timeZone: "Europe/London" },
  { zone: "Tokyo", timeZone: "Asia/Tokyo" },
] as const;

function hm(minute: number): string {
  const m = ((minute % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

function nyRange(start: number, end: number): string {
  return `${hm(start)}–${hm(end >= 24 * 60 ? 0 : end)}`;
}

function tehranRange(dateSec: number, start: number, end: number, previousDay: boolean): string {
  const host = previousDay ? addDays(dateSec, -1) : dateSec;
  const t1 = nyWallToUtc(host, start);
  const t2 = nyWallToUtc(host, end >= 24 * 60 ? 24 * 60 : end);
  return `${formatTehran(t1)}–${formatTehran(t2)}`;
}

export type IctTimeResult = {
  cmds: DrawCmd[];
  dashboard: FractalTimeDashboardState;
};

const DAY = 86_400;

/** Handbook 7.2 sessions, New York local time. Asia is the evening before the trading day. */
const SESSIONS = [
  { name: "Asia", start: 20 * 60, end: 24 * 60, previousDay: true, role: "Opening range" },
  { name: "London", start: 2 * 60, end: 5 * 60, previousDay: false, role: "Sweep the Asia range" },
  { name: "New York", start: 7 * 60, end: 10 * 60, previousDay: false, role: "Continue or reverse London" },
  { name: "London close", start: 10 * 60, end: 12 * 60, previousDay: false, role: "Close of London" },
] as const;

/** Handbook 7.2 macros. The time count next to 26 in this model is 27 minutes, not 26. */
const MACROS = [
  { name: "London sweep", start: 2 * 60 + 30, end: 3 * 60, job: "Sweep" },
  { name: "London continue", start: 4 * 60, end: 4 * 60 + 30, job: "Continue" },
  { name: "NY sweep", start: 8 * 60 + 50, end: 9 * 60 + 10, job: "Sweep" },
  { name: "NY continue", start: 9 * 60 + 50, end: 10 * 60 + 10, job: "Continue" },
] as const;

function addDays(dateSec: number, days: number): number {
  return dateSec + days * DAY;
}

function weekdayOf(dateSec: number): number {
  return new Date(dateSec * 1000).getUTCDay();
}

/** April is the true open. Season 1 compresses, season 2 seeks the extreme, seasons 3 and 4 expand. */
export function yearSeason(month: number): { season: string; phase: string } {
  if (month >= 4 && month <= 6) return { season: "Season 1", phase: "Compression" };
  if (month >= 7 && month <= 9) return { season: "Season 2", phase: "Extreme" };
  if (month >= 10) return { season: "Season 3", phase: "Expansion" };
  return { season: "Season 4", phase: "Expansion" };
}

export function monthPhase(week: number): string {
  if (week <= 1) return "W1 · Compression";
  if (week === 2) return "W2 · Sweep";
  return `W${week} · Expansion`;
}

export function weekPhase(dow: number): string {
  if (dow === 1) return "Mon · Compression";
  if (dow === 2) return "Tue · Sweep";
  if (dow === 3) return "Wed · Expansion";
  if (dow === 4) return "Thu · Expansion";
  if (dow === 5) return "Fri · Continue or reverse";
  return "Weekend";
}

function inWindow(minute: number, start: number, end: number): boolean {
  return minute >= start && minute < end;
}

function activeSession(minute: number): string {
  if (inWindow(minute, 20 * 60, 24 * 60)) return "Asia · Opening range";
  if (inWindow(minute, 2 * 60, 5 * 60)) return "London · Sweep the Asia range";
  if (inWindow(minute, 7 * 60, 10 * 60)) return "New York · Continue or reverse";
  if (inWindow(minute, 10 * 60, 12 * 60)) return "London close";
  return "Between sessions";
}

function activeMacro(minute: number): string {
  for (const macro of MACROS) {
    if (inWindow(minute, macro.start, macro.end)) return `${macro.name} · ${macro.job}`;
  }
  return "Outside a macro";
}

function sessionColor(name: string, options: FractalTimeOptions): string {
  if (name === "Asia") return options.asiaColor;
  if (name === "London") return options.londonColor;
  if (name === "New York") return options.nyColor;
  return options.closeColor;
}

export function computeIctTimeDraws(
  bars: readonly IctBar[],
  barSec: number,
  options: FractalTimeOptions,
  nowSec = Math.floor(Date.now() / 1000),
): IctTimeResult {
  const cmds: DrawCmd[] = [];
  const last = bars.length ? bars[bars.length - 1]!.time : nowSec;
  const ny = nyClock(last);
  const today = Date.UTC(ny.year, ny.month - 1, ny.day) / 1000;
  const days = Math.max(1, Math.min(10, Math.round(options.historyDays)));
  const step = Math.max(60, barSec || 60);
  const intraday = step < DAY;

  if (intraday) {
    for (let back = days - 1; back >= 0; back -= 1) {
      const date = addDays(today, -back);
      const dow = weekdayOf(date);
      if (dow === 0 || dow === 6) continue;
      if (options.showSessions) {
        for (const session of SESSIONS) {
          const host = session.previousDay ? addDays(date, -1) : date;
          const t1 = nyWallToUtc(host, session.start);
          const t2 = nyWallToUtc(host, session.end);
          let high = -Infinity;
          let low = Infinity;
          for (const bar of bars) {
            if (bar.time + step <= t1 || bar.time >= t2) continue;
            if (bar.high > high) high = bar.high;
            if (bar.low < low) low = bar.low;
          }
          if (!Number.isFinite(high) || high <= low) continue;
          const color = sessionColor(session.name, options);
          const range = nyRange(session.start, session.end);
          cmds.push({
            kind: "rect",
            t1,
            p1: low,
            t2,
            p2: high,
            color,
            fill: rgba(color, 0.14),
            text: session.name,
          });
          cmds.push({ kind: "label", t1, p1: high, color, text: `${session.name} KZ ${range}`, vAlign: "bottom", fontSize: 11 });
          cmds.push({ kind: "label", t1: t2, p1: low, color, text: `${session.name} L`, vAlign: "top", fontSize: 11 });
        }
      }
      if (options.showMacros && step <= 15 * 60) {
        for (const macro of MACROS) {
          const t1 = nyWallToUtc(date, macro.start);
          const t2 = nyWallToUtc(date, macro.end);
          const range = nyRange(macro.start, macro.end);
          let high = -Infinity;
          for (const bar of bars) {
            if (bar.time + step <= t1 || bar.time >= t2) continue;
            if (bar.high > high) high = bar.high;
          }
          cmds.push({
            kind: "vline",
            t1,
            p1: 0,
            color: options.macroColor,
            width: 1,
            style: "dashed",
            text: `${macro.name} ${range}`,
          });
          if (Number.isFinite(high)) {
            cmds.push({
              kind: "label",
              t1,
              p1: high,
              color: options.macroColor,
              text: `${range} ${macro.job}`,
              vAlign: "bottom",
              fontSize: 11,
            });
          }
        }
      }
    }
  }

  const minute = ny.hour * 60 + ny.minute;
  const season = yearSeason(ny.month);
  const week = monthWeekBucket(today);
  const rows: FractalTimeDashboardRow[] = [
    { layer: "Season", current: `${season.season} · ${season.phase}`, status: "April open", tone: "info" },
    { layer: "Month", current: monthPhase(week), status: "Week of month", tone: "info" },
    { layer: "Week", current: weekPhase(ny.weekday), status: "Trading day", tone: ny.weekday >= 1 && ny.weekday <= 5 ? "good" : "muted" },
    { layer: "Session", current: activeSession(minute), status: "New York", tone: activeSession(minute).startsWith("Between") ? "muted" : "good" },
    { layer: "Macro", current: activeMacro(minute), status: "27 min / 20 min", tone: activeMacro(minute).startsWith("Outside") ? "muted" : "warn" },
    { layer: "Power of 3", current: "3 · 9 · 27 · 81 · 243", status: "27, not 26", tone: "info" },
  ];
  const clocks = CLOCKS.filter((clock) => options.showTehran || clock.zone !== "Tehran").map((clock) => ({
    zone: clock.zone,
    time: formatZone(last, clock.timeZone),
  }));
  const killzones: FractalTimeWindow[] = SESSIONS.map((session) => ({
    name: session.name,
    ny: nyRange(session.start, session.end),
    tehran: options.showTehran ? tehranRange(today, session.start, session.end, session.previousDay) : "",
    role: session.role,
    active: inWindow(minute, session.start, session.end),
    color: sessionColor(session.name, options),
  }));
  const macros: FractalTimeWindow[] = MACROS.map((macro) => ({
    name: macro.name,
    ny: nyRange(macro.start, macro.end),
    tehran: options.showTehran ? tehranRange(today, macro.start, macro.end, false) : "",
    role: macro.job,
    active: inWindow(minute, macro.start, macro.end),
    color: options.macroColor,
  }));
  const clock = clocks.map((item) => `${item.time} ${item.zone}`).join(" · ");
  const empty = { title: "Time Fractal Season", subtitle: clock, aligned: false, rows: [] as FractalTimeDashboardRow[], clocks: [] as FractalTimeClock[], killzones: [] as FractalTimeWindow[], macros: [] as FractalTimeWindow[] };
  const capped = cmds.length > 800 ? cmds.slice(-800) : cmds;
  return {
    cmds: options.showDashboard || options.showSessions || options.showMacros ? capped : [],
    dashboard: options.showDashboard
      ? {
          title: "Time Fractal Season",
          subtitle: clock,
          aligned: !activeMacro(minute).startsWith("Outside") && ny.weekday >= 1 && ny.weekday <= 5,
          rows,
          clocks,
          killzones,
          macros,
        }
      : empty,
  };
}
