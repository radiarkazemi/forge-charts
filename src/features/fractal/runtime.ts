/**
 * Fractal (igor-T) — Chart Champions Williams-style swing markers.
 *
 * Swing high: centre bar high beats `periods` bars on each side.
 * Swing low:  centre bar low  beats `periods` bars on each side.
 * Confirmed only after the right-side bars have closed (no live-edge repaint).
 * Markers support H/L letters and the same display modes as Real Swings.
 */

import type { EntityId, IChartWidgetApi } from "@/infrastructure/tradingview";
import { barStepSeconds, candleCenterTime, pinTextOnPoint } from "@/features/chart/candle-anchor";
import {
  DEFAULT_STRUCTURE_SCALES,
  resolveStructureScales,
  scaleFontSize,
  scaleStrength,
} from "@/features/chart/structure-scales";

/** Minimal OHLC bar (matches chart export / OrcaBar). */
export interface FractalBar {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume?: number;
}

/**
 * 0 Letters (H/L)
 * 1 Arrows
 * 2 Letters + arrows
 * 3 Triangles (▲/▼)
 * 4 Dots
 * 5 Badge pills (filled H/L)
 */
export type FractalDisplayMode = 0 | 1 | 2 | 3 | 4 | 5;

export interface FractalInputs {
  readonly periods: number;
  /** Run all scale tiers at once (minor → major). */
  readonly smartScales: boolean;
  /** Comma list of fractal periods, e.g. "2,5,10,20,30". */
  readonly scalesText: string;
  readonly showHighs: boolean;
  readonly showLows: boolean;
  readonly displayMode: FractalDisplayMode;
  readonly highLabel: string;
  readonly lowLabel: string;
  readonly highColor: string;
  readonly lowColor: string;
  readonly fontSize: number;
  readonly offsetAtr: number;
  readonly atrLen: number;
  readonly maxMarkers: number;
}

export const FRACTAL_DEFAULTS: FractalInputs = {
  periods: 2,
  smartScales: true,
  scalesText: DEFAULT_STRUCTURE_SCALES.join(","),
  showHighs: true,
  showLows: true,
  displayMode: 0,
  highLabel: "H",
  lowLabel: "L",
  highColor: "#26a69a",
  lowColor: "#ef5350",
  fontSize: 13,
  offsetAtr: 0,
  atrLen: 14,
  maxMarkers: 250,
};

export type FractalKind = "high" | "low";

export interface FractalMarker {
  readonly kind: FractalKind;
  readonly index: number;
  readonly time: number;
  readonly price: number;
  /** Pivot width (periods). Larger = more major. */
  readonly scale: number;
}

export type FractalDrawCmd =
  | {
      readonly kind: "arrow";
      readonly dir: 1 | -1;
      readonly t1: number;
      readonly p1: number;
      readonly color: string;
    }
  | {
      readonly kind: "label";
      readonly t1: number;
      readonly p1: number;
      readonly text: string;
      readonly color: string;
      readonly fill?: string;
      readonly fontSize: number;
      readonly badge: boolean;
      readonly align?: "above" | "below" | "middle";
    }
  | {
      readonly kind: "dot";
      readonly t1: number;
      readonly p1: number;
      readonly color: string;
      readonly fontSize: number;
    }
  | {
      readonly kind: "triangle";
      readonly points: readonly { readonly time: number; readonly price: number }[];
      readonly color: string;
    };

function atrAt(bars: readonly FractalBar[], i: number, len: number): number {
  const n = Math.max(1, Math.min(100, Math.floor(len)));
  let sum = 0;
  let count = 0;
  for (let k = Math.max(1, i - n + 1); k <= i; k += 1) {
    const cur = bars[k]!;
    const prev = bars[k - 1]!;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    if (Number.isFinite(tr)) {
      sum += tr;
      count += 1;
    }
  }
  return count > 0 ? sum / count : Math.max(1e-8, bars[i]!.high - bars[i]!.low);
}

