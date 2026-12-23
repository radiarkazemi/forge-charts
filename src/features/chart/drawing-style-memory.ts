/** Per-widget drawing style memory. A new drawing consumes a preset;
 * only a selected, editable user drawing can change that preset. */
import type { KeyValueStorage } from "@/application";
import type { IChartingLibraryWidget } from "@/infrastructure/tradingview";
import { readDrawingStyles, writeDrawingStyle } from "@/infrastructure/tradingview/drawing-styles";
import { resolvedDrawingSymbol } from "@/infrastructure/tradingview/local-save-load-adapter";
import { defaultFillStyle, isFilledTool, isUserStyleDrawing, lineStrokeWrites, overridesFor, readToolStyles, sameToolStyle, shapeProperties, shapeUsesLineColor, strokeColor, styleFromProperties, toolKey, toolStyleFor, writeToolStyle, type ToolStyle } from "@/infrastructure/tradingview/tool-styles";

export function createDrawingStyleMemory(widget: IChartingLibraryWidget, storage: KeyValueStorage, isCancelled: () => boolean = () => false) {
  const rememberShapeStyle = (sourceId: string, user = false, props?: Record<string, unknown>) => {
    if (!widget) return;
    try {
      const chart = widget.activeChart();
      const shape = chart.getShapeById(sourceId as never);
      if (!isUserStyleDrawing(shape)) return;
      const read = props ?? (shape.getProperties() as Record<string, unknown>);
      let symbol = "";
      try {
        symbol = resolvedDrawingSymbol(chart);
      } catch {
        symbol = chart.symbol();
      }
      writeDrawingStyle(storage, sourceId, symbol, read ?? {}, { user });
    } catch {
      /* the shape was removed before its style could be read */
    }
  };
  const toolOf = (sourceId: string): string => {
    try {
      const info = widget
        ?.activeChart()
        .getAllShapes()
        .find((shape: { id?: unknown; name?: unknown }) => String(shape.id) === sourceId);
      return String(info?.name ?? "");
    } catch {
      return "";
    }
  };
  const gestures = new Map<string, { origin: ToolStyle | null; latest: ToolStyle; at: number }>();
  const gestureTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const heldStyles = new Map<string, { style: ToolStyle; previous: ToolStyle | null; until: number }>();
  const applyingStyles = new Set<string>();
  const putStyle = (sourceId: string, style: ToolStyle, previous?: ToolStyle | null) => {
    const existing = heldStyles.get(sourceId);
    heldStyles.set(sourceId, {
      style,
      previous: previous === undefined ? (existing?.previous ?? null) : previous,
      until: Date.now() + 2_000,
    });
    applyingStyles.add(sourceId);
    try {
      const shape = widget?.activeChart().getShapeById(sourceId as never);
      const current = (shape?.getProperties() ?? {}) as Record<string, unknown>;
      const stroke = strokeColor(style);
      if (!shape || !isUserStyleDrawing(shape)) return;
      if (stroke && shapeUsesLineColor(current)) {
        const width = style.linewidth ?? (typeof current.linewidth === "number" ? current.linewidth : 1);
        const [bump, restore] = lineStrokeWrites(stroke, width);
        shape.setProperties(bump);
        shape.setProperties(restore);
      } else {
        shape?.setProperties(shapeProperties(style, current));
      }
    } catch {
      /* shape is not on this chart yet */
    } finally {
      applyingStyles.delete(sourceId);
    }
  };
  // The library applies its template after the shape exists. Put the
  // saved color back until that template stops winning.
  const keepStyle = (sourceId: string, style: ToolStyle) => {
    putStyle(sourceId, style);
    for (const delay of [120, 400, 900, 1_800]) {
      globalThis.setTimeout(() => {
        if (isCancelled() || !widget) return;
        const held = heldStyles.get(sourceId);
        if (!held || !sameToolStyle(held.style, style)) return;
        try {
          const again = styleFromProperties(
            (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
              string,
              unknown
            >,
          );
          if (again && !sameToolStyle(again, style)) putStyle(sourceId, style);
        } catch {
          /* the shape was removed */
        }
      }, delay);
    }
  };
  // The picker writes the color, then the library puts the factory
  // color back. Keep the color from this gesture and write it again.
  const captureToolColor = (sourceId: string, fromCreate = false, attempt = 0) => {
    if (isCancelled() || !widget || applyingStyles.has(sourceId)) return;
    const tool = toolOf(sourceId);
    if (fromCreate && !tool && attempt < 6) {
      const chart = widget.activeChart();
      const symbol = resolvedDrawingSymbol(chart);
      globalThis.setTimeout(() => {
        if (!isCancelled() && widget.activeChart() === chart && resolvedDrawingSymbol(chart) === symbol) captureToolColor(sourceId, true, attempt + 1);
      }, 40 * (attempt + 1));
      return;
    }
    let props: Record<string, unknown> = {};
    try {
      const chart = widget.activeChart();
      const shape = chart.getShapeById(sourceId as never);
      if (!isUserStyleDrawing(shape)) return;
      if (!fromCreate) {
        const selected = (chart as { selection?: () => { allSources?: () => readonly string[] } }).selection?.().allSources?.();
        // Restores, study shapes and edits of other drawings are not picker gestures.
        if (selected && !selected.some((id) => String(id) === sourceId)) return;
      }
      props = (shape.getProperties() ?? {}) as Record<string, unknown>;
    } catch {
      return;
    }
    const now = styleFromProperties(props, Date.now());
    const saved = tool ? toolStyleFor(readToolStyles(storage), tool) : null;
    const held = heldStyles.get(sourceId);
    if (
      held &&
      now &&
      Date.now() < held.until &&
      !sameToolStyle(now, held.style) &&
      held.previous &&
      sameToolStyle(now, held.previous)
    ) {
      keepStyle(sourceId, held.style);
      return;
    }
    if (fromCreate && tool) {
      if (toolKey(tool) === "fibretracement") return;
      const want = saved ?? (isFilledTool(tool) ? defaultFillStyle(Date.now()) : null);
      const desired = want ? { ...now, ...want } : now;
      if (desired) {
        rememberShapeStyle(sourceId, true, shapeProperties(desired, props));
        if (want) {
          applyingStyles.add(sourceId);
          try { widget.applyOverrides(overridesFor(tool, want)); } catch { /* older library */ }
          finally { applyingStyles.delete(sourceId); }
          // Even if the first properties already match, a vendor
          // template can arrive later. Store this shape's desired style.
          keepStyle(sourceId, desired);
          const heldNow = heldStyles.get(sourceId);
          if (heldNow) heldStyles.set(sourceId, { ...heldNow, previous: now });
        }
      }
      // Creation is not a user style edit. Never replace the saved
      // tool default with a factory template or an indicator's style.
      return;
    }
    if (!now || !tool || toolKey(tool) === "fibretracement") return;
    const gesture = gestures.get(sourceId);
    const fresh = !gesture || Date.now() - gesture.at > 900;
    if (
      !fresh &&
      gesture &&
      sameToolStyle(now, gesture.origin) &&
      !sameToolStyle(gesture.latest, gesture.origin)
    ) {
      putStyle(sourceId, gesture.latest);
      return;
    }
    const previousShape = readDrawingStyles(storage)[sourceId];
    const previousStyle = previousShape ? styleFromProperties(previousShape.props) : null;
    if (previousStyle && sameToolStyle(now, previousStyle)) return;
    const origin = fresh ? (previousShape ? styleFromProperties(previousShape.props) : saved ?? now) : gesture?.origin ?? now;
    const latest = now;
    // Do not let a pending creation retry overwrite a newer explicit edit.
    heldStyles.delete(sourceId);
    gestures.set(sourceId, { origin, latest, at: Date.now() });
    const colorChanged = Boolean(
      latest.color &&
        ((gesture && gesture.latest.color !== latest.color) ||
          (fresh && saved?.color != null && saved.color !== latest.color)),
    );
    if (shapeUsesLineColor(props) && colorChanged) putStyle(sourceId, latest);
    // Commit before the next drawing can be created, not after a timer.
    const bodyNow = shapeProperties(latest, props);
    rememberShapeStyle(sourceId, true, bodyNow);
    const storedNow = writeToolStyle(storage, tool, bodyNow, Date.now());
    if (storedNow) {
      applyingStyles.add(sourceId);
      try { widget.applyOverrides(overridesFor(tool, storedNow)); } catch { /* older library */ }
      finally { applyingStyles.delete(sourceId); }
    }
    globalThis.clearTimeout(gestureTimers.get(sourceId));
    gestureTimers.set(
      sourceId,
      globalThis.setTimeout(() => {
      gestureTimers.delete(sourceId);
      const current = gestures.get(sourceId);
      if (isCancelled() || !current || !widget) return;
      let live: Record<string, unknown> | undefined;
      try {
        live = (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
          string,
          unknown
        >;
      } catch {
        live = undefined;
      }
      const body = shapeProperties(current.latest, live);
      rememberShapeStyle(sourceId, true, body);
      globalThis.setTimeout(() => {
        if (isCancelled() || !widget || gestures.get(sourceId) !== current) return;
        try {
          const again = styleFromProperties(
            (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
              string,
              unknown
            >,
          );
          if (again && !sameToolStyle(again, current.latest)) putStyle(sourceId, current.latest);
        } catch {
          /* the shape was removed */
        }
      }, 180);
    }, 160),
    );
  };

  return { rememberShapeStyle, toolOf, gestures, gestureTimers, heldStyles, applyingStyles, putStyle, captureToolColor };
}
