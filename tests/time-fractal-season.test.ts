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
    const labels = cmds.filter((cmd) => cmd.kind === "label").map((cmd) => cmd.text);
    expect(labels).toEqual(expect.arrayContaining(["Asia KZ 20:00–00:00", "London KZ 02:00–05:00", "02:30–03:00 Sweep"]));
    const macros = cmds.filter((cmd) => cmd.kind === "vline").map((cmd) => cmd.text);
    expect(macros).toEqual(
      expect.arrayContaining(["London sweep 02:30–03:00", "London continue 04:00–04:30", "NY sweep 08:50–09:10", "NY continue 09:50–10:10"]),
    );
    expect(dashboard.title).toBe("Time Fractal Season");
    expect(dashboard.rows[0]?.current).toContain("Season 1");
    expect(dashboard.rows.some((row) => row.current.includes("27"))).toBe(true);
    expect(dashboard.killzones.map((row) => row.ny)).toEqual(["20:00–00:00", "02:00–05:00", "07:00–10:00", "10:00–12:00"]);
    expect(dashboard.macros.map((row) => row.ny)).toEqual(["02:30–03:00", "04:00–04:30", "08:50–09:10", "09:50–10:10"]);
    expect(dashboard.killzones.find((row) => row.name === "Asia")?.active).toBe(true);
    expect(dashboard.macros.every((row) => !row.active)).toBe(true);
    expect(dashboard.clocks.map((clock) => clock.zone)).toEqual(["New York", "Tehran", "London", "Tokyo"]);
    expect(dashboard.clocks.find((clock) => clock.zone === "New York")?.time).toBe("23:55");
    expect(dashboard.killzones[0]?.tehran).toMatch(/^\d{2}:\d{2}–\d{2}:\d{2}$/);
    expect(dashboard.killzones[0]?.tehran).not.toBe(dashboard.killzones[0]?.ny);
  });

  it("follows the open kill zone and converts Tehran through New York daylight time", () => {
    const summer = Date.UTC(2026, 3, 6) / 1000;
    const at = nyWallToUtc(summer, 2 * 60 + 40);
    const summerDash = computeIctTimeDraws(
      [{ time: at, open: 1, high: 2, low: 1, close: 1 }],
      300,
      FRACTAL_TIME_DEFAULTS,
      at,
    ).dashboard;
    expect(summerDash.killzones.find((row) => row.name === "London")?.active).toBe(true);
    expect(summerDash.macros.find((row) => row.name === "London sweep")?.active).toBe(true);
    expect(summerDash.clocks.find((clock) => clock.zone === "Tehran")?.time).toBe("10:10");
    expect(summerDash.macros.find((row) => row.name === "London sweep")?.tehran).toBe("10:00–10:30");

    const winter = Date.UTC(2026, 0, 6) / 1000;
    const winterAt = nyWallToUtc(winter, 2 * 60 + 40);
    const winterDash = computeIctTimeDraws(
      [{ time: winterAt, open: 1, high: 2, low: 1, close: 1 }],
      300,
      FRACTAL_TIME_DEFAULTS,
      winterAt,
    ).dashboard;
    expect(winterDash.clocks.find((clock) => clock.zone === "Tehran")?.time).toBe("11:10");
  });
});
