import { describe, expect, it } from "vitest";
import { LocalSaveLoadAdapter } from "../src/infrastructure/tradingview/local-save-load-adapter";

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

const drawing = (id: string, symbol: string) => ({
  id,
  symbol,
  state: { color: "#f48fb1" },
});

describe("layout drawing autosave", () => {
  it("puts a new drawing on the open layout when autosave is on", async () => {
    const storage = memory();
    const adapter = new LocalSaveLoadAdapter(storage);
    adapter.rememberLayout("Mohammad");
    await adapter.saveFullLineToolsState({
      sources: new Map([["box", drawing("box", "FOREXCOM:XAUUSD")]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    adapter.saveDrawingsOntoLayout("FOREXCOM:XAUUSD");
    const stored = storage.bag.get("forge.tv.lineTools") as Record<string, { sources?: Array<[string, unknown]> }>;
    const layout = stored["layoutsave::radiar-layout"];
    expect(layout?.sources?.some(([id]) => id === "box")).toBe(true);
  });

  it("leaves the layout alone when autosave is off, until a save forces it", async () => {
    const storage = memory();
    const adapter = new LocalSaveLoadAdapter(storage);
    adapter.rememberLayout("Mohammad");
    adapter.setAutosaveEnabled(false);
    await adapter.saveFullLineToolsState({
      sources: new Map([["box", drawing("box", "FOREXCOM:XAUUSD")]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    adapter.saveDrawingsOntoLayout("FOREXCOM:XAUUSD");
    const before = storage.bag.get("forge.tv.lineTools") as Record<string, unknown>;
    expect(before["layoutsave::radiar-layout"]).toBeUndefined();
    adapter.saveDrawingsOntoLayout("FOREXCOM:XAUUSD", true);
    const after = storage.bag.get("forge.tv.lineTools") as Record<string, { sources?: Array<[string, unknown]> }>;
    expect(after["layoutsave::radiar-layout"]?.sources?.some(([id]) => id === "box")).toBe(true);
  });

  it("keeps another layer's drawings on the same layout", async () => {
    const storage = memory();
    const adapter = new LocalSaveLoadAdapter(storage);
    adapter.rememberLayout("Mohammad");
    await adapter.saveFullLineToolsState({
      sources: new Map([["gold", drawing("gold", "FOREXCOM:XAUUSD")]]),
      groups: new Map(),
      symbol: "FOREXCOM:XAUUSD",
    } as never);
    adapter.saveDrawingsOntoLayout("FOREXCOM:XAUUSD");
    await adapter.saveFullLineToolsState({
      sources: new Map([["index", drawing("index", "FOREXCOM:US30")]]),
      groups: new Map(),
      symbol: "FOREXCOM:US30",
    } as never);
    adapter.saveDrawingsOntoLayout("FOREXCOM:US30");
    const stored = storage.bag.get("forge.tv.lineTools") as Record<string, { sources?: Array<[string, unknown]> }>;
    const ids = (stored["layoutsave::radiar-layout"]?.sources ?? []).map(([id]) => id);
    expect(ids).toContain("gold");
    expect(ids).toContain("index");
  });
});
