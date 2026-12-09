/**
 * Gold Forge — a Forge study that will hold several modules.
 * Dealing Range paints only the latest range on the chart timeframe.
 * Switching timeframe replaces it with the latest range of the new timeframe.
 * Liquidity paints the resting day, week, month, session, 4H, equal, and higher-timeframe levels.
 * FVG, IFVG, BPR, order block, and CISD show only what is still in play.
 * Time & Fractals paints the handbook sessions and macros and reads the
 * HTF / ITF / LTF alignment. Each fractal also marks its external and internal
 * liquidity, and an entry while that setup is still forming.
 * Signals combine them into long and short positions.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import {
  MULTI_TF_DR_DEFAULTS,
  type MultiTfDealingRangesOptions,
} from "@/features/dealing-ranges/runtime";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";
import {
  DEALING_RANGES_DEFAULTS,
  DR_STYLE_DISCOUNT,
  DR_STYLE_EDGES,
  DR_STYLE_FIB618,
  DR_STYLE_FIB786,
  DR_STYLE_MID,
  DR_STYLE_PREMIUM,
  dealingRangesOptionsFromMap,
} from "./dealing-ranges-indicator";

export const GOLD_FORGE_STUDY_NAME = "Gold Forge";
export const GOLD_FORGE_STUDY_ID = "GoldForge@tv-basicstudies-1";

export const GOLD_FORGE_DEFAULTS = {
  ...DEALING_RANGES_DEFAULTS,
  moduleDr: true,
  moduleStructure: true,
  moduleLiquidity: true,
  moduleArrays: true,
  moduleTime: true,
  moduleFractals: true,
  moduleSignals: true,
  signalHistory: true,
  maxRanges: 1,
  showChartTf: true,
  hideNested: false,
  smartScales: false,
  showLabels: true,
} as const;

const STYLE_SPECS = [
  {
    id: DR_STYLE_PREMIUM,
    title: "Premium 0.5→1",
    color: MULTI_TF_DR_DEFAULTS.premiumColor,
    visible: true,
    transparency: 100 - MULTI_TF_DR_DEFAULTS.fillOpacity,
    linewidth: 1,
    legendHidden: false,
  },
  {
    id: DR_STYLE_DISCOUNT,
    title: "Discount 0→0.5",
    color: MULTI_TF_DR_DEFAULTS.discountColor,
    visible: true,
    transparency: 100 - MULTI_TF_DR_DEFAULTS.fillOpacity,
    linewidth: 1,
    legendHidden: false,
  },
  {
    id: DR_STYLE_MID,
    title: "EQ 0.5",
    color: MULTI_TF_DR_DEFAULTS.midColor,
    visible: MULTI_TF_DR_DEFAULTS.showMid,
    transparency: 0,
    linewidth: MULTI_TF_DR_DEFAULTS.midWidth,
    legendHidden: false,
  },
  {
    id: DR_STYLE_EDGES,
    title: "0 / 1.0 edges",
    color: MULTI_TF_DR_DEFAULTS.zeroOneColor,
    visible: MULTI_TF_DR_DEFAULTS.showZeroOne,
    transparency: 0,
    linewidth: 1,
    legendHidden: false,
  },
  {
    id: DR_STYLE_FIB618,
    title: "0.618 OTE",
    color: MULTI_TF_DR_DEFAULTS.fib618Color,
    visible: MULTI_TF_DR_DEFAULTS.showFibs,
    transparency: 0,
    linewidth: 1,
    legendHidden: false,
  },
  {
    id: DR_STYLE_FIB786,
    title: "0.786 OTE",
    color: MULTI_TF_DR_DEFAULTS.fib786Color,
    visible: MULTI_TF_DR_DEFAULTS.showFibs,
    transparency: 0,
    linewidth: 1,
    legendHidden: false,
  },
] as const;

const { plots, stylesMeta, stylesDefaults } = buildStylePlots(STYLE_SPECS);

/**
 * One dealing range: the latest swing on the chart timeframe.
 * Saved studies that still have higher-timeframe slots turned on are ignored.
 */
export function goldForgeOptionsFromMap(map: Map<string, unknown>): MultiTfDealingRangesOptions {
  const base = dealingRangesOptionsFromMap(map);
  const slots = base.slots.map((slot) => ({ ...slot, enable: false }));
  if (map.get("moduleDr") === false) {
    return { ...base, showChartTf: false, maxRanges: 1, hideNested: false, handbook: true, slots };
  }
  return {
    ...base,
    showChartTf: true,
    maxRanges: 1,
    hideNested: false,
    smartScales: false,
    handbook: true,
    slots,
  };
}

// Charting Library passes PineJS into custom_indicators_getter; we only need Std.close.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createGoldForgeIndicator(PineJS: { Std: { close: (ctx: any) => number } }): CustomIndicator {
  return {
    name: GOLD_FORGE_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: GOLD_FORGE_STUDY_ID as never,
      name: GOLD_FORGE_STUDY_NAME,
      description: GOLD_FORGE_STUDY_NAME,
      shortDescription: "Gold Forge · Dealing Range · BOS / MSS · Liquidity · IRL / ERL · FVG · OB · CISD · Time · Entry · Signals",
      isCustomIndicator: true,
      is_price_study: true,
      linkedToSeries: true,
      format: { type: "inherit" },
      plots,
      defaults: {
        styles: stylesDefaults,
        inputs: { ...GOLD_FORGE_DEFAULTS },
      },
      styles: stylesMeta,
      inputs: [
        {
          id: "moduleDr",
          name: "Dealing Range",
          defval: GOLD_FORGE_DEFAULTS.moduleDr,
          type: "bool",
        },
        {
          id: "moduleStructure",
          name: "BOS / MSS",
          defval: GOLD_FORGE_DEFAULTS.moduleStructure,
          type: "bool",
        },
        {
          id: "moduleLiquidity",
          name: "Liquidity",
          defval: GOLD_FORGE_DEFAULTS.moduleLiquidity,
          type: "bool",
        },
        {
          id: "moduleArrays",
          name: "FVG / IFVG / BPR / OB / CISD",
          defval: GOLD_FORGE_DEFAULTS.moduleArrays,
          type: "bool",
        },
        {
          id: "moduleTime",
          name: "Time & Fractals",
          defval: GOLD_FORGE_DEFAULTS.moduleTime,
          type: "bool",
        },
        {
          id: "moduleFractals",
          name: "IRL / ERL and entry, fractal by fractal",
          defval: GOLD_FORGE_DEFAULTS.moduleFractals,
          type: "bool",
        },
        {
          id: "moduleSignals",
          name: "Signals (Long / Short · SL · TP)",
          defval: GOLD_FORGE_DEFAULTS.moduleSignals,
          type: "bool",
        },
        {
          id: "signalHistory",
          name: "Last 3 results (TP / SL) and win rate",
          defval: GOLD_FORGE_DEFAULTS.signalHistory,
          type: "bool",
        },
        {
          id: "lookbackDays",
          name: "Lookback days",
          defval: GOLD_FORGE_DEFAULTS.lookbackDays,
          type: "integer",
          min: 1,
          max: 3650,
        },
        {
          id: "showLabels",
          name: "Show level tags (0 / 0.5 / 1)",
          defval: GOLD_FORGE_DEFAULTS.showLabels,
          type: "bool",
        },
        {
          id: "minRangePct",
          name: "Min range size (% of mid)",
          defval: GOLD_FORGE_DEFAULTS.minRangePct,
          type: "float",
          min: 0,
          max: 5,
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
