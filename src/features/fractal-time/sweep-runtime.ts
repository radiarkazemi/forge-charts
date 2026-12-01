import type { DrawCmd } from "@/features/pine/orca-runtime";
import { nyClock } from "./engine";
import { SWEEP_RULES, type SweepDayStatus, type SweepScan, type SweepSetup } from "./sweep-setup";

export type SweepSetupOptions = {
  showHistory: boolean;
  historyTrades: number;
  showToday: boolean;
  showPanel: boolean;
  showTehran: boolean;
};

export const SWEEP_SETUP_DEFAULTS: SweepSetupOptions = {
  showHistory: true,
  historyTrades: 5,
  showToday: true,
  showPanel: true,
  showTehran: true,
};

export type SweepPanelRow = {
  label: string;
  value: string;
  tone: "good" | "bad" | "warn" | "muted" | "info";
};

export type SweepPanelState = {
  title: string;
  subtitle: string;
  side: 1 | -1 | 0;
  stage: string;
  rows: SweepPanelRow[];
};

let panel: SweepPanelState | null = null;
const panelSubs = new Set<() => void>();

export function publishSweepPanel(next: SweepPanelState | null): void {
  panel = next;
  for (const fn of panelSubs) fn();
}

export function getSweepPanel(): SweepPanelState | null {
  return panel;
}

export function subscribeSweepPanel(fn: () => void): () => void {
  panelSubs.add(fn);
  return () => {
    panelSubs.delete(fn);
  };
}

const LONDON = "#F1BD75";
const CISD = "#88B5FF";
const ENTRY = "#E9F0FA";
const SL = "#E06C75";
const TP = "#3DCC8C";
const MUTED = "#7A8499";

const px = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(2));
const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
const signedR = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;

function nyHm(t: number): string {
  const c = nyClock(t);
  return `${pad(c.hour)}:${pad(c.minute)}`;
}

function thrHm(t: number): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(t * 1000),
  );
}

function when(t: number, tehran: boolean): string {
  return tehran ? `${nyHm(t)} NY · ${thrHm(t)} THR` : `${nyHm(t)} NY`;
}

function span(a: number, b: number, tehran: boolean): string {
  const ny = `${nyHm(a)}–${nyHm(b)} NY`;
  return tehran ? `${ny} · ${thrHm(a)}–${thrHm(b)} THR` : ny;
}

const OUTCOME: Record<SweepSetup["outcome"], string> = {
  tp2: "TP2 hit",
  breakeven: "TP1 then BE",
  stop: "Stopped",
  time: "11:00 close",
  open: "Live",
};

function hline(
  out: DrawCmd[],
  t1: number,
  t2: number,
  price: number,
  color: string,
  text: string,
  style: DrawCmd["style"] = "solid",
  width = 1,
  hAlign: DrawCmd["hAlign"] = "left",
): void {
  out.push({ kind: "line", t1, p1: price, t2, p2: price, color, width, style, text, hAlign });
}

function tradeDraws(s: SweepSetup, out: DrawCmd[], live: boolean): void {
  const long = s.side === 1;
  const end = Math.max(s.exitTime, s.entryTime + 15 * 60);
  const swept = long ? s.londonLow : s.londonHigh;
  hline(out, s.londonFrom, s.sweepTime + 300, swept, LONDON, `London ${long ? "L" : "H"} ${px(swept)}`, "dotted");
  out.push({ kind: "arrow", t1: s.sweepTime, p1: s.extreme, dir: long ? 1 : -1, color: LONDON, text: "Sweep" });
  hline(out, s.cisdFrom, s.entryTime, s.cisdLevel, CISD, `CISD ${px(s.cisdLevel)}`, "dashed");
  out.push({ kind: "rect", t1: s.entryTime, p1: s.entry, t2: end, p2: s.stop, color: SL, fill: SL, fillAlpha: 0.1, borderWidth: 0 });
  out.push({ kind: "rect", t1: s.entryTime, p1: s.entry, t2: end, p2: s.tp2, color: TP, fill: TP, fillAlpha: 0.08, borderWidth: 0 });
  hline(out, s.entryTime, end, s.entry, ENTRY, `${long ? "BUY" : "SELL"} ${px(s.entry)}`, "solid", 2, "right");
  hline(out, s.entryTime, end, s.stop, SL, `SL ${px(s.stop)}`, "solid", 2, "right");
  hline(out, s.entryTime, end, s.tp1, TP, `TP1 ${px(s.tp1)} · close ½, SL→entry`, "dashed", 1, "right");
  hline(out, s.entryTime, end, s.tp2, TP, `TP2 ${px(s.tp2)} · 2R`, "solid", 2, "right");
  const good = s.r > 0;
  out.push({
    kind: "label",
    t1: end,
    p1: s.exitPrice,
    color: live ? CISD : good ? TP : s.r < 0 ? SL : MUTED,
    text: live ? `LIVE ${signedR(s.r)}` : `${OUTCOME[s.outcome]} ${signedR(s.r)}`,
  });
}

