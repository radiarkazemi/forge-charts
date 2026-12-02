import type { ChartController } from "./chart-controller";
import { usePaintedStudy } from "./usePaintedStudy";
import {
  paintZigzag,
  ZIGZAG_DEFAULTS,
  zigzagDrawCmds,
  type ZigzagInputs,
} from "@/features/zigzag/runtime";
import { ZIGZAG_STUDY_DEFAULTS, ZIGZAG_STYLE_LINE } from "./zigzag-indicator";
import { applyTransparency, readStylePlot } from "./study-style-plots";

function inputMap(api: { getInputValues?: () => ReadonlyArray<{ id?: string; value?: unknown }> }): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const item of api.getInputValues?.() ?? []) map.set(String(item.id), item.value);
  return map;
}

function readBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "1") return true;
    if (text === "false" || text === "0") return false;
  }
  return fallback;
}

export function useZigzagStudy(chart: ChartController | null): void {
  usePaintedStudy(chart, {
    logName: "zigzag",
    matchStudy: (name) => /zig\s*zag/i.test(name) || /Zigzag@/i.test(name),
    readInputs: (api): ZigzagInputs => {
      const map = inputMap(api);
      const deviation = Number(map.get("deviation"));
      const depth = Number(map.get("depth"));
      const mode = String(map.get("priceDiff") ?? ZIGZAG_STUDY_DEFAULTS.priceDiff);
      const line = readStylePlot(api, ZIGZAG_STYLE_LINE, {
        color: ZIGZAG_DEFAULTS.lineColor,
        visible: true,
        transparency: 0,
        linewidth: 2,
        linestyle: 0,
      });
      return {
        deviationPct: Number.isFinite(deviation)
          ? Math.max(0.00001, Math.min(100, deviation))
          : ZIGZAG_DEFAULTS.deviationPct,
        depth: Number.isFinite(depth) ? Math.max(2, Math.min(100, Math.floor(depth))) : ZIGZAG_DEFAULTS.depth,
        project: readBool(map.get("project"), ZIGZAG_DEFAULTS.project),
        showPrice: readBool(map.get("showPrice"), ZIGZAG_DEFAULTS.showPrice),
        showVolume: readBool(map.get("showVolume"), ZIGZAG_DEFAULTS.showVolume),
        showChange: readBool(map.get("showChange"), ZIGZAG_DEFAULTS.showChange),
        changeMode: /percent/i.test(mode) ? "Percent" : "Absolute",
        lineColor: applyTransparency(line.color, line.transparency),
        lineWidth: line.linewidth > 0 ? line.linewidth : ZIGZAG_DEFAULTS.lineWidth,
      };
    },
    minBars: (inputs) => Math.max(5, inputs.depth + 1),
    compute: (bars, inputs) => {
      const cmds = zigzagDrawCmds(bars, inputs);
      const tail = cmds.slice(-2).map((cmd) =>
        cmd.kind === "line" ? `L:${cmd.t1}:${cmd.p1}:${cmd.t2}:${cmd.dashed}` : `T:${cmd.t1}:${cmd.text}`,
      );
      return { cmds, fingerprint: `${cmds.length}|${tail.join(";")}` };
    },
    paint: (active, cmds, ownerStudyId) =>
      paintZigzag(active, cmds as Parameters<typeof paintZigzag>[1], { ownerStudyId }),
  });
}
