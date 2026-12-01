import { describe, expect, it } from "vitest";
import { ICT_TIME_DEFAULTS, ictAlignment, ictChartKind, ictClock, monthWeekBucket, nyWallToUtc } from "@/features/fractal-time/ict-time";

const utc = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000;

describe("ICT Time (Pine parity)", () => {
  it("buckets month weeks like Pine weekBucket", () => {
    expect(monthWeekBucket(utc(2026, 11, 2))).toBe(1);
    expect(monthWeekBucket(utc(2026, 11, 30))).toBe(5);
    expect(monthWeekBucket(utc(2026, 12, 1))).toBe(1);
    expect(monthWeekBucket(utc(2026, 12, 14))).toBe(3);
  });

  it("places 09:00 NY on the 17:00 grid", () => {
    const c = ictClock(utc(2026, 12, 1, 14, 0), true);
    expect(c.localMinute).toBe(540);
    expect([c.dayQ, c.block, c.h4Q, c.h1Q]).toEqual([3, 5, 1, 1]);
    expect(c.macro).toBe("NY 1");
    expect(c.weekQ).toBe(2);
  });

  it("rolls the trade date at 17:00 NY", () => {
    const before = ictClock(utc(2026, 12, 1, 21, 59), true);
    const after = ictClock(utc(2026, 12, 1, 22, 0), true);
    expect(after.tradeDate - before.tradeDate).toBe(86_400);
    expect(after.dayQ).toBe(1);
  });

  it("converts NY wall time across DST", () => {
    expect(nyWallToUtc(utc(2026, 7, 1), 8 * 60 + 50)).toBe(utc(2026, 7, 1, 12, 50));
    expect(nyWallToUtc(utc(2026, 12, 1), 8 * 60 + 50)).toBe(utc(2026, 12, 1, 13, 50));
  });

  it("matches the default Phase Match only inside NY 2 on Wed/Thu, W3+, H4 Q2", () => {
    const five = ictChartKind(300);
    // Thu 2026-11-19 is W4; 10:05 NY is NY 2 and the second hour of C5 (09:00–13:00).
    expect(ictAlignment(utc(2026, 11, 19, 15, 5), ICT_TIME_DEFAULTS, five).aligned).toBe(true);
    expect(ictAlignment(utc(2026, 11, 19, 14, 55), ICT_TIME_DEFAULTS, five).aligned).toBe(false);
    expect(ictAlignment(utc(2026, 11, 17, 15, 5), ICT_TIME_DEFAULTS, five).aligned).toBe(false);
    expect(ictAlignment(utc(2026, 11, 19, 15, 5), ICT_TIME_DEFAULTS, ictChartKind(900)).status).toBe("Data unavailable");
  });
});