function todayDraws(d: SweepDayStatus, out: DrawCmd[]): void {
  if (d.londonHigh == null || d.londonLow == null) return;
  const lh = d.londonHigh;
  const ll = d.londonLow;
  if (d.stage === "london") {
    out.push({ kind: "rect", t1: d.londonFrom, p1: ll, t2: d.londonTo, p2: lh, color: LONDON, fill: LONDON, fillAlpha: 0.06, borderWidth: 0 });
    return;
  }
  if (d.stage !== "watch" && d.stage !== "armed") return;
  const watchHigh = d.bias === -1;
  const watchLow = d.bias === 1;
  hline(out, d.londonFrom, d.cancelAt, lh, LONDON, `London H ${px(lh)}${watchHigh ? " · watch sweep → SELL" : ""}`, watchHigh ? "solid" : "dotted", watchHigh ? 2 : 1);
  hline(out, d.londonFrom, d.cancelAt, ll, LONDON, `London L ${px(ll)}${watchLow ? " · watch sweep → BUY" : ""}`, watchLow ? "solid" : "dotted", watchLow ? 2 : 1);
  out.push({ kind: "rect", t1: d.windowFrom, p1: ll, t2: d.windowTo, p2: lh, color: CISD, fill: CISD, fillAlpha: 0.1, borderWidth: 0 });
  if (d.stage === "armed" && d.cisdLevel != null && d.extreme != null && d.sweepTime != null && d.cisdFrom != null) {
    const long = d.bias === 1;
    out.push({ kind: "arrow", t1: d.sweepTime, p1: d.extreme, dir: long ? 1 : -1, color: LONDON, text: "Sweep" });
    hline(out, d.cisdFrom, d.cancelAt, d.cisdLevel, CISD, `${long ? "BUY" : "SELL"} on M5 close ${long ? "above" : "below"} ${px(d.cisdLevel)} (until 10:10)`, "dashed", 2);
    const stop = long ? d.extreme - SWEEP_RULES.tick : d.extreme + SWEEP_RULES.tick;
    hline(out, d.sweepTime, d.cancelAt, stop, SL, `SL ${px(stop)} (1 tick past sweep)`, "solid", 2);
  }
}

const STEP: Record<SweepDayStatus["stage"], string> = {
  london: "1/4 · London range building",
  noBias: "No H4 break — no trade",
  watch: "2/4 · Waiting for the sweep",
  armed: "3/4 · Swept — waiting for CISD close",
  open: "4/4 · In trade",
  done: "Trade finished",
  none: "No trade today",
};

export type SweepResult = { cmds: DrawCmd[]; panel: SweepPanelState };

/**
 * `chartFrom` is the oldest bar the chart has loaded. The library snaps points
 * before it onto that bar, so older trades wait until the chart scrolls back.
 */
