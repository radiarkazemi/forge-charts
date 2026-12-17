import { describe, expect, it } from "vitest";
import { overridesFromStyles, writeToolStyle } from "../src/infrastructure/tradingview/tool-styles";
import {
  DEALING_RANGE_OVERRIDES,
  assignFibFamilyEdit,
  flattenFibOverrides,
  DEALING_DEFAULTS_BACKUP_KEY,
  DEALING_RANGE_FAVORITE_TOOL,
  FIB_DEFAULTS_BACKUP_KEY,
  FIB_DEFAULTS_KEY,
  applyDealingRangeProperties,
  dealingRangeToolClass,
  installDealingRangeFavorite,
  installDealingRangeTool,
  registerDealingRangeName,
  toggleDealingRangeFavoriteStar,
  isDealingRangeFavorite,
  isDealingRangeProperties,
  mergeDealingRangeFavorite,
  mergeDealingRangeIds,
  mergeDealingRangeStyles,
  nestedPropertiesFromOverrides,
  readDealingRangeOverrides,
  readFibRetracementOverrides,
  routeFibRetracementDefault,
  toggleDealingRangeFavorite,
  withDealingRangeLevels,
  writeDealingRangeOverrides,
  writeFibRetracementOverrides,
} from "../src/features/chart/dealing-range";

