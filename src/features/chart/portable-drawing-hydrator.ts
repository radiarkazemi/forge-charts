import type { IChartWidgetApi, LineToolsAndGroupsState } from "../../../public/charting_library/charting_library";
import { resolvedDrawingSymbol } from "@/infrastructure/tradingview/local-save-load-adapter";

const applying = new WeakMap<IChartWidgetApi, { ids: Set<string>; until: number; symbol: string }>();
const switching = new WeakMap<IChartWidgetApi, number>();
const contexts = new WeakMap<IChartWidgetApi, number>();

export function markPortableDrawingContextChange(chart: IChartWidgetApi): void {
  switching.set(chart, Date.now() + 500);
  contexts.set(chart, (contexts.get(chart) ?? 0)+1);
}

/** Native hydration emits drawing events; never mirror them as fresh user drawings. */
export function isPortableDrawingRestore(chart: IChartWidgetApi | null | undefined, id: string, eventType?: string): boolean {
  if (!chart) return false;
  const entry = applying.get(chart);
  // A selected source being edited is a genuine user gesture, even if it is
  // also in the remote delta. Do not blanket-suppress unrelated source IDs.
  try {
    const selected = (chart as unknown as {selection?:()=>{allSources?:()=>string[]}}).selection?.().allSources?.() ?? [];
    if (eventType !== "create" && selected.map(String).includes(id)) return false;
  } catch { /* selection not exposed on older vendor builds */ }
  if (eventType === "remove" && (switching.get(chart) ?? 0) > Date.now()) return true;
  return Boolean(entry?.ids.has(id) && entry.until > Date.now());
}

/** Event-driven hydration; mobile may resolve history or the symbol much later than desktop. */
export function createPortableDrawingHydrator(input: {
  chart: () => IChartWidgetApi | null;
  load: (symbol: string) => LineToolsAndGroupsState | null;
  blocked: () => boolean;
  onApplyStart: () => void;
  onApplyEnd: () => void;
  afterApply?: () => void;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let running = false;
  let retryCount = 0;
  let last: { symbol: string; chart: IChartWidgetApi; signature: string } | null = null;
  const retries = [150, 300, 600, 1200, 2500, 5000];
  const retry = () => {
    if (disposed || retryCount >= retries.length) return;
    arm(retries[retryCount++]!);
  };
  const arm = (delay: number) => {
    if (disposed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; void run(); }, delay);
  };
  const request = (delay = 120) => { retryCount = 0; arm(delay); };
  const run = async () => {
    if (disposed) return;
    if (running || input.blocked()) { retry(); return; }
    const chart = input.chart();
    const symbol = chart ? resolvedDrawingSymbol(chart) : "";
    if (!chart || !symbol || (switching.get(chart) ?? 0) > Date.now()) { retry(); return; }
    const epoch = contexts.get(chart) ?? 0;
    let state: LineToolsAndGroupsState | null;
    try { state = input.load(symbol); } catch { retry(); return; }
    if (!state?.sources) return;
    let live: LineToolsAndGroupsState;
    try { live = chart.getLineToolsState(); } catch { retry(); return; }
    const signature = JSON.stringify([symbol, [...state.sources], [...state.groups]]);
    // Apply just changed sources, not a full remote snapshot. Unrelated local
    // drawing gestures remain untouched even while the native promise is pending.
    const delta = new Map([...state.sources].filter(([id, value]) => value == null
      ? live.sources?.get(id) != null
      : live.sources?.get(id) == null || JSON.stringify(live.sources.get(id)) !== JSON.stringify(value)));
    const sameGeneration = last?.chart === chart && last.symbol === symbol && last.signature === signature;
    if (sameGeneration) {
      for (const [id,value] of delta) {
        if (value != null && live.sources?.get(id) != null) delta.delete(id);
      }
    }
    if (!delta.size) { last = { chart, symbol, signature }; return; }
    if (input.blocked() || chart !== input.chart() || symbol !== resolvedDrawingSymbol(chart)) { retry(); return; }
    running = true;
    applying.set(chart, { ids: new Set([...delta.keys()].map(String)), until: Number.POSITIVE_INFINITY, symbol });
    input.onApplyStart();
    try {
      // Vendor API is async. A slow mobile history load can reject the first
      // request, or return before the shapes are visible: reconsider on retry.
      await chart.applyLineToolsState({ ...state, symbol, sources: delta });
      if (!disposed && chart === input.chart() && symbol === resolvedDrawingSymbol(chart) && epoch === (contexts.get(chart) ?? 0)) {
        last = { chart, symbol, signature };
        input.afterApply?.();
        // One verification cycle catches an incomplete vendor hydration.
        retry();
      } else if (!disposed) { last = null; request(); }
    } catch { last = null; retry(); }
    finally {
      running = false;
      const entry = applying.get(chart);
      if (entry) entry.until = Date.now() + 300;
      input.onApplyEnd();
    }
  };
  return {
    request,
    invalidate() { last = null; request(); },
    dispose() { disposed = true; if (timer !== undefined) clearTimeout(timer); },
  };
}