export function computeSweepSetupDraws(
  scan: SweepScan | null,
  options: SweepSetupOptions,
  loading: boolean,
  chartFrom = 0,
): SweepResult {
  const cmds: DrawCmd[] = [];
  const setups = scan?.setups ?? [];
  const today = scan?.today ?? null;
  const live = today?.stage === "open" ? today.setup : null;
  if (options.showHistory) {
    const closed = setups.filter((s) => s.outcome !== "open" && s !== today?.setup);
    for (const s of closed.slice(-Math.max(0, options.historyTrades))) {
      if (s.londonFrom >= chartFrom) tradeDraws(s, cmds, false);
    }
  }
  if (options.showToday && today && today.londonFrom >= chartFrom) {
    if (today.setup) tradeDraws(today.setup, cmds, today.setup === live);
    else todayDraws(today, cmds);
  }

  const T = options.showTehran;
  const rows: SweepPanelRow[] = [];
  let title = "NY SWEEP SETUP";
  let subtitle = loading ? "Loading 5m history…" : "No data";
  if (today) {
    const d = new Date(today.tradeDate * 1000);
    title = `NY SWEEP SETUP · ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    subtitle = STEP[today.stage];
    const long = today.bias === 1;
    const sideWord = today.bias === 0 ? "—" : long ? "BUY only" : "SELL only";
    rows.push({ label: "H4 bias", value: today.bias === 0 ? "No structure break" : `${long ? "Bullish" : "Bearish"} · ${sideWord}`, tone: today.bias === 0 ? "muted" : long ? "good" : "bad" });
    rows.push({
      label: "London 02:00–05:00",
      value: `H ${px(today.londonHigh)} · L ${px(today.londonLow)}`,
      tone: today.stage === "london" ? "warn" : "info",
    });
    const sweepSide = today.bias === 0 ? "—" : long ? `below L ${px(today.londonLow)}, close back above` : `above H ${px(today.londonHigh)}, close back below`;
    rows.push({ label: "1 · Sweep", value: `${span(today.windowFrom, today.windowTo - 300, T)} · ${sweepSide}`, tone: today.sweepTime ? "good" : "warn" });
    rows.push({
      label: "2 · CISD trigger",
      value: today.cisdLevel != null ? `M5 close ${long ? "above" : "below"} ${px(today.cisdLevel)} by ${when(today.cancelAt, T)}` : `Open of last opposite run before sweep · by ${nyHm(today.cancelAt)}`,
      tone: today.setup ? "good" : today.cisdLevel != null ? "warn" : "muted",
    });
    const s = today.setup;
    const stopPreview = today.extreme != null ? (long ? today.extreme - SWEEP_RULES.tick : today.extreme + SWEEP_RULES.tick) : null;
    rows.push({ label: "3 · Entry", value: s ? `${long ? "BUY" : "SELL"} ${px(s.entry)} at ${when(s.entryTime, T)}` : "At the CISD confirmation close", tone: s ? "info" : "muted" });
    rows.push({ label: "Stop loss", value: s ? `${px(s.stop)} · risk ${px(Math.abs(s.entry - s.stop))}` : stopPreview != null ? `${px(stopPreview)} (1 tick past sweep)` : "1 tick past the sweep extreme", tone: "bad" });
    rows.push({ label: "TP1 · 0.5R", value: s ? `${px(s.tp1)} · close ½, move SL to entry${s.tp1Hit ? " ✓" : ""}` : "Close ½, move SL to entry", tone: "good" });
    rows.push({ label: "TP2 · 2R", value: s ? `${px(s.tp2)} · rest of position` : "Rest of position", tone: "good" });
    rows.push({ label: "Exit", value: s && s.outcome !== "open" ? `${OUTCOME[s.outcome]} @ ${px(s.exitPrice)} · ${signedR(s.r)}` : `Close all at ${when(today.flatAt, T)}`, tone: s && s.outcome !== "open" ? (s.r > 0 ? "good" : s.r < 0 ? "bad" : "muted") : "muted" });
    rows.push({ label: "Now", value: today.text, tone: today.stage === "open" ? "info" : today.stage === "none" || today.stage === "noBias" ? "muted" : "warn" });
  }
  const done = setups.filter((s) => s.outcome !== "open");
  const wins = done.filter((s) => s.r > 0).length;
  const avg = done.length ? done.reduce((a, s) => a + s.r, 0) / done.length : 0;
  rows.push({
    label: "Record",
    value: `${done.length ? `4 wks: ${done.length} · ${Math.round((wins / done.length) * 100)}% · ${signedR(avg)}` : "4 wks: no trades"}  |  2022–24 test: 76 · 59% · −0.03R`,
    tone: "info",
  });

  return {
    cmds,
    panel: { title, subtitle, side: today?.bias ?? 0, stage: today?.stage ?? "none", rows },
  };
}
