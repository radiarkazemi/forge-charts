/**
 * Gold Forge time and fractals, handbook lesson 7.2.
 *
 * Sessions (New York time): Asia 20:00–24:00 builds the opening range, London
 * 02:00–05:00 sweeps one side of it, New York 07:00–10:00 continues or
 * reverses London, London close 10:00–12:00.
 * Macros: London 02:30–03:00 and 04:00–04:30, New York 08:50–09:10 and
 * 09:50–10:10.
 * Alignment: HTF gives direction, ITF the structure, and the chart (LTF)
 * confirms with CISD. Execution 1M reads 15M and 4H, 5M reads 1H and daily,
 * 15M reads 4H and weekly, 1H reads daily and monthly.
 */

import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { computeIctTimeDraws, FRACTAL_TIME_DEFAULTS } from "@/features/fractal-time/runtime";
import { nyLocalSec } from "@/features/fractal-time/ict-time";
import { detectGoldStructure, goldStructurePivot, type MarketProfile, type StructureEvent } from "./structure";

const DAY = 86_400;

export type KillZone = "London" | "New York";

export interface FractalFrame {
  /** Datafeed resolution. */
  readonly resolution: string;
  readonly label: string;
  readonly sec: number;
}

export interface FractalFrames {
  readonly itf: FractalFrame;
  readonly htf: FractalFrame;
}

const M5: FractalFrame = { resolution: "5", label: "5M", sec: 5 * 60 };
const M15: FractalFrame = { resolution: "15", label: "15M", sec: 15 * 60 };
const H1: FractalFrame = { resolution: "60", label: "1H", sec: 3_600 };
const H4: FractalFrame = { resolution: "240", label: "4H", sec: 4 * 3_600 };
const D1: FractalFrame = { resolution: "1D", label: "Daily", sec: DAY };
const W1: FractalFrame = { resolution: "1W", label: "Weekly", sec: 7 * DAY };
const MN: FractalFrame = { resolution: "1M", label: "Monthly", sec: 30 * DAY };

/**
 * Entry fractals beside the chart. A 1M chart already has its own entry, and
 * these add the 5M and 15M entries. The chart's own timeframe is left out.
 */
export function goldEntryFrames(chartSec: number): FractalFrame[] {
  if (chartSec <= 0 || chartSec > 15 * 60) return [];
  const frames: FractalFrame[] = [];
  if (chartSec !== 5 * 60) frames.push(M5);
  if (chartSec !== 15 * 60) frames.push(M15);
  return frames;
}

/** Handbook 7.2 table. Charts above 1H have no execution pair. */
export function goldFractalFrames(chartSec: number): FractalFrames | null {
  if (chartSec <= 0) return null;
  if (chartSec <= 60) return { itf: M15, htf: H4 };
  if (chartSec <= 5 * 60) return { itf: H1, htf: D1 };
  if (chartSec <= 15 * 60) return { itf: H4, htf: W1 };
  if (chartSec <= 3_600) return { itf: D1, htf: MN };
  return null;
}

export function chartFrameLabel(chartSec: number): string {
  if (chartSec < 60) return `${chartSec}S`;
  if (chartSec < 3_600) return `${Math.round(chartSec / 60)}M`;
  if (chartSec < DAY) return `${Math.round(chartSec / 3_600)}H`;
  return "Daily";
}

function profileAfter(event: StructureEvent): MarketProfile | null {
  if (event.kind === "BOS+" || event.kind === "MSS+") return "Bullish";
  if (event.kind === "BOS-" || event.kind === "MSS-") return "Bearish";
  if (event.reason !== "reclaim") return null;
  return event.kind === "False MSS+" ? "Bearish" : "Bullish";
}

export interface ProfileTimeline {
  /** Profile known once the candle that changed it had closed, before `time`. */
  at(time: number): MarketProfile | null;
  readonly last: MarketProfile | null;
}

