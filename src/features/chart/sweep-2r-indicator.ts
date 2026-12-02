/**
 * Charting Library study: the stretch-limit book with the best measured
 * win rate on real Forge bars (about 54% at 2R on hourly gold in 2025,
 * 50% in 2026). Marks the setup bar. The limit sits 70% of the way from
 * the close back to that bar's extreme.
 */

import type { CustomIndicator } from "@/infrastructure/tradingview";

export const SWEEP_2R_STUDY_NAME = "Forge Sweep 2R";
export const SWEEP_2R_STUDY_ID = "ForgeSweep2R@tv-basicstudies-1";

const NA = Number.NaN;

function autoSpread(ticker: string): number {
  const t = ticker.toUpperCase();
  if (t.includes("XAG") || t.includes("SI")) return 0.03;
  if (t.includes("NAS") || t.includes("NQ") || t.includes("US100") || t.includes("USTEC")) return 1.5;
  if (t.includes("DJI") || t.includes("US30") || t.includes("YM") || t.includes("DOW") || t.includes("USA30")) return 2;
  return 0.3;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createSweep2RIndicator(PineJS: any): CustomIndicator {
  return {
    name: SWEEP_2R_STUDY_NAME,
    metainfo: {
      _metainfoVersion: 53,
      id: SWEEP_2R_STUDY_ID as never,
      name: SWEEP_2R_STUDY_NAME,
      description: SWEEP_2R_STUDY_NAME,
      shortDescription: "Stretch limit · 2R",
      isCustomIndicator: true,
      is_price_study: true,
      linkedToSeries: true,
      format: { type: "inherit" },
      plots: [
        { id: "plot_long", type: "shapes" },
        { id: "plot_short", type: "shapes" },
        { id: "plot_limit", type: "line" },
        { id: "plot_stop", type: "line" },
      ],
      defaults: {
        styles: {
          plot_long: {
            visible: true,
            plottype: "shape_triangle_up",
            location: "BelowBar",
            color: "#089981",
          },
          plot_short: {
            visible: true,
            plottype: "shape_triangle_down",
            location: "AboveBar",
            color: "#f23645",
          },
          plot_limit: {
            linestyle: 0,
            visible: true,
            linewidth: 2,
            plottype: 0,
            trackPrice: false,
            transparency: 0,
            color: "#089981",
          },
          plot_stop: {
            linestyle: 0,
            visible: true,
            linewidth: 2,
            plottype: 0,
            trackPrice: false,
            transparency: 0,
            color: "#f23645",
          },
        },
        inputs: {
          stretchMin: 1,
          limitFrac: 0.7,
          spread: 0,
        },
      },
      styles: {
        plot_long: { title: "Long", histogramBase: 0 },
        plot_short: { title: "Short", histogramBase: 0 },
        plot_limit: { title: "Limit", histogramBase: 0 },
        plot_stop: { title: "Stop", histogramBase: 0 },
      },
      inputs: [
        { id: "stretchMin", name: "Minimum stretch (ATR)", defval: 1, type: "float", min: 0.5, max: 3 },
        { id: "limitFrac", name: "Limit retrace", defval: 0.7, type: "float", min: 0.3, max: 0.9 },
        { id: "spread", name: "Spread (0 = automatic)", defval: 0, type: "float", min: 0, max: 100 },
      ],
    } as never,
    constructor: function (this: {
      main?: (ctx: unknown, input: (index: number) => number) => number[];
      prevClose?: number;
      prevEma?: number;
      prevAtr?: number;
      bars?: number;
      lastTime?: number;
      snapClose?: number;
      snapEma?: number;
      snapAtr?: number;
      snapBars?: number;
    }) {
      this.main = function (ctx: unknown, input: (index: number) => number) {
        const Std = PineJS.Std;
        const time = Number(Std.time(ctx));
        if (this.lastTime != null && time === this.lastTime) {
          this.prevClose = this.snapClose;
          this.prevEma = this.snapEma;
          this.prevAtr = this.snapAtr;
          this.bars = this.snapBars;
        } else if (this.lastTime != null && time < this.lastTime) {
          this.prevClose = undefined;
          this.prevEma = undefined;
          this.prevAtr = undefined;
          this.bars = 0;
        }
        this.snapClose = this.prevClose;
        this.snapEma = this.prevEma;
        this.snapAtr = this.prevAtr;
        this.snapBars = this.bars ?? 0;
        this.lastTime = time;

        const open = Number(Std.open(ctx));
        const high = Number(Std.high(ctx));
        const low = Number(Std.low(ctx));
        const close = Number(Std.close(ctx));
        if (![open, high, low, close].every(Number.isFinite)) return [NA, NA, NA, NA];

        const prevClose = this.prevClose ?? close;
        const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
        const atr = this.prevAtr == null ? tr : (this.prevAtr * 13 + tr) / 14;
        const ema = this.prevEma == null ? close : (2 / 21) * close + (1 - 2 / 21) * this.prevEma;
        const bars = (this.bars ?? 0) + 1;
        this.prevClose = close;
        this.prevAtr = atr;
        this.prevEma = ema;
        this.bars = bars;
        if (bars < 20 || !(atr > 0)) return [NA, NA, NA, NA];

        const stretchMin = Number(input(0)) || 1;
        const limitFrac = Number(input(1));
        const spreadInput = Number(input(2));
        const ticker = String(Std.ticker?.(ctx) ?? "");
        const spread = spreadInput > 0 ? spreadInput : autoSpread(ticker);
        const stretch = (ema - close) / atr;
        const spanLong = close - low;
        const spanShort = high - close;
        const longLimit = close - limitFrac * spanLong + spread;
        const shortLimit = close + limitFrac * spanShort - spread;
        const longRisk = longLimit - low;
        const shortRisk = high - shortLimit;
        const minRisk = Math.max(0.08 * atr, spread * 4);
        const maxRisk = 1.5 * atr;
        const longOk =
          stretch >= stretchMin && close > open && longRisk >= minRisk && longRisk <= maxRisk;
        const shortOk =
          -stretch >= stretchMin && close < open && shortRisk >= minRisk && shortRisk <= maxRisk;
        if (longOk && !shortOk) return [low, NA, longLimit, low];
        if (shortOk && !longOk) return [NA, high, shortLimit, high];
        return [NA, NA, NA, NA];
      };
    } as never,
  };
}
