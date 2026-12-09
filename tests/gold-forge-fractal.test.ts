import { describe, expect, it } from "vitest";
import type { OrcaBar } from "@/features/pine/orca-runtime";
import { chooseEntryPlace, chooseTargetPlace, fractalSetup, type PricePlace } from "@/features/gold-forge/fractal-setup";
import { goldEntryFrames } from "@/features/gold-forge/time";

function flat(time: number, price: number): OrcaBar {
  return { time, open: price, high: price + 1, low: price - 1, close: price };
}

/** Pivot width 5 on a 5-minute chart: a low, a high, then a pullback into the internal band. */
function bullishPullback(): OrcaBar[] {
  const bars: OrcaBar[] = [];
  let time = 1_700_000_000;
  const push = (price: number, count: number) => {
    for (let i = 0; i < count; i += 1) {
      bars.push(flat(time, price));
      time += 300;
    }
  };
  push(4200, 8);
  bars.push({ time, open: 4180, high: 4185, low: 4100, close: 4120 });
  time += 300;
  push(4180, 8);
  bars.push({ time, open: 4240, high: 4300, low: 4230, close: 4280 });
  time += 300;
  push(4260, 6);
  bars.push({ time, open: 4200, high: 4210, low: 4155, close: 4168 });
  return bars;
}

describe("Gold Forge fractals", () => {
  it("marks external and internal liquidity and an entry while the pullback is forming", () => {
    const { cmds, row } = fractalSetup(
      { label: "5M", resolution: "5", bars: bullishPullback() },
      [],
    );
    expect(cmds.some((cmd) => cmd.text === "ERL+")).toBe(true);
    expect(cmds.some((cmd) => cmd.text === "ERL−")).toBe(true);
    expect(cmds.some((cmd) => cmd.text === "IRL")).toBe(true);
    const entry = cmds.find((cmd) => cmd.kind === "arrow");
    expect(entry?.text).toBe("Entry");
    expect(entry?.dir).toBe(1);
    const tp = cmds.find((cmd) => cmd.kind === "line" && (cmd.text ?? "").startsWith("TP"));
    const eq = cmds.find((cmd) => cmd.text === "EQ");
    expect(tp?.kind).toBe("line");
    expect(eq?.kind).toBe("line");
    expect(eq!.p1).toBeGreaterThan(entry!.p1);
    expect(tp!.p1).toBeGreaterThan(eq!.p1);
    expect(row.value).toContain("5M Long entry · TP ");
    expect(row.tone).toBe("bull");
  });

  it("keeps the liquidity and drops the entry after a close through the other side", () => {
    const bars = bullishPullback();
    const last = bars[bars.length - 1]!;
    bars.push({
      time: last.time + 300,
      open: 4120,
      high: 4130,
      low: 4080,
      close: 4090,
    });
    const { cmds, row } = fractalSetup({ label: "5M", resolution: "5", bars }, []);
    expect(cmds.some((cmd) => cmd.text === "ERL+")).toBe(true);
    expect(cmds.some((cmd) => cmd.kind === "arrow")).toBe(false);
    expect(cmds.some((cmd) => (cmd.text ?? "").startsWith("TP"))).toBe(false);
    expect(row.value).toContain("Waiting");
  });

  it("keeps 5M and 15M entries when the 1M candles have already closed through", () => {
    const chart = Array.from({ length: 30 }, (_, index) => flat(1_700_000_000 + index * 60, 4000));
    const { cmds, row } = fractalSetup(
      { label: "1M", resolution: "1", bars: chart },
      [
        { label: "5M", resolution: "5", bars: bullishPullback(), chartBars: chart, ownEntry: true },
        { label: "15M", resolution: "15", bars: bullishPullback(), chartBars: chart, ownEntry: true },
      ],
    );
    expect(cmds.filter((cmd) => cmd.kind === "arrow").map((cmd) => cmd.text)).toEqual(["5M Entry", "15M Entry"]);
    expect(cmds.some((cmd) => (cmd.text ?? "").startsWith("5M TP"))).toBe(true);
    expect(cmds.some((cmd) => cmd.text === "15M EQ")).toBe(true);
    expect(row.value).toContain("5M Long entry");
    expect(row.value).toContain("15M Long entry");
  });
});

describe("entry context", () => {
  const band = { lo: 100, hi: 110 };
  const places: PricePlace[] = [
    { price: 104, name: "PDL", side: "low", rank: 70 },
    { price: 108, name: "Low", side: "low", rank: 45 },
    { price: 130, name: "PDH", side: "high", rank: 70 },
    { price: 160, name: "High", side: "high", rank: 45 },
  ];

  it("puts the entry on the important floor inside the internal band", () => {
    expect(chooseEntryPlace(true, band, 80, places)?.name).toBe("PDL");
    expect(chooseEntryPlace(false, { lo: 150, hi: 165 }, 80, places)?.name).toBe("High");
  });

  it("aims the take profit at the nearer liquidity ceiling", () => {
    const target = chooseTargetPlace(true, 104, 180, places);
    expect(target).toEqual({ price: 130, name: "PDH" });
  });

  it("keeps the external liquidity when nothing sits in front of it", () => {
    expect(chooseTargetPlace(true, 104, 120, [])).toEqual({ price: 120, name: "ERL+" });
  });
});

describe("entry timeframes", () => {
  it("adds 5M and 15M beside a 1M chart", () => {
    expect(goldEntryFrames(60).map((frame) => frame.label)).toEqual(["5M", "15M"]);
    expect(goldEntryFrames(5 * 60).map((frame) => frame.label)).toEqual(["15M"]);
    expect(goldEntryFrames(15 * 60).map((frame) => frame.label)).toEqual(["5M"]);
  });
});
