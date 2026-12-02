import type { ChartLayoutId } from "@/application";

/** Normalized slot inside the content box (below header, right of left toolbar). */
export interface ContentSlot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ChromeInsets {
  readonly headerHeight: number;
  readonly leftToolbarWidth: number;
  /** Right price-axis gutter reserved so sibling layers don’t cover it. */
  readonly priceAxisWidth: number;
}

export interface PaneRectPx {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

/** Divider positions in (0,1), sorted — e.g. 3h → `[1/3, 2/3]`. */
export type PaneSplitEdges = readonly number[];

/** Layouts where the borders between panes can be dragged. */
export const RESIZABLE_LAYOUTS = new Set<ChartLayoutId>([
  "2h",
  "2v",
  "3h",
  "3v",
  "3s",
  "3l",
  "3r",
  "2-1",
  "1-2",
  "4",
  "4h",
  "4v",
]);

/** One draggable border. `x` is a vertical line (changes width). `y` is a horizontal line (changes height). */
export interface SplitHandle {
  readonly edge: number;
  readonly axis: "x" | "y";
  /** Where the handle starts and ends on the other axis, as fractions of the content box. */
  readonly from: number;
  readonly to: number;
}

function edgeAxes(layout: ChartLayoutId): readonly ("x" | "y")[] {
  switch (layout) {
    case "2h":
      return ["x"];
    case "2v":
      return ["y"];
    case "3h":
    case "4h":
      return layout === "4h" ? ["x", "x", "x"] : ["x", "x"];
    case "3v":
    case "3s":
      return ["y", "y"];
    case "4v":
      return ["y", "y", "y"];
    case "3l":
    case "3r":
    case "2-1":
    case "1-2":
    case "4":
      return ["x", "y"];
    default:
      return [];
  }
}

export function defaultSplitEdges(layout: ChartLayoutId): number[] {
  switch (layout) {
    case "2h":
    case "2v":
      return [0.5];
    case "3h":
    case "3v":
    case "3s":
      return [1 / 3, 2 / 3];
    case "3l":
    case "3r":
    case "2-1":
    case "1-2":
    case "4":
      return [0.5, 0.5];
    case "4h":
    case "4v":
      return [0.25, 0.5, 0.75];
    default:
      return [];
  }
}

function clampAxisEdges(values: number[], minFrac: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    const lo = i === 0 ? minFrac : sorted[i - 1]! + minFrac;
    const hi = i === sorted.length - 1 ? 1 - minFrac : 1 - minFrac * (sorted.length - i);
    sorted[i] = Math.min(hi, Math.max(lo, sorted[i]!));
  }
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]! < sorted[i - 1]! + minFrac) sorted[i] = sorted[i - 1]! + minFrac;
  }
  for (let i = sorted.length - 2; i >= 0; i -= 1) {
    if (sorted[i]! > sorted[i + 1]! - minFrac) sorted[i] = sorted[i + 1]! - minFrac;
  }
  return sorted;
}

/** Clamp divider edges so every pane stays ≥ `minFrac` wide and tall. */
export function sanitizeSplitEdges(layout: ChartLayoutId, edges: readonly number[], minFrac = 0.12): number[] {
  const axes = edgeAxes(layout);
  const count = axes.length;
  if (count === 0) return [];
  const defaults = defaultSplitEdges(layout);
  const raw = edges.slice(0, count).map((edge, index) => (Number.isFinite(edge) ? edge : defaults[index]!));
  while (raw.length < count) raw.push(defaults[raw.length]!);
  const result = raw.slice();
  for (const axis of ["x", "y"] as const) {
    const indexes = axes.map((item, index) => (item === axis ? index : -1)).filter((index) => index >= 0);
    if (indexes.length === 0) continue;
    const clamped = clampAxisEdges(indexes.map((index) => result[index]!), minFrac);
    indexes.forEach((index, order) => {
      result[index] = clamped[order]!;
    });
  }
  return result;
}

/** Borders the user can drag. A partial span covers only the panes that share that border. */
export function splitHandles(layout: ChartLayoutId, edges: readonly number[]): SplitHandle[] {
  const safe = sanitizeSplitEdges(layout, edges);
  const full = { from: 0, to: 1 };
  if (layout === "2h") return [{ edge: 0, axis: "x", ...full }];
  if (layout === "2v") return [{ edge: 0, axis: "y", ...full }];
  if (layout === "3h") {
    return [
      { edge: 0, axis: "x", ...full },
      { edge: 1, axis: "x", ...full },
    ];
  }
  if (layout === "3v" || layout === "3s") {
    return [
      { edge: 0, axis: "y", ...full },
      { edge: 1, axis: "y", ...full },
    ];
  }
  if (layout === "4h") {
    return [0, 1, 2].map((edge) => ({ edge, axis: "x" as const, ...full }));
  }
  if (layout === "4v") {
    return [0, 1, 2].map((edge) => ({ edge, axis: "y" as const, ...full }));
  }
  const x = safe[0] ?? 0.5;
  const y = safe[1] ?? 0.5;
  if (layout === "2-1") {
    return [
      { edge: 0, axis: "x", from: 0, to: y },
      { edge: 1, axis: "y", ...full },
    ];
  }
  if (layout === "1-2") {
    return [
      { edge: 1, axis: "y", ...full },
      { edge: 0, axis: "x", from: y, to: 1 },
    ];
  }
  if (layout === "3l") {
    return [
      { edge: 0, axis: "x", ...full },
      { edge: 1, axis: "y", from: x, to: 1 },
    ];
  }
  if (layout === "3r") {
    return [
      { edge: 0, axis: "x", ...full },
      { edge: 1, axis: "y", from: 0, to: x },
    ];
  }
  if (layout === "4") {
    return [
      { edge: 0, axis: "x", ...full },
      { edge: 1, axis: "y", ...full },
    ];
  }
  return [];
}