/**
 * TradingView’s built-in Williams Fractals.
 * A high is confirmed when the `n` newer bars are strictly lower, and one of
 * the five older-side patterns holds (a run of up to four equal highs, then
 * `n` strictly lower highs). Lows are the mirror. The mark is drawn on that
 * candle, `n` bars back.
 */
export function detectWilliamsFractals(
  bars: readonly FractalBar[],
  periods: number,
): FractalMarker[] {
  const n = Math.max(2, Math.min(50, Math.floor(periods)));
  const out: FractalMarker[] = [];
  if (bars.length < n * 2 + 1) return out;

  const sideOk = (index: number, newerStrict: (price: number, other: number) => boolean, olderLoose: (price: number, other: number) => boolean, olderStrict: (price: number, other: number) => boolean, priceOf: (bar: FractalBar) => number): boolean => {
    const price = priceOf(bars[index]!);
    for (let i = 1; i <= n; i += 1) {
      if (!newerStrict(price, priceOf(bars[index + i]!))) return false;
    }
    for (let equalBars = 0; equalBars <= 4; equalBars += 1) {
      if (index - (n + equalBars) < 0) continue;
      let ok = true;
      for (let j = 1; j <= equalBars; j += 1) {
        if (!olderLoose(price, priceOf(bars[index - j]!))) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (let i = 1; i <= n; i += 1) {
        if (!olderStrict(price, priceOf(bars[index - equalBars - i]!))) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  };

  for (let index = n; index < bars.length - n; index += 1) {
    const bar = bars[index]!;
    const high = sideOk(
      index,
      (price, other) => other < price,
      (price, other) => other <= price,
      (price, other) => other < price,
      (item) => item.high,
    );
    const low = sideOk(
      index,
      (price, other) => other > price,
      (price, other) => other >= price,
      (price, other) => other > price,
      (item) => item.low,
    );
    if (high) out.push({ kind: "high", index, time: bar.time, price: bar.high, scale: n });
    if (low) out.push({ kind: "low", index, time: bar.time, price: bar.low, scale: n });
  }
  return out;
}

/** Strict swing fractal at one period width. Used by the Forge fractal study. */
export function detectFractalsAtScale(
  bars: readonly FractalBar[],
  periods: number,
): FractalMarker[] {
  const n = Math.max(1, Math.min(50, Math.floor(periods)));
  const out: FractalMarker[] = [];
  if (bars.length < n * 2 + 1) return out;

  for (let i = n; i < bars.length - n; i += 1) {
    const mid = bars[i]!;
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= n; j += 1) {
      const left = bars[i - j]!;
      const right = bars[i + j]!;
      if (!(mid.high > left.high && mid.high > right.high)) isHigh = false;
      if (!(mid.low < left.low && mid.low < right.low)) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) out.push({ kind: "high", index: i, time: mid.time, price: mid.high, scale: n });
    if (isLow) out.push({ kind: "low", index: i, time: mid.time, price: mid.low, scale: n });
  }
  return out;
}

/**
 * Multi-scale fractals — merge by bar+kind, keep largest scale (major wins).
 * Shows micro + major H/L together (smart complete picture).
 */
export function detectFractals(
  bars: readonly FractalBar[],
  periodsOrInputs: number | FractalInputs,
): FractalMarker[] {
  if (typeof periodsOrInputs === "number") {
    return detectFractalsAtScale(bars, periodsOrInputs);
  }
  const inputs = periodsOrInputs;
  const scales = resolveStructureScales({
    smartScales: inputs.smartScales,
    scalesText: inputs.scalesText,
    single: inputs.periods,
  });
  const byKey = new Map<string, FractalMarker>();
  for (const scale of scales) {
    for (const m of detectFractalsAtScale(bars, scale)) {
      const key = `${m.kind}|${m.time}`;
      const prev = byKey.get(key);
      if (!prev || m.scale > prev.scale) byKey.set(key, m);
    }
  }
  return [...byKey.values()].sort((a, b) => a.index - b.index);
}

/** Saved charts used 0.15 ATR, which floated the mark off the wick. */
export function markerOffsetAtr(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (Math.abs(raw - 0.15) < 1e-6) return 0;
  return Math.min(5, raw);
}

function arrowHeight(bars: readonly FractalBar[]): number {
  const ranges: number[] = [];
  for (const bar of bars) {
    const range = bar.high - bar.low;
    if (range > 0) ranges.push(range);
  }
  if (ranges.length === 0) {
    const price = Math.abs(bars[bars.length - 1]?.close ?? 1);
    return Math.max(price * 0.0008, 1e-8);
  }
  ranges.sort((a, b) => a - b);
  return ranges[Math.floor((ranges.length - 1) / 2)]! * 0.22;
}

/**
 * Three corners of an arrow whose center sits on `price`.
 * `dir` 1 points up (a low). `dir` -1 points down (a high).
 * The centroid of the triangle is exactly (`time`, `price`).
 */
export function arrowTriangle(
  time: number,
  price: number,
  step: number,
  height: number,
  dir: 1 | -1,
): { time: number; price: number }[] {
  const halfWidth = Math.max(1, Math.floor(step * 0.16));
  const rise = Math.max(height, Math.abs(price) * 1e-6);
  const base = price - dir * rise;
  const tip = price + dir * rise * 2;
  return [
    { time: time - halfWidth, price: base },
    { time: time + halfWidth, price: base },
    { time, price: tip },
  ];
}

function markerPrice(bars: readonly FractalBar[], marker: FractalMarker, inputs: FractalInputs): number {
  const gap = markerOffsetAtr(inputs.offsetAtr);
  if (gap <= 0) return marker.price;
  const atr = atrAt(bars, marker.index, inputs.atrLen);
  const off = gap * atr;
  return marker.kind === "high" ? marker.price + off : marker.price - off;
}

export function fractalDrawCmds(
  bars: readonly FractalBar[],
  markers: readonly FractalMarker[],
  inputs: FractalInputs,
): FractalDrawCmd[] {
  const mode = inputs.displayMode;
  const cmds: FractalDrawCmd[] = [];
  const highText = (inputs.highLabel || "H").slice(0, 8);
  const lowText = (inputs.lowLabel || "L").slice(0, 8);
  const baseFont = Math.max(8, Math.min(28, Math.floor(inputs.fontSize)));
  const step = barStepSeconds(bars);
  const centerAt = (index: number, fallback: number) =>
    index >= 0 && index < bars.length ? candleCenterTime(bars, index, step) : fallback;
  const scales = resolveStructureScales({
    smartScales: inputs.smartScales,
    scalesText: inputs.scalesText,
    single: inputs.periods,
  });

  for (const m of markers) {
    if (m.kind === "high" && !inputs.showHighs) continue;
    if (m.kind === "low" && !inputs.showLows) continue;

    const price = markerPrice(bars, m, inputs);
    const time = centerAt(m.index, m.time);
    const color = m.kind === "high" ? inputs.highColor : inputs.lowColor;
    const label = m.kind === "high" ? highText : lowText;
    const dir: 1 | -1 = m.kind === "high" ? -1 : 1;
    const fontSize = scaleFontSize(baseFont, scaleStrength(m.scale ?? inputs.periods, scales));

    if (mode === 1 || mode === 2) {
      cmds.push({ kind: "arrow", dir, t1: time, p1: price, color });
    }
    if (mode === 0 || mode === 2 || mode === 5) {
      cmds.push({
        kind: "label",
        t1: time,
        p1: price,
        text: label,
        color: mode === 5 ? "#ffffff" : color,
        fill: mode === 5 ? color : undefined,
        fontSize,
        badge: mode === 5,
      });
    }
    if (mode === 3) {
      cmds.push({
        kind: "label",
        t1: time,
        p1: price,
        text: m.kind === "high" ? "▲" : "▼",
        color,
        fontSize: Math.max(10, Math.min(14, fontSize)),
        badge: false,
        align: m.kind === "high" ? "above" : "below",
      });
    }
    if (mode === 4) {
      cmds.push({ kind: "dot", t1: time, p1: price, color, fontSize });
    }
  }

  const cap = Math.max(20, Math.min(500, Math.floor(inputs.maxMarkers)));
  return cmds.length > cap ? cmds.slice(-cap) : cmds;
}

export function computeFractal(
  bars: readonly FractalBar[],
  inputs: FractalInputs,
): FractalDrawCmd[] {
  return fractalDrawCmds(bars, detectFractals(bars, inputs), inputs);
}

export async function paintFractal(
  chart: IChartWidgetApi,
  cmds: readonly FractalDrawCmd[],
  options?: { readonly ownerStudyId?: EntityId },
): Promise<EntityId[]> {
  const ids: EntityId[] = [];
  const common = {
    lock: true,
    disableSelection: true,
    disableSave: true,
    disableUndo: true,
    showInObjectsTree: false,
    ownerStudyId: options?.ownerStudyId,
  } as const;

  for (let i = 0; i < cmds.length; i += 1) {
    const cmd = cmds[i]!;
    try {
      if (cmd.kind === "triangle" && cmd.points.length === 3) {
        const id = await chart.createMultipointShape(
          cmd.points.map((point) => ({ time: point.time as never, price: point.price })),
          {
            ...common,
            shape: "triangle" as never,
            overrides: {
              color: cmd.color,
              backgroundColor: cmd.color,
              fillBackground: true,
              linewidth: 1,
              transparency: 0,
            },
          },
        );
        if (id) ids.push(id);
      } else if (cmd.kind === "arrow") {
        const id = await chart.createShape(
          { time: cmd.t1 as never, price: cmd.p1 },
          {
            ...common,
            shape: (cmd.dir === 1 ? "arrow_up" : "arrow_down") as never,
            text: " ",
            overrides: { color: cmd.color, fontsize: 12 },
          },
        );
        if (id) ids.push(id);
      } else if (cmd.kind === "label") {
        const text = cmd.badge ? ` ${cmd.text} ` : cmd.text;
        const align = cmd.align === "above" ? "bottom" : cmd.align === "below" ? "top" : "middle";
        const id = await chart.createShape(
          { time: cmd.t1 as never, price: cmd.p1 },
          {
            ...common,
            shape: "text",
            text,
            overrides: {
              color: cmd.color,
              fontsize: cmd.fontSize,
              bold: cmd.align == null,
              fillBackground: cmd.badge,
              backgroundColor: cmd.fill ?? "rgba(0,0,0,0)",
              drawBorder: false,
              horzLabelsAlign: "center",
              vertLabelsAlign: align,
            },
          },
        );
        if (id) {
          pinTextOnPoint(chart, id, align);
          ids.push(id);
        }
      } else if (cmd.kind === "dot") {
        const id = await chart.createShape(
          { time: cmd.t1 as never, price: cmd.p1 },
          {
            ...common,
            shape: "text",
            text: "●",
            overrides: {
              color: cmd.color,
              fontsize: cmd.fontSize,
              fillBackground: false,
              drawBorder: false,
              horzLabelsAlign: "center",
              vertLabelsAlign: "middle",
            },
          },
        );
        if (id) {
          pinTextOnPoint(chart, id);
          ids.push(id);
        }
      }
    } catch {
      /* skip */
    }
    if (i > 0 && i % 8 === 0) {
      await new Promise<void>((r) => {
        window.setTimeout(r, 0);
      });
    }
  }
  return ids;
}
