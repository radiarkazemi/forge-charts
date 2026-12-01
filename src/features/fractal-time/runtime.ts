import type { DrawCmd } from "@/features/pine/orca-runtime";
import { h4Block, nyClock, sessionOpenSec } from "./engine";
import {
  ICT_MACROS,
  ICT_TIME_DEFAULTS,
  ictAlignment,
  ictChartKind,
  ictLevels,
  nyWallToUtc,
  type IctBar,
  type IctSegment,
  type IctTimeInputs,
} from "./ict-time";
import { scanSweepSetups, type SweepScan, type SweepSetup } from "./sweep-setup";

export type FractalTimeOptions = IctTimeInputs & {
  showCBlocks: boolean;
  showHourQuarters: boolean;
  showMacros: boolean;
  showLondon: boolean;
  showDailyOpens: boolean;
  showCalendarOpens: boolean;
  showAlignment: boolean;
  showStarts: boolean;
  showDashboard: boolean;
  showTehran: boolean;
  showSetup: boolean;
  cColor: string;
  qColor: string;
  macroColor: string;
  openColor: string;
  alignColor: string;
};

export const FRACTAL_TIME_DEFAULTS: FractalTimeOptions = {
  ...ICT_TIME_DEFAULTS,
  showCBlocks: true,
  showHourQuarters: false,
  showMacros: true,
  showLondon: true,
  showDailyOpens: false,
  showCalendarOpens: false,
  showAlignment: true,
  showStarts: true,
  showDashboard: true,
  showTehran: true,
  showSetup: true,
  cColor: "#88B5FF",
  qColor: "#7a8499",
  macroColor: "#F1BD75",
  openColor: "#49DBC2",
  alignColor: "#49DBC2",
};

export type FractalTimeDashboardRow = {
  layer: string;
  current: string;
  status: string;
  tone: "good" | "warn" | "muted" | "info";
};

export type FractalTimeDashboardState = {
  title: string;
  subtitle: string;
  aligned: boolean;
  rows: FractalTimeDashboardRow[];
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
const price = (v: number | null) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(2));

export function formatTehran(timeSec: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timeSec * 1000));
}

const GOOD = "#3dcc8c";
const BAD = "#e06c75";

function setupDraws(s: SweepSetup, out: DrawCmd[]): void {
  const long = s.side === 1;
  const end = Math.max(s.exitTime, s.entryTime + 300);
  out.push({
    kind: "rect",
    t1: s.londonFrom,
    p1: s.londonLow,
    t2: s.londonTo,
    p2: s.londonHigh,
    color: "#F1BD75",
    fill: rgba("#F1BD75", 0.08),
    text: "London",
  });
  out.push({
    kind: "label",
    t1: s.sweepTime,
    p1: s.extreme,
    color: "#F1BD75",
    text: long ? "Sweep ▲" : "Sweep ▼",
  });
  out.push({ kind: "line", t1: s.cisdFrom, p1: s.cisdLevel, t2: s.entryTime, p2: s.cisdLevel, color: "#88B5FF", width: 1, style: "dashed" });
  out.push({ kind: "label", t1: s.cisdFrom, p1: s.cisdLevel, color: "#88B5FF", text: "CISD" });
  out.push({ kind: "rect", t1: s.entryTime, p1: s.entry, t2: end, p2: s.stop, color: BAD, fill: rgba(BAD, 0.12) });
  out.push({ kind: "rect", t1: s.entryTime, p1: s.entry, t2: end, p2: s.tp2, color: GOOD, fill: rgba(GOOD, 0.1) });
  out.push({ kind: "line", t1: s.entryTime, p1: s.tp1, t2: end, p2: s.tp1, color: GOOD, width: 1, style: "dashed" });
  const tag =
    s.outcome === "open"
      ? `${long ? "Long" : "Short"} live · TP1 0.5R · TP2 2R`
      : `${long ? "Long" : "Short"} ${s.outcome} ${s.r >= 0 ? "+" : ""}${s.r.toFixed(2)}R`;
  out.push({ kind: "label", t1: s.entryTime, p1: s.tp2, color: s.r < 0 ? BAD : GOOD, text: tag });
}