function slotsFromEdges(layout: ChartLayoutId, edges: readonly number[]): ContentSlot[] | null {
  if (layout === "2h") {
    const x = edges[0] ?? 0.5;
    return [
      { x: 0, y: 0, w: x, h: 1 },
      { x, y: 0, w: 1 - x, h: 1 },
    ];
  }
  if (layout === "2v") {
    const y = edges[0] ?? 0.5;
    return [
      { x: 0, y: 0, w: 1, h: y },
      { x: 0, y, w: 1, h: 1 - y },
    ];
  }
  if (layout === "3h") {
    const a = edges[0] ?? 1 / 3;
    const b = edges[1] ?? 2 / 3;
    return [
      { x: 0, y: 0, w: a, h: 1 },
      { x: a, y: 0, w: b - a, h: 1 },
      { x: b, y: 0, w: 1 - b, h: 1 },
    ];
  }
  if (layout === "3v" || layout === "3s") {
    const a = edges[0] ?? 1 / 3;
    const b = edges[1] ?? 2 / 3;
    return [
      { x: 0, y: 0, w: 1, h: a },
      { x: 0, y: a, w: 1, h: b - a },
      { x: 0, y: b, w: 1, h: 1 - b },
    ];
  }
  if (layout === "4h") {
    const a = edges[0] ?? 0.25;
    const b = edges[1] ?? 0.5;
    const c = edges[2] ?? 0.75;
    return [
      { x: 0, y: 0, w: a, h: 1 },
      { x: a, y: 0, w: b - a, h: 1 },
      { x: b, y: 0, w: c - b, h: 1 },
      { x: c, y: 0, w: 1 - c, h: 1 },
    ];
  }
  if (layout === "4v") {
    const a = edges[0] ?? 0.25;
    const b = edges[1] ?? 0.5;
    const c = edges[2] ?? 0.75;
    return [
      { x: 0, y: 0, w: 1, h: a },
      { x: 0, y: a, w: 1, h: b - a },
      { x: 0, y: b, w: 1, h: c - b },
      { x: 0, y: c, w: 1, h: 1 - c },
    ];
  }
  if (layout === "2-1") {
    const x = edges[0] ?? 0.5;
    const y = edges[1] ?? 0.5;
    return [
      { x: 0, y: 0, w: x, h: y },
      { x, y: 0, w: 1 - x, h: y },
      { x: 0, y, w: 1, h: 1 - y },
    ];
  }
  if (layout === "1-2") {
    const x = edges[0] ?? 0.5;
    const y = edges[1] ?? 0.5;
    return [
      { x: 0, y: 0, w: 1, h: y },
      { x: 0, y, w: x, h: 1 - y },
      { x, y, w: 1 - x, h: 1 - y },
    ];
  }
  if (layout === "3l") {
    const x = edges[0] ?? 0.5;
    const y = edges[1] ?? 0.5;
    return [
      { x: 0, y: 0, w: x, h: 1 },
      { x, y: 0, w: 1 - x, h: y },
      { x, y, w: 1 - x, h: 1 - y },
    ];
  }
  if (layout === "3r") {
    const x = edges[0] ?? 0.5;
    const y = edges[1] ?? 0.5;
    return [
      { x: 0, y: 0, w: x, h: y },
      { x: 0, y, w: x, h: 1 - y },
      { x, y: 0, w: 1 - x, h: 1 },
    ];
  }
  if (layout === "4") {
    const x = edges[0] ?? 0.5;
    const y = edges[1] ?? 0.5;
    return [
      { x: 0, y: 0, w: x, h: y },
      { x, y: 0, w: 1 - x, h: y },
      { x: 0, y, w: x, h: 1 - y },
      { x, y, w: 1 - x, h: 1 - y },
    ];
  }
  return null;
}

