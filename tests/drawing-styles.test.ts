import { describe, expect, it } from "vitest";
import {
  forgetDrawingStyle,
  mergeDrawingStyles,
  readDrawingStyles,
  stampLineToolStyles,
  styleProperties,
  stylesEqual,
  widgetAppearanceOverrides,
  writeDrawingStyle,
} from "@/infrastructure/tradingview";

describe("drawing style memory", () => {
  it("keeps a rectangle color and opacity and drops the geometry", () => {
    const props = styleProperties({
      color: "#2962FF",
      backgroundColor: "#2962FF",
      transparency: 65,
      linewidth: 2,
      fillBackground: true,
      points: [{ time: 1, price: 2 }],
      symbol: "FOREXCOM:XAUUSD",
      interval: "5",
    });
    expect(props.color).toBe("#2962FF");
    expect(props.backgroundColor).toBe("#2962FF");
    expect(props.transparency).toBe(65);
    expect(props.points).toBeUndefined();
    expect(props.symbol).toBeUndefined();
  });

  it("keeps a nested color object", () => {
    const props = styleProperties({
      backgroundColor: { color: "#2962FF", transparency: 65 },
      linecolor: "#2962FF",
    });
    expect(props.backgroundColor).toEqual({ color: "#2962FF", transparency: 65 });
    expect(props.linecolor).toBe("#2962FF");
  });

  it("writes the remembered color onto a line tool that was saved without one", () => {
    const sources = new Map<string, unknown>([
      ["rect-1", { id: "rect-1", state: { type: "LineToolRectangle", state: { linewidth: 1 } } }],
    ]);
    stampLineToolStyles(
      { sources },
      { "rect-1": { symbol: "XAUUSD", props: { color: "#2962FF", backgroundColor: "#2962FF", transparency: 65 } } },
    );
    const saved = sources.get("rect-1") as { state: { state: Record<string, unknown> } };
    expect(saved.state.state.color).toBe("#2962FF");
    expect(saved.state.state.backgroundColor).toBe("#2962FF");
    expect(saved.state.state.transparency).toBe(65);
  });

  it("replaces the default yellow when the tool already has a color", () => {
    const sources = new Map<string, unknown>([
      ["rect-1", { state: { color: "#FFEB3B", backgroundColor: "#FFEB3B", transparency: 50 } }],
    ]);
    stampLineToolStyles(
      { sources },
      { "rect-1": { symbol: "XAUUSD", props: { color: "#2962FF", backgroundColor: "#2962FF", transparency: 65 } } },
    );
    const saved = sources.get("rect-1") as { state: Record<string, unknown> };
    expect(saved.state.color).toBe("#2962FF");
    expect(saved.state.transparency).toBe(65);
  });

  it("does not rewrite storage when the color is already saved", () => {
    const bag = new Map<string, unknown>();
    const storage = {
      get<T>(_key: string, fallback: T): T {
        return (bag.get("styles") as T) ?? fallback;
      },
      set(key: string, value: unknown) {
        if (key === "forge.tv.drawingStyles.v1") bag.set("styles", value);
      },
    };
    writeDrawingStyle(storage, "rect-1", "XAUUSD", { color: "#2962FF", transparency: 65 });
    writeDrawingStyle(storage, "rect-1", "XAUUSD", { transparency: 65, color: "#2962FF" });
    expect(readDrawingStyles(storage)["rect-1"]?.props).toEqual({ color: "#2962FF", transparency: 65 });
    expect(stylesEqual({ color: "#2962FF", transparency: 65 }, { transparency: 65, color: "#2962FF" })).toBe(true);
    forgetDrawingStyle(storage, "rect-1");
    expect(readDrawingStyles(storage)["rect-1"]).toBeUndefined();
  });

  it("keeps a style that only one computer has", () => {
    const merged = mergeDrawingStyles(
      { a: { symbol: "XAUUSD", props: { color: "#2962FF" } } },
      { b: { symbol: "XAUUSD", props: { color: "#089981", transparency: 65 } } },
    );
    expect(merged.a?.props.color).toBe("#2962FF");
    expect(merged.b?.props.transparency).toBe(65);
  });
});

describe("saved chart colors", () => {
  it("does not put candle colors back on a chart that was already saved", () => {
    const saved = widgetAppearanceOverrides("dark", true) ?? {};
    expect(saved["mainSeriesProperties.candleStyle.upColor"]).toBeUndefined();
    expect(saved["paneProperties.background"]).toBeUndefined();
    expect(saved["mainSeriesProperties.showCountdown"]).toBe(true);
  });

  it("still paints the theme colors on a brand new chart", () => {
    const fresh = widgetAppearanceOverrides("dark", false) ?? {};
    expect(fresh["mainSeriesProperties.candleStyle.upColor"]).toBeTruthy();
    expect(fresh["paneProperties.background"]).toBeTruthy();
  });
});
