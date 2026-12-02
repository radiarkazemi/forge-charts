import { describe, expect, it } from "vitest";
import {
  favoritesForThisSite,
  indicatorsForThisSite,
  isVipForgeIndicator,
} from "@/features/chart/forge-indicators-catalog";

describe("product chart without Forge VIP indicators", () => {
  it("keeps technical studies and drops every Forge VIP study", () => {
    const entries = indicatorsForThisSite();
    expect(entries.some((entry) => entry.id === "builtin-zigzag")).toBe(true);
    expect(entries.some((entry) => entry.id === "builtin-williams-fractal")).toBe(true);
    expect(entries.some((entry) => entry.section === "forge")).toBe(false);
    expect(entries.some((entry) => entry.author === "Forge VIP")).toBe(false);
  });

  it("recognizes VIP names, ids, and metainfo ids", () => {
    expect(isVipForgeIndicator("Dealing Ranges")).toBe(true);
    expect(isVipForgeIndicator("Fractal Time Alignment")).toBe(true);
    expect(isVipForgeIndicator("NY Sweep Setup")).toBe(true);
    expect(isVipForgeIndicator("Watermark")).toBe(true);
    expect(isVipForgeIndicator("Zigzag")).toBe(false);
    expect(isVipForgeIndicator("Williams Fractals")).toBe(false);
    expect(favoritesForThisSite(["Dealing Ranges", "Zigzag", "Volume"])).toEqual(["Zigzag", "Volume"]);
  });
});
