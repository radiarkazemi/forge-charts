import { describe, expect, it } from "vitest";
import type { OrcaBar } from "@/features/pine/orca-runtime";
import { fractalSetup } from "@/features/gold-forge/fractal-setup";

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
    expect(row.value).toContain("5M Long entry");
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
    expect(row.value).toContain("Waiting");
  });
});
