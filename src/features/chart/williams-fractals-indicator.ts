/**
 * Charting Library custom study: “Williams Fractals”.
 * Inert plot — up/down triangles painted on the pivot candle.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";

export const WILLIAMS_FRACTALS_STUDY_NAME = "Williams Fractals";
export const WILLIAMS_FRACTALS_STUDY_ID = "WilliamsFractals@tv-basicstudies-1";

export const WILLIAMS_STYLE_UP = "plot_fractal_up";
export const WILLIAMS_STYLE_DOWN = "plot_fractal_down";

export const WILLIAMS_FRACTALS_DEFAULTS = {
  periods: 2,
} as const;

const STYLE_SPECS = [
  {
    id: WILLIAMS_STYLE_UP,
    title: "Up fractal",
    color: "#F23645",
    visible: true,
    transparency: 0,
    linewidth: 2,
    legendHidden: false,
  },
  {
    id: WILLIAMS_STYLE_DOWN,
    title: "Down fractal",
    color: "#089981",
    visible: true,
    transparency: 0,
    linewidth: 2,
    legendHidden: false,
  },
] as const;

const { plots, stylesMeta, stylesDefaults } = buildStylePlots(STYLE_SPECS);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createWilliamsFractalsIndicator(PineJS: {
  Std: { close: (ctx: any) => number };
}): CustomIndicator {
  return {
    name: WILLIAMS_FRACTALS_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: WILLIAMS_FRACTALS_STUDY_ID as never,
      name: WILLIAMS_FRACTALS_STUDY_NAME,
      description: WILLIAMS_FRACTALS_STUDY_NAME,
      shortDescription: "Williams Fractals",
      isCustomIndicator: true,
      is_price_study: true,
      linkedToSeries: true,
      format: { type: "inherit" },
      plots,
      defaults: {
        styles: stylesDefaults,
        inputs: { ...WILLIAMS_FRACTALS_DEFAULTS },
      },
      styles: stylesMeta,
      inputs: [
        {
          id: "periods",
          name: "Periods (bars each side)",
          defval: WILLIAMS_FRACTALS_DEFAULTS.periods,
          type: "integer",
          min: 1,
          max: 20,
        },
      ],
    } as never,
    constructor: function (this: {
      main?: (ctx: unknown, input: (i: number) => unknown) => unknown;
      _context?: unknown;
      _lastClose?: number;
    }) {
      this.main = function (ctx: unknown) {
        this._context = ctx;
        const raw = Number(PineJS.Std.close(this._context));
        const na =
          (PineJS.Std as { na?: (v: number) => boolean }).na?.(raw) ?? !Number.isFinite(raw);
        const v = !na && Number.isFinite(raw) ? raw : (this._lastClose ?? raw);
        if (Number.isFinite(v) && v !== 0) this._lastClose = v;
        const out = Number.isFinite(this._lastClose) ? this._lastClose! : 1;
        return [out, ...stylePlotNaNs(STYLE_SPECS.length)];
      };
    } as never,
  };
}