const memory = () => {
  const bag = new Map<string, unknown>();
  return {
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

describe("dealing range stays separate from fib retracement", () => {
  it("recognises a dealing range by its Discount and Premium labels", () => {
    expect(
      isDealingRangeProperties({
        level1: { text: "Discount", coeff: 0 },
        level4: { text: "EQ", coeff: 0.5 },
        level7: { text: "Premium", coeff: 1 },
      }),
    ).toBe(true);
    expect(
      isDealingRangeProperties({
        level1: { text: "", coeff: 0 },
        level5: { text: "", coeff: 0.618 },
      }),
    ).toBe(false);
  });

  it("keeps a fib edit off the dealing range settings", () => {
    const store = memory();
    const dealing = readDealingRangeOverrides(store);
    const next = assignFibFamilyEdit(
      { fib: null, dealing },
      {
        dealingRange: false,
        selected: true,
        props: { "linetoolfibretracement.level1.color": "#ff00aa", "linetoolfibretracement.level1.text": "" },
      },
    );
    expect(next.dealing["linetoolfibretracement.level1.text"]).toBe("Discount");
    expect(next.dealing["linetoolfibretracement.level1.color"]).toBe("#26a69a");
    expect(next.fib?.["linetoolfibretracement.level1.color"]).toBe("#ff00aa");
    expect(next.restampDealing).toBe(true);
    expect(next.restampFib).toBe(false);
  });

  it("keeps a dealing range edit off the fib settings", () => {
    const store = memory();
    const next = assignFibFamilyEdit(
      {
        fib: { "linetoolfibretracement.level1.color": "#112233", "linetoolfibretracement.level1.text": "" },
        dealing: readDealingRangeOverrides(store),
      },
      {
        dealingRange: true,
        selected: true,
        props: { "linetoolfibretracement.level4.color": "#00ff00" },
      },
    );
    expect(next.fib?.["linetoolfibretracement.level1.color"]).toBe("#112233");
    expect(next.fib?.["linetoolfibretracement.level1.text"]).toBe("");
    expect(next.dealing["linetoolfibretracement.level4.color"]).toBe("#00ff00");
    expect(next.dealing["linetoolfibretracement.level1.text"]).toBe("Discount");
    expect(next.restampFib).toBe(true);
    expect(next.restampDealing).toBe(false);
  });

  it("stores the two templates in different keys", () => {
    const store = memory();
    writeFibRetracementOverrides(store, { level1: { color: "#112233", text: "Fib" } });
    writeDealingRangeOverrides(store, { level4: { color: "#00ff00", text: "EQ" } });
    expect(readFibRetracementOverrides(store)?.["linetoolfibretracement.level1.color"]).toBe("#112233");
    expect(readFibRetracementOverrides(store)?.["linetoolfibretracement.level4.text"]).toBeUndefined();
    expect(readDealingRangeOverrides(store)["linetoolfibretracement.level4.color"]).toBe("#00ff00");
    expect(readDealingRangeOverrides(store)["linetoolfibretracement.level1.text"]).toBe("Discount");
    expect(readDealingRangeOverrides(store)["linetoolfibretracement.level1.color"]).toBe(
      DEALING_RANGE_OVERRIDES["linetoolfibretracement.level1.color"],
    );
  });

  it("drops anchor points when it copies a template", () => {
    const flat = flattenFibOverrides({
      points: [{ price: 1, time: 2 }],
      visible: true,
      level7: { text: "Premium", visible: true },
    });
    expect(flat["linetoolfibretracement.points"]).toBeUndefined();
    expect(flat["linetoolfibretracement.visible"]).toBeUndefined();
    expect(flat["linetoolfibretracement.level7.visible"]).toBe(true);
    expect(flat["linetoolfibretracement.level7.text"]).toBe("Premium");
    const nested = nestedPropertiesFromOverrides(flat);
    expect((nested.level7 as { text: string }).text).toBe("Premium");
  });

  it("can be starred without becoming a fib retracement favorite", () => {
    const store = memory();
    expect(isDealingRangeFavorite(store)).toBe(false);
    expect(toggleDealingRangeFavorite(store, 10)).toBe(true);
    expect(isDealingRangeFavorite(store)).toBe(true);
    expect(toggleDealingRangeFavorite(store, 20)).toBe(false);
    const merged = mergeDealingRangeFavorite({ on: false, at: 20 }, { on: true, at: 30 });
    expect(merged.on).toBe(true);
    expect(mergeDealingRangeIds(["a"], ["b", "a"])).toEqual(["a", "b"]);
    const styles = mergeDealingRangeStyles(
      { overrides: { "linetoolfibretracement.level1.color": "#111111" }, at: 5 },
      { overrides: { "linetoolfibretracement.level4.color": "#222222" }, at: 9 },
    );
    expect(styles?.overrides["linetoolfibretracement.level4.color"]).toBe("#222222");
    expect(styles?.overrides["linetoolfibretracement.level1.color"]).toBe("#111111");
  });

  it("keeps a fib edit from replacing the saved dealing range default", () => {
    const fib = JSON.stringify({ level1: { coeff: 0, color: "#112233", text: "" } });
    const dealing = JSON.stringify({
      level1: { coeff: 0, color: "#26a69a", text: "Discount" },
      level7: { coeff: 1, color: "#ef5350", text: "Premium" },
    });
    const map = {
      [FIB_DEFAULTS_KEY]: fib,
      [FIB_DEFAULTS_BACKUP_KEY]: fib,
      [DEALING_DEFAULTS_BACKUP_KEY]: dealing,
    };
    const afterFib = routeFibRetracementDefault(map, fib, "fib");
    expect(afterFib[DEALING_DEFAULTS_BACKUP_KEY]).toBe(dealing);
    expect(afterFib[FIB_DEFAULTS_KEY]).toBe(fib);
    const afterDealing = routeFibRetracementDefault(map, dealing, "dealing", false);
    expect(afterDealing[FIB_DEFAULTS_BACKUP_KEY]).toBe(fib);
    expect(afterDealing[FIB_DEFAULTS_KEY]).toBe(fib);
    expect(afterDealing[DEALING_DEFAULTS_BACKUP_KEY]).toBe(dealing);
    const whileDrawing = routeFibRetracementDefault(map, dealing, "dealing", true);
    expect(whileDrawing[FIB_DEFAULTS_KEY]).toBe(dealing);
    expect(whileDrawing[FIB_DEFAULTS_BACKUP_KEY]).toBe(fib);
    const leaked = routeFibRetracementDefault(map, dealing, "fib", false);
    expect(leaked[FIB_DEFAULTS_KEY]).toBe(fib);
    expect(leaked[DEALING_DEFAULTS_BACKUP_KEY]).toBe(dealing);
  });

  it("builds dealing range levels without dropping the rest of the fib tool", () => {
    const prefs = withDealingRangeLevels({
      trendline: { color: "#112233", linewidth: 2 },
      level1: { coeff: 0, color: "#000000", text: "" },
    });
    expect((prefs.trendline as { color: string }).color).toBe("#112233");
    expect((prefs.level1 as { text: string }).text).toBe("Discount");
    expect((prefs.level4 as { text: string }).text).toBe("EQ");
    expect((prefs.level7 as { text: string }).text).toBe("Premium");
  });

  it("registers Dealing Range on the library favorite list", () => {
    const info: Record<string, { localizedName?: string; icon?: string; name?: string }> = {
      LineToolFibRetracement: { name: "LineToolFibRetracement", localizedName: "Fib Retracement", icon: "<svg></svg>" },
    };
    const favorites: string[] = [];
    const store = {
      addFavorite(name: string) {
        favorites.push(name);
        return true;
      },
      removeFavorite(name: string) {
        const index = favorites.indexOf(name);
        if (index >= 0) favorites.splice(index, 1);
        return true;
      },
      isFavorite(name: string) {
        return favorites.includes(name);
      },
    };
    const win = {
      webpackChunktradingview: {
        push(data: unknown) {
          const runtime = (data as [unknown, unknown, (req: (id: number) => unknown) => void])[2];
          runtime((id: number) => (id === 2627 ? { lineToolsInfo: info } : { LinetoolsFavoritesStore: store }));
        },
      },
    } as unknown as Window;
    expect(installDealingRangeFavorite(win)).toBe(true);
    expect(info[DEALING_RANGE_FAVORITE_TOOL]?.localizedName).toBe("Dealing Range");
    const added = (win as Window & { __forgeDealingFavorites?: typeof store }).__forgeDealingFavorites;
    expect(added?.addFavorite(DEALING_RANGE_FAVORITE_TOOL)).toBe(true);
    expect(store.isFavorite(DEALING_RANGE_FAVORITE_TOOL)).toBe(true);
  });

  it("puts Dealing Range on the chart tool list and loads it next to Fib", async () => {
    const names = new Set<string>(["LineToolFibRetracement"]);
    const win = {
      webpackChunktradingview: {
        push(data: unknown) {
          const runtime = (data as [unknown, unknown, (req: (id: number) => unknown) => void])[2];
          runtime(() => ({ simpleLineToolNames: names }));
        },
      },
    } as unknown as Window;
    expect(registerDealingRangeName(win)).toBe(true);
    expect(names.has(DEALING_RANGE_FAVORITE_TOOL)).toBe(true);

    class ToolMap extends Map<unknown, unknown> {}
    class Fib {
      static createProperties() {
        return { _defaultName: "linetoolfibretracement", childs: () => ({}) };
      }
    }
    const chart = { Map: ToolMap, Function } as unknown as Window;
    installDealingRangeTool(chart);
    const loaders = new ToolMap();
    loaders.set("LineToolFibRetracement", async () => Fib);
    const loader = loaders.get(DEALING_RANGE_FAVORITE_TOOL) as () => Promise<{ name: string }>;
    const Loaded = await loader();
    expect(Loaded.name).toBe("LineToolDealingRange");
  });

  it("adds a hidden favorite onto the bar instead of turning the star off", () => {
    const favorites: string[] = [DEALING_RANGE_FAVORITE_TOOL];
    const store = {
      addFavorite(name: string) {
        if (!favorites.includes(name)) favorites.push(name);
        return true;
      },
      removeFavorite(name: string) {
        const index = favorites.indexOf(name);
        if (index >= 0) favorites.splice(index, 1);
        return true;
      },
      isFavorite(name: string) {
        return favorites.includes(name);
      },
    };
    const doc = {
      defaultView: { __forgeDealingFavorites: store },
      querySelector() {
        return null;
      },
    } as unknown as Document;
    expect(toggleDealingRangeFavoriteStar(doc)).toBe(true);
    expect(store.isFavorite(DEALING_RANGE_FAVORITE_TOOL)).toBe(true);
  });

  it("keeps Dealing Range defaults on their own tool", () => {
    const levels: Record<string, { values: Record<string, unknown>; childs: () => Record<string, { setValue: (v: unknown) => void }> }> = {};
    const level = () => {
      const values: Record<string, unknown> = {};
      return {
        values,
        childs: () => ({
          coeff: { setValue: (value: unknown) => { values.coeff = value; } },
          color: { setValue: (value: unknown) => { values.color = value; } },
          text: { setValue: (value: unknown) => { values.text = value; } },
          visible: { setValue: (value: unknown) => { values.visible = value; } },
        }),
      };
    };
    for (let index = 1; index <= 24; index += 1) levels[`level${index}`] = level();
    class Fib {
      static createProperties() {
        return { _defaultName: "linetoolfibretracement", childs: () => levels };
      }
      props: { _defaultName?: string };
      constructor(_model: unknown, properties: { _defaultName?: string }) {
        this.props = properties;
      }
      name() {
        return "Fib Retracement";
      }
    }
    const Tool = dealingRangeToolClass({ Function } as unknown as Window, Fib as never);
    const props = Tool.createProperties(null);
    expect(props._defaultName).toBe("linetooldealingrange");
    expect(levels.level1?.values.text).toBe("Discount");
    expect(levels.level4?.values.text).toBe("EQ");
    expect(levels.level7?.values.text).toBe("Premium");
    expect(levels.level2?.values.visible).toBe(false);
    const tool = new Tool({ backgroundTheme: () => ({ spawnOwnership: () => null }) }, undefined, null, null);
    expect(tool.name()).toBe("Dealing Range");
    expect(tool.props._defaultName).toBe("linetooldealingrange");
    expect(applyDealingRangeProperties).toBeTypeOf("function");
  });

  it("does not push fib colors through the shared template", () => {
    const store = memory();
    writeToolStyle(store, "LineToolFibRetracement", { color: "#ff00aa", transparency: 40 }, 10);
    const overrides = overridesFromStyles({ fibretracement: { color: "#ff00aa", transparency: 40, at: 10 } });
    expect(overrides["linetoolfibretracement.color"]).toBeUndefined();
    expect(overrides["linetoolfibretracement.transparency"]).toBeUndefined();
    expect(overrides["linetoolrectangle.transparency"]).toBe(75);
  });
});
