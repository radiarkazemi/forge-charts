import type { ThemeMode } from "@/application";
import { createStore } from "@/application/store";

/** What the chart pane is actually painted with. The rail follows this, not a stale setting. */
export const chartSurface = createStore<{ mode: ThemeMode | null }>({ mode: null });

function luminance(r: number, g: number, b: number): number {
  return (r * 299 + g * 587 + b * 114) / 1000;
}

function parseRgb(value: string): ThemeMode | null {
  const match = value.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!match) return null;
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const alpha = value.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
  if (alpha && Number(alpha[1]) === 0) return null;
  return luminance(r, g, b) > 160 ? "light" : "dark";
}

function solidMode(view: Window, node: Element | null): ThemeMode | null {
  let current: Element | null = node;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const mode = parseRgb(view.getComputedStyle(current).backgroundColor);
    if (mode) return mode;
    current = current.parentElement;
  }
  return null;
}

/** Read the pane background inside the chart iframe. */
export function readChartSurface(host: ParentNode | null): ThemeMode | null {
  const iframe = host?.querySelector("iframe");
  if (!iframe) return null;
  const doc = iframe.contentDocument;
  const view = doc?.defaultView;
  if (!doc || !view) return null;
  const x = Math.floor(iframe.clientWidth * 0.35);
  const y = Math.floor(iframe.clientHeight * 0.55);
  const hit = x > 0 && y > 0 ? doc.elementFromPoint(x, y) : null;
  const fromHit = solidMode(view, hit);
  if (fromHit) return fromHit;
  const nodes = doc.querySelectorAll(".chart-gui-wrapper, .chart-markup-table, .pane, body");
  for (const node of nodes) {
    const mode = solidMode(view, node);
    if (mode) return mode;
  }
  return null;
}

export function publishChartSurface(mode: ThemeMode | null): void {
  if (!mode) return;
  if (chartSurface.get().mode === mode) return;
  chartSurface.set({ mode });
}