function segmentDraws(segs: readonly IctSegment[], color: string, text: string, out: DrawCmd[], style: DrawCmd["style"] = "solid"): void {
  for (const s of segs) {
    if (s.t2 <= s.t1) continue;
    out.push({ kind: "line", t1: s.t1, p1: s.price, t2: s.t2, p2: s.price, color, width: 1, style });
  }
  const last = segs[segs.length - 1];
  if (last) out.push({ kind: "label", t1: last.t2, p1: last.price, color, text });
}

export type IctTimeResult = {
  cmds: DrawCmd[];
  dashboard: FractalTimeDashboardState;
  scan: SweepScan | null;
};

/**
 * `bars` are the chart bars; `setupBars` are five-minute bars with enough
 * history for H4 structure (null when unavailable).
 */
export function computeIctTimeDraws(
  bars: readonly IctBar[],
  barSec: number,
  options: FractalTimeOptions,
  setupBars: readonly IctBar[] | null,
  nowSec = Math.floor(Date.now() / 1000),
): IctTimeResult {
  const cmds: DrawCmd[] = [];
  const chart = ictChartKind(barSec);
  const last = bars.length ? bars[bars.length - 1]!.time : nowSec;
  const first = bars.length ? bars[0]!.time : last - 5 * 86_400;
  let pLo = Infinity;
  let pHi = -Infinity;
  for (const b of bars) {
    if (b.low < pLo) pLo = b.low;
    if (b.high > pHi) pHi = b.high;
  }
  if (!Number.isFinite(pLo)) {
    pLo = 1;
    pHi = 1.002;
  }
  const lo = Math.max(first, last - 10 * 86_400);
  const hi = last + Math.max(barSec, 3_600);

  if ((options.showCBlocks || options.showHourQuarters) && chart.intraday) {
    let t = sessionOpenSec(lo);
    const end = sessionOpenSec(hi) + 86_400;
    for (let guard = 0; t <= end && guard < 400; guard += 1, t += 3_600) {
      const h = h4Block(t + 1);
      if (options.showCBlocks && h.quarter === "Q1" && barSec <= 4 * 3_600) {
        cmds.push({ kind: "vline", t1: h.blockStart, p1: 0, color: options.cColor, width: 1, style: "dashed", text: h.block });
      }
      if (options.showHourQuarters && barSec <= 15 * 60) {
        cmds.push({ kind: "vline", t1: h.quarterStart, p1: 0, color: options.qColor, width: 1, style: "dotted" });
      }
    }
  }

  const levels = ictLevels(bars, barSec, options);
  const smallChart = chart.intraday && (chart.barMinutes === 1 || chart.barMinutes === 5);

  if (options.showMacros && smallChart) {
    const seen = new Set<number>();
    for (const b of bars) {
      if (b.time < lo) continue;
      const local = nyClock(b.time);
      const date = Date.UTC(local.year, local.month - 1, local.day) / 1000;
      if (seen.has(date) || local.weekday === 0 || local.weekday === 6) continue;
      seen.add(date);
      for (const m of ICT_MACROS) {
        const t1 = nyWallToUtc(date, m.start);
        const t2 = nyWallToUtc(date, m.end);
        if (t2 < first || t1 > hi) continue;
        const nyMacro = m.name.startsWith("NY");
        cmds.push({
          kind: "rect",
          t1,
          p1: pLo,
          t2,
          p2: pHi,
          color: nyMacro ? "#88B5FF" : options.macroColor,
          fill: rgba(nyMacro ? "#88B5FF" : options.macroColor, 0.12),
          text: m.name,
        });
      }
    }
  }

  if (options.showLondon) {
    segmentDraws(levels.londonHigh, options.macroColor, "London H", cmds);
    segmentDraws(levels.londonLow, options.macroColor, "London L", cmds);
  }
  if (options.showDailyOpens) {
    segmentDraws(levels.asiaOpen, "#88B5FF", "Asia 19:00", cmds, "dashed");
    segmentDraws(levels.midnightOpen, options.openColor, "Midnight", cmds, "dashed");
  }
  if (options.showCalendarOpens) {
    segmentDraws(levels.aprilOpen, options.macroColor, "April open", cmds, "dotted");
    segmentDraws(levels.w2Open, "#88B5FF", "W2 open", cmds, "dotted");
    segmentDraws(levels.tuesdayOpen, options.openColor, "Tuesday open", cmds, "dotted");
  }

  if (options.showAlignment && bars.length) {
    let runStart: number | null = null;
    let prevEnd = 0;
    const flush = () => {
      if (runStart != null) {
        cmds.push({ kind: "rect", t1: runStart, p1: pLo, t2: prevEnd, p2: pHi, color: options.alignColor, fill: rgba(options.alignColor, 0.16) });
      }
      runStart = null;
    };
    for (const b of bars) {
      if (b.time < lo) continue;
      const a = ictAlignment(b.time, options, chart);
      if (a.aligned) {
        if (runStart == null || b.time !== prevEnd) {
          flush();
          runStart = b.time;
        }
        prevEnd = b.time + barSec;
      } else {
        flush();
      }
    }
    flush();
  }
  if (options.showStarts) {
    for (const t of levels.matchStarts) {
      if (t >= lo) cmds.push({ kind: "label", t1: t, p1: pHi, color: options.alignColor, text: "◆" });
    }
  }

  const scan = options.showSetup && setupBars && setupBars.length ? scanSweepSetups(setupBars, nowSec) : null;
  if (scan) {
    for (const s of scan.setups) setupDraws(s, cmds);
  }

  const now = ictAlignment(last, options, chart);
  const c = now.clock;
  const ny = nyClock(last);
  const td = new Date(c.tradeDate * 1000);
  const tradeDateText = chart.intraday || chart.daily ? `${td.getUTCFullYear()}-${pad(td.getUTCMonth() + 1)}-${pad(td.getUTCDate())}` : "Use standard time candles";
  const clock = chart.intraday ? `${pad(ny.hour)}:${pad(ny.minute)} NY${options.showTehran ? ` · ${formatTehran(last)} THR` : ""}` : "—";
  const rows: FractalTimeDashboardRow[] = now.rows.map((r) => ({
    layer: r.layer,
    current: r.current,
    status: r.status,
    tone: r.pass ? "good" : r.status === "—" || r.status === "N/A" ? "muted" : "warn",
  }));
  rows.push({
    layer: options.mode === "sameQ" ? "Same Q" : "Phase Match",
    current: now.status,
    status: `${now.matched}/${now.selected}`,
    tone: now.aligned ? "good" : "warn",
  });
  const L = levels.last;
  rows.push({ layer: "Asia / Midnight", current: `${price(L.asiaOpen)}  /  ${price(L.midnightOpen)}`, status: "19:00 / 00:00", tone: "info" });
  rows.push({ layer: "April / W2", current: `${price(L.aprilOpen)}  /  ${price(L.w2Open)}`, status: "Reference opens", tone: "info" });
  rows.push({ layer: "Tuesday open", current: price(L.tuesdayOpen), status: options.tuesdayRule === "midnight" ? "00:00 NY" : "Rollover", tone: "info" });
  rows.push({
    layer: "London H / L",
    current: `${price(L.londonHigh)}  /  ${price(L.londonLow)}`,
    status: smallChart ? L.londonState : "Use 1m / 5m",
    tone: "warn",
  });
  if (options.showSetup) {
    const today = scan?.today;
    rows.push({
      layer: "Sweep setup",
      current: today ? today.text : setupBars ? "Not enough 5m history" : "Loading 5m history…",
      status: today?.bias === 1 ? "Long bias" : today?.bias === -1 ? "Short bias" : "—",
      tone: today && /^(Long|Short) @/.test(today.text) ? "good" : "info",
    });
    const done = (scan?.setups ?? []).filter((s) => s.outcome !== "open");
    if (done.length) {
      const wins = done.filter((s) => s.r > 0).length;
      const avg = done.reduce((a, s) => a + s.r, 0) / done.length;
      rows.push({
        layer: "Setup on chart",
        current: `${done.length} trades · ${Math.round((wins / done.length) * 100)}% win · ${avg >= 0 ? "+" : ""}${avg.toFixed(2)}R avg`,
        status: "Backtest 80%",
        tone: "info",
      });
    }
  }

  const capped = cmds.length > 600 ? cmds.slice(-600) : cmds;
  return {
    cmds: capped,
    scan,
    dashboard: {
      title: `ICT TIME · ${tradeDateText}`,
      subtitle: clock,
      aligned: now.aligned,
      rows,
    },
  };
}
