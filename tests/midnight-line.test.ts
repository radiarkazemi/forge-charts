import { describe, expect, it } from "vitest";
import { computeSessions, SESSIONS_DEFAULTS, type SessionBar } from "@/features/sessions/runtime";

const opts = {
  ...SESSIONS_DEFAULTS,
  sessions: [],
  showMidnightLine: true,
  showDayDivider: false,
  useExchangeTimezone: true,
  exchangeTimezone: "America/New_York",
};

function minutes(startSec: number, count: number, openAt: (i: number) => number): SessionBar[] {
  return Array.from({ length: count }, (_, i) => {
    const open = openAt(i);
    return {
      time: startSec + i * 60,
      open,
      high: open + 1,
      low: open - 1,
      close: open,
      volume: 1,
    };
  });
}

function midnightLabels(bars: SessionBar[]) {
  return computeSessions(bars, opts).live.filter((cmd) => cmd.text === "00:00" || (cmd.kind === "line" && cmd.color === "#000000"));
}

describe("midnight line", () => {
  it("sits on the New York 00:00 candle when that candle is loaded", () => {
    const midnight = Math.floor(Date.parse("2026-12-10T05:00:00Z") / 1000);
    const bars = minutes(midnight - 10 * 60, 40, (i) => (i === 10 ? 3796.12 : 3800));
    const marks = midnightLabels(bars);
    expect(marks.map((cmd) => cmd.p1)).toEqual([3796.12, 3796.12]);
    expect(marks.some((cmd) => cmd.text === "00:00")).toBe(true);
  });

  it("does not pin 00:00 to the oldest loaded candle of a short 1m chart", () => {
    // The phone chart around 18:08 UTC only had the last hour. That hour opens near 3728, not at midnight.
    const start = Math.floor(Date.parse("2026-12-10T17:22:00Z") / 1000);
    const bars = minutes(start, 50, (i) => (i === 0 ? 3727.845 : 3724));
    expect(midnightLabels(bars)).toEqual([]);
  });
});
