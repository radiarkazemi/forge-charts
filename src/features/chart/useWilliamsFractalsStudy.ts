import type { ChartController } from "./chart-controller";
import { usePaintedStudy } from "./usePaintedStudy";
import {
  detectWilliamsFractals,
  FRACTAL_DEFAULTS,
  fractalDrawCmds,
  paintFractal,
  type FractalInputs,
} from "@/features/fractal/runtime";
import {
  WILLIAMS_FRACTALS_DEFAULTS,
  WILLIAMS_STYLE_DOWN,
  WILLIAMS_STYLE_UP,
} from "./williams-fractals-indicator";
import { applyTransparency, readStylePlot } from "./study-style-plots";

function inputMap(api: { getInputValues?: () => ReadonlyArray<{ id?: string; value?: unknown }> }): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const item of api.getInputValues?.() ?? []) map.set(String(item.id), item.value);
  return map;
}

export function useWilliamsFractalsStudy(chart: ChartController | null): void {
  usePaintedStudy(chart, {
    logName: "williams-fractals",
    matchStudy: (name) => /williams\s*fractals?/i.test(name) || /WilliamsFractals@/i.test(name),
    readInputs: (api): FractalInputs => {
      const map = inputMap(api);
      const raw = Number(map.get("periods"));
      const periods = Number.isFinite(raw)
        ? Math.max(2, Math.min(20, Math.floor(raw)))
        : WILLIAMS_FRACTALS_DEFAULTS.periods;
      const up = readStylePlot(api, WILLIAMS_STYLE_UP, {
        color: "#009688",
        visible: true,
        transparency: 0,
        linewidth: 2,
        linestyle: 0,
      });
      const down = readStylePlot(api, WILLIAMS_STYLE_DOWN, {
        color: "#F44336",
        visible: true,
        transparency: 0,
        linewidth: 2,
        linestyle: 0,
      });
      return {
        ...FRACTAL_DEFAULTS,
        periods,
        smartScales: false,
        scalesText: String(periods),
        displayMode: 3,
        offsetAtr: 0,
        showHighs: up.visible,
        showLows: down.visible,
        highColor: applyTransparency(up.color, up.transparency),
        lowColor: applyTransparency(down.color, down.transparency),
        fontSize: 11,
        maxMarkers: 500,
      };
    },
    minBars: (inputs) => inputs.periods * 2 + 1,
    compute: (bars, inputs) => {
      const cmds = fractalDrawCmds(bars, detectWilliamsFractals(bars, inputs.periods), inputs);
      const tail = cmds.slice(-3).map((cmd) => cmd.kind === "triangle" ? `triangle:${cmd.points.map(p => `${p.time}:${p.price}`).join(",")}:${cmd.color}` : `${cmd.kind}:${cmd.t1}:${cmd.p1}`).join(";");
      return { cmds, fingerprint: `${cmds.length}|${tail}` };
    },
    paint: (active, cmds, ownerStudyId) =>
      paintFractal(active, cmds as Parameters<typeof paintFractal>[1], { ownerStudyId }),
  });
}
