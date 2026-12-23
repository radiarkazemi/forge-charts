/**
 * The color a drawing tool opens with. The chart keeps that on the shape for
 * a moment, then puts the factory color back unless we remember it ourselves
 * and put it back after a refresh.
 */

export const TOOL_STYLES_KEY = "forge.tv.toolStyles.v1";

/** Fill opacity the rectangle (and the other filled tools) open with. */
export const DEFAULT_FILL_OPACITY = 25;

const FILLED_TOOLS = new Set([
  "rectangle",
  "rotatedrectangle",
  "ellipse",
  "circle",
  "triangle",
  "parallelchannel",
  "flatbottom",
  "brush",
  "highlighter",
  "polyline",
  "path",
]);

export interface ToolStyle {
  readonly color?: string;
  /** Stroke alpha is independent of a filled shape's background. */
  readonly strokeOpacity?: number;
  readonly backgroundColor?: string;
  readonly backgroundOpacity?: number;
  readonly transparency?: number;
  readonly linewidth?: number;
  readonly fillBackground?: boolean;
  readonly at: number;
}

export type ToolStyleMap = Record<string, ToolStyle>;

export function toolKey(name: string): string {
  const key = name.toLowerCase().replace(/^linetool/, "").replace(/[^a-z0-9]/g, "");
  return ({ horizontalline: "horzline", horizontalray: "horzray", verticalline: "vertline", extendedline: "extended", trend: "trendline" } as Record<string, string>)[key] ?? key;
}

export function isFilledTool(name: string): boolean {
  const key = toolKey(name);
  return key.length > 0 && FILLED_TOOLS.has(key);
}

/** Opacity 25 on the picker is transparency 75. 0 is solid, 100 is invisible. */
export function transparencyForOpacity(opacity: number): number {
  const clamped = Math.max(0, Math.min(100, opacity));
  return Math.round(100 - clamped);
}

export function defaultFillStyle(at = 0): ToolStyle {
  return {
    transparency: transparencyForOpacity(DEFAULT_FILL_OPACITY),
    fillBackground: true,
    at,
  };
}

function hexByte(part: string): string {
  return Number(part).toString(16).padStart(2, "0");
}

/** `#rgb` / `#rrggbb` / `rgb()` / `rgba()`. Alpha becomes an opacity percent. */
export function parseColor(value: unknown): { hex: string; opacity?: number } | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().toLowerCase();
  const short = /^#([0-9a-f]{3})$/.exec(raw);
  if (short?.[1]) {
    const [r, g, b] = short[1].split("");
    return { hex: `#${r}${r}${g}${g}${b}${b}` };
  }
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(raw)) {
    return { hex: raw.slice(0, 7), ...(raw.length === 9 ? { opacity: Math.round(parseInt(raw.slice(7), 16) / 255 * 100) } : {}) };
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)$/i.exec(raw);
  if (!rgb?.[1] || !rgb[2] || !rgb[3]) return null;
  const hex = `#${hexByte(rgb[1])}${hexByte(rgb[2])}${hexByte(rgb[3])}`;
  if (rgb[4] == null) return { hex };
  const alpha = Number(rgb[4]);
  if (!Number.isFinite(alpha)) return { hex };
  return { hex, opacity: Math.round(Math.max(0, Math.min(1, alpha)) * 100) };
}

