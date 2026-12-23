/**
 * A drawing's color and opacity live on the shape, not in the geometry the
 * chart reloads. Refresh and a timeframe change rebuild the shape from the
 * saved defaults (yellow, full cover) unless we put the style back.
 */

export const DRAWING_STYLES_KEY = "forge.tv.drawingStyles.v1";

export interface DrawingStyleEntry {
  readonly symbol: string;
  readonly props: Record<string, unknown>;
  /** When the user last picked this color. A later poll must not put the factory color back. */
  readonly userAt?: number;
}

export type DrawingStyleMap = Record<string, DrawingStyleEntry>;

const SKIP_KEY =
  /^(points|interval|symbol|id|ownerSource|ownerSourceId|zorder|linkKey|frozen|title|intervalsVisibilities|symbolSource|currencyId|unitId|groupId)$/i;

export function styleProperties(props: Record<string, unknown>, depth = 0): Record<string, unknown> {
  if (depth > 4) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value == null || typeof value === "function") continue;
    if (SKIP_KEY.test(key)) continue;
    if (Array.isArray(value)) {
      if (value.length > 40) continue;
      if (value.every((item) => item == null || ["string", "number", "boolean"].includes(typeof item))) {
        out[key] = value;
      }
      continue;
    }
    if (typeof value === "object") {
      const nested = styleProperties(value as Record<string, unknown>, depth + 1);
      if (Object.keys(nested).length > 0) out[key] = nested;
      continue;
    }
    out[key] = value;
  }
  return out;
}

function canonColor(value: string): string {
  const raw = value.trim().toLowerCase();
  const short = /^#([0-9a-f]{3})$/.exec(raw);
  if (short?.[1]) {
    const [r, g, b] = short[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{8}$/.test(raw)) return raw.slice(7) === "ff" ? raw.slice(0, 7) : raw;
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)$/i.exec(raw);
  if (rgb?.[1] && rgb[2] && rgb[3]) {
    const n = (part: string) => Number(part).toString(16).padStart(2, "0");
    const alpha = rgb[4] == null ? 255 : Math.round(Math.max(0, Math.min(1, Number(rgb[4]))) * 255);
    return `#${n(rgb[1])}${n(rgb[2])}${n(rgb[3])}${alpha === 255 ? "" : n(String(alpha))}`;
  }
  return raw;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${key}:${stable(record[key])}`)
      .join(",")}}`;
  }
  if (typeof value === "string" && /^(#|rgb)/i.test(value)) return JSON.stringify(canonColor(value));
  return JSON.stringify(value) ?? "null";
}

export function stylesEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return stable(styleProperties(left)) === stable(styleProperties(right));
}

export function sameDrawingSymbol(left: string, right: string): boolean {
  const bare = (value: string) => {
    const raw = value.trim().toUpperCase();
    if (!raw) return "";
    return raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1) : raw;
  };
  const a = bare(left);
  const b = bare(right);
  if (!a || !b) return true;
  if (left.includes(":") && right.includes(":")) return left.trim().toUpperCase() === right.trim().toUpperCase();
  return a === b;
}

function asStyleMap(value: unknown): DrawingStyleMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: DrawingStyleMap = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as { symbol?: unknown; props?: unknown };
    if (!record.props || typeof record.props !== "object" || Array.isArray(record.props)) continue;
    const userAt = (record as { userAt?: unknown }).userAt;
    out[id] = {
      symbol: typeof record.symbol === "string" ? record.symbol : "",
      props: styleProperties(record.props as Record<string, unknown>),
      ...(typeof userAt === "number" && Number.isFinite(userAt) ? { userAt } : {}),
    };
  }
  return out;
}

export function readDrawingStyles(storage: { get<T>(key: string, fallback: T): T }): DrawingStyleMap {
  return asStyleMap(storage.get(DRAWING_STYLES_KEY, {}));
}

export function writeDrawingStyle(
  storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void },
  id: string,
  symbol: string,
  props: Record<string, unknown>,
  options?: { user?: boolean },
): DrawingStyleMap {
  const next = readDrawingStyles(storage);
  const styled = styleProperties(props);
  if (Object.keys(styled).length === 0) return next;
  const previous = next[id];
  // The selection poll reads the shape after the library has snapped the
  // picker back to yellow. Keep the color the user just chose.
  // A poll reads the shape after the library has put the factory color back.
  // That read must not replace the color the user saved, including after a
  // timeframe change minutes later.
  if (!options?.user && previous?.userAt && !stylesEqual(previous.props, styled)) {
    return next;
  }
  if (previous && previous.symbol === symbol && stylesEqual(previous.props, styled)) {
    if (options?.user && previous.userAt == null) {
      next[id] = { ...previous, userAt: Date.now() };
      storage.set(DRAWING_STYLES_KEY, next);
    }
    return next;
  }
  next[id] = { symbol, props: styled, ...(options?.user ? { userAt: Date.now() } : { userAt: previous?.userAt }) };
  storage.set(DRAWING_STYLES_KEY, next);
  return next;
}

export function forgetDrawingStyle(
  storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void },
  id: string,
): void {
  const next = readDrawingStyles(storage);
  if (!(id in next)) return;
  delete next[id];
  storage.set(DRAWING_STYLES_KEY, next);
}

/** Keep both devices' styles. The later copy wins when both edited the same shape. */
export function mergeDrawingStyles(local: unknown, remote: unknown): DrawingStyleMap {
  return { ...asStyleMap(local), ...asStyleMap(remote) };
}

const STYLE_HINT = ["color", "linecolor", "backgroundColor", "transparency", "linewidth", "fillBackground"];

function paintDeepest(node: Record<string, unknown>, props: Record<string, unknown>): boolean {
  let childPainted = false;
  for (const value of Object.values(node)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (paintDeepest(value as Record<string, unknown>, props)) childPainted = true;
    }
  }
  if (childPainted) return true;
  if (!STYLE_HINT.some((key) => key in node)) return false;
  for (const [key, value] of Object.entries(props)) node[key] = value;
  return true;
}

function stampSource(source: Record<string, unknown>, props: Record<string, unknown>): void {
  if (paintDeepest(source, props)) return;
  const inner = source.state;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) {
    const state = inner as Record<string, unknown>;
    const nested = state.state;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      Object.assign(nested as Record<string, unknown>, props);
      return;
    }
    Object.assign(state, props);
    return;
  }
  Object.assign(source, props);
}

/** Write the remembered color onto the line-tool snapshot the chart reloads. */
export function stampLineToolStyles(
  state: { sources: { forEach: (fn: (value: unknown, id: string) => void) => void } | null | undefined },
  styles: DrawingStyleMap,
): void {
  state.sources?.forEach((value, id) => {
    const style = styles[String(id)];
    if (!style || !value || typeof value !== "object") return;
    stampSource(value as Record<string, unknown>, style.props);
  });
}
