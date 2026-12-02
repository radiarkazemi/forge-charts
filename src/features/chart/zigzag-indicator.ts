/**
 * Charting Library custom study: “Zigzag”.
 * Inert plot — legs and reversal labels painted by `useZigzagStudy`.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import { ZIGZAG_DEFAULTS } from "@/features/zigzag/runtime";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";

export const ZIGZAG_STUDY_NAME = "Zigzag";
export const ZIGZAG_STUDY_ID = "Zigzag@tv-basicstudies-1";
export const ZIGZAG_STYLE_LINE = "plot_zigzag_line";

export const ZIGZAG_STUDY_DEFAULTS = {
  deviation: ZIGZAG_DEFAULTS.deviationPct,
  depth: ZIGZAG_DEFAULTS.depth,
  project: ZIGZAG_DEFAULTS.project,
  showPrice: ZIGZAG_DEFAULTS.showPrice,
  showVolume: ZIGZAG_DEFAULTS.showVolume,
  showChange: ZIGZAG_DEFAULTS.showChange,
  priceDiff: ZIGZAG_DEFAULTS.changeMode,
} as const;

const STYLE_SPECS = [
  {
    id: ZIGZAG_STYLE_LINE,
    title: "Line",
    color: ZIGZAG_DEFAULTS.lineColor,
    visible: true,
    transparency: 0,
    linewidth: 2,
    legendHidden: false,
  },
] as const;

const { plots, stylesMeta, stylesDefaults } = buildStylePlots(STYLE_SPECS);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createZigzagIndicator(PineJS: {
  Std: { close: (ctx: any) => number };
}): CustomIndicator {
  return {
    name: ZIGZAG_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: ZIGZAG_STUDY_ID as never,
      name: ZIGZAG_STUDY_NAME,
      description: ZIGZAG_STUDY_NAME,
      shortDescription: "Zigzag · deviation · projected pivots",
      isCustomIndicator: true,
      is_price_study: true,
      linkedToSeries: true,
      format: { type: "inherit" },
      plots,
      defaults: {
        styles: stylesDefaults,
        inputs: { ...ZIGZAG_STUDY_DEFAULTS },
      },
      styles: stylesMeta,
      inputs: [
        {
          id: "deviation",
          name: "Price deviation for reversals (%)",
          defval: ZIGZAG_STUDY_DEFAULTS.deviation,
          type: "float",
          min: 0.00001,
          max: 100,
          step: 0.5,
        },
        {
          id: "depth",
          name: "Pivot legs",
          defval: ZIGZAG_STUDY_DEFAULTS.depth,
          type: "integer",
          min: 2,
          max: 100,
        },
        {
          id: "project",
          name: "Calculate projected pivots",
          defval: ZIGZAG_STUDY_DEFAULTS.project,
          type: "bool",
        },
        {
          id: "showPrice",
          name: "Display reversal price",
          defval: ZIGZAG_STUDY_DEFAULTS.showPrice,
          type: "bool",
        },
        {
          id: "showVolume",
          name: "Display cumulative volume",
          defval: ZIGZAG_STUDY_DEFAULTS.showVolume,
          type: "bool",
        },
        {
          id: "showChange",
          name: "Display reversal price change",
          defval: ZIGZAG_STUDY_DEFAULTS.showChange,
          type: "bool",
        },
        {
          id: "priceDiff",
          name: "Price change (Absolute or Percent)",
          defval: ZIGZAG_STUDY_DEFAULTS.priceDiff,
          type: "text",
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
