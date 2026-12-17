import { describe, expect, it } from "vitest";
import { drawingTemplateStyleOnly } from "../src/infrastructure/tradingview/drawing-template";
import {
  TEMPLATE_ICON,
  defaultToolProperties,
  drawingsOfOneTool,
  enableRectangleTextColor,
  installRectangleTextColor,
  linePropertiesToolbar,
  middleLineOf,
  nextMiddleLine,
  templateProperties,
  toolDefaultsKeys,
} from "../src/features/chart/drawing-template-toolbar";
import { isChartSaveShortcut, isTextEntryTarget, stampLibraryLayout } from "../src/features/chart/layout-save";

describe("drawing templates", () => {
  it("keeps style and text and drops the points", () => {
    const saved = drawingTemplateStyleOnly(
      JSON.stringify({
        linecolor: "#2962ff",
        text: "BSL",
        linewidth: 1,
        points: [{ price: 1, time: 2 }],
        symbol: "FOREXCOM:XAUUSD",
        interval: "15",
      }),
    );
    const parsed = JSON.parse(saved) as Record<string, unknown>;
    expect(parsed.text).toBe("BSL");
    expect(parsed.linecolor).toBe("#2962ff");
    expect(parsed.linewidth).toBe(1);
    expect(parsed.points).toBeUndefined();
    expect(parsed.symbol).toBeUndefined();
    expect(parsed.interval).toBeUndefined();
  });

  it("shows the template button on a line toolbar", () => {
    const line = {
      querySelector(selector: string) {
        return selector === '[data-name="settings"]' || selector === '[data-name="lock"]' ? {} : null;
      },
    };
    const favorites = {
      querySelector(selector: string) {
        return selector === '[data-name^="FavoriteToolbar"]' || selector === '[data-name="lock"]' ? {} : null;
      },
    };
    expect(linePropertiesToolbar(line)).toBe(true);
    expect(linePropertiesToolbar(favorites)).toBe(false);
  });

  it("keeps templates for one tool and applies style only", () => {
    expect(
      drawingsOfOneTool(
        ["a"],
        [
          { id: "a", name: "LineToolHorzLine" },
          { id: "b", name: "LineToolRectangle" },
        ],
      ),
    ).toEqual({ toolName: "LineToolHorzLine", ids: ["a"] });
    expect(
      drawingsOfOneTool(
        ["a", "b"],
        [
          { id: "a", name: "LineToolHorzLine" },
          { id: "b", name: "LineToolRectangle" },
        ],
      ),
    ).toBeNull();
    const applied = templateProperties(
      JSON.stringify({ linecolor: "#ef5350", text: "BSL", linewidth: 2, points: [{ price: 9 }] }),
    );
    expect(applied).toEqual({ linecolor: "#ef5350", text: "BSL", linewidth: 2 });
  });

  it("reads the horizontal line default under the chart's own key", () => {
    expect(toolDefaultsKeys("horizontal_line")).toContain("linetoolhorzline");
    expect(toolDefaultsKeys("LineToolHorzLine")).toEqual(["linetoolhorzline"]);
    const props = defaultToolProperties("LineToolHorzLine", (key) =>
      key === "linetoolhorzline" ? { linecolor: "#2962ff", text: "Open", points: [{ price: 1 }] } : null,
    );
    expect(props).toEqual({ linecolor: "#2962ff", text: "Open" });
    expect(defaultToolProperties("LineToolTrendLine", () => null)).toBeNull();
  });

  it("uses the template grid with a plus in the bottom-right cell", () => {
    expect(TEMPLATE_ICON).toContain('fill-rule="evenodd"');
    expect(TEMPLATE_ICON).toContain("M6 6h7v7H6V6z");
    expect(TEMPLATE_ICON).toContain("M18 15h1v3h3v1h-3v3h-1v-3h-3v-1h3z");
    expect(TEMPLATE_ICON).not.toContain("M7 7h5.5");
  });

  it("keeps a rectangle middle line and turns it on when the color changes", () => {
    expect(middleLineOf({ color: "#2962ff" })).toBeNull();
    expect(middleLineOf({ middleLine: { showLine: false, lineWidth: 1, lineStyle: 2 } })).toEqual({
      showLine: false,
      lineWidth: 1,
      lineStyle: 2,
    });
    expect(nextMiddleLine({ showLine: false, lineWidth: 1, lineStyle: 2, lineColor: "#787b86" }, { lineColor: "#2962ff" })).toEqual({
      showLine: true,
      lineWidth: 1,
      lineStyle: 2,
      lineColor: "#2962ff",
    });
    expect(nextMiddleLine({ showLine: true, lineWidth: 2 }, { showLine: false }).showLine).toBe(false);
  });

  it("shows the rectangle text color while the label is off", () => {
    const parent = { textColorsProperty() { return "ink"; } };
    const proto = Object.create(parent) as { textColorsProperty: () => unknown; __forgeTextColor?: boolean };
    proto.textColorsProperty = () => null;
    expect(enableRectangleTextColor({ prototype: proto })).toBe(true);
    expect(proto.textColorsProperty()).toBe("ink");
    expect(enableRectangleTextColor({ prototype: proto })).toBe(true);
  });

  it("patches the rectangle after its chart module loads", () => {
    const parent = { textColorsProperty() { return "ink"; } };
    const proto = Object.create(parent) as { textColorsProperty: () => unknown };
    proto.textColorsProperty = () => null;
    const tool = { prototype: proto };
    const cache: Record<number, { exports?: { LineToolRectangle?: typeof tool } }> = {};
    const req = Object.assign(() => ({}), { c: cache });
    const win = {
      webpackChunktradingview: {
        push(payload: unknown) {
          const runtime = (payload as [unknown, unknown, (require: typeof req) => void])[2];
          runtime(req);
        },
      },
    };
    expect(installRectangleTextColor(win as unknown as Window)).toBe(false);
    expect(proto.textColorsProperty()).toBeNull();
    cache[63397] = { exports: { LineToolRectangle: tool } };
    win.webpackChunktradingview.push([[9], {}, () => undefined]);
    expect(proto.textColorsProperty()).toBe("ink");
    expect(installRectangleTextColor(win as unknown as Window)).toBe(true);
  });

  it("patches the rectangle when its module runs", () => {
    const parent = { textColorsProperty() { return "ink"; } };
    const proto = Object.create(parent) as { textColorsProperty: () => unknown };
    proto.textColorsProperty = () => null;
    const tool = { prototype: proto };
    const module = { exports: {} as { LineToolRectangle?: typeof tool } };
    const factory = function (this: { exports: { LineToolRectangle?: typeof tool } }) {
      this.exports.LineToolRectangle = tool;
    };
    const req = {
      c: { 63397: module },
      m: { 63397: factory },
    };
    const win = {
      webpackChunktradingview: {
        push(payload: unknown) {
          const runtime = (payload as [unknown, unknown, (require: typeof req) => void])[2];
          runtime(req);
        },
      },
    };
    expect(installRectangleTextColor(win as unknown as Window)).toBe(false);
    req.m[63397].call(module);
    expect(proto.textColorsProperty()).toBe("ink");
  });
});

describe("layout save shortcut", () => {
  it("treats ctrl+s as save and leaves a name field alone", () => {
    expect(isChartSaveShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: "s" })).toBe(true);
    expect(isChartSaveShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: "s" })).toBe(false);
    expect(isTextEntryTarget(null)).toBe(false);
  });

  it("marks the open layout as already saved", () => {
    const meta = {
      id: { current: null as unknown, setValue(value: unknown) { this.current = value; }, value() { return this.current; } },
      name: { current: "", setValue(value: unknown) { this.current = String(value); }, value() { return this.current; } },
      uid: { current: "", setValue(value: unknown) { this.current = String(value); }, value() { return this.current; } },
    };
    const win = { saver: { _chartWidgetCollection: { metaInfo: meta } } } as unknown as Window;
    expect(stampLibraryLayout(win, "mohammad", "Mohammad")).toBe(true);
    expect(meta.id.current).toBe("mohammad");
    expect(meta.name.current).toBe("Mohammad");
  });
});
