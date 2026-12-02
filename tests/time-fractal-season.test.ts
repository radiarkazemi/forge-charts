import { describe, expect, it } from "vitest";
import { nyWallToUtc } from "@/features/fractal-time/ict-time";
import {
  FRACTAL_TIME_DEFAULTS,
  computeIctTimeDraws,
  monthPhase,
  weekPhase,
  yearSeason,
} from "@/features/fractal-time/runtime";

describe("time fractal season", () => {
  it("follows the handbook year, month, and week phases", () => {
    expect(yearSeason(4)).toEqual({ season: "Season 1", phase: "Compression" });
    expect(yearSeason(8)).toEqual({ season: "Season 2", phase: "Extreme" });
    expect(yearSeason(11)).toEqual({ season: "Season 3", phase: "Expansion" });
    expect(yearSeason(2)).toEqual({ season: "Season 4", phase: "Expansion" });
    expect(monthPhase(1)).toBe("W1 · Compression");
    expect(monthPhase(2)).toBe("W2 · Sweep");
    expect(monthPhase(4)).toBe("W4 · Expansion");
    expect(weekPhase(1)).toBe("Mon · Compression");
    expect(weekPhase(2)).toBe("Tue · Sweep");
    expect(weekPhase(5)).toBe("Fri · Continue or reverse");
  });

  it("draws the four sessions and the four macros", () => {
    const date = Date.UTC(2026, 3, 6) / 1000;
    const bars = [];
    for (let minute = 20 * 60; minute < 24 * 60; minute += 5) {
      bars.push({ time: nyWallToUtc(date - 86_400, minute), open: 100, high: 105, low: 95, close: 100 });
    }
    for (let minute = 0; minute < 24 * 60; minute += 5) {
      bars.push({ time: nyWallToUtc(date, minute), open: 100, high: 110, low: 90, close: 100 });
    }
    const last = bars[bars.length - 1]!.time;
    const { cmds, dashboard } = computeIctTimeDraws(bars, 300, { ...FRACTAL_TIME_DEFAULTS, historyDays: 1 }, last);
    const boxes = cmds.filter((cmd) => cmd.kind === "rect").map((cmd) => cmd.text);
    expect(boxes).toEqual(expect.arrayContaining(["Asia", "London", "New York", "London close"]));
    const macros = cmds.filter((cmd) => cmd.kind === "vline").map((cmd) => cmd.text);
    expect(macros).toEqual(expect.arrayContaining(["London sweep", "London continue", "NY sweep", "NY continue"]));
    expect(dashboard.title).toBe("Time Fractal Season");
    expect(dashboard.rows[0]?.current).toContain("Season 1");
    expect(dashboard.rows.some((row) => row.current.includes("27"))).toBe(true);
  });
});
