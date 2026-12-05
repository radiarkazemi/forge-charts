import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import { detectCisd } from "../src/features/gold-forge/arrays";
import { detectGoldSignals, signalDrawCmds, signalRows } from "../src/features/gold-forge/signals";
import { detectGoldStructure, goldStructurePivot } from "../src/features/gold-forge/structure";
import {
  alignmentRow,
  goldFractalFrames,
  goldTimeDrawCmds,
  goldTimeRows,
  killZoneAt,
  profileTimeline,
} from "../src/features/gold-forge/time";

type Raw = number[][];

function conv(rows: Raw): OrcaBar[] {
  return rows.map(([time, open, high, low, close]) => ({ time: time!, open: open!, high: high!, low: low!, close: close! }));
}

const fx = JSON.parse(readFileSync(new URL("./fixtures/gold-signals-nov.json", import.meta.url), "utf8")) as {
  m5: Raw;
  h1: Raw;
  d1: Raw;
};
const m5 = conv(fx.m5);
const h1 = conv(fx.h1);
const d1 = conv(fx.d1);

function tehran(time: number): string {
  return new Date(time * 1000).toLocaleString("en-GB", {
    timeZone: "Asia/Tehran",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

describe("time and fractals", () => {
  it("pairs each execution timeframe with the handbook ITF and HTF", () => {
    expect(goldFractalFrames(60)).toMatchObject({ itf: { label: "15M" }, htf: { label: "4H" } });
    expect(goldFractalFrames(300)).toMatchObject({ itf: { label: "1H" }, htf: { label: "Daily" } });
    expect(goldFractalFrames(900)).toMatchObject({ itf: { label: "4H" }, htf: { label: "Weekly" } });
    expect(goldFractalFrames(3_600)).toMatchObject({ itf: { label: "Daily" }, htf: { label: "Monthly" } });
    expect(goldFractalFrames(4 * 3_600)).toBeNull();
  });

  it("reads the London and New York kill zones in New York time across daylight saving", () => {
    expect(killZoneAt(Date.UTC(2026, 10, 16, 7, 30) / 1000)).toBe("London");
    expect(killZoneAt(Date.UTC(2026, 6, 15, 6, 30) / 1000)).toBe("London");
    expect(killZoneAt(Date.UTC(2026, 10, 16, 13, 0) / 1000)).toBe("New York");
    expect(killZoneAt(Date.UTC(2026, 10, 16, 16, 0) / 1000)).toBeNull();
    expect(killZoneAt(Date.UTC(2026, 10, 14, 7, 30) / 1000)).toBeNull();
  });

  it("knows a profile only after the candle that changed it has closed", () => {
    const timeline = profileTimeline(h1, 3_600, "60");
    for (const cut of [120, 200, 300, 399]) {
      const known = h1.slice(0, cut);
      const at = known[known.length - 1]!.time + 3_600;
      expect(timeline.at(at)).toBe(detectGoldStructure(known, goldStructurePivot("60")).profile);
    }
  });

  it("draws the sessions and macros of the last two days, lighter than the standalone study", () => {
    const cmds = goldTimeDrawCmds(m5, 300);
    const boxes = cmds.filter((cmd) => cmd.kind === "rect");
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.length).toBeLessThanOrEqual(8);
    expect(boxes.every((cmd) => cmd.fill?.endsWith(",0.06)"))).toBe(true);
    expect(cmds.filter((cmd) => cmd.kind === "vline")).toHaveLength(8);
    expect(goldTimeDrawCmds(h1, 3_600)).toEqual([]);
  });

  it("fills the cycle, week, session, macro, and alignment rows", () => {
    const rows = goldTimeRows(m5, 300);
    expect(rows.map((row) => row.name)).toEqual(expect.arrayContaining(["Cycle", "Week", "Session"]));
    expect(rows.some((row) => row.name === "Macro" || row.name === "Next macro")).toBe(true);
    const row = alignmentRow(goldFractalFrames(300)!, 300, { htf: "Bearish", itf: "Bearish", ltf: "Bearish" });
    expect(row).toEqual({ name: "Alignment", value: "Daily Bearish · 1H Bearish · 5M Bearish", tone: "bear" });
    expect(alignmentRow(goldFractalFrames(300)!, 300, { htf: "Bullish", itf: "Bearish", ltf: null }).tone).toBe("muted");
  });
});

describe("signals on FOREXCOM gold 5m, Nov 13–19", () => {
  const itf = profileTimeline(h1, 3_600, "60");
  const htf = profileTimeline(d1, 86_400, "1D");
  const signals = detectGoldSignals(m5, "5", { chartSec: 300, itf, htf });

  it("finds the six short setups of that week", () => {
    expect(signals.map((s) => `${tehran(s.entryTime)} ${s.dir === 1 ? "Long" : "Short"} ${s.zone} ${s.swept} ${s.outcome}`)).toEqual([
      "13 Nov, 16:20 Short New York Swing High sl",
      "16 Nov, 12:55 Short London Swing High sl",
      "16 Nov, 15:30 Short New York Swing High sl",
      "17 Nov, 15:55 Short New York Swing High sl",
      "18 Nov, 18:00 Short New York London High time",
      "19 Nov, 12:10 Short London Swing High tp",
    ]);
    expect(signals.at(-1)).toMatchObject({ entry: 3732.315, targetName: "Asia Low", target: 3699.105 });
  });

  it("enters at a CISD close inside a kill zone, aligned with the ITF and not against the HTF", () => {
    const cisd = detectCisd(m5, goldStructurePivot("5"));
    const zones = new Set<string>();
    for (const signal of signals) {
      const level = cisd.find((item) => item.t1 === signal.entryTime && item.dir === signal.dir);
      expect(level).toBeTruthy();
      const bar = m5.find((item) => item.time === signal.entryTime)!;
      expect(signal.entry).toBe(bar.close);
      expect(killZoneAt(signal.entryTime)).toBe(signal.zone);
      expect(itf.at(signal.entryTime + 300)).toBe(signal.dir === 1 ? "Bullish" : "Bearish");
      expect(htf.at(signal.entryTime + 300)).not.toBe(signal.dir === 1 ? "Bearish" : "Bullish");
      if (signal.dir === -1) expect(signal.stop).toBeGreaterThan(level!.extreme);
      else expect(signal.stop).toBeLessThan(level!.extreme);
      const risk = Math.abs(signal.entry - signal.stop);
      expect(Math.abs(signal.target - signal.entry) / risk).toBeGreaterThanOrEqual(2 - 1e-9);
      const key = `${new Date(signal.entryTime * 1000).toISOString().slice(0, 10)}|${signal.zone}`;
      expect(zones.has(key)).toBe(false);
      zones.add(key);
    }
  });

  it("scores each trade by walking the candles after the entry", () => {
    for (const signal of signals) {
      const after = m5.filter((bar) => bar.time > signal.entryTime && (signal.exitTime == null || bar.time < signal.exitTime));
      for (const bar of after) {
        if (signal.dir === -1) {
          expect(bar.high).toBeLessThan(signal.stop);
          expect(bar.low).toBeGreaterThan(signal.target);
        } else {
          expect(bar.low).toBeGreaterThan(signal.stop);
          expect(bar.high).toBeLessThan(signal.target);
        }
      }
      if (signal.outcome === "sl") expect(signal.r).toBeCloseTo(-1, 6);
      if (signal.outcome === "tp") expect(signal.r).toBeGreaterThanOrEqual(2);
    }
  });

  it("does not open a second trade while one is still running", () => {
    for (let i = 1; i < signals.length; i += 1) {
      expect(signals[i]!.entryTime).toBeGreaterThanOrEqual(signals[i - 1]!.exitTime!);
    }
  });

  it("gives no signal without a higher-timeframe read or above 15M", () => {
    expect(detectGoldSignals(m5, "5", { chartSec: 300, itf: null, htf })).toEqual([]);
    expect(detectGoldSignals(m5, "60", { chartSec: 3_600, itf, htf })).toEqual([]);
  });

  it("draws the last three TP or SL trades as native short positions with a result tag", () => {
    const cmds = signalDrawCmds(signals);
    const positions = cmds.filter((cmd) => cmd.kind === "position");
    expect(positions).toHaveLength(3);
    for (const cmd of positions) {
      expect(cmd.dir).toBe(-1);
      expect(cmd.stopPrice!).toBeGreaterThan(cmd.p1);
      expect(cmd.profitPrice!).toBeLessThan(cmd.p1);
    }
    expect(cmds.filter((cmd) => cmd.kind === "label").map((cmd) => cmd.text)).toEqual([
      "Short · New York · Sweep Swing High · SL −1.0R",
      "Short · New York · Sweep Swing High · SL −1.0R",
      "Short · London · Sweep Swing High · TP +3.1R",
    ]);
  });

  it("draws only the open trade when the last three results are off", () => {
    expect(signalDrawCmds(signals, false)).toEqual([]);
    const open = [...signals.slice(0, -1), { ...signals.at(-1)!, outcome: "open" as const, exitTime: null, exitPrice: null }];
    expect(signalDrawCmds(open, false).filter((cmd) => cmd.kind === "position")).toHaveLength(1);
    expect(signalDrawCmds(open, true).filter((cmd) => cmd.kind === "position")).toHaveLength(4);
  });

  it("reports the latest signal, the last three results, and the win rate in the table", () => {
    const rows = signalRows(signals, 300);
    expect(rows[0]).toMatchObject({ name: "Signal", value: "Waiting · last Short TP +3.1R" });
    expect(rows[1]).toEqual({ name: "Last 3", value: "SL · SL · TP · 33% win", tone: "bear" });
    expect(rows[2]).toMatchObject({ name: "Record", value: "1 TP · 4 SL · 20% win · +0.3R" });
    expect(signalRows(signals, 300, false).map((row) => row.name)).toEqual(["Signal", "Record"]);
    const open = signalRows([{ ...signals.at(-1)!, outcome: "open", exitTime: null, exitPrice: null }], 300);
    expect(open[0]!.value).toBe("Short open · Entry 3732.32 · SL 3743.07 · TP 3699.11");
    expect(signalRows([], 3_600)[0]!.value).toBe("Use 1M to 15M");
  });
});