/** Profile changes on one timeframe, so a past candle reads only what was known then. */
export function profileTimeline(bars: readonly OrcaBar[], frameSec: number, interval: string): ProfileTimeline {
  const result = detectGoldStructure(bars, goldStructurePivot(interval));
  const changes: { time: number; profile: MarketProfile }[] = [];
  for (const event of result.events) {
    const next = profileAfter(event);
    if (next) changes.push({ time: event.t2 + frameSec, profile: next });
  }
  return {
    at(time: number) {
      let lo = 0;
      let hi = changes.length - 1;
      let found: MarketProfile | null = null;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (changes[mid]!.time <= time) {
          found = changes[mid]!.profile;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return found;
    },
    last: result.profile,
  };
}

/** New York minute of the day and weekday, without Intl per candle. */
export function nyMinuteOf(time: number): { minute: number; weekday: number; date: number } {
  const local = nyLocalSec(time);
  const inDay = ((local % DAY) + DAY) % DAY;
  const date = local - inDay;
  return { minute: Math.floor(inDay / 60), weekday: new Date(date * 1000).getUTCDay(), date };
}

export function killZoneAt(time: number): KillZone | null {
  const { minute, weekday } = nyMinuteOf(time);
  if (weekday === 0 || weekday === 6) return null;
  if (minute >= 2 * 60 && minute < 5 * 60) return "London";
  if (minute >= 7 * 60 && minute < 10 * 60) return "New York";
  return null;
}

/** Session boxes and macro lines for the last two trading days, lighter than the standalone study. */
export function goldTimeDrawCmds(bars: readonly OrcaBar[], chartSec: number): DrawCmd[] {
  if (chartSec >= 3_600 || bars.length === 0) return [];
  const { cmds } = computeIctTimeDraws(bars, chartSec, {
    ...FRACTAL_TIME_DEFAULTS,
    historyDays: 2,
    showDashboard: false,
  }, bars[bars.length - 1]!.time);
  return cmds.map((cmd) => (cmd.kind === "rect" ? { ...cmd, fill: lighten(cmd.color, 0.06) } : cmd));
}

function lighten(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const n = Number.parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export type HudTone = "bull" | "bear" | "info" | "warn" | "muted";

export interface GoldHudRow {
  readonly name: string;
  readonly value: string;
  readonly tone: HudTone;
}

export interface AlignmentRead {
  readonly htf: MarketProfile | null;
  readonly itf: MarketProfile | null;
  readonly ltf: MarketProfile | null;
}

function word(profile: MarketProfile | null): string {
  return profile ?? "—";
}

export function alignmentRow(frames: FractalFrames, chartSec: number, read: AlignmentRead): GoldHudRow {
  const value = [
    `${frames.htf.label} ${word(read.htf)}`,
    `${frames.itf.label} ${word(read.itf)}`,
    `${chartFrameLabel(chartSec)} ${word(read.ltf)}`,
  ].join(" · ");
  const all = [read.htf, read.itf, read.ltf];
  const tone: HudTone = all.every((p) => p === "Bullish")
    ? "bull"
    : all.every((p) => p === "Bearish")
      ? "bear"
      : "muted";
  return { name: "Alignment", value, tone };
}

/** Season, month, week, session, and macro rows at the last candle. */
export function goldTimeRows(bars: readonly OrcaBar[], chartSec: number): GoldHudRow[] {
  if (bars.length === 0) return [];
  const last = bars[bars.length - 1]!.time;
  const { dashboard } = computeIctTimeDraws(bars.slice(-1), chartSec, {
    ...FRACTAL_TIME_DEFAULTS,
    showSessions: false,
    showMacros: false,
    showDashboard: true,
  }, last);
  const pick = (layer: string) => dashboard.rows.find((row) => row.layer === layer);
  const season = pick("Season");
  const month = pick("Month");
  const week = pick("Week");
  const session = pick("Session");
  const macro = pick("Macro");
  const rows: GoldHudRow[] = [];
  if (season && month) rows.push({ name: "Cycle", value: `${season.current} · ${month.current}`, tone: "info" });
  if (week) rows.push({ name: "Week", value: week.current, tone: week.tone === "good" ? "info" : "muted" });
  if (session) rows.push({ name: "Session", value: session.current, tone: session.tone === "good" ? "warn" : "muted" });
  if (macro && macro.tone === "warn") {
    rows.push({ name: "Macro", value: macro.current, tone: "warn" });
  } else if (chartSec <= 15 * 60) {
    const now = nyMinuteOf(last).minute;
    const startOf = (ny: string) => {
      const [h, m] = ny.split("–")[0]!.split(":").map(Number);
      return h! * 60 + m!;
    };
    const next = dashboard.macros.find((item) => startOf(item.ny) > now) ?? dashboard.macros[0];
    if (next) {
      rows.push({ name: "Next macro", value: `${next.name} · ${next.tehran.split("–")[0]} Tehran`, tone: "muted" });
    }
  }
  return rows;
}
