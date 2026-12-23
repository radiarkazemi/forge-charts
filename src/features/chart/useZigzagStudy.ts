import type { ChartController } from "./chart-controller";
import { usePaintedStudy } from "./usePaintedStudy";
import { automaticZigzagInputs, paintZigzag, zigzagDrawCmds } from "@/features/zigzag/runtime";

/** Ignore saved/manual Zigzag inputs. Configuration is automatic for the chart. */
export function computeAutomaticZigzag(bars: Parameters<typeof zigzagDrawCmds>[0]) {
  const cmds = zigzagDrawCmds(bars, automaticZigzagInputs(bars));
  // Every endpoint participates, including the live leg's changing p2.
  return { cmds, fingerprint: JSON.stringify(cmds) };
}

export function useZigzagStudy(chart: ChartController | null): void {
  usePaintedStudy(chart, {
    logName: "zigzag",
    matchStudy: (name) => /zig\s*zag/i.test(name) || /Zigzag@/i.test(name),
    readInputs: () => ({}),
    minBars: () => 5,
    compute: computeAutomaticZigzag,
    paint: (active, cmds, ownerStudyId) =>
      paintZigzag(active, cmds as Parameters<typeof paintZigzag>[1], { ownerStudyId }),
  });
}
