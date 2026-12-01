/**
 * Charting Library custom study: NY London-sweep setup (XAUUSD).
 * Drawings and the trade panel are painted by `useSweepSetupStudy`.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import { SWEEP_SETUP_DEFAULTS } from "@/features/fractal-time/sweep-runtime";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";

export const SWEEP_SETUP_STUDY_NAME = "NY Sweep Setup";
export const SWEEP_SETUP_STUDY_ID = "ForgeSweepSetup@tv-basicstudies-1";

const STYLE_SPECS = [
  { id: "plot_setup", title: "Setup", color: "#88B5FF", visible: true, transparency: 0, linewidth: 1, legendHidden: true },
] as const;

const { plots, stylesMeta, stylesDefaults } = buildStylePlots(STYLE_SPECS);

const D = SWEEP_SETUP_DEFAULTS;

export const SWEEP_SETUP_STUDY_DEFAULTS = {
  showToday: D.showToday,
  showHistory: D.showHistory,
  historyTrades: D.historyTrades,
  showPanel: D.showPanel,
  showTehran: D.showTehran,
} as const;

export function createSweepSetupIndicator(PineJS: {
  Std: { close: (ctx: unknown) => number; na?: (v: number) => boolean };
}): CustomIndicator {
  const S = SWEEP_SETUP_STUDY_DEFAULTS;
  return {
    name: SWEEP_SETUP_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: SWEEP_SETUP_STUDY_ID as never,
      name: SWEEP_SETUP_STUDY_NAME,
      description: SWEEP_SETUP_STUDY_NAME,
      shortDescription: "NY Sweep Setup",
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
        { id: "showToday", name: "Today's plan and live trade", defval: S.showToday, type: "bool" },
        { id: "showHistory", name: "Past trades", defval: S.showHistory, type: "bool" },
        { id: "historyTrades", name: "Past trades shown", defval: S.historyTrades, type: "integer", min: 0, max: 20 },
        { id: "showPanel", name: "Trade panel", defval: S.showPanel, type: "bool" },
        { id: "showTehran", name: "Show Tehran time", defval: S.showTehran, type: "bool" },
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
