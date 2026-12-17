/**
 * Ctrl+S on the chart library opens "Save New Chart Layout" until the library
 * knows the chart already has an id. The layout the user named is that chart.
 */

interface WatchedValue {
  setValue(value: unknown): void;
  value(): unknown;
}

interface ChartMeta {
  id?: WatchedValue;
  name?: WatchedValue;
  uid?: WatchedValue;
}

export function isChartSaveShortcut(event: {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
}): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === "s";
}

export function isTextEntryTarget(target: EventTarget | null): boolean {
  const element = globalThis.HTMLElement;
  if (!element || !(target instanceof element)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

/** Tell the chart library this layout is already saved, so Ctrl+S updates it. */
export function stampLibraryLayout(win: Window | null, id: string | number, name: string): boolean {
  if (!win || id === "" || id == null) return false;
  const saver = (win as { saver?: { _chartWidgetCollection?: { metaInfo?: ChartMeta } } }).saver;
  const meta = saver?._chartWidgetCollection?.metaInfo;
  if (!meta?.id || typeof meta.id.setValue !== "function") return false;
  meta.id.setValue(id);
  meta.uid?.setValue?.(String(id));
  const title = name.trim();
  if (title) meta.name?.setValue?.(title);
  try {
    return meta.id.value() != null;
  } catch {
    return true;
  }
}
