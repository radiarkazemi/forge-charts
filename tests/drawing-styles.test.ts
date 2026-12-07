import { describe, expect, it } from "vitest";
import { candleOverridesFromSettings, candleOverridesFromState } from "@/infrastructure/tradingview/candle-colors";
import {
  forgetDrawingStyle,
  LocalSaveLoadAdapter,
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

  it("reads the candle colors out of a saved chart", () => {
    const colors = candleOverridesFromState({
      charts: [
        {
          panes: [
            {
              sources: [
                {
                  type: "MainSeries",
                  state: { candleStyle: { upColor: "#000000", downColor: "#ffffff", drawWick: true } },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(colors["mainSeriesProperties.candleStyle.upColor"]).toBe("#000000");
    expect(colors["mainSeriesProperties.candleStyle.downColor"]).toBe("#ffffff");
    expect(colors["mainSeriesProperties.candleStyle.drawWick"]).toBe(true);
    const stored = candleOverridesFromSettings({
      "forge.candleColors.v1": JSON.stringify(colors),
    });
    expect(stored["mainSeriesProperties.candleStyle.upColor"]).toBe("#000000");
  });
});

describe("drawings survive an empty chart read", () => {
  it("does not delete saved lines when the chart has not restored them yet", async () => {
    const bag = new Map<string, unknown>();
    const storage = {
      get<T>(key: string, fallback: T): T {
        return bag.has(key) ? (bag.get(key) as T) : fallback;
      },
      set(key: string, value: unknown) {
        bag.set(key, value);
      },
      remove(key: string) {
        bag.delete(key);
      },
    };
    const adapter = new LocalSaveLoadAdapter(storage);
    const sources = new Map<string, unknown>([
      ["asia", { id: "asia", symbol: "FOREXCOM:XAUUSD", state: { text: "ASIA" } }],
    ]);
    await adapter.saveLineToolsAndGroups(undefined, "1", {
      sources,
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    await adapter.saveFullLineToolsState({
      sources: new Map(),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    const loaded = await adapter.loadLineToolsAndGroups(undefined, "1", "mainSeriesLineTools", {
      symbol: "FOREXCOM:XAUUSD",
    });
    expect(loaded?.sources?.get("asia")).toBeTruthy();
  });
});

describe("indicator shapes do not pile up in saved drawings", () => {
  const memory = () => {
    const bag = new Map<string, unknown>();
    return {
      bag,
      get<T>(key: string, fallback: T): T {
        return bag.has(key) ? (bag.get(key) as T) : fallback;
      },
      set(key: string, value: unknown) {
        bag.set(key, value);
      },
      remove(key: string) {
        bag.delete(key);
      },
    };
  };
  const line = (id: string) => ({ id, symbol: "FOREXCOM:XAUUSD", state: { text: id } });
  const bucket = (storage: ReturnType<typeof memory>, key: string) =>
    (storage.bag.get("forge.tv.lineTools") as Record<string, { sources: Array<[string, unknown]> }>)[key]!;

  it("does not store a deletion for a shape that was never saved", async () => {
    const storage = memory();
    const adapter = new LocalSaveLoadAdapter(storage);
    await adapter.saveLineToolsAndGroups(undefined, "1", {
      sources: new Map([["mine", line("mine")]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    for (let i = 0; i < 50; i += 1) adapter.forgetLineTool(`study-shape-${i}`);
    await adapter.saveLineToolsAndGroups(undefined, "1", {
      sources: new Map([["study-shape-1", null]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    expect(bucket(storage, "symbol::FOREXCOM:XAUUSD").sources.map(([id]) => id)).toEqual(["mine"]);
  });

  it("still remembers that a saved drawing was deleted", async () => {
    const storage = memory();
    const adapter = new LocalSaveLoadAdapter(storage);
    await adapter.saveLineToolsAndGroups(undefined, "1", {
      sources: new Map([["mine", line("mine")]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    adapter.forgetLineTool("mine");
    await adapter.saveLineToolsAndGroups(undefined, "1", {
      sources: new Map([["mine", line("mine")]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    expect(bucket(storage, "symbol::FOREXCOM:XAUUSD").sources).toEqual([["mine", null]]);
  });

  it("clears thousands of leftover deletions and keeps the drawings", async () => {
    const storage = memory();
    const sources: Array<[string, unknown]> = [["keep", line("keep")]];
    for (let i = 0; i < 5000; i += 1) sources.push([`gone-${i}`, null]);
    storage.set("forge.tv.lineTools", { "symbol::FOREXCOM:XAUUSD": { sources, groups: [], symbol: "FOREXCOM:XAUUSD" } });
    const adapter = new LocalSaveLoadAdapter(storage);
    const loaded = await adapter.loadLineToolsAndGroups(undefined, "1", "mainSeriesLineTools", {
      symbol: "FOREXCOM:XAUUSD",
    });
    expect(loaded?.sources?.get("keep")).toBeTruthy();
    expect(bucket(storage, "symbol::FOREXCOM:XAUUSD").sources).toHaveLength(1);
  });
});
