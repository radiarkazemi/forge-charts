/**
 * The charting library draws the line toolbar and leaves the template button
 * empty. This puts that button on the toolbar and opens the same menu:
 * save the line's style and text, apply a saved template, or apply the tool default.
 * The anchors of the line stay where they are.
 */

import { drawingTemplateStyleOnly } from "@/infrastructure/tradingview/drawing-template";
import { toolKey } from "@/infrastructure/tradingview/tool-styles";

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

const TEMPLATE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" d="M7 7h5.5v5.5H7zm8.5 0H21v5.5h-5.5zM7 15.5h5.5V21H7zm8.5 0H21V21h-5.5z"/></svg>';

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
[data-name="drawing-templates"]{align-items:center;color:inherit;cursor:pointer;display:flex;flex-shrink:0;height:38px;justify-content:center;min-width:38px}
[data-name="drawing-templates"]:hover{background:rgba(128,128,128,.12)}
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
}): () => void {
  let stopped = false;
  let observer: MutationObserver | null = null;
  let timer = 0;
  let watched: Document | null = null;
  let menu: HTMLElement | null = null;
  let dialog: HTMLElement | null = null;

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

  const bindButton = (bar: HTMLElement) => {
    if (!linePropertiesToolbar(bar)) return;
    if (bar.querySelector("[data-name='drawing-templates']")) return;
    const already = [...bar.querySelectorAll<HTMLElement>("[title], [aria-label]")].some((el) =>
      /template/i.test(`${el.getAttribute("title") ?? ""} ${el.getAttribute("aria-label") ?? ""}`),
    );
    if (already) return;
    const host =
      bar.querySelector(".tv-floating-toolbar__content") ?? bar.querySelector(".floating-toolbar-react-widgets");
    if (!host) return;
    const doc = bar.ownerDocument;
    const button = doc.createElement("div");
    button.className = "floating-toolbar-react-widgets__button";
    button.dataset.name = "drawing-templates";
    button.setAttribute("data-name", "drawing-templates");
    button.title = "Templates";
    button.setAttribute("aria-label", "Templates");
    button.innerHTML = TEMPLATE_ICON;
    button.addEventListener(
      "pointerdown",
      (ev) => {
        ev.stopPropagation();
      },
      true,
    );
    button.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      openMenu(doc, button);
    });
    host.insertBefore(button, host.firstChild);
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
          if (!(target instanceof Node)) return;
          if (menu?.contains(target) || dialog?.contains(target)) return;
          if (target instanceof Element && target.closest("[data-name='drawing-templates']")) return;
          closePopups();
        },
        true,
      );
    }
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
