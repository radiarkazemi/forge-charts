/**
 * The charting library draws the line toolbar and leaves the template button
 * empty. This puts that button on the toolbar and opens the same menu:
 * save the line's style and text, apply a saved template, or apply the tool default.
 * A rectangle also gets its middle line and an alert, which this library build
 * leaves off the bar. The anchors of the line stay where they are.
 */

import { drawingTemplateStyleOnly } from "@/infrastructure/tradingview/drawing-template";
import { parseColor, toolKey } from "@/infrastructure/tradingview/tool-styles";

const FAVORITE_SELECTOR = '[data-name^="FavoriteToolbar"]';
const SETTINGS_SELECTOR = '[data-name="settings"]';
const WIDTH_SELECTOR = '[data-name="line-tool-width"]';
const LOCK_SELECTOR = '[data-name="lock"]';

const DEFAULT_KEY_ALIAS: Record<string, string> = {
  horizontalline: "horzline",
  horizontalray: "horzray",
  verticalline: "vertline",
  extendedline: "extended",
};

/** 2×2 outline grid. The bottom-right cell is a plus, the same mark as the template button. */
export const TEMPLATE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M6 6h7v7H6V6zm1 1v5h5V7H7zm8-1h7v7h-7V6zm1 1v5h5V7h-5zM6 15h7v7H6v-7zm1 1v5h5v-5H7zM18 15h1v3h3v1h-3v3h-1v-3h-3v-1h3z"/></svg>';

const MIDDLE_LINE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" d="M5 13.5h18v1H5z"/></svg>';

/** Clock with a plus on the lower right: add an alert for this drawing. */
const ALERT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" d="M7.1 6.15 4.85 4l.85-.9 2.2 2.1-.8.95zm13.8 0 .8-.95 2.2-2.1.85.9L22.5 6.15z"/><path fill="currentColor" fill-rule="evenodd" d="M14 6.4a6.9 6.9 0 1 0 0 13.8 6.9 6.9 0 0 0 0-13.8zm0 1.25a5.65 5.65 0 1 1 0 11.3 5.65 5.65 0 0 1 0-11.3z"/><path fill="currentColor" d="M13.4 9.15h1.2v3.85l2.35 1.45-.7 1.1-2.85-1.75V9.15z"/><path fill="currentColor" d="M19.05 17.55h1.2v1.85h1.85v1.2h-1.85V22h-1.2v-1.4h-1.85v-1.2h1.85z"/></svg>';

const RECTANGLE_MODULE = 63397;
const MIDDLE_LINE_SWATCHES = ["#2962ff", "#f23645", "#089981", "#ff9800", "#787b86", "#131722"];

export interface QueryRoot {
  querySelector(selector: string): unknown;
}

export interface DrawingShapeInfo {
  id: string | number;
  name?: string;
}

export interface DrawingTemplateChart {
  selection?: () => { allSources?: () => readonly string[] };
  getAllShapes?: () => ReadonlyArray<DrawingShapeInfo>;
  getShapeById?: (id: string) => {
    getProperties?: () => Record<string, unknown> | null;
    setProperties?: (props: Record<string, unknown>) => void;
  };
}

export interface DrawingTemplateStore {
  getDrawingTemplates(toolName: string): Promise<string[]>;
  loadDrawingTemplate(toolName: string, templateName: string): Promise<string>;
  removeDrawingTemplate(toolName: string, templateName: string): Promise<void>;
  saveDrawingTemplate(toolName: string, templateName: string, content: string): Promise<void>;
}

/** The line-properties toolbar, not the favorite-tools bar. */
export function linePropertiesToolbar(bar: QueryRoot): boolean {
  if (bar.querySelector(FAVORITE_SELECTOR)) return false;
  return Boolean(
    bar.querySelector(SETTINGS_SELECTOR) || bar.querySelector(WIDTH_SELECTOR) || bar.querySelector(LOCK_SELECTOR),
  );
}

/** Selected drawings that share one tool. Mixed selections have no shared template list. */
export function drawingsOfOneTool(
  selectedIds: readonly string[],
  shapes: readonly DrawingShapeInfo[],
): { toolName: string; ids: string[] } | null {
  const wanted = new Set(selectedIds.map(String));
  const picked = shapes.filter((shape) => wanted.has(String(shape.id)) && shape.name);
  if (!picked.length) return null;
  const toolName = String(picked[0]?.name ?? "");
  if (!toolName || !picked.every((shape) => String(shape.name) === toolName)) return null;
  return { toolName, ids: picked.map((shape) => String(shape.id)) };
}

