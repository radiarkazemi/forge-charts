import { describe, expect, it } from "vitest";
import type { DrawCmd, OrcaBar } from "@/features/pine/orca-runtime";
import { separateGoldText } from "@/features/gold-forge/label-slots";

function bars(): OrcaBar[] {
  return Array.from({ length: 40 }, (_, index) => ({
    time: 1_700_000_000 + index * 300,
    open: 100,
    high: 110,
    low: 90,
    close: 100,
  }));
}

describe("Gold Forge label spacing", () => {
  it("stacks names that share a price so each one can be read", () => {
    const last = bars().at(-1)!.time;
    const labels: DrawCmd[] = [
      { kind: "label", t1: last, p1: 100, color: "#2962FF", text: "IRL" },
      { kind: "label", t1: last, p1: 100, color: "#2962FF", text: "CISD+" },
      { kind: "label", t1: last, p1: 100.2, color: "#F23645", text: "OB−" },
    ];
    separateGoldText([labels], bars());
    const prices = labels.map((cmd) => cmd.p1).sort((a, b) => a - b);
    expect(prices[1]! - prices[0]!).toBeGreaterThanOrEqual(0.9);
    expect(prices[2]! - prices[1]!).toBeGreaterThanOrEqual(0.9);
    expect(labels.map((cmd) => cmd.text).sort()).toEqual(["CISD+", "IRL", "OB−"]);
  });

  it("keeps a level line in place and moves only its name", () => {
    const series = bars();
    const last = series.at(-1)!.time;
    const lines: DrawCmd[] = [
      { kind: "line", t1: series[0]!.time, p1: 110, t2: last, p2: 110, color: "#2962FF", text: "ERL+", hAlign: "right" },
      { kind: "line", t1: series[0]!.time, p1: 110, t2: last, p2: 110, color: "#9598A1", text: "1", hAlign: "right" },
    ];
    separateGoldText([lines], series);
    expect(lines[0]!.p1).toBe(110);
    expect(lines[0]!.text).toBeUndefined();
    expect(lines[1]!.p1).toBe(110);
    const names = lines.filter((cmd) => cmd.kind === "label").map((cmd) => cmd.text).sort();
    expect(names).toEqual(["1", "ERL+"]);
    const erl = lines.find((cmd) => cmd.text === "ERL+");
    const one = lines.find((cmd) => cmd.text === "1");
    expect(erl!.p1).not.toBe(one!.p1);
  });

  it("leaves an entry arrow where the setup is and moves the name beside it", () => {
    const last = bars().at(-1)!.time;
    const cmds: DrawCmd[] = [
      { kind: "arrow", t1: last, p1: 100, color: "#2962FF", dir: 1, text: "Entry" },
      { kind: "label", t1: last, p1: 100, color: "#2962FF", text: "IRL" },
    ];
    separateGoldText([cmds], bars());
    expect(cmds[0]!.p1).toBe(100);
    expect(cmds[0]!.text).toBe("Entry");
    expect(Math.abs(cmds[1]!.p1 - 100)).toBeGreaterThanOrEqual(0.9);
  });
});
