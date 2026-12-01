/**
 * Charting Library custom study: ICT Fractal & Time Alignment ("ICT Time").
 * Overlays and dashboard are painted by `useFractalTimeStudy`.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import { FRACTAL_TIME_DEFAULTS } from "@/features/fractal-time/runtime";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";

export const FRACTAL_TIME_STUDY_NAME = "Fractal Time Alignment";
export const FRACTAL_TIME_STUDY_ID = "ForgeFractalTime@tv-basicstudies-1";

export const FT_STYLE_C = "plot_c";
export const FT_STYLE_Q = "plot_q";
export const FT_STYLE_MACRO = "plot_macro";
export const FT_STYLE_OPEN = "plot_open";
export const FT_STYLE_ALIGN = "plot_align";

export const FT_MODES = ["Phase Match", "Same Q"] as const;
export const FT_YEAR = ["Q1", "Q2", "Q3", "Q4", "Q3–Q4"] as const;
export const FT_MONTH = ["W1", "W2", "W3", "W4+", "W3–W4+"] as const;
export const FT_WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Wed–Thu"] as const;
export const FT_Q = ["Q1", "Q2", "Q3", "Q4"] as const;
export const FT_MACRO = ["London 1", "London 2", "NY 1", "NY 2", "Any"] as const;
export const FT_TUESDAY = ["Trading date rollover", "Tuesday midnight"] as const;
export const FT_HISTORY_DAYS = ["1", "2", "3", "5", "10"] as const;

const D = FRACTAL_TIME_DEFAULTS;

export const FRACTAL_TIME_STUDY_DEFAULTS = {
  modeName: D.mode === "sameQ" ? "Same Q" : "Phase Match",
  useYear: D.useYear,
  wantYear: D.wantYear,
  useMonth: D.useMonth,
  wantMonth: D.wantMonth,
  useWeek: D.useWeek,
  wantWeek: D.wantWeek,
  useDay: D.useDay,
  wantDay: D.wantDay,
  useH4: D.useH4,
  wantH4: D.wantH4,
  useH1: D.useH1,
  wantH1: D.wantH1,
  useMacro: D.useMacro,
  wantMacro: D.wantMacro,
  tuesdayRule: D.tuesdayRule === "midnight" ? "Tuesday midnight" : "Trading date rollover",
  showDashboard: D.showDashboard,
  showTehran: D.showTehran,
  showMacros: D.showMacros,
  showAlignment: D.showAlignment,
  showStarts: D.showStarts,
  showCBlocks: D.showCBlocks,
  showHourQuarters: D.showHourQuarters,
  showLondon: D.showLondon,
  showDailyOpens: D.showDailyOpens,
  showCalendarOpens: D.showCalendarOpens,
  historyDays: String(D.historyDays),
} as const;

const STYLE_SPECS = [
  { id: FT_STYLE_C, title: "H4 C1–C6", color: D.cColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_Q, title: "Hourly Q1–Q4", color: D.qColor, visible: true, transparency: 20, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_MACRO, title: "London range / macros", color: D.macroColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_OPEN, title: "Reference opens", color: D.openColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_ALIGN, title: "Alignment", color: D.alignColor, visible: true, transparency: 60, linewidth: 1, legendHidden: false },
] as const;

const { plots, stylesMeta, stylesDefaults } = buildStylePlots(STYLE_SPECS);

const pick = (id: string, name: string, defval: string, options: readonly string[]) => ({
  id,
  name,
  defval,
  type: "text",
  options: [...options],
});
const flag = (id: keyof typeof FRACTAL_TIME_STUDY_DEFAULTS, name: string) => ({
  id,
  name,
  defval: FRACTAL_TIME_STUDY_DEFAULTS[id],
  type: "bool",
});

export function createFractalTimeIndicator(PineJS: {
  Std: { close: (ctx: unknown) => number; na?: (v: number) => boolean };
}): CustomIndicator {
  const S = FRACTAL_TIME_STUDY_DEFAULTS;
  return {
    name: FRACTAL_TIME_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: FRACTAL_TIME_STUDY_ID as never,
      name: FRACTAL_TIME_STUDY_NAME,
      description: FRACTAL_TIME_STUDY_NAME,
      shortDescription: "ICT Time & Fractals",
      isCustomIndicator: true,
      is_price_study: true,
      linkedToSeries: true,
      format: { type: "inherit" },
      plots: plots as never,
      defaults: {
        styles: stylesDefaults as never,
        inputs: { ...S },
      },
      styles: stylesMeta as never,
      inputs: [
        pick("modeName", "Alignment mode", S.modeName, FT_MODES),
        flag("useYear", "Year layer"),
        pick("wantYear", "Year", S.wantYear, FT_YEAR),
        flag("useMonth", "Month layer"),
        pick("wantMonth", "Month", S.wantMonth, FT_MONTH),
        flag("useWeek", "Week layer"),
        pick("wantWeek", "Week", S.wantWeek, FT_WEEK),
        flag("useDay", "Day layer (6-hour Q)"),
        pick("wantDay", "Day", S.wantDay, FT_Q),
        flag("useH4", "H4 layer (hourly Q)"),
        pick("wantH4", "H4", S.wantH4, FT_Q),
        flag("useH1", "H1 layer (15-minute Q)"),
        pick("wantH1", "H1", S.wantH1, FT_Q),
        flag("useMacro", "Macro layer (Phase Match only)"),
        pick("wantMacro", "Macro", S.wantMacro, FT_MACRO),
        pick("tuesdayRule", "Tuesday True Week Open", S.tuesdayRule, FT_TUESDAY),
        flag("showDashboard", "Dashboard"),
        flag("showTehran", "Show Tehran time"),
        flag("showMacros", "Shade macro windows (1m / 5m)"),
        flag("showAlignment", "Highlight alignment"),
        flag("showStarts", "Mark first confirmed alignment bar"),
        flag("showCBlocks", "Mark H4 C1–C6 blocks"),
        flag("showHourQuarters", "Mark hourly Q (≤15m)"),
        flag("showLondon", "Plot completed London high/low"),
        flag("showDailyOpens", "Plot Asia 19:00 and midnight opens"),
        flag("showCalendarOpens", "Plot April, W2 and Tuesday opens"),
        pick("historyDays", "Draw the last N days", S.historyDays, FT_HISTORY_DAYS),
      ],
    } as never,
    constructor: function (this: {
      main?: (ctx: unknown) => unknown;
      _context?: unknown;
      _lastClose?: number;
    }) {
      this.main = function (ctx: unknown) {
        this._context = ctx;
        const raw = Number(PineJS.Std.close(this._context));
        const na = PineJS.Std.na?.(raw) ?? !Number.isFinite(raw);
        const v = !na && Number.isFinite(raw) ? raw : (this._lastClose ?? raw);
        if (Number.isFinite(v) && v !== 0) this._lastClose = v;
        const out = Number.isFinite(this._lastClose) ? this._lastClose! : 1;
        return [out, ...stylePlotNaNs(STYLE_SPECS.length)];
      };
    } as never,
  };
}
