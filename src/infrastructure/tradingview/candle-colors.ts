/** Candle colors the user picked. They ride in the profile so a refresh and the other computer keep them. */

export const CANDLE_COLORS_KEY = "forge.candleColors.v1";

const STYLE_NAMES = new Set(["candleStyle", "hollowCandleStyle", "barStyle"]);
const COLOR_FIELDS = ["upColor", "downColor", "borderUpColor", "borderDownColor", "wickUpColor", "wickDownColor"];
const FLAG_FIELDS = ["drawWick", "drawBorder", "drawBody"];

function isColor(value: unknown): value is string {
  return typeof value === "string" && (value.startsWith("#") || value.startsWith("rgb"));
}

function walk(node: unknown, parentKey: string, out: Record<string, string | boolean>): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, parentKey, out);
    return;
  }
  const record = node as Record<string, unknown>;
  if (STYLE_NAMES.has(parentKey)) {
    for (const field of COLOR_FIELDS) {
      if (isColor(record[field])) out[`mainSeriesProperties.${parentKey}.${field}`] = record[field];
    }
    for (const field of FLAG_FIELDS) {
      if (typeof record[field] === "boolean") out[`mainSeriesProperties.${parentKey}.${field}`] = record[field];
    }
  }
  for (const [key, value] of Object.entries(record)) walk(value, key, out);
}

/** Colors stored on the chart snapshot the library saves. */
export function candleOverridesFromState(state: unknown): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  walk(state, "", out);
  return out;
}

function fromJson(raw: string | undefined): Record<string, string | boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string | boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key.startsWith("mainSeriesProperties.")) continue;
      if (typeof value === "boolean" || isColor(value)) out[key] = value;
    }
    if (Object.keys(out).length) return out;
    walk(parsed, "", out);
    return out;
  } catch {
    return {};
  }
}

/** The explicit save wins. Chart properties the library wrote are the fallback. */
export function candleOverridesFromSettings(map: Record<string, string> | null | undefined): Record<string, string | boolean> {
  if (!map) return {};
  const saved = fromJson(map[CANDLE_COLORS_KEY]);
  if (Object.keys(saved).length) return saved;
  return fromJson(map.chartproperties);
}