/** Content-area slots matching TradingView multi-chart layouts (fractions 0–1). */
const SLOTS: Record<ChartLayoutId, readonly ContentSlot[]> = {
  s: [{ x: 0, y: 0, w: 1, h: 1 }],
  "2h": [
    { x: 0, y: 0, w: 0.5, h: 1 },
    { x: 0.5, y: 0, w: 0.5, h: 1 },
  ],
  "2v": [
    { x: 0, y: 0, w: 1, h: 0.5 },
    { x: 0, y: 0.5, w: 1, h: 0.5 },
  ],
  "3h": [
    { x: 0, y: 0, w: 1 / 3, h: 1 },
    { x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
    { x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
  ],
  "3v": [
    { x: 0, y: 0, w: 1, h: 1 / 3 },
    { x: 0, y: 1 / 3, w: 1, h: 1 / 3 },
    { x: 0, y: 2 / 3, w: 1, h: 1 / 3 },
  ],
  "3s": [
    { x: 0, y: 0, w: 1, h: 1 / 3 },
    { x: 0, y: 1 / 3, w: 1, h: 1 / 3 },
    { x: 0, y: 2 / 3, w: 1, h: 1 / 3 },
  ],
  "2-1": [
    { x: 0, y: 0, w: 0.5, h: 0.5 },
    { x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { x: 0, y: 0.5, w: 1, h: 0.5 },
  ],
  "1-2": [
    { x: 0, y: 0, w: 1, h: 0.5 },
    { x: 0, y: 0.5, w: 0.5, h: 0.5 },
    { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ],
  "3l": [
    { x: 0, y: 0, w: 0.5, h: 1 },
    { x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ],
  "3r": [
    { x: 0, y: 0, w: 0.5, h: 0.5 },
    { x: 0, y: 0.5, w: 0.5, h: 0.5 },
    { x: 0.5, y: 0, w: 0.5, h: 1 },
  ],
  "4": [
    { x: 0, y: 0, w: 0.5, h: 0.5 },
    { x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { x: 0, y: 0.5, w: 0.5, h: 0.5 },
    { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ],
  "4h": [
    { x: 0, y: 0, w: 0.25, h: 1 },
    { x: 0.25, y: 0, w: 0.25, h: 1 },
    { x: 0.5, y: 0, w: 0.25, h: 1 },
    { x: 0.75, y: 0, w: 0.25, h: 1 },
  ],
  "4v": [
    { x: 0, y: 0, w: 1, h: 0.25 },
    { x: 0, y: 0.25, w: 1, h: 0.25 },
    { x: 0, y: 0.5, w: 1, h: 0.25 },
    { x: 0, y: 0.75, w: 1, h: 0.25 },
  ],
  "4l": [
    { x: 0, y: 0, w: 0.5, h: 1 },
    { x: 0.5, y: 0, w: 0.5, h: 1 / 3 },
    { x: 0.5, y: 1 / 3, w: 0.5, h: 1 / 3 },
    { x: 0.5, y: 2 / 3, w: 0.5, h: 1 / 3 },
  ],
  "4r": [
    { x: 0, y: 0, w: 0.5, h: 1 / 3 },
    { x: 0, y: 1 / 3, w: 0.5, h: 1 / 3 },
    { x: 0, y: 2 / 3, w: 0.5, h: 1 / 3 },
    { x: 0.5, y: 0, w: 0.5, h: 1 },
  ],
  "3-1": [
    { x: 0, y: 0, w: 1 / 3, h: 0.5 },
    { x: 1 / 3, y: 0, w: 1 / 3, h: 0.5 },
    { x: 2 / 3, y: 0, w: 1 / 3, h: 0.5 },
    { x: 0, y: 0.5, w: 1, h: 0.5 },
  ],
  "1-3": [
    { x: 0, y: 0, w: 1, h: 0.5 },
    { x: 0, y: 0.5, w: 1 / 3, h: 0.5 },
    { x: 1 / 3, y: 0.5, w: 1 / 3, h: 0.5 },
    { x: 2 / 3, y: 0.5, w: 1 / 3, h: 0.5 },
  ],
};

const DEFAULT_CHROME: ChromeInsets = { headerHeight: 38, leftToolbarWidth: 52, priceAxisWidth: 56 };
const STYLE_ID = "forge-primary-layout-clip";
/** Extra gap between pane plot edges (beyond the reserved price-axis gutter). */
const PANE_GAP = 2;

export function contentSlotsFor(
  layout: ChartLayoutId,
  splitEdges?: PaneSplitEdges,
): readonly ContentSlot[] {
  if (splitEdges && splitEdges.length > 0 && RESIZABLE_LAYOUTS.has(layout)) {
    const custom = slotsFromEdges(layout, sanitizeSplitEdges(layout, splitEdges));
    if (custom) return custom;
  }
  return SLOTS[layout] ?? SLOTS.s;
}

function readPriceAxisWidth(doc: Document, fallback: number): number {
  const candidates = doc.querySelectorAll<HTMLElement>(
    [
      ".price-axis",
      ".price-axis-container",
      '[class*="priceAxis"]',
      ".chart-markup-table tr td:last-child",
    ].join(","),
  );
  let best = 0;
  for (const el of candidates) {
    const w = el.offsetWidth;
    // Real TV price axes are roughly 40–90px; ignore tiny/huge false matches.
    if (w >= 36 && w <= 120 && w > best) best = w;
  }
  return best || fallback;
}

function readChrome(doc: Document): ChromeInsets {
  const topEl = doc.querySelector(".layout__area--top") as HTMLElement | null;
  const leftEl = doc.querySelector(".layout__area--left") as HTMLElement | null;
  const centerEl = doc.querySelector(".layout__area--center") as HTMLElement | null;
  // Prefer the real plot top (TV leaves a 2–4px gap under the header).
  // When our multi-clip stylesheet is active, ignore its overridden top.
  const clipped = Boolean(doc.getElementById(STYLE_ID)?.textContent);
  const headerHeight =
    !clipped && centerEl && centerEl.offsetTop > 0
      ? centerEl.offsetTop
      : topEl
        ? topEl.offsetTop + topEl.offsetHeight
        : DEFAULT_CHROME.headerHeight;
  return {
    headerHeight: headerHeight || DEFAULT_CHROME.headerHeight,
    leftToolbarWidth: leftEl?.offsetWidth ?? 0,
    priceAxisWidth: readPriceAxisWidth(doc, DEFAULT_CHROME.priceAxisWidth),
  };
}

/**
 * Pixel rect of a pane inside the full workspace.
 *
 * Left/top panes keep their full slot (price axis stays inside the pane).
 * A neighbor to the right starts after that pane’s price-axis band so y-axis
 * drag on the left chart is never covered by the next layer.
 */
export function paneRectInWorkspace(
  layout: ChartLayoutId,
  paneIndex: number,
  workspace: { width: number; height: number },
  chrome: ChromeInsets = DEFAULT_CHROME,
  splitEdges?: PaneSplitEdges,
): PaneRectPx | null {
  const slots = contentSlotsFor(layout, splitEdges);
  const slot = slots[paneIndex];
  if (!slot || workspace.width <= 0 || workspace.height <= 0) return null;

  const contentW = Math.max(0, workspace.width - chrome.leftToolbarWidth);
  const contentH = Math.max(0, workspace.height - chrome.headerHeight);

  // Primary plot is clipped to its full slot with the price axis pinned on the
  // slot’s trailing edge — neighbors only need a hairline gap, not a second
  // axis-width gutter (that was leaving a dead black band between panes).
  const leftPad = slot.x > 0 ? PANE_GAP : 0;
  const topPad = slot.y > 0 ? PANE_GAP : 0;
  const rightTrim = 0;
  const bottomTrim = slot.y + slot.h < 1 ? PANE_GAP : 0;

  const left = chrome.leftToolbarWidth + slot.x * contentW + leftPad;
  const top = chrome.headerHeight + slot.y * contentH + topPad;
  const width = slot.w * contentW - leftPad - rightTrim;
  const height = slot.h * contentH - topPad - bottomTrim;

  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  };
}

function clearPrimaryPriceAxisPins(doc: Document | null | undefined): void {
  if (!doc) return;
  for (const main of doc.querySelectorAll<HTMLElement>(".chart-markup-table.price-axis-container")) {
    if (!main.dataset.forgeAxisPin) continue;
    main.style.removeProperty("transform");
    main.style.removeProperty("z-index");
    main.style.removeProperty("background");
    delete main.dataset.forgeAxisPin;
  }
}

/**
 * Constrain the primary Charting Library plot to pane 0 so the original
 * top navbar stays full-width while secondary layers sit beside/under it.
 *
 * Only injects a stylesheet — never mutates TV's own inline layout styles
 * (clearing those was collapsing the header + leaving a gap at the bottom).
 */
export function applyPrimaryLayoutClip(
  container: HTMLElement,
  _layout: ChartLayoutId,
  _splitEdges?: PaneSplitEdges,
): ChromeInsets | null {
  // Each pane is its own widget box. Cropping the full-window plot left a
  // full-height crosshair and a chart that was not the size of the pane.
  clearPrimaryLayoutClip(container);
  const doc = container.querySelector("iframe")?.contentDocument;
  return doc ? readChrome(doc) : null;
}

type SizeBridge = {
  value: () => number;
  setValue: (next: number) => void;
  subscribe: (cb: (next: number) => void) => void;
  unsubscribe: (cb: (next: number) => void) => void;
};

type SizeView = {
  subscribe?: (cb: (next: number) => void) => void;
  unsubscribe?: (cb: (next: number) => void) => void;
  ownership?: () => SizeBridge;
};

type ChartWidget = {
  resize?: () => void;
  _options?: { width?: SizeView; height?: SizeView };
};

/**
 * The collection's `_widthWV` is a read-only view of the full window.
 * Writing it does nothing, so Alt+R kept the last bar at the window's right
 * edge (under the other panes) and the price scale stayed there too.
 * The chart widget's own width is writable through `ownership()`.
 */
function primaryChartWidget(win: Window): ChartWidget | null {
  const api = (
    win as unknown as {
      tradingViewApi?: {
        _chartWidgetCollection?: {
          _subscribedChartWidget?: ChartWidget;
          activeChartWidget?: { value?: () => ChartWidget };
        };
      };
    }
  ).tradingViewApi;
  const col = api?._chartWidgetCollection;
  return col?._subscribedChartWidget ?? col?.activeChartWidget?.value?.() ?? null;
}

function chartOwners(win: Window): { chart: ChartWidget; width: SizeBridge; height: SizeBridge } | null {
  try {
    const chart = primaryChartWidget(win);
    if (!chart) return null;
    const width = chart._options?.width?.ownership?.();
    const height = chart._options?.height?.ownership?.();
    if (
      !width?.setValue ||
      !height?.setValue ||
      typeof width.value !== "function" ||
      typeof height.value !== "function"
    ) {
      return null;
    }
    return { chart, width, height };
  } catch {
    return null;
  }
}

function holdBridge(bridge: SizeBridge, cap: number): void {
  const slot = bridge as SizeBridge & {
    __forgeCap?: number;
    __forgeOrig?: (next: number) => void;
  };
  if (!slot.__forgeOrig) {
    slot.__forgeOrig = bridge.setValue.bind(bridge);
    bridge.setValue = (next: number) => {
      const limit = slot.__forgeCap ?? 0;
      // The library keeps sizing this widget to the whole window. That parks
      // the live candle of the big left pane under the charts on the right.
      const value = limit > 0 && next > limit + 1 ? limit : next;
      slot.__forgeOrig!(value);
    };
  }
  slot.__forgeCap = cap;
}

function fitPrimaryChart(win: Window, width: number, height: number): void {
  const owners = chartOwners(win);
  if (!owners || width < 16 || height < 16) return;
  holdBridge(owners.width, width);
  holdBridge(owners.height, height);
  if (Math.abs(owners.width.value() - width) > 1) owners.width.setValue(width);
  if (Math.abs(owners.height.value() - height) > 1) owners.height.setValue(height);
  // setValue already notifies the chart. Calling resize() on the 400ms poll
  // reloaded the left pane's series and left its candle on the old close.
}

const PANE_BOX = "forgePaneBox";

function releasePaneBox(el: HTMLElement | null | undefined): void {
  if (!el || el.dataset[PANE_BOX] !== "1") return;
  for (const prop of ["left", "top", "width", "height", "right", "bottom", "overflow"]) {
    el.style.removeProperty(prop);
  }
  delete el.dataset[PANE_BOX];
}

/**
 * Keep the original Charting Library navbar across the whole window.
 * The navbar element is not restyled. Pane 0's chart widget is given that
 * pane's pixel size, so Alt+R and the price scale use the visible pane
 * instead of the full window hidden under the other layers.
 */
export function mountFullWidthNavbar(
  container: HTMLElement,
  getLayout: () => ChartLayoutId,
  onChrome: (chrome: ChromeInsets) => void,
  getSplitEdges: () => PaneSplitEdges,
  isExpanded?: () => boolean,
): () => void {
  let stopped = false;
  let lock = false;
  let hookedChart: ChartWidget | null = null;
  let widthView: SizeView | null = null;
  let heightView: SizeView | null = null;
  let lastChromeKey = "";

  const apply = () => {
    if (stopped || lock) return;
    const iframe = container.querySelector("iframe");
    const win = iframe?.contentWindow ?? null;
    const doc = iframe?.contentDocument;
    if (!win || !doc?.documentElement) return;

    doc.getElementById(STYLE_ID)?.remove();
    clearPrimaryPriceAxisPins(doc);

    const center = doc.querySelector(".layout__area--center") as HTMLElement | null;
    const bottom = doc.querySelector(".layout__area--bottom") as HTMLElement | null;
    const topEl = doc.querySelector(".layout__area--top") as HTMLElement | null;
    const leftEl = doc.querySelector(".layout__area--left") as HTMLElement | null;
    const headerHeight = topEl ? topEl.offsetTop + topEl.offsetHeight : DEFAULT_CHROME.headerHeight;
    const leftToolbarWidth = leftEl?.offsetWidth ?? 0;
    const chromeKey = `${headerHeight}|${leftToolbarWidth}`;
    if (chromeKey !== lastChromeKey && headerHeight > 0) {
      lastChromeKey = chromeKey;
      onChrome({
        headerHeight,
        leftToolbarWidth,
        priceAxisWidth: readPriceAxisWidth(doc, DEFAULT_CHROME.priceAxisWidth),
      });
    }

    const phone = window.matchMedia("(max-width: 900px)").matches;
    // The pane clamp is for a desktop grid, where the big chart is full-window
    // and the other panes cover it. On a phone that clamp shrinks the only
    // chart, so the candles sit off the screen. Leave the library's own size.
    if (phone || getLayout() === "s") {
      releasePaneBox(center);
      releasePaneBox(center?.querySelector(".chart-container") as HTMLElement | null);
      releasePaneBox(center?.querySelector(".chart-widget") as HTMLElement | null);
      releasePaneBox(bottom);
      const W = doc.documentElement.clientWidth || container.clientWidth;
      const H = doc.documentElement.clientHeight || container.clientHeight;
      const owners = chartOwners(win);
      if (owners) {
        holdBridge(owners.width, 0);
        holdBridge(owners.height, 0);
      }
      if (!phone) fitPrimaryChart(win, W - leftToolbarWidth, H - headerHeight);
      return;
    }

    const chart = primaryChartWidget(win);
    if (chart && hookedChart !== chart) {
      widthView?.unsubscribe?.(onBridge);
      heightView?.unsubscribe?.(onBridge);
      hookedChart = chart;
      widthView = chart._options?.width ?? null;
      heightView = chart._options?.height ?? null;
      widthView?.subscribe?.(onBridge);
      heightView?.subscribe?.(onBridge);
    }

    const W = doc.documentElement.clientWidth || container.clientWidth;
    const H = doc.documentElement.clientHeight || container.clientHeight;
    if (W < 32 || H < 32) return;
    // A maximized first chart fills the area under the navbar. Releasing the
    // pane box (the single-chart path) collapses that plot to 0×0.
    const slot = isExpanded?.()
      ? { x: 0, y: 0, w: 1, h: 1 }
      : contentSlotsFor(getLayout(), getSplitEdges())[0];
    if (!slot) return;

    const contentW = Math.max(0, W - leftToolbarWidth);
    const contentH = Math.max(0, H - headerHeight);
    const paneW = Math.max(16, Math.round(slot.w * contentW));
    const paneH = Math.max(16, Math.round(slot.h * contentH - (slot.y + slot.h < 1 ? PANE_GAP : 0)));
    // The date-range bar sits on the bottom of the plot and was covering the
    // time axis. Keep that strip, and size the candles above it.
    const controls = doc.querySelector(".chart-controls-bar") as HTMLElement | null;
    const controlsH = Math.round(controls?.offsetHeight ?? bottom?.offsetHeight ?? 0);
    const reserved = controlsH >= 8 ? controlsH : 0;
    const plotH = Math.max(16, paneH - reserved);
    const left = Math.round(leftToolbarWidth + slot.x * contentW);
    const top = Math.round(headerHeight + slot.y * contentH);
    const widgetEl = center?.querySelector(".chart-widget") as HTMLElement | null;
    const chartContainer = center?.querySelector(".chart-container") as HTMLElement | null;
    const owners = chartOwners(win);
    const sized =
      center?.dataset[PANE_BOX] === "1" &&
      Math.abs(center.offsetWidth - paneW) <= 1 &&
      Math.abs(center.offsetHeight - paneH) <= 1 &&
      (widgetEl == null || Math.abs(widgetEl.offsetHeight - plotH) <= 2) &&
      owners != null &&
      Math.abs(owners.width.value() - paneW) <= 1 &&
      Math.abs(owners.height.value() - plotH) <= 1;
    if (sized) return;

    lock = true;
    try {
      if (center) {
        center.dataset[PANE_BOX] = "1";
        center.style.setProperty("left", `${left}px`, "important");
        center.style.setProperty("top", `${top}px`, "important");
        center.style.setProperty("width", `${paneW}px`, "important");
        center.style.setProperty("height", `${paneH}px`, "important");
        center.style.setProperty("right", "auto", "important");
        center.style.setProperty("bottom", "auto", "important");
        center.style.setProperty("overflow", "hidden", "important");
      }
      for (const el of [chartContainer, widgetEl]) {
        if (!el) continue;
        el.dataset[PANE_BOX] = "1";
        el.style.setProperty("position", "absolute", "important");
        el.style.setProperty("left", "0", "important");
        el.style.setProperty("top", "0", "important");
        el.style.setProperty("width", `${paneW}px`, "important");
        el.style.setProperty("height", `${plotH}px`, "important");
        el.style.setProperty("right", "auto", "important");
        el.style.setProperty("bottom", "auto", "important");
      }
      if (bottom) {
        bottom.dataset[PANE_BOX] = "1";
        bottom.style.setProperty("left", `${left}px`, "important");
        bottom.style.setProperty("top", `${top + plotH}px`, "important");
        bottom.style.setProperty("width", `${paneW}px`, "important");
        bottom.style.setProperty("right", "auto", "important");
        bottom.style.setProperty("bottom", "auto", "important");
      }
      if (controls) {
        controls.style.setProperty("z-index", "6", "important");
      }
      // The price scale lives inside this widget. Matching the pane width
      // puts it on the pane's trailing edge and makes Alt+R land there.
      fitPrimaryChart(win, paneW, plotH);
    } finally {
      lock = false;
    }
  };

  const onBridge = () => apply();

  apply();
  const timers = [50, 200, 600, 1200].map((ms) => window.setTimeout(apply, ms));
  const poll = window.setInterval(apply, 400);
  const onResize = () => apply();
  window.addEventListener("resize", onResize);

  return () => {
    stopped = true;
    for (const timer of timers) window.clearTimeout(timer);
    window.clearInterval(poll);
    window.removeEventListener("resize", onResize);
    widthView?.unsubscribe?.(onBridge);
    heightView?.unsubscribe?.(onBridge);
    hookedChart = null;
    const iframe = container.querySelector("iframe");
    const doc = iframe?.contentDocument;
    const win = iframe?.contentWindow ?? null;
    const center = doc?.querySelector(".layout__area--center") as HTMLElement | null;
    const topEl = doc?.querySelector(".layout__area--top") as HTMLElement | null;
    const leftEl = doc?.querySelector(".layout__area--left") as HTMLElement | null;
    releasePaneBox(center);
    releasePaneBox(center?.querySelector(".chart-container") as HTMLElement | null);
    releasePaneBox(center?.querySelector(".chart-widget") as HTMLElement | null);
    releasePaneBox(doc?.querySelector(".layout__area--bottom") as HTMLElement | null);
    if (win && doc) {
      const header = topEl ? topEl.offsetTop + topEl.offsetHeight : 0;
      const left = leftEl?.offsetWidth ?? 0;
      fitPrimaryChart(
        win,
        doc.documentElement.clientWidth - left,
        doc.documentElement.clientHeight - header,
      );
    }
    try {
      win?.dispatchEvent(new Event("resize"));
    } catch {
      /* ignore */
    }
  };
}

/** Remove only our clip stylesheet — leave TradingView inline layout alone. */
export function clearPrimaryLayoutClip(container: HTMLElement): void {
  try {
    const iframe = container.querySelector("iframe");
    const doc = iframe?.contentDocument;
    clearPrimaryPriceAxisPins(doc);
    doc?.getElementById(STYLE_ID)?.remove();
    // Multi-pane forced the iframe transparent; restore for single-pane fill.
    try {
      iframe?.style.removeProperty("background");
    } catch {
      /* ignore */
    }
    try {
      iframe?.contentWindow?.dispatchEvent(new Event("resize"));
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event("resize"));
  } catch {
    /* ignore */
  }
}

/** Menu/dialog hole in parent (workspace) coordinates — punch through secondary layers. */
export interface MenuHoleRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Iframe that owns the menu, in the same coordinate space as left/top. */
  readonly frameLeft?: number;
  readonly frameTop?: number;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
}

export interface PrimaryMenuState {
  readonly open: boolean;
  /** Every open menu, including a seconds submenu that sticks out of the main list. */
  readonly holes: readonly MenuHoleRect[];
}

/**
 * Watch the primary CL iframe for open header menus (layout picker, etc.).
 * Left-toolbar drawing flyouts are ignored — they must not affect layers.
 *
 * Important: never raise the primary iframe above secondary panes. Iframe
 * transparency does not reveal sibling layers underneath — that paints the
 * workspace background (black flash). Instead we report a hole rect so
 * secondaries can clip-path around the menu while staying visually on top.
 */
export function watchPrimaryMenusOpen(
  container: HTMLElement,
  onChange: (state: PrimaryMenuState) => void,
): () => void {
  let stopped = false;
  let lastKey = "";
  let poll = 0;

  const isDrawingChrome = (el: Element): boolean => {
    // Left-toolbar flyouts stay out of the hole. Line/shape edit bars, color
    // popups, and settings dialogs must punch through the other panes or the
    // click lands on the chart above them.
    if (el.closest(".layout__area--left")) return true;
    return false;
  };

  const isHeaderMenu = (el: Element): boolean => !isDrawingChrome(el);

  const visibleBox = (node: Element, doc: Document): DOMRect | null => {
    const style = doc.defaultView?.getComputedStyle(node);
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
      return null;
    }
    const r = node.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return null;
    return r;
  };

  const check = () => {
    if (stopped) return;
    const frames = [...container.querySelectorAll("iframe")];
    if (frames.length === 0) return;

    const menuSelector = [
      '[class*="menuWrap"]',
      '[class*="menuBox"]',
      '[data-name="menu-inner"]',
      '[data-name="popup-menu-container"]',
      '[class*="popupMenu"]',
      '[role="menu"]',
      '[data-name="layout-menu"]',
      ".forge-layout-menu",
      ".forge-save-menu",
      ".forge-ind-menu",
      '[data-name="forge-save-menu"]',
      '[data-name="forge-indicators-menu"]',
      '[class*="context-menu"]',
      '[class*="floatingToolbar"]',
      '[class*="floating-toolbar"]',
      '[data-name="indicators-dialog"]',
      '[data-name="symbol-search-items-dialog"]',
      '[role="dialog"]',
    ].join(",");
    const candidates: Element[] = [];
    for (const frame of frames) {
      const frameDoc = frame.contentDocument;
      if (!frameDoc) continue;
      candidates.push(...frameDoc.querySelectorAll(menuSelector));
    }

    const found: MenuHoleRect[] = [];
    for (const node of candidates) {
      if (!isHeaderMenu(node)) continue;
      const owner = node.ownerDocument;
      const frame = frames.find((item) => item.contentDocument === owner) ?? null;
      const view = owner.defaultView;
      // A dialog has to show through the other charts. Skip a full-window
      // shell; the real card is the sized dialog inside it.
      if (node.getAttribute("role") === "dialog") {
        const box = node.getBoundingClientRect();
        const fullW = owner.documentElement.clientWidth;
        const fullH = owner.documentElement.clientHeight;
        if (box.width < 48 || box.height < 36) continue;
        if (fullW > 0 && box.width > fullW * 0.92 && box.height > fullH * 0.92) continue;
      }
      const r = view ? visibleBox(node, owner) : null;
      if (!r || !frame) continue;
      const ir = frame.getBoundingClientRect();
      const pad = 6;
      found.push({
        left: Math.round(ir.left + r.left - pad),
        top: Math.round(ir.top + r.top - pad),
        width: Math.round(r.width + pad * 2),
        height: Math.round(r.height + pad * 2),
        frameLeft: Math.round(ir.left),
        frameTop: Math.round(ir.top),
        frameWidth: Math.round(ir.width),
        frameHeight: Math.round(ir.height),
      });
    }
    // A seconds flyout is smaller than the interval list and hangs off its edge.
    // Keep both. Drop a box that already sits inside a larger one.
    const holes = found.filter((hole, index) => {
      return !found.some((other, otherIndex) => {
        if (otherIndex === index) return false;
        return (
          hole.left >= other.left - 4 &&
          hole.top >= other.top - 4 &&
          hole.left + hole.width <= other.left + other.width + 4 &&
          hole.top + hole.height <= other.top + other.height + 4 &&
          other.width * other.height > hole.width * hole.height
        );
      });
    });

    const open = holes.length > 0;
    const key = open
      ? holes.map((hole) => `${hole.left}:${hole.top}:${hole.width}:${hole.height}`).join("|")
      : "0";
    if (key === lastKey) return;
    lastKey = key;
    onChange({ open, holes });
  };

  // Poll. A MutationObserver on the chart body runs on every price tick and
  // was freezing the forming candle.
  check();
  poll = window.setInterval(() => {
    if (!stopped) check();
  }, 300);

  return () => {
    stopped = true;
    window.clearInterval(poll);
  };
}

type LayerBox = { left: number; top: number; width: number; height: number };

function holeRing(layer: LayerBox, hole: MenuHoleRect): string | null {
  const hl = hole.left - layer.left;
  const ht = hole.top - layer.top;
  const hr = hl + hole.width;
  const hb = ht + hole.height;
  if (hr <= 0 || hb <= 0 || hl >= layer.width || ht >= layer.height) return null;
  const l = Math.max(0, hl);
  const t = Math.max(0, ht);
  const r = Math.min(layer.width, hr);
  const b = Math.min(layer.height, hb);
  if (r - l < 4 || b - t < 4) return null;
  return `${l}px ${t}px, ${l}px ${b}px, ${r}px ${b}px, ${r}px ${t}px, ${l}px ${t}px`;
}

/**
 * CSS clip-path that keeps a layer visible except for rectangular holes.
 * Coords are workspace-local. Holes that miss the layer are skipped.
 */
export function clipPathExcludingHoles(
  layer: LayerBox,
  holes: readonly (MenuHoleRect | null | undefined)[],
): string | undefined {
  if (layer.width < 8 || layer.height < 8) return undefined;
  const rings = holes
    .map((hole) => (hole ? holeRing(layer, hole) : null))
    .filter((ring): ring is string => Boolean(ring));
  if (rings.length === 0) return undefined;
  const outer = `0px 0px, ${layer.width}px 0px, ${layer.width}px ${layer.height}px, 0px ${layer.height}px, 0px 0px`;
  return `polygon(evenodd, ${outer}, ${rings.join(", ")})`;
}

/** CSS clip-path that keeps a layer visible except for one rectangular hole. */
export function clipPathExcludingHole(layer: LayerBox, hole: MenuHoleRect | null): string | undefined {
  return clipPathExcludingHoles(layer, [hole]);
}

/**
 * Keep the primary plot clipped for as long as `layout` is multi-pane.
 * Single-pane: do not touch the CL layout DOM at all.
 */
export function mountPrimaryLayoutClip(
  container: HTMLElement,
  getLayout: () => ChartLayoutId,
  onChrome: (chrome: ChromeInsets) => void,
  getSplitEdges?: () => PaneSplitEdges | undefined,
): () => void {
  let stopped = false;
  let mo: MutationObserver | null = null;
  let ro: ResizeObserver | null = null;
  let pollTimer = 0;
  let pinTimer = 0;
  let debounce = 0;
  let lastCss = "";

  const measureChromeOnly = () => {
    const doc = container.querySelector("iframe")?.contentDocument;
    if (!doc?.documentElement) return;
    onChrome(readChrome(doc));
  };

  const apply = () => {
    if (stopped) return;
    const layout = getLayout();

    if (layout === "s") {
      // Always clear — effect remounts reset lastLayout to null, so a
      // “layoutChanged” guard would leave the half-width clip stuck on.
      clearPrimaryLayoutClip(container);
      measureChromeOnly();
      lastCss = "";
      return;
    }

    const chrome = applyPrimaryLayoutClip(container, layout, getSplitEdges?.());
    if (chrome) onChrome(chrome);
    const doc = container.querySelector("iframe")?.contentDocument;
    lastCss = doc?.getElementById(STYLE_ID)?.textContent ?? "";
  };

  const schedule = () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(apply, 64);
  };

  const bindDocObservers = () => {
    mo?.disconnect();
    ro?.disconnect();
    if (getLayout() === "s") return false;

    const doc = container.querySelector("iframe")?.contentDocument;
    if (!doc?.body) return false;

    mo = new MutationObserver(() => {
      // Only re-apply if TV wiped our stylesheet or restyled the center box.
      const styleEl = doc.getElementById(STYLE_ID);
      if (!styleEl || styleEl.textContent !== lastCss) schedule();
    });
    const center = doc.querySelector(".layout__area--center");
    if (center) {
      mo.observe(center, { attributes: true, attributeFilter: ["style"] });
    }
    mo.observe(doc.head, { childList: true });

    ro = new ResizeObserver(schedule);
    ro.observe(container);
    return true;
  };

  apply();
  bindDocObservers();

  let tries = 0;
  pollTimer = window.setInterval(() => {
    tries += 1;
    apply();
    const ok = bindDocObservers();
    const layout = getLayout();
    const doc = container.querySelector("iframe")?.contentDocument;
    const clipReady = layout === "s" || Boolean(doc?.getElementById(STYLE_ID)?.textContent);
    if ((ok && clipReady) || tries > 24) {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    }
  }, 400);

  // Light pin keep-alive — CL occasionally rebuilds axis nodes after tool/layout UI.
  // Avoid rAF; 500ms is enough and much cheaper for multi-pane.
  pinTimer = window.setInterval(() => {
    if (stopped || getLayout() === "s") return;
    const doc = container.querySelector("iframe")?.contentDocument;
    if (!doc?.getElementById(STYLE_ID)) return;
    clearPrimaryPriceAxisPins(doc);
  }, 2_000);

  return () => {
    stopped = true;
    window.clearTimeout(debounce);
    if (pollTimer) window.clearInterval(pollTimer);
    if (pinTimer) window.clearInterval(pinTimer);
    mo?.disconnect();
    ro?.disconnect();
    // Tear-down while switching to single-pane must drop the clip immediately
    // (the replacement mount may start with lastLayout=null and layout "s").
    if (getLayout() === "s") clearPrimaryLayoutClip(container);
  };
}

const PIN_STYLE_ID = "forge-floating-pin";

const FAVORITE_TOOLBAR_SELECTOR = [
  '[data-name="favorite-drawings-toolbar"]',
  '[data-name^="FavoriteToolbar"]',
  '[data-forge-fav="1"]',
  '[class*="FavoriteDrawingToolbar"]',
  '[class*="favoriteDrawingToolbar"]',
  '[class*="favorited-drawings"]',
  '[class*="favorite-drawings"]',
  '[class*="favored-tools"]',
].join(",");

const PIN_TARGETS = [
  '[class*="floatingToolbar"]',
  '[class*="floating-toolbar"]',
  '[role="dialog"]',
  '[data-name="indicators-dialog"]',
  '[data-name="symbol-search-items-dialog"]',
].join(",");

function plotBounds(doc: Document): DOMRect | null {
  const center = doc.querySelector(".layout__area--center");
  if (center) {
    const rect = center.getBoundingClientRect();
    if (rect.width > 16 && rect.height > 16) return rect;
  }
  const width = doc.documentElement.clientWidth;
  const height = doc.documentElement.clientHeight;
  if (width < 16 || height < 16) return null;
  return new DOMRect(0, 0, width, height);
}

function ensurePinStyle(doc: Document): void {
  if (doc.getElementById(PIN_STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = PIN_STYLE_ID;
  style.textContent = `
    [data-forge-pin="1"] {
      position: fixed !important;
      left: var(--forge-pin-left) !important;
      top: var(--forge-pin-top) !important;
      right: auto !important;
      bottom: auto !important;
      transform: none !important;
      margin: 0 !important;
      z-index: 400 !important;
      max-height: var(--forge-pin-max-h, none) !important;
    }
    [data-forge-pin="1"][data-forge-pin-scroll="1"] {
      overflow: auto !important;
    }
    [data-forge-pin="1"][data-forge-pin-lock="1"] {
      max-width: var(--forge-pin-max-w, none) !important;
      visibility: visible !important;
    }
  `;
  doc.head.appendChild(style);
}

/**
 * Keep the selected-tool edit bar and settings dialogs inside the pane
 * that owns them. The favorite-tools bar is not pinned: it is one bar
 * the user drags across every pane.
 */
export function mountFloatingChromePin(container: HTMLElement): () => void {
  let stopped = false;
  let timer = 0;

  const releasePin = (el: HTMLElement) => {
    if (el.dataset.forgePin !== "1" && el.dataset.forgePin !== "drag" && !el.style.getPropertyValue("--forge-pin-left")) {
      return;
    }
    delete el.dataset.forgePin;
    delete el.dataset.forgePinLock;
    delete el.dataset.forgePinScroll;
    el.style.removeProperty("--forge-pin-left");
    el.style.removeProperty("--forge-pin-top");
    el.style.removeProperty("--forge-pin-w");
    el.style.removeProperty("--forge-pin-max-h");
    el.style.removeProperty("--forge-pin-max-w");
  };

  // The chart library rebuilds these bars when a tool's color, line style, or
  // favorite list changes. A fixed left/top keeps the old width, so the new
  // button stays off-screen until a refresh.
  const libraryOwnsToolbar = (el: HTMLElement): boolean => {
    if (!el.classList.contains("tv-floating-toolbar")) return false;
    if (el.querySelector(FAVORITE_TOOLBAR_SELECTOR)) return true;
    return window.matchMedia("(max-width: 900px)").matches;
  };

  const pinElement = (el: HTMLElement, bounds: DOMRect) => {
    // Dialogs stay where the library placed them. Moving one pulls the form
    // out of its card, and the other charts then cover what is left.
    if (el.getAttribute("role") === "dialog") {
      releasePin(el);
      return;
    }
    if (libraryOwnsToolbar(el)) {
      releasePin(el);
      return;
    }
    if (el.dataset.forgePin === "drag") return;
    // Settings stays where it was first placed. Re-reading its box on a timer
    // fought the chart library and made the window jump back to the middle.
    if (el.dataset.forgePinLock === "1") return;
    if (el.closest(FAVORITE_TOOLBAR_SELECTOR)) return;
    if (el.closest(".layout__area--left, .layout__area--top")) return;
    if (el.parentElement?.closest(PIN_TARGETS)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return;
    const margin = 8;
    const maxW = Math.max(40, bounds.width - margin * 2);
    const maxH = Math.max(40, bounds.height - margin * 2);
    let left = rect.left;
    let top = rect.top;
    const tooWide = rect.width > maxW + 1;
    const tooTall = rect.height > maxH + 1;
    if (tooWide) left = bounds.left + margin;
    else if (rect.left < bounds.left + margin) left = bounds.left + margin;
    else if (rect.right > bounds.right - margin) left = bounds.right - margin - rect.width;
    if (tooTall) top = bounds.top + margin;
    else if (rect.top < bounds.top + margin) top = bounds.top + margin;
    else if (rect.bottom > bounds.bottom - margin) top = bounds.bottom - margin - rect.height;
    const outside = Math.abs(left - rect.left) > 1 || Math.abs(top - rect.top) > 1 || tooTall;
    if (!outside && el.dataset.forgePin !== "1") return;
    if (!el.dataset.forgePinBound) {
      el.dataset.forgePinBound = "1";
      el.addEventListener("pointerdown", () => {
        el.dataset.forgePin = "drag";
      });
      const endDrag = () => {
        if (el.dataset.forgePin === "drag") delete el.dataset.forgePin;
      };
      el.addEventListener("pointerup", endDrag);
      el.addEventListener("pointercancel", endDrag);
    }
    el.dataset.forgePin = "1";
    el.style.setProperty("--forge-pin-left", `${Math.round(left)}px`);
    el.style.setProperty("--forge-pin-top", `${Math.round(top)}px`);
    if (tooTall) {
      el.dataset.forgePinScroll = "1";
      el.style.setProperty("--forge-pin-max-h", `${Math.round(maxH)}px`);
    } else {
      delete el.dataset.forgePinScroll;
      el.style.removeProperty("--forge-pin-max-h");
    }
  };

  const apply = () => {
    if (stopped) return;
    const doc = container.querySelector("iframe")?.contentDocument;
    if (!doc?.body) return;
    const bounds = plotBounds(doc);
    if (!bounds) return;
    ensurePinStyle(doc);
    if (!doc.documentElement.dataset.forgePinDoc) {
      doc.documentElement.dataset.forgePinDoc = "1";
      doc.addEventListener("pointerup", () => {
        for (const node of doc.querySelectorAll<HTMLElement>("[data-forge-pin='drag']")) {
          delete node.dataset.forgePin;
        }
      });
    }
    for (const node of doc.querySelectorAll<HTMLElement>(PIN_TARGETS)) {
      if (node.closest(FAVORITE_TOOLBAR_SELECTOR)) continue;
      // Our indicator window sizes itself: a centered two-pane dialog on
      // desktop, and a full-screen category list on the phone.
      if (node.closest("#forge-indicators-overlay")) {
        releasePin(node);
        continue;
      }
      pinElement(node, bounds);
    }
  };

  apply();
  let mo: MutationObserver | null = null;
  let moDoc: Document | null = null;
  let debounce = 0;
  const bind = () => {
    const doc = container.querySelector("iframe")?.contentDocument;
    if (!doc?.body || doc === moDoc) return;
    mo?.disconnect();
    moDoc = doc;
    mo = new MutationObserver(() => {
      if (stopped) return;
      window.clearTimeout(debounce);
      debounce = window.setTimeout(apply, 16);
    });
    mo.observe(doc.body, { childList: true, subtree: true });
  };
  bind();
  timer = window.setInterval(() => {
    bind();
    apply();
  }, 400);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.clearTimeout(debounce);
    mo?.disconnect();
  };
}

const FAV_POS_KEY = "forge.favToolbar.pos";

function readFavoritePos(): { left: number; top: number } | null {
  try {
    const raw = sessionStorage.getItem(FAV_POS_KEY);
    if (!raw) return null;
    const pos = JSON.parse(raw) as { left?: unknown; top?: unknown };
    if (typeof pos.left !== "number" || typeof pos.top !== "number") return null;
    if (!Number.isFinite(pos.left) || !Number.isFinite(pos.top)) return null;
    return { left: pos.left, top: pos.top };
  } catch {
    return null;
  }
}

function writeFavoritePos(left: number, top: number): void {
  try {
    sessionStorage.setItem(FAV_POS_KEY, JSON.stringify({ left, top }));
  } catch {
    /* private mode */
  }
}

function placeFavoriteBar(el: HTMLElement, left: number, top: number): void {
  const doc = el.ownerDocument;
  const width = el.offsetWidth || el.getBoundingClientRect().width;
  const height = el.offsetHeight || el.getBoundingClientRect().height;
  const maxL = Math.max(0, doc.documentElement.clientWidth - width);
  const maxT = Math.max(0, doc.documentElement.clientHeight - height);
  const l = Math.round(Math.min(maxL, Math.max(0, left)));
  const t = Math.round(Math.min(maxT, Math.max(0, top)));
  el.style.setProperty("position", "fixed", "important");
  el.style.setProperty("left", `${l}px`, "important");
  el.style.setProperty("top", `${t}px`, "important");
  el.style.setProperty("right", "auto", "important");
  el.style.setProperty("bottom", "auto", "important");
  el.style.setProperty("transform", "none", "important");
  el.style.setProperty("margin", "0", "important");
  el.style.setProperty("z-index", "500", "important");
  el.style.setProperty("pointer-events", "auto", "important");
}

function isFavoriteToolButton(target: Element): boolean {
  return Boolean(target.closest("button, [role='button'], a, input, textarea, select"));
}

function bindFavoriteDrag(bar: HTMLElement): void {
  if (bar.dataset.forgeFavDragBound === "1") return;
  bar.dataset.forgeFavDragBound = "1";
  bar.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Element) || isFavoriteToolButton(target)) return;
      event.preventDefault();
      event.stopPropagation();
      const origin = bar.getBoundingClientRect();
      const startX = event.clientX;
      const startY = event.clientY;
      bar.dataset.forgeFavDrag = "1";
      const move = (ev: PointerEvent) => {
        placeFavoriteBar(bar, origin.left + ev.clientX - startX, origin.top + ev.clientY - startY);
      };
      const end = () => {
        bar.ownerDocument.removeEventListener("pointermove", move, true);
        bar.ownerDocument.removeEventListener("pointerup", end, true);
        bar.ownerDocument.removeEventListener("pointercancel", end, true);
        delete bar.dataset.forgeFavDrag;
        const placed = bar.getBoundingClientRect();
        writeFavoritePos(placed.left, placed.top);
      };
      bar.ownerDocument.addEventListener("pointermove", move, true);
      bar.ownerDocument.addEventListener("pointerup", end, true);
      bar.ownerDocument.addEventListener("pointercancel", end, true);
      try {
        bar.setPointerCapture(event.pointerId);
      } catch {
        /* capture can fail if the pointer already ended */
      }
    },
    true,
  );
}

function ensureFavoriteGrip(bar: HTMLElement): void {
  if (!bar.querySelector("[data-forge-fav-grip='1']")) {
    const grip = bar.ownerDocument.createElement("div");
    grip.dataset.forgeFavGrip = "1";
    grip.title = "Move favorite tools";
    grip.setAttribute("aria-label", "Move favorite tools");
    const display = bar.ownerDocument.defaultView?.getComputedStyle(bar).display ?? "";
    if (display.includes("flex")) {
      grip.style.cssText =
        "flex:0 0 14px;width:14px;align-self:stretch;cursor:grab;touch-action:none;display:flex;align-items:center;justify-content:center;";
      bar.prepend(grip);
    } else {
      bar.style.setProperty("padding-left", "14px", "important");
      grip.style.cssText =
        "position:absolute;left:0;top:0;bottom:0;width:14px;cursor:grab;touch-action:none;display:flex;align-items:center;justify-content:center;";
      bar.appendChild(grip);
    }
    grip.style.background =
      "radial-gradient(circle, currentColor 1px, transparent 1.4px) 50% 30% / 4px 5px repeat-y";
    grip.style.opacity = "0.7";
  }
  bindFavoriteDrag(bar);
}

function favoriteToolbarVisible(el: HTMLElement): boolean {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width >= 8 && rect.height >= 8;
}

function findFavoriteToolbar(doc: Document): HTMLElement | null {
  const liveButton = doc.querySelector<HTMLElement>("[data-name^='FavoriteToolbar']");
  const liveBar = liveButton?.closest<HTMLElement>(".tv-floating-toolbar");
  if (liveBar && favoriteToolbarVisible(liveBar)) return liveBar;
  const named = doc.querySelector<HTMLElement>('[data-name="favorite-drawings-toolbar"]');
  if (named && favoriteToolbarVisible(named)) return named;
  const marked = doc.querySelector<HTMLElement>("[data-forge-fav='1']");
  if (marked && favoriteToolbarVisible(marked)) return marked;
  let best: HTMLElement | null = null;
  let bestArea = 0;
  const nodes = doc.querySelectorAll<HTMLElement>(
    '[class*="FavoriteDrawingToolbar"], [class*="favoriteDrawingToolbar"], [class*="favorite-drawings"], [class*="favored-tools"]',
  );
  for (const node of nodes) {
    if (node.dataset.forgeFavGrip === "1") continue;
    if (!favoriteToolbarVisible(node)) continue;
    const rect = node.getBoundingClientRect();
    const area = rect.width * rect.height;
    if (area > bestArea) {
      best = node;
      bestArea = area;
    }
  }
  return best;
}

/**
 * One favorite-tools bar, on the main chart. Lift it out of the pane so it
 * can be dragged onto any panel. Tool buttons stay clicks; the grip moves it.
 */
export function mountFavoriteToolbar(container: HTMLElement): () => void {
  let stopped = false;
  let timer = 0;

  const apply = () => {
    if (stopped) return;
    const doc = container.querySelector("iframe")?.contentDocument;
    if (!doc?.body) return;
    const bar = findFavoriteToolbar(doc);
    if (!bar || bar.dataset.forgeFavDrag === "1") return;
    // The library bar is draggable and rebuilds when favorites or tool style
    // change. Fixing its left/top left a new tool or a new color off-screen.
    if (bar.classList.contains("tv-floating-toolbar")) return;
    if (bar.parentElement !== doc.body) doc.body.appendChild(bar);
    if (bar.dataset.forgeFav === "1") {
      ensureFavoriteGrip(bar);
      if (!bar.style.left || bar.style.position !== "fixed") {
        const saved = readFavoritePos();
        const rect = bar.getBoundingClientRect();
        placeFavoriteBar(bar, saved?.left ?? rect.left, saved?.top ?? rect.top);
      }
      return;
    }
    bar.dataset.forgeFav = "1";
    const rect = bar.getBoundingClientRect();
    const saved = readFavoritePos();
    placeFavoriteBar(bar, saved?.left ?? rect.left, saved?.top ?? rect.top);
    ensureFavoriteGrip(bar);
  };

  apply();
  timer = window.setInterval(apply, 100);
  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}

/**
 * Follow the favorite-tools bar and report a viewport hole so panes drawn
 * above the main iframe do not cover it.
 */
export function watchFavoriteToolbar(
  container: HTMLElement,
  onChange: (hole: MenuHoleRect | null) => void,
): () => void {
  let stopped = false;
  let timer = 0;
  let lastKey = "";

  const check = () => {
    if (stopped) return;
    const iframe = container.querySelector("iframe");
    const doc = iframe?.contentDocument;
    const bar = doc ? findFavoriteToolbar(doc) : null;
    if (!iframe || !bar) {
      if (lastKey !== "0") {
        lastKey = "0";
        onChange(null);
      }
      return;
    }
    const rect = bar.getBoundingClientRect();
    const frame = iframe.getBoundingClientRect();
    const pad = 8;
    const hole: MenuHoleRect = {
      left: Math.round(frame.left + rect.left - pad),
      top: Math.round(frame.top + rect.top - pad),
      width: Math.round(rect.width + pad * 2),
      height: Math.round(rect.height + pad * 2),
    };
    const key = `${hole.left}:${hole.top}:${hole.width}:${hole.height}`;
    if (key === lastKey) return;
    lastKey = key;
    onChange(hole);
  };

  check();
  timer = window.setInterval(check, 50);
  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}
