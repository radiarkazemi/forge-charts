import { describe, expect, it } from "vitest";
import { contentSlotsFor, sanitizeSplitEdges, splitHandles } from "@/features/chart/chart-layout-geometry";

describe("pane resize", () => {
  it("gives a 2-pane layout one border that sizes both windows", () => {
    expect(splitHandles("2h", [0.5])).toEqual([{ edge: 0, axis: "x", from: 0, to: 1 }]);
    expect(splitHandles("2v", [0.5])).toEqual([{ edge: 0, axis: "y", from: 0, to: 1 }]);
    const slots = contentSlotsFor("2h", [0.3]);
    expect(slots[0]).toMatchObject({ w: 0.3, h: 1 });
    expect(slots[1]).toMatchObject({ x: 0.3, w: 0.7, h: 1 });
  });

  it("sizes all three windows of a strip on the shared axis", () => {
    const slots = contentSlotsFor("3h", [0.2, 0.6]);
    expect(slots[0]!.w).toBeCloseTo(0.2);
    expect(slots[1]!.w).toBeCloseTo(0.4);
    expect(slots[2]!.w).toBeCloseTo(0.4);
    expect(splitHandles("3v", [1 / 3, 2 / 3]).map((handle) => handle.axis)).toEqual(["y", "y"]);
  });

  it("gives a 3-pane grid a width handle and a height handle", () => {
    const top = splitHandles("2-1", [0.4, 0.7]);
    expect(top).toEqual([
      { edge: 0, axis: "x", from: 0, to: 0.7 },
      { edge: 1, axis: "y", from: 0, to: 1 },
    ]);
    const slots = contentSlotsFor("2-1", [0.4, 0.7]);
    expect(slots[0]).toMatchObject({ x: 0, y: 0, w: 0.4, h: 0.7 });
    expect(slots[1]).toMatchObject({ x: 0.4, w: 0.6, h: 0.7 });
    expect(slots[2]!.h).toBeCloseTo(0.3);
    expect(slots[2]).toMatchObject({ x: 0, y: 0.7, w: 1 });

    const bottom = splitHandles("1-2", [0.25, 0.4]);
    expect(bottom[1]).toEqual({ edge: 0, axis: "x", from: 0.4, to: 1 });

    const left = splitHandles("3l", [0.6, 0.35]);
    expect(left[1]).toEqual({ edge: 1, axis: "y", from: 0.6, to: 1 });
    const right = splitHandles("3r", [0.45, 0.55]);
    expect(right[1]).toEqual({ edge: 1, axis: "y", from: 0, to: 0.45 });
  });

  it("keeps width and height independent so a grid can stay square", () => {
    expect(sanitizeSplitEdges("2-1", [0.5, 0.5])).toEqual([0.5, 0.5]);
    expect(sanitizeSplitEdges("4", [0.01, 0.99])[0]).toBeGreaterThanOrEqual(0.12);
    expect(sanitizeSplitEdges("4", [0.01, 0.99])[1]).toBeLessThanOrEqual(0.88);
    const slots = contentSlotsFor("4", [0.3, 0.8]);
    expect(slots).toHaveLength(4);
    expect(slots[0]).toMatchObject({ w: 0.3, h: 0.8 });
    expect(slots[3]).toMatchObject({ x: 0.3, y: 0.8, w: 0.7 });
    expect(slots[3]!.h).toBeCloseTo(0.2);
  });
});