/** Style and text from a saved template. Points are already gone. */
export function templateProperties(content: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(drawingTemplateStyleOnly(content)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Settings keys the chart uses for this tool's default style. */
export function toolDefaultsKeys(toolName: string): string[] {
  const key = toolKey(toolName);
  if (!key) return [];
  const names = [key];
  const alias = DEFAULT_KEY_ALIAS[key];
  if (alias && alias !== key) names.push(alias);
  return names.map((name) => `linetool${name}`);
}

/** The tool's saved default style, without its anchors. */
export function defaultToolProperties(
  toolName: string,
  read: (key: string) => unknown,
): Record<string, unknown> | null {
  for (const key of toolDefaultsKeys(toolName)) {
    const value = read(key);
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const props = templateProperties(JSON.stringify(value));
    if (props && Object.keys(props).length > 0) return props;
  }
  return null;
}

/** Rectangle (and the same family) keep a middle line on the shape. */
export function middleLineOf(props: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  const line = props?.middleLine;
  if (!line || typeof line !== "object" || Array.isArray(line)) return null;
  return line as Record<string, unknown>;
}

/** Keep the middle line's width and dash, and apply the change from its toolbar button. */
export function nextMiddleLine(
  current: Record<string, unknown>,
  change: { showLine?: boolean; lineColor?: string },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current, ...change };
  if (change.lineColor && change.showLine === undefined) next.showLine = true;
  return next;
}

interface RectangleTool {
  prototype: {
    textColorsProperty?: (this: unknown) => unknown;
    __forgeTextColor?: boolean;
  };
}

/**
 * The rectangle hides its text color until a label is on. The toolbar's T
 * button reads this method, so it stays visible and still writes the text color.
 */
export function enableRectangleTextColor(tool: RectangleTool): boolean {
  const proto = tool.prototype;
  if (!proto) return false;
  if (proto.__forgeTextColor) return true;
  const parent = Object.getPrototypeOf(proto) as { textColorsProperty?: (this: unknown) => unknown } | null;
  const parentFn = parent?.textColorsProperty;
  if (typeof parentFn !== "function") return false;
  proto.textColorsProperty = function (this: unknown) {
    return parentFn.call(this);
  };
  proto.__forgeTextColor = true;
  return true;
}

type RectangleFactory = ((this: unknown, ...args: unknown[]) => unknown) & { __forge?: boolean };

type RectangleRequire = ((id: number) => { LineToolRectangle?: RectangleTool }) & {
  c?: Record<number, { exports?: { LineToolRectangle?: RectangleTool } }>;
  m?: Record<number, RectangleFactory>;
};

/** Patch the rectangle once its chart module is on the page. */
export function installRectangleTextColor(win: Window): boolean {
  const holder = win as Window & {
    __forgeRectangleText?: boolean;
    __forgeRectangleTextHook?: boolean;
    webpackChunktradingview?: { push: (data: unknown) => unknown };
  };
  if (holder.__forgeRectangleText) return true;
  const chunk = holder.webpackChunktradingview;
  if (!chunk?.push) return false;
  if (!holder.__forgeRectangleTextHook) {
    holder.__forgeRectangleTextHook = true;
    const orig = chunk.push.bind(chunk);
    let probeCount = 0;
    const probe = () => {
      if (holder.__forgeRectangleText) return;
      orig([
        [`forge-rectangle-text-${probeCount++}`],
        {},
        (req: RectangleRequire) => {
          const live = req.c?.[RECTANGLE_MODULE]?.exports?.LineToolRectangle;
          if (live && enableRectangleTextColor(live)) {
            holder.__forgeRectangleText = true;
            return;
          }
          const factory = req.m?.[RECTANGLE_MODULE];
          if (!factory || factory.__forge) return;
          const wrapped: RectangleFactory = function (this: unknown, ...args: unknown[]) {
            const result = factory.apply(this, args);
            const tool = req.c?.[RECTANGLE_MODULE]?.exports?.LineToolRectangle;
            if (tool && enableRectangleTextColor(tool)) holder.__forgeRectangleText = true;
            return result;
          };
          wrapped.__forge = true;
          if (req.m) req.m[RECTANGLE_MODULE] = wrapped;
        },
      ]);
    };
    chunk.push = (payload: unknown) => {
      const result = orig(payload);
      try {
        probe();
      } catch {
        /* the rectangle module is not on the page yet */
      }
      return result;
    };
    probe();
  }
  return Boolean(holder.__forgeRectangleText);
}

function selectedDrawings(chart: DrawingTemplateChart): { toolName: string; ids: string[] } | null {
  const ids = chart.selection?.().allSources?.() ?? [];
  const shapes = chart.getAllShapes?.() ?? [];
  return drawingsOfOneTool(ids, shapes);
}

function ensureStyles(doc: Document): void {
  if (doc.getElementById("forge-drawing-templates-style")) return;
  const style = doc.createElement("style");
  style.id = "forge-drawing-templates-style";
  style.textContent = `
[data-name="drawing-templates"],[data-name="middle-line"],[data-name="drawing-alert"]{align-items:center;color:inherit;cursor:pointer;display:flex;flex-shrink:0;height:38px;justify-content:center;min-width:38px}
[data-name="drawing-templates"]:hover,[data-name="middle-line"]:hover,[data-name="drawing-alert"]:hover{background:rgba(128,128,128,.12)}
.forge-middle-menu{position:fixed;z-index:200;width:196px;padding:10px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.18);font:13px/18px -apple-system,BlinkMacSystemFont,Trebuchet MS,Roboto,Ubuntu,sans-serif}
.forge-middle-menu label{display:flex;align-items:center;gap:8px;margin-bottom:8px;cursor:pointer}
.forge-middle-swatches{display:flex;gap:6px;margin-bottom:8px}
.forge-middle-swatches button{width:22px;height:22px;padding:0;border:1px solid rgba(128,128,128,.45);border-radius:4px;cursor:pointer}
.forge-middle-menu input[type="color"]{width:100%;height:28px;padding:0;border:0;background:transparent;cursor:pointer}
.forge-middle-menu input[type="range"]{width:100%}
.forge-middle-menu.forge-template-dark{background:#1e222d;color:#d1d4dc}
.forge-middle-menu.forge-template-light{background:#fff;color:#131722}
.forge-template-menu{position:fixed;z-index:200;min-width:220px;max-width:280px;max-height:320px;overflow:auto;padding:6px 0;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.18);font:14px/20px -apple-system,BlinkMacSystemFont,Trebuchet MS,Roboto,Ubuntu,sans-serif}
.forge-template-menu button{display:flex;align-items:center;width:100%;border:0;background:transparent;text-align:left;padding:6px 12px;cursor:pointer;font:inherit;color:inherit}
.forge-template-menu button:hover{background:rgba(128,128,128,.12)}
.forge-template-menu button[disabled]{opacity:.45;cursor:default}
.forge-template-menu .forge-template-row{display:flex;align-items:center}
.forge-template-menu .forge-template-row button:first-child{flex:1}
.forge-template-menu .forge-template-remove{width:28px;padding:6px 8px;opacity:.6}
.forge-template-menu hr{border:0;border-top:1px solid rgba(128,128,128,.35);margin:6px 0}
.forge-template-menu.forge-template-dark{background:#1e222d;color:#d1d4dc}
.forge-template-menu.forge-template-light{background:#fff;color:#131722}
.forge-template-dialog{position:fixed;z-index:201;width:280px;padding:16px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.2);font:14px/20px -apple-system,BlinkMacSystemFont,Trebuchet MS,Roboto,Ubuntu,sans-serif}
.forge-template-dialog strong{display:block;margin-bottom:12px;font-size:16px}
.forge-template-dialog label{display:block;margin-bottom:6px}
.forge-template-dialog input{box-sizing:border-box;width:100%;height:34px;padding:0 10px;border-radius:4px;border:1px solid #d1d4dc;background:transparent;color:inherit;font:inherit}
.forge-template-dialog .forge-template-save{margin-top:12px;height:34px;padding:0 16px;border:0;border-radius:4px;background:#2962ff;color:#fff;cursor:pointer;font:inherit}
.forge-template-dialog.forge-template-dark{background:#1e222d;color:#d1d4dc}
.forge-template-dialog.forge-template-light{background:#fff;color:#131722}
`;
  doc.head.appendChild(style);
}

function placeNear(el: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const view = anchor.ownerDocument.defaultView;
  const width = el.offsetWidth || 240;
  const height = el.offsetHeight || 120;
  const vw = view?.innerWidth ?? 800;
  const vh = view?.innerHeight ?? 600;
  let left = rect.left;
  let top = rect.bottom + 4;
  if (left + width > vw - 8) left = Math.max(8, vw - width - 8);
  if (top + height > vh - 8) top = Math.max(8, rect.top - height - 4);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

function themeClass(doc: Document): string {
  return doc.documentElement.classList.contains("theme-dark") ? "forge-template-dark" : "forge-template-light";
}

export function mountDrawingTemplateToolbar(options: {
  container: HTMLElement;
  chart: () => DrawingTemplateChart | null;
  templates: DrawingTemplateStore;
  defaults: (toolName: string) => Record<string, unknown> | null;
  onApply: (ids: readonly string[], props: Record<string, unknown>) => void;
  onCreateAlert?: () => void;
  /** The line color button changed. Paint that stroke on the selected line now. */
  onLineStroke?: (hex: string) => void;
}): () => void {
  let stopped = false;
  let observer: MutationObserver | null = null;
  let timer = 0;
  let watched: Document | null = null;
  let menu: HTMLElement | null = null;
  let dialog: HTMLElement | null = null;
  const lineStrokeSeen = new WeakMap<HTMLElement, { selection: string; color: string }>();
  let colorGestureUntil = 0;

  const closePopups = () => {
    menu?.remove();
    dialog?.remove();
    menu = null;
    dialog = null;
  };

  const openSaveDialog = (doc: Document, anchor: HTMLElement, toolName: string, sourceId: string) => {
    closePopups();
    const chart = options.chart();
    const shape = chart?.getShapeById?.(sourceId);
    const props = shape?.getProperties?.() ?? null;
    if (!props) return;
    const box = doc.createElement("div");
    box.className = `forge-template-dialog ${themeClass(doc)}`;
    const title = doc.createElement("strong");
    title.textContent = "Save drawing template";
    const label = doc.createElement("label");
    label.textContent = "New template name";
    const input = doc.createElement("input");
    input.type = "text";
    input.setAttribute("aria-label", "New template name");
    const save = doc.createElement("button");
    save.type = "button";
    save.className = "forge-template-save";
    save.textContent = "Save";
    const commit = () => {
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }
      void options.templates.saveDrawingTemplate(toolName, name, JSON.stringify(props)).then(() => closePopups());
    };
    save.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        commit();
      } catch {
        /* the line's properties could not be saved */
      }
    });
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        commit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closePopups();
      }
    });
    box.append(title, label, input, save);
    doc.body.appendChild(box);
    dialog = box;
    placeNear(box, anchor);
    input.focus();
  };

  const openMenu = (doc: Document, anchor: HTMLElement) => {
    if (menu) {
      closePopups();
      return;
    }
    const chart = options.chart();
    const selected = chart ? selectedDrawings(chart) : null;
    if (!selected) return;
    const box = doc.createElement("div");
    box.className = `forge-template-menu ${themeClass(doc)}`;
    box.dataset.forgeTemplateMenu = "1";

    const action = (text: string, run: () => void, enabled = true) => {
      const button = doc.createElement("button");
      button.type = "button";
      button.textContent = text;
      if (!enabled) button.disabled = true;
      button.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!enabled) return;
        run();
      });
      return button;
    };

    box.appendChild(
      action("Save Drawing Template As…", () => {
        const id = selected.ids[0];
        if (id) openSaveDialog(doc, anchor, selected.toolName, id);
      }),
    );
    const defaults = options.defaults(selected.toolName);
    box.appendChild(
      action(
        "Apply Default Drawing Template",
        () => {
          if (!defaults) return;
          options.onApply(selected.ids, defaults);
          closePopups();
        },
        Boolean(defaults),
      ),
    );

    void options.templates.getDrawingTemplates(selected.toolName).then((names) => {
      if (stopped || menu !== box) return;
      const sorted = [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
      if (!sorted.length) return;
      box.appendChild(doc.createElement("hr"));
      for (const name of sorted) {
        const row = doc.createElement("div");
        row.className = "forge-template-row";
        row.appendChild(
          action(name, () => {
            void options.templates.loadDrawingTemplate(selected.toolName, name).then((content) => {
              const props = templateProperties(content);
              if (!props) return;
              options.onApply(selected.ids, props);
              closePopups();
            });
          }),
        );
        const remove = doc.createElement("button");
        remove.type = "button";
        remove.className = "forge-template-remove";
        remove.title = "Remove template";
        remove.setAttribute("aria-label", `Remove ${name}`);
        remove.textContent = "×";
        remove.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          void options.templates.removeDrawingTemplate(selected.toolName, name).then(() => {
            row.remove();
          });
        });
        row.appendChild(remove);
        box.appendChild(row);
      }
      if (menu === box) placeNear(box, anchor);
    });

    doc.body.appendChild(box);
    menu = box;
    placeNear(box, anchor);
  };

  const selectedMiddleLines = (): { ids: string[]; line: Record<string, unknown> } | null => {
    const chart = options.chart();
    const selected = chart ? selectedDrawings(chart) : null;
    if (!chart || !selected) return null;
    let line: Record<string, unknown> | null = null;
    for (const id of selected.ids) {
      let props: Record<string, unknown> | null = null;
      try {
        props = chart.getShapeById?.(id)?.getProperties?.() ?? null;
      } catch {
        return null;
      }
      const found = middleLineOf(props);
      if (!found) return null;
      line = found;
    }
    return line ? { ids: selected.ids, line } : null;
  };

  const writeMiddleLine = (ids: readonly string[], change: { showLine?: boolean; lineColor?: string }) => {
    const chart = options.chart();
    if (!chart) return;
    for (const id of ids) {
      try {
        const shape = chart.getShapeById?.(id);
        const current = middleLineOf(shape?.getProperties?.() ?? null);
        if (!current || !shape?.setProperties) continue;
        shape.setProperties({ middleLine: nextMiddleLine(current, change) });
      } catch {
        /* the shape was removed */
      }
    }
  };

  const openMiddleLine = (doc: Document, anchor: HTMLElement) => {
    if (menu) {
      closePopups();
      return;
    }
    const selected = selectedMiddleLines();
    if (!selected) return;
    const parsed = parseColor(selected.line.lineColor) ?? { hex: "#787b86", opacity: 100 };
    let hex = parsed.hex;
    let opacity = parsed.opacity ?? 100;
    const box = doc.createElement("div");
    box.className = `forge-middle-menu ${themeClass(doc)}`;
    box.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
    });
    const showRow = doc.createElement("label");
    const show = doc.createElement("input");
    show.type = "checkbox";
    show.checked = selected.line.showLine !== false;
    show.addEventListener("change", () => {
      writeMiddleLine(selected.ids, { showLine: show.checked });
    });
    const showText = doc.createElement("span");
    showText.textContent = "Middle line";
    showRow.append(show, showText);
    const swatches = doc.createElement("div");
    swatches.className = "forge-middle-swatches";
    const color = doc.createElement("input");
    color.type = "color";
    color.value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#787b86";
    const range = doc.createElement("input");
    range.type = "range";
    range.min = "0";
    range.max = "100";
    range.value = String(opacity);
    range.setAttribute("aria-label", "Opacity");
    const paint = (nextHex: string, nextOpacity = opacity) => {
      hex = nextHex;
      opacity = nextOpacity;
      const channels = parseColor(hex);
      const alpha = Math.max(0, Math.min(100, opacity)) / 100;
      const lineColor =
        channels && alpha < 1
          ? `rgba(${Number.parseInt(channels.hex.slice(1, 3), 16)}, ${Number.parseInt(channels.hex.slice(3, 5), 16)}, ${Number.parseInt(channels.hex.slice(5, 7), 16)}, ${alpha})`
          : hex;
      writeMiddleLine(selected.ids, { lineColor, showLine: true });
      show.checked = true;
    };
    for (const swatch of MIDDLE_LINE_SWATCHES) {
      const choice = doc.createElement("button");
      choice.type = "button";
      choice.title = swatch;
      choice.style.background = swatch;
      choice.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        paint(swatch, 100);
        color.value = swatch;
        range.value = "100";
      });
      swatches.appendChild(choice);
    }
    color.addEventListener("input", () => paint(color.value));
    range.addEventListener("input", () => paint(hex, Number(range.value)));
    box.append(showRow, swatches, color, range);
    doc.body.appendChild(box);
    menu = box;
    placeNear(box, anchor);
  };

  const placeButton = (bar: HTMLElement, button: HTMLElement, before: string) => {
    const anchor = bar.querySelector(before);
    if (anchor?.parentElement) {
      anchor.parentElement.insertBefore(button, anchor);
      return;
    }
    const host =
      bar.querySelector(".tv-floating-toolbar__content") ?? bar.querySelector(".floating-toolbar-react-widgets");
    host?.appendChild(button);
  };

  const makeButton = (doc: Document, name: string, title: string, icon: string) => {
    const button = doc.createElement("div");
    button.className = "floating-toolbar-react-widgets__button";
    button.dataset.name = name;
    button.setAttribute("data-name", name);
    button.title = title;
    button.setAttribute("aria-label", title);
    button.innerHTML = icon;
    button.addEventListener(
      "pointerdown",
      (ev) => {
        ev.stopPropagation();
      },
      true,
    );
    return button;
  };

  const bindButton = (bar: HTMLElement) => {
    if (!linePropertiesToolbar(bar)) return;
    const doc = bar.ownerDocument;
    if (!bar.querySelector("[data-name='drawing-templates']")) {
      const already = [...bar.querySelectorAll<HTMLElement>("[title], [aria-label]")].some((el) =>
        /template/i.test(`${el.getAttribute("title") ?? ""} ${el.getAttribute("aria-label") ?? ""}`),
      );
      if (!already) {
        const host =
          bar.querySelector(".tv-floating-toolbar__content") ?? bar.querySelector(".floating-toolbar-react-widgets");
        if (host) {
          const button = makeButton(doc, "drawing-templates", "Templates", TEMPLATE_ICON);
          button.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openMenu(doc, button);
          });
          host.insertBefore(button, host.firstChild);
        }
      }
    }
    const middle = selectedMiddleLines();
    const existingMiddle = bar.querySelector<HTMLElement>("[data-name='middle-line']");
    if (!middle) {
      existingMiddle?.remove();
    } else if (!existingMiddle) {
      const button = makeButton(doc, "middle-line", "Middle line", MIDDLE_LINE_ICON);
      button.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openMiddleLine(doc, button);
      });
      placeButton(bar, button, WIDTH_SELECTOR);
    }
    const swatch = bar.querySelector<HTMLElement>("[data-name='line-tool-color'] [style*='background']");
    if (swatch && options.onLineStroke) {
      const parsed = parseColor(swatch.style.backgroundColor);
      if (parsed) {
        const selection = [...(options.chart()?.selection?.()?.allSources?.() ?? [])].map(String).sort().join("|");
        const color = parsed.opacity != null && parsed.opacity !== 100 ? swatch.style.backgroundColor : parsed.hex;
        const previous = lineStrokeSeen.get(swatch);
        lineStrokeSeen.set(swatch, { selection, color });
        // The same toolbar is reused for different selections. A selection
        // change isn't a new color edit, and an opacity-only edit is.
        if (selection && Date.now() <= colorGestureUntil && previous?.selection === selection && previous.color !== color) {
          colorGestureUntil = 0;
          options.onLineStroke(color);
        }
      }
    }
    if (!bar.querySelector("[data-name='drawing-alert']")) {
      const button = makeButton(doc, "drawing-alert", "Add alert", ALERT_ICON);
      button.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        options.onCreateAlert?.();
      });
      placeButton(bar, button, LOCK_SELECTOR);
    }
  };

  const scan = () => {
    if (stopped) return;
    const doc = options.container.querySelector("iframe")?.contentDocument;
    if (!doc?.body) return;
    if (doc !== watched) {
      observer?.disconnect();
      watched = doc;
      ensureStyles(doc);
      observer = new MutationObserver(() => scan());
      observer.observe(doc.body, { childList: true, subtree: true });
      doc.addEventListener(
        "pointerdown",
        (ev) => {
          const target = ev.target;
          // The event originates in the chart iframe, so use its own DOM realm.
          const node = target as Element | null;
          if (node?.closest?.("[data-name='line-tool-color']")) colorGestureUntil = Date.now() + 15_000;
          if (!target || !(target as Node).nodeType) return;
          if (menu?.contains(target as Node) || dialog?.contains(target as Node)) return;
          if (
            target instanceof Element &&
            target.closest("[data-name='drawing-templates'], [data-name='middle-line'], [data-name='drawing-alert']")
          ) {
            return;
          }
          closePopups();
        },
        true,
      );
    }
    const frame = doc.defaultView;
    if (frame) installRectangleTextColor(frame);
    for (const bar of doc.querySelectorAll<HTMLElement>(".tv-floating-toolbar")) bindButton(bar);
  };

  scan();
  timer = window.setInterval(scan, 400);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    observer?.disconnect();
    closePopups();
  };
}
