import { describe, expect, it } from "vitest";
import type { OrcaBar } from "../src/features/pine/orca-runtime";
import {
  detectGoldStructure,
  goldStructurePivot,
  type StructureEvent,
} from "../src/features/gold-forge/structure";
import { aggregateSessionBars } from "../src/infrastructure/market-data/broker-session";

function series(rows: Array<[number, number, number]>, start = 1_700_000_000): OrcaBar[] {
  return rows.map(([high, low, close], index) => ({
    time: start + index * 300,
    open: close,
    high,
    low,
    close,
  }));
}

/**
 * Pivot width 2. The candle that closes through a swing sits outside that
 * swing's right-hand window, so the swing is already confirmed.
 * Low 100, high 180 broken upward, then higher low 150.
 */
function swingRows(tail: Array<[number, number, number]> = []): Array<[number, number, number]> {
  const rows: Array<[number, number, number]> = [];
  const push = (n: number, high: number, low: number, close: number) => {
    for (let i = 0; i < n; i += 1) rows.push([high, low, close]);
  };
  push(6, 120, 112, 116);
  rows.push([118, 100, 110]);
  push(6, 140, 130, 136);
  rows.push([180, 168, 174]);
  push(2, 170, 160, 166);
  rows.push([186, 172, 184]);
  push(4, 176, 164, 170);
  rows.push([168, 150, 160]);
  push(2, 172, 162, 168);
  for (const row of tail) rows.push(row);
  return rows;
}

function kinds(events: readonly StructureEvent[]): string[] {
  return events.map((event) => event.kind);
}

describe("Gold Forge structure", () => {
  it("picks one pivot width per timeframe", () => {
    expect(goldStructurePivot("1")).toBe(8);
    expect(goldStructurePivot("5")).toBe(5);
    expect(goldStructurePivot("15")).toBe(5);
    expect(goldStructurePivot("60")).toBe(5);
    expect(goldStructurePivot("240")).toBe(4);
    expect(goldStructurePivot("1D")).toBe(3);
  });

  it("marks BOS+ as continuation and MSS- as the shift that turns the profile bearish", () => {
    const result = detectGoldStructure(series(swingRows([[158, 140, 148]])), 2);
    expect(kinds(result.events)).toContain("BOS+");
    expect(kinds(result.events)).toContain("MSS-");
    const bos = result.events.find((event) => event.kind === "BOS+")!;
    const mss = result.events.find((event) => event.kind === "MSS-")!;
    expect(bos.price).toBe(180);
    expect(bos.t2).toBeGreaterThan(bos.t1);
    expect(mss.price).toBe(150);
    expect(mss.t2).toBeGreaterThan(bos.t2);
    expect(result.profile).toBe("Bearish");
  });

  it("keeps the bullish profile when a wick fails to close through the higher low", () => {
    const result = detectGoldStructure(series(swingRows([[168, 140, 160]])), 2);
    const failed = result.events.find((event) => event.kind === "False MSS-");
    expect(failed?.reason).toBe("wick");
    expect(failed?.price).toBe(150);
    expect(kinds(result.events)).not.toContain("MSS-");
    expect(result.profile).toBe("Bullish");
  });

  it("reverts the profile when an MSS is reclaimed before a continuation BOS", () => {
    const rows = swingRows([
      [158, 140, 148],
      [164, 152, 156],
    ]);
    const result = detectGoldStructure(series(rows), 2);
    const mss = result.events.find((event) => event.kind === "MSS-")!;
    const failed = result.events.find((event) => event.reason === "reclaim");
    expect(mss.price).toBe(150);
    expect(failed?.kind).toBe("False MSS-");
    expect(failed!.t2).toBeGreaterThan(mss.t2);
    expect(result.profile).toBe("Bullish");
  });

  it("keeps a bearish profile after MSS- once a BOS- confirms it", () => {
    const rows = swingRows([
      [158, 140, 148],
      [150, 142, 146],
      [148, 140, 144],
      [146, 138, 142],
      [120, 100, 110],
      [130, 112, 122],
      [128, 114, 120],
      [110, 96, 98],
    ]);
    const result = detectGoldStructure(series(rows), 2);
    expect(kinds(result.events)).toContain("BOS-");
    expect(result.events.some((event) => event.reason === "reclaim")).toBe(false);
    expect(result.profile).toBe("Bearish");
  });
});

describe("live gold structure", () => {
  async function load(interval: string, timeframe: string, limit: number): Promise<OrcaBar[]> {
    const url =
      `https://forgechart.ir/crypto-chart/history?symbol=xauusd&interval=${interval}` +
      `&timeframe=${timeframe}&group=1&limit=${limit}`;
    const response = await fetch(url);
    expect(response.ok).toBe(true);
    const body = (await response.json()) as { bars?: number[][] };
    return (body.bars ?? [])
      .map((row) => ({
        time: Number(row[0]) > 1e12 ? Math.floor(Number(row[0]) / 1000) : Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
      }))
      .filter((bar) => [bar.time, bar.high, bar.low, bar.close].every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
  }

  function assertRealSwings(bars: readonly OrcaBar[], events: readonly StructureEvent[]): void {
    const byTime = new Map(bars.map((bar) => [bar.time, bar]));
    for (const event of events) {
      const swing = byTime.get(event.t1);
      const broke = byTime.get(event.t2);
      expect(swing).toBeTruthy();
      expect(broke).toBeTruthy();
      const up = event.kind.endsWith("+");
      if (up) expect(swing!.high).toBe(event.price);
      else expect(swing!.low).toBe(event.price);
      if (event.reason === "wick") {
        if (up) {
          expect(broke!.high).toBeGreaterThan(event.price);
          expect(broke!.close).toBeLessThanOrEqual(event.price);
        } else {
          expect(broke!.low).toBeLessThan(event.price);
          expect(broke!.close).toBeGreaterThanOrEqual(event.price);
        }
      } else if (event.reason === "reclaim") {
        if (up) expect(broke!.close).toBeLessThan(event.price);
        else expect(broke!.close).toBeGreaterThan(event.price);
      } else if (up) {
        expect(broke!.close).toBeGreaterThan(event.price);
      } else {
        expect(broke!.close).toBeLessThan(event.price);
      }
    }
  }

  it("matches 1H swings and reports a bullish or bearish profile", async () => {
    const bars = await load("60", "1h", 900);
    expect(bars.length).toBeGreaterThan(200);
    const result = detectGoldStructure(bars, goldStructurePivot("60"));
    expect(result.events.some((event) => event.kind.startsWith("BOS"))).toBe(true);
    expect(result.events.some((event) => event.kind.startsWith("MSS"))).toBe(true);
    assertRealSwings(bars, result.events);
    expect(result.profile === "Bullish" || result.profile === "Bearish").toBe(true);
    const last = result.events[result.events.length - 1]!;
    console.log(
      `1H profile ${result.profile} last ${last.kind} @ ${last.price} events ${result.events.length}`,
    );
  }, 30_000);

  it("uses the 4H session candles, not the clock buckets", async () => {
    const hourly = await load("60", "1h", 900);
    const session = aggregateSessionBars(
      hourly.map((bar) => ({ ...bar, volume: 0 })),
      4 * 3600,
      18,
    );
    const result = detectGoldStructure(session, goldStructurePivot("240"));
    expect(goldStructurePivot("240")).toBe(4);
    expect(result.events.length).toBeGreaterThan(0);
    assertRealSwings(session, result.events);
    expect(result.profile === "Bullish" || result.profile === "Bearish").toBe(true);
    console.log(`4H profile ${result.profile} events ${result.events.length}`);
  }, 30_000);
});
