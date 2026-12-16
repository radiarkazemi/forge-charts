import { describe, expect, it } from "vitest";
import { drawingTemplateStyleOnly } from "../src/infrastructure/tradingview/drawing-template";
import {
  defaultToolProperties,
  drawingsOfOneTool,
  linePropertiesToolbar,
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
