import { describe, expect, it } from "vitest";
import {
  FORGE_INDICATORS,
  favoritesForThisSite,
  indicatorsForThisSite,
  isVipForgeIndicator,
} from "@/features/chart/forge-indicators-catalog";

describe("product chart without Forge VIP indicators", () => {
  it("keeps technical studies, Watermark, Forge Sessions and Forge Orca, and drops the other Forge VIP studies", () => {
    const entries = indicatorsForThisSite();
    expect(entries.some((entry) => entry.id === "builtin-zigzag" && entry.section === "builtin")).toBe(true);
    expect(entries.some((entry) => entry.id === "builtin-williams-fractal" && entry.section === "builtin")).toBe(true);
    expect(entries.some((entry) => entry.id === "forge-watermark" && entry.name === "Watermark")).toBe(true);
    expect(entries.some((entry) => entry.id === "forge-sessions" && entry.name === "Forge Sessions")).toBe(true);
    expect(entries.some((entry) => entry.id === "forge-orca" && entry.name === "Forge Orca")).toBe(true);
    expect(entries.some((entry) => entry.id === "forge-gold")).toBe(false);
    expect(entries.some((entry) => entry.name === "Dealing Ranges")).toBe(false);
    expect(FORGE_INDICATORS.slice(0, 2).map((entry) => entry.name)).toEqual([
      "Williams Fractals",
      "Zigzag",
    ]);
  });

  it("recognizes VIP names, ids, and metainfo ids", () => {
    expect(isVipForgeIndicator("Dealing Ranges")).toBe(true);
    expect(isVipForgeIndicator("Fractal Time Alignment")).toBe(true);
    expect(isVipForgeIndicator("NY Sweep Setup")).toBe(true);
    expect(isVipForgeIndicator("Watermark")).toBe(false);
    expect(isVipForgeIndicator("Forge Sessions")).toBe(false);
    expect(isVipForgeIndicator("ForgeOrcaStructure@tv-basicstudies-1")).toBe(false);
    expect(isVipForgeIndicator("Zigzag")).toBe(false);
    expect(isVipForgeIndicator("Williams Fractals")).toBe(false);
    expect(favoritesForThisSite(["Dealing Ranges", "Volume"])).toEqual([
      "Williams Fractals",
      "Zigzag",
      "Watermark",
      "Forge Sessions",
      "Forge Orca",
      "Volume",
    ]);
  });
});
