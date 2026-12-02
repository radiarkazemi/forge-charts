import { describe, expect, it } from "vitest";
import {
  FORGE_INDICATORS,
  favoritesForThisSite,
  indicatorsForThisSite,
  isVipForgeIndicator,
} from "@/features/chart/forge-indicators-catalog";

describe("product chart without Forge VIP indicators", () => {
  it("keeps technical studies and drops every Forge VIP study", () => {
    const entries = indicatorsForThisSite();
    expect(entries.some((entry) => entry.id === "builtin-zigzag" && entry.section === "builtin")).toBe(true);
    expect(entries.some((entry) => entry.id === "builtin-williams-fractal" && entry.section === "builtin")).toBe(true);
    expect(entries.some((entry) => entry.section === "forge")).toBe(false);
    expect(entries.some((entry) => entry.author === "Forge VIP")).toBe(false);
    expect(FORGE_INDICATORS.slice(0, 2).map((entry) => entry.name)).toEqual([
      "Williams Fractals",
      "Zigzag",
    ]);
  });

  it("recognizes VIP names, ids, and metainfo ids", () => {
    expect(isVipForgeIndicator("Dealing Ranges")).toBe(true);
    expect(isVipForgeIndicator("Fractal Time Alignment")).toBe(true);
    expect(isVipForgeIndicator("NY Sweep Setup")).toBe(true);
    expect(isVipForgeIndicator("Watermark")).toBe(true);
    expect(isVipForgeIndicator("Zigzag")).toBe(false);
    expect(isVipForgeIndicator("Williams Fractals")).toBe(false);
    expect(favoritesForThisSite(["Dealing Ranges", "Volume"])).toEqual([
      "Williams Fractals",
      "Zigzag",
      "Volume",
    ]);
  });
});
