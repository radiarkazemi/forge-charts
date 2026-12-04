/**
 * Gold Forge — a Forge study that will hold several modules.
 * The first module is Dealing Range, painted by `useGoldForgeStudy`
 * with the same wick-to-wick engine as Dealing Ranges, on the chart
 * timeframe and on 15m, 1H, 4H, and daily by default.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";
import {
  DR_HTF_SLOT_COUNT,
  MULTI_TF_DR_DEFAULTS,
  type DrHtfPreset,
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

const HTF_OPTIONS: DrHtfPreset[] = ["5", "15", "30", "60", "240", "1D", "1W", "1M"];

/** 15m, 1H, 4H, and daily start on. Each one is its own array slot. */
const GOLD_FORGE_SLOTS: ReadonlyArray<{ enable: boolean; htf: DrHtfPreset }> = [
  { enable: true, htf: "15" },
  { enable: true, htf: "60" },
  { enable: true, htf: "240" },
  { enable: true, htf: "1D" },
];

const slotInputDefaults: Record<string, string | boolean> = {};
for (let i = 0; i < DR_HTF_SLOT_COUNT; i += 1) {
  const slot = GOLD_FORGE_SLOTS[i] ?? { enable: false, htf: "60" as DrHtfPreset };
  const n = i + 1;
  slotInputDefaults[`htf${n}Enable`] = slot.enable;
  slotInputDefaults[`htf${n}`] = slot.htf;
}

export const GOLD_FORGE_DEFAULTS = {
  ...DEALING_RANGES_DEFAULTS,
  ...slotInputDefaults,
  moduleDr: true,
  moduleStructure: true,
  maxRanges: 4,
  showChartTf: true,
  hideNested: true,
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

function slotInputs(index: number): Array<Record<string, unknown>> {
  const slot = GOLD_FORGE_SLOTS[index] ?? { enable: false, htf: "60" as DrHtfPreset };
  const n = index + 1;
  return [
    { id: `htf${n}Enable`, name: `HTF ${n} · Enable`, defval: slot.enable, type: "bool" },
    {
      id: `htf${n}`,
      name: `HTF ${n} · Timeframe (5/15/30/60/240/1D/1W/1M)`,
      defval: slot.htf,
      type: "text",
      options: HTF_OPTIONS,
    },
  ];
}

/** Dealing Range module off means every timeframe slot stays dark. */
export function goldForgeOptionsFromMap(map: Map<string, unknown>): MultiTfDealingRangesOptions {
  const base = dealingRangesOptionsFromMap(map);
  if (map.get("moduleDr") === false) {
    return {
      ...base,
      showChartTf: false,
      slots: base.slots.map((slot) => ({ ...slot, enable: false })),
    };
  }
  return base;
}

// Charting Library passes PineJS into custom_indicators_getter; we only need Std.close.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createGoldForgeIndicator(PineJS: { Std: { close: (ctx: any) => number } }): CustomIndicator {
  const slots = Array.from({ length: DR_HTF_SLOT_COUNT }, (_, i) => slotInputs(i)).flat();
  return {
    name: GOLD_FORGE_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: GOLD_FORGE_STUDY_ID as never,
      name: GOLD_FORGE_STUDY_NAME,
      description: GOLD_FORGE_STUDY_NAME,
      shortDescription: "Gold Forge · Dealing Range · BOS / MSS",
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
          id: "maxRanges",
          name: "Ranges per timeframe",
          defval: GOLD_FORGE_DEFAULTS.maxRanges,
          type: "integer",
          min: 1,
          max: 20,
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
          id: "showChartTf",
          name: "Draw on chart timeframe",
          defval: GOLD_FORGE_DEFAULTS.showChartTf,
          type: "bool",
        },
        ...slots,
        {
          id: "hideNested",
          name: "Hide nested ranges (keep the larger one)",
          defval: GOLD_FORGE_DEFAULTS.hideNested,
          type: "bool",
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
