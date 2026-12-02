/**
 * Charting Library custom study: Time Fractal Season.
 * Replaces Fractal Time Alignment. Sessions, macros, and the handbook season
 * stack are painted by `useFractalTimeStudy`.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import { FRACTAL_TIME_DEFAULTS } from "@/features/fractal-time/runtime";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";

export const FRACTAL_TIME_STUDY_NAME = "Time Fractal Season";
export const FRACTAL_TIME_STUDY_ID = "ForgeFractalTime@tv-basicstudies-1";

export const FT_STYLE_C = "plot_c";
export const FT_STYLE_Q = "plot_q";
export const FT_STYLE_MACRO = "plot_macro";
export const FT_STYLE_OPEN = "plot_open";
export const FT_STYLE_ALIGN = "plot_align";

export const FT_HISTORY_DAYS = ["1", "2", "3", "5", "10"] as const;

const D = FRACTAL_TIME_DEFAULTS;

export const FRACTAL_TIME_STUDY_DEFAULTS = {
  showSessions: D.showSessions,
  showMacros: D.showMacros,
  showDashboard: D.showDashboard,
  showTehran: D.showTehran,
  historyDays: String(D.historyDays),
} as const;

const STYLE_SPECS = [
  { id: FT_STYLE_C, title: "Asia", color: D.asiaColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_Q, title: "London", color: D.londonColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_OPEN, title: "New York", color: D.nyColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_ALIGN, title: "London close", color: D.closeColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
  { id: FT_STYLE_MACRO, title: "Macros", color: D.macroColor, visible: true, transparency: 0, linewidth: 1, legendHidden: false },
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
      shortDescription: "Season · kill zones · macros",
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
        flag("showSessions", "Kill zones (Asia, London, New York, London close)"),
        flag("showMacros", "Macro times"),
        flag("showDashboard", "Dashboard"),
        flag("showTehran", "Show Tehran time"),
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
