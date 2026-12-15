import { describe, expect, it } from "vitest";
import { overridesFromStyles, writeToolStyle } from "../src/infrastructure/tradingview/tool-styles";
import {
  DEALING_RANGE_OVERRIDES,
  assignFibFamilyEdit,
  flattenFibOverrides,
  isDealingRangeFavorite,
  isDealingRangeProperties,
  mergeDealingRangeFavorite,
  mergeDealingRangeIds,
  mergeDealingRangeStyles,
  nestedPropertiesFromOverrides,
  readDealingRangeOverrides,
  readFibRetracementOverrides,
  toggleDealingRangeFavorite,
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

  it("does not push fib colors through the shared template", () => {
    const store = memory();
    writeToolStyle(store, "LineToolFibRetracement", { color: "#ff00aa", transparency: 40 }, 10);
    const overrides = overridesFromStyles({ fibretracement: { color: "#ff00aa", transparency: 40, at: 10 } });
    expect(overrides["linetoolfibretracement.color"]).toBeUndefined();
    expect(overrides["linetoolfibretracement.transparency"]).toBeUndefined();
    expect(overrides["linetoolrectangle.transparency"]).toBe(75);
  });
});
