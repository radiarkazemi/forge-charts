/**
 * A drawing template is the tool's style and text. The anchors of the drawing
 * stay where the user placed them.
 */

const GEOMETRY_KEYS = new Set([
  "points",
  "point",
  "indexes",
  "interval",
  "symbol",
  "zOrder",
  "id",
  "ownerSource",
  "frozen",
  "title",
  "position",
]);

function stripGeometry(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripGeometry);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (GEOMETRY_KEYS.has(key)) continue;
    out[key] = stripGeometry(entry);
  }
  return out;
}

/** Keep colors, line style, and text. Drop the points that place the drawing. */
export function drawingTemplateStyleOnly(content: string): string {
  try {
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== "object") return content;
    return JSON.stringify(stripGeometry(parsed));
  } catch {
    return content;
  }
}