function colorWithOpacity(color: string | undefined, opacity = 100): string | undefined {
  if (!color) return undefined;
  if (opacity === 100) return color;
  const hex = parseColor(color)?.hex;
  if (!hex) return color;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${rgb.join(", ")}, ${Math.max(0, Math.min(100, opacity)) / 100})`;
}

export function strokeColor(style: ToolStyle): string | undefined {
  return colorWithOpacity(style.color, style.strokeOpacity);
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * A line is drawn with `linecolor`. A filled shape's border is `color`.
 * Writing both keys onto a line leaves a stale `color` that hides the stroke.
 */
export function strokeFromProperties(props: Record<string, unknown>): { hex: string; opacity?: number } | null {
  const linecolor = parseColor(props.linecolor);
  const color = parseColor(props.color);
  // A copied background must not hide the stroke. Only a real fill does.
  const filled = props.fillBackground != null;
  if (linecolor && !filled) return linecolor;
  return color ?? linecolor;
}

/** The stroke key this shape actually draws. A line keeps `linecolor` only. */
export function shapeUsesLineColor(props?: Record<string, unknown>): boolean {
  if (!props) return false;
  return props.linecolor != null && props.fillBackground == null;
}

/**
 * Two writes so the line redraws now. The first nudges the width, the second
 * puts the width back with the stroke color. A same-value color write does not
 * repaint, so the color stayed invisible until the page was reloaded.
 */
export function lineStrokeWrites(color: string, linewidth: number): [Record<string, unknown>, Record<string, unknown>] {
  const width = Number.isFinite(linewidth) ? linewidth : 1;
  const nudged = width >= 4 ? width - 1 : width + 1;
  return [
    { linecolor: color, linewidth: nudged },
    { linecolor: color, linewidth: width },
  ];
}

export function styleFromProperties(props: Record<string, unknown>, at = 0): ToolStyle | null {
  const line = strokeFromProperties(props);
  const backgroundValue = props.backgroundColor;
  const nested =
    backgroundValue && typeof backgroundValue === "object" && !Array.isArray(backgroundValue)
      ? (backgroundValue as Record<string, unknown>)
      : null;
  const background = parseColor(backgroundValue) ?? (nested ? parseColor(nested.color) : null);
  const lineShape = props.linecolor != null && props.fillBackground == null;
  const transparency = lineShape ? undefined :
    finite(props.transparency) ??
    finite(props.backgroundTransparency) ??
    finite(nested?.transparency) ??
    (background?.opacity != null ? transparencyForOpacity(background.opacity) : undefined) ??
    (line?.opacity != null ? transparencyForOpacity(line.opacity) : undefined);
  const linewidth = finite(props.linewidth);
  const fillBackground = typeof props.fillBackground === "boolean" ? props.fillBackground : undefined;
  const color = line?.hex ?? background?.hex;
  // A line has no fill. A backgroundColor on it was copied from the stroke,
  // and reading it back put the old stroke on the line.
  const backgroundColor = lineShape ? undefined : background?.hex;
  if (!color && transparency == null && linewidth == null && fillBackground == null) return null;
  const strokeOpacity = finite(props.strokeOpacity) ?? line?.opacity ?? ((lineShape || props.fillBackground != null) && line ? 100 : undefined);
  const backgroundOpacity = lineShape ? undefined : finite(props.backgroundOpacity) ?? background?.opacity ?? (props.fillBackground != null && background ? 100 : undefined);
  return {
    ...(color ? { color } : {}),
    ...(strokeOpacity != null ? { strokeOpacity } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(backgroundOpacity != null ? { backgroundOpacity } : {}),
    ...(transparency != null ? { transparency } : {}),
    ...(linewidth != null ? { linewidth } : {}),
    ...(fillBackground != null ? { fillBackground } : {}),
    at,
  };
}

export function shapeProperties(style: ToolStyle, current?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const stroke = strokeColor(style);
  if (stroke) {
    if (shapeUsesLineColor(current)) out.linecolor = stroke;
    else if (current) out.color = stroke;
    else {
      out.color = stroke;
      out.linecolor = stroke;
    }
  }
  const background = colorWithOpacity(style.backgroundColor, style.backgroundOpacity);
  if (background && !shapeUsesLineColor(current)) {
    const prior = current?.backgroundColor;
    out.backgroundColor = prior && typeof prior === "object" && !Array.isArray(prior)
      ? { ...(prior as Record<string, unknown>), color: background, ...(style.transparency != null && "transparency" in prior ? { transparency: style.transparency } : {}) }
      : background;
  }
  if (style.transparency != null && !shapeUsesLineColor(current)) {
    out.transparency = style.transparency;
    out.backgroundTransparency = style.transparency;
  }
  if (style.linewidth != null) out.linewidth = style.linewidth;
  if (style.fillBackground != null && !shapeUsesLineColor(current)) out.fillBackground = style.fillBackground;
  return out;
}

/**
 * Line tools draw `linecolor`. Their public names (`horizontal_line`) and
 * their class names (`LineToolHorzLine`) both land here.
 */
const LINE_LIBRARY_KEY: Record<string, string> = {
  trendline: "linetooltrendline",
  ray: "linetoolray",
  extended: "linetoolextended",
  arrow: "linetoolarrow",
  infoline: "linetoolinfoline",
  trendangle: "linetooltrendangle",
  disjointangle: "linetooldisjointangle",
  horzline: "linetoolhorzline",
  horizontalline: "linetoolhorzline",
  horzray: "linetoolhorzray",
  horizontalray: "linetoolhorzray",
  vertline: "linetoolvertline",
  verticalline: "linetoolvertline",
  crossline: "linetoolcrossline",
};

/** Library override keys, `linetoolrectangle.color` and the rest. */
export function overridesFor(tool: string, style: ToolStyle): Record<string, string | number | boolean> {
  const lineKey = LINE_LIBRARY_KEY[toolKey(tool)];
  const prefix = lineKey ?? `linetool${toolKey(tool)}`;
  const out: Record<string, string | number | boolean> = {};
  const stroke = strokeColor(style);
  if (stroke) {
    if (lineKey) out[`${prefix}.linecolor`] = stroke;
    else {
      out[`${prefix}.color`] = stroke;
      out[`${prefix}.linecolor`] = stroke;
    }
  }
  const background = colorWithOpacity(style.backgroundColor, style.backgroundOpacity);
  if (!lineKey && background) out[`${prefix}.backgroundColor`] = background;
  if (!lineKey && style.transparency != null) {
    out[`${prefix}.transparency`] = style.transparency;
    out[`${prefix}.backgroundTransparency`] = style.transparency;
  }
  if (style.linewidth != null) out[`${prefix}.linewidth`] = style.linewidth;
  if (!lineKey && style.fillBackground != null) out[`${prefix}.fillBackground`] = style.fillBackground;
  return out;
}

export function sameToolStyle(left: ToolStyle | null | undefined, right: ToolStyle | null | undefined): boolean {
  if (!left || !right) return left == null && right == null;
  return (
    (left.color ?? "") === (right.color ?? "") &&
    (left.strokeOpacity ?? 100) === (right.strokeOpacity ?? 100) &&
    (left.backgroundColor ?? "") === (right.backgroundColor ?? "") &&
    (left.backgroundOpacity ?? 100) === (right.backgroundOpacity ?? 100) &&
    (left.transparency ?? -1) === (right.transparency ?? -1) &&
    (left.linewidth ?? -1) === (right.linewidth ?? -1) &&
    (left.fillBackground ?? true) === (right.fillBackground ?? true)
  );
}

function asToolMap(value: unknown): ToolStyleMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: ToolStyleMap = {};
  for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const style = styleFromProperties(record, finite(record.at) ?? 0);
    if (!style) continue;
    const key = toolKey(name);
    if (!key) continue;
    // Migrate old line colors that stored alpha under transparency.
    const normalized = LINE_LIBRARY_KEY[key] ? normalizeLineStyle(style) : style;
    if (!out[key] || normalized.at >= out[key].at) out[key] = normalized;
  }
  return out;
}

export function readToolStyles(storage: { get<T>(key: string, fallback: T): T }): ToolStyleMap {
  return asToolMap(storage.get(TOOL_STYLES_KEY, {}));
}

export function writeToolStyle(
  storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void },
  tool: string,
  props: Record<string, unknown>,
  at = Date.now(),
): ToolStyle | null {
  const key = toolKey(tool);
  if (!key) return null;
  const style = styleFromProperties(props, at);
  if (!style) return null;
  const next = readToolStyles(storage);
  const previous = next[key];
  // A color-only edit keeps the opacity already saved, and an opacity-only
  // edit keeps the color.
  const merged: ToolStyle = previous ? { ...previous, ...style, at } : style;
  const stored = LINE_LIBRARY_KEY[key] || shapeUsesLineColor(props) ? normalizeLineStyle(merged) : merged;
  if (previous && sameToolStyle(previous, stored)) return previous;
  next[key] = stored;
  storage.set(TOOL_STYLES_KEY, next);
  return stored;
}

function normalizeLineStyle(style: ToolStyle): ToolStyle {
  const { backgroundColor: _background, backgroundOpacity: _alpha, transparency, fillBackground: _fill, ...rest } = style;
  return { ...rest, ...(rest.strokeOpacity == null && transparency != null ? { strokeOpacity: 100 - transparency } : {}) };
}

/** The saved color wins. A filled tool with no saved color still opens at 25% opacity. */
export function toolStyleFor(saved: ToolStyleMap, tool: string, at = 0): ToolStyle | null {
  const key = toolKey(tool);
  if (!key) return null;
  const stored = saved[key];
  if (!isFilledTool(key)) return stored ?? null;
  const fill = defaultFillStyle(at);
  if (!stored) return fill;
  return {
    ...fill,
    ...stored,
    transparency: stored.transparency ?? fill.transparency,
    fillBackground: stored.fillBackground ?? true,
    at: stored.at,
  };
}

export function overridesFromStyles(saved: ToolStyleMap, at = 0): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  const names = new Set<string>([...FILLED_TOOLS, ...Object.keys(saved)]);
  for (const name of names) {
    // Fib Retracement and Dealing Range share this template. Pushing a fib
    // color here also restyles every Dealing Range.
    if (toolKey(name) === "fibretracement") continue;
    const style = toolStyleFor(saved, name, at);
    if (style) Object.assign(out, overridesFor(name, style));
  }
  return out;
}

/** The later edit wins for each tool. */
export function mergeToolStyles(local: unknown, remote: unknown): ToolStyleMap {
  const left = asToolMap(local);
  const right = asToolMap(remote);
  const out: ToolStyleMap = { ...left };
  for (const [name, style] of Object.entries(right)) {
    const previous = out[name];
    if (!previous || style.at >= previous.at) out[name] = style;
  }
  return out;
}

/** Study-owned/ephemeral overlays must never learn or inherit a user's drawing preset. */
export function isUserStyleDrawing(shape: object): boolean {
  const api = shape as { isSavingEnabled?: () => boolean; isSelectionEnabled?: () => boolean };
  try { return api.isSavingEnabled?.() !== false && api.isSelectionEnabled?.() !== false; }
  catch { return false; }
}
