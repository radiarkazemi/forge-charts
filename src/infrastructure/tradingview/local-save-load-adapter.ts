import { productRestoreWithoutVip, preserveVipStudies, containsVipStudy, siteChartAutosaveKey } from "@/features/chart/indicator-study-actions";
import { isDevSite } from "@/dev-site";
import type { KeyValueStorage } from "@/application";
import { markProfileFieldDirty } from "@/application/profile-dirty";
import type {
  ChartData,
  ChartMetaInfo,
  ChartTemplate,
  ChartTemplateContent,
  IExternalSaveLoadAdapter,
  LineToolsAndGroupsLoadRequestContext,
  LineToolsAndGroupsLoadRequestType,
  LineToolsAndGroupsState,
  StudyTemplateData,
  StudyTemplateMetaInfo,
} from "./types";
import { drawingTemplateStyleOnly } from "./drawing-template";
import { packLibrarySessionJson } from "./pack-session";

const KEYS = {
  charts: "forge.tv.charts",
  studyTemplates: "forge.tv.studyTemplates",
  drawingTemplates: "forge.tv.drawingTemplates",
  chartTemplates: "forge.tv.chartTemplates",
  lineTools: "forge.tv.lineTools",
} as const;

type DrawingTemplates = Record<string, Record<string, string>>;
type ChartTemplates = Record<string, ChartTemplateContent>;

/** JSON-friendly shape of `LineToolsAndGroupsState` (which uses `Map`s). */
interface SerializedLineTools {
  sources: Array<[string, unknown]> | null;
  groups: Array<[string, unknown]>;
  symbol?: string;
  sourceVersions?: Record<string, number>;
  sourceRevives?: Record<string, number>;
}

type LineToolStore = Record<string, SerializedLineTools>;

/** Broker + ticker, so FOREXCOM:XAUUSD does not mix with OANDA:XAUUSD. */
export function drawingSymbolKey(symbol: string | null | undefined): string {
  return (symbol ?? "").trim().toUpperCase();
}

function symbolBucket(symbol: string): string {
  return `symbol::${drawingSymbolKey(symbol)}`;
}

function exchangeOf(symbol: string): string {
  const key = drawingSymbolKey(symbol);
  const colon = key.lastIndexOf(":");
  return colon > 0 ? key.slice(0, colon) : "";
}

function tickerOf(symbol: string): string {
  const key = drawingSymbolKey(symbol);
  const colon = key.lastIndexOf(":");
  return colon >= 0 ? key.slice(colon + 1) : key;
}

/** Same ticker. Two different brokers never match. A missing broker still matches that ticker. */
export function drawingSymbolsMatch(
  stored: string | null | undefined,
  requested: string | null | undefined,
): boolean {
  const left = drawingSymbolKey(stored);
  const right = drawingSymbolKey(requested);
  if (!left || !right) return false;
  if (left === right) return true;
  if (tickerOf(left) !== tickerOf(right)) return false;
  const leftEx = exchangeOf(left);
  const rightEx = exchangeOf(right);
  if (leftEx && rightEx) return leftEx === rightEx;
  return true;
}

/** Keep the broker when either side has it. */
function preferSymbol(toolSymbol: string, stateSymbol: string): string {
  if (exchangeOf(stateSymbol) && !exchangeOf(toolSymbol) && (!toolSymbol || tickerOf(toolSymbol) === tickerOf(stateSymbol))) return stateSymbol;
  if (exchangeOf(toolSymbol) && !exchangeOf(stateSymbol)) return toolSymbol;
  return toolSymbol || stateSymbol;
}

function bucketLabel(key: string, bucket: SerializedLineTools): string {
  return drawingSymbolKey(bucket.symbol) || (key.startsWith("symbol::") ? key.slice("symbol::".length) : "");
}

/**
 * Resolved venue identity, not a guessed default from a bare ticker.
 * The datafeed exposes a broker-qualified ticker; some CL versions briefly
 * report the bare name, so accept its explicit exchange only when consistent.
 */
export function resolvedDrawingSymbol(chart: {
  symbol(): string;
  symbolExt(): { ticker?: string; exchange?: string; name?: string } | null;
}): string {
  try {
    const ext = chart.symbolExt();
    const ticker = drawingSymbolKey(ext?.ticker);
    const exchange = drawingSymbolKey(ext?.exchange);
    const shown = drawingSymbolKey(chart.symbol());
    if (exchangeOf(ticker)) {
      if (exchange && exchangeOf(ticker) !== exchange) return "";
      if (shown && tickerOf(shown) !== tickerOf(ticker)) return "";
      if (exchangeOf(shown) && shown !== ticker) return "";
      return ticker;
    }
    if (!ticker || !exchange || !shown || tickerOf(shown) !== ticker) return "";
    const exact = exchange + ":" + ticker;
    return !exchangeOf(shown) || shown === exact ? exact : "";
  } catch { return ""; }
}

/** Snapshot only when its identity is consistent with the currently resolved series. */
export function resolvedLineToolsState(
  chart: { symbol(): string; symbolExt(): { ticker?: string; exchange?: string; name?: string } | null; getLineToolsState(): LineToolsAndGroupsState },
): LineToolsAndGroupsState | null {
  const resolved = resolvedDrawingSymbol(chart);
  if (!resolved) return null;
  try {
    const state = chart.getLineToolsState();
    const reported = drawingSymbolKey(state.symbol);
    if (reported && (tickerOf(reported) !== tickerOf(resolved) || (exchangeOf(reported) && resolved !== reported))) return null;
    return { ...state, symbol: resolved };
  } catch { return null; }
}

/**
 * Account-global, symbol-scoped view. Layout IDs differ across devices.
 * Keep all original buckets untouched. Only an explicit broker on the source
 * or a matching native symbol bucket proves ownership. Mixed named layouts
 * cannot lend their last-used symbol to ambiguous drawings.
 */
function portableBuckets(all: LineToolStore, want: string): SerializedLineTools[] {
  if (!exchangeOf(want)) {
    // At most an explicitly bare legacy bucket, never bind it across venues.
    return Object.entries(all).filter(([key, bucket]) => key === symbolBucket(want) && !exchangeOf(bucket.symbol ?? ""))
      .map(([, bucket]) => bucket);
  }
  const exactId = symbolBucket(want);
  const entries = Object.entries(all);
  const proven = (key: string, bucket: SerializedLineTools, value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    const source = drawingSymbolKey((value as { symbol?: string }).symbol);
    if (exchangeOf(source)) return source === want;
    if (source && tickerOf(source) !== tickerOf(want)) return false;
    // A symbol bucket is a single venue by definition; plain legacy default
    // storage is also tied to one symbol, unlike a multi-symbol layoutsave.
    const bucketSymbol = bucketLabel(key, bucket);
    return key === exactId || (!key.startsWith("layoutsave::") && !key.startsWith("symbol::") && bucketSymbol === want);
  };
  const filtered = entries.map(([key, bucket]) => {
    const sources = (bucket.sources ?? []).filter(([, value]) => value == null
      ? (key === exactId || (key.startsWith("layoutsave::") && key.endsWith("::"+want)) || (!key.startsWith("layoutsave::") && bucketLabel(key, bucket) === want))
      : proven(key, bucket, value)).map(([id, value]): [string, unknown] =>
        [id, value && typeof value === "object" ? { ...value as Record<string, unknown>, symbol: want } : value]);
    // Keep group metadata if explicitly associated with the venue or used by
    // a source that is known to belong to it. Do not copy groups blindly.
    const groupIds = new Set(sources.flatMap(([, value]) => {
      const group = value && typeof value === "object" ? (value as { groupId?: string }).groupId : undefined;
      return group ? [group] : [];
    }));
    const groups = (bucket.groups ?? []).filter(([id, value]) => key === exactId || groupIds.has(id) || proven(key, bucket, value));
    return { key, bucket: { sources, groups, symbol: want, sourceVersions: bucket.sourceVersions, sourceRevives: bucket.sourceRevives } satisfies SerializedLineTools };
  }).filter(({bucket}) => bucket.sources.length || bucket.groups.length);
  // Symbol copy has the latest geometry/preferences; legacy snapshots fill
  // gaps, rather than overwriting it. Tombstones always win.
  return filtered.sort((a,b) => Number(a.key === exactId) - Number(b.key === exactId)).map(e => e.bucket);
}

/**
 * A layout snapshot is taken when the chart is saved. Later color / level edits
 * land on the symbol copy. Refresh the snapshot so it does not keep the old settings.
 */
export function refreshLayoutSnapshots(store: LineToolStore, delta: SerializedLineTools): LineToolStore {
  const deltaSources = delta.sources ?? [];
  const deltaGroups = delta.groups ?? [];
  if (deltaSources.length === 0 && deltaGroups.length === 0) return store;
  const want = drawingSymbolKey(delta.symbol);
  if (!exchangeOf(want)) return store;
  let changed = false;
  const next: LineToolStore = { ...store };
  for (const [key, bucket] of Object.entries(store)) {
    if (!key.startsWith("layoutsave::")) continue;
    const scoped = key.endsWith("::"+want);
    const owned = new Map((bucket.sources ?? []).filter(([, value]) =>
      scoped || (value != null && typeof value === "object" && drawingSymbolKey((value as {symbol?: string}).symbol) === want)));
    const updates = deltaSources.filter(([id, value]) => owned.has(id) &&
      (value == null || typeof value === "object" && drawingSymbolKey((value as {symbol?: string}).symbol) === want));
    const groups = new Set((bucket.groups ?? []).filter(([, value]) => scoped ||
      (value != null && typeof value === "object" && drawingSymbolKey((value as {symbol?: string}).symbol) === want)).map(([id]) => id));
    const groupUpdates = deltaGroups.filter(([id]) => groups.has(id));
    if (!updates.length && !groupUpdates.length) continue;
    changed = true;
    next[key] = mergeLineToolBuckets(bucket, {
      sources: updates, groups: groupUpdates, symbol: bucket.symbol, sourceVersions: delta.sourceVersions, sourceRevives: delta.sourceRevives,
    });
  }
  return changed ? next : store;
}

/**
 * Indicator shapes are removed and redrawn on every repaint. Each removal used
 * to leave a deletion in every bucket, and 20k of them made each save and sync
 * a 2 MB write that froze the live candle. A user never deletes this many
 * drawings of one symbol, so a bucket over the cap is that residue.
 */
export const MAX_DELETED_PER_BUCKET = 1000;

export function compactLineToolBucket(bucket: SerializedLineTools): SerializedLineTools {
  // Legacy nulls have no provenance: removing them can resurrect deleted
  // user drawings. Keep them until a durable, proven migration exists.
  return bucket;
}

export function compactLineToolStore(store: LineToolStore): LineToolStore {
  let changed = false;
  const out: LineToolStore = {};
  for (const [key, bucket] of Object.entries(store)) {
    const next = bucket ? compactLineToolBucket(bucket) : bucket;
    if (next !== bucket) changed = true;
    out[key] = next;
  }
  return changed ? out : store;
}

/**
 * A null entry is a deletion. It wins over the other device's copy, and it is
 * kept so the next sync cannot put that drawing back.
 */
export function mergeLineToolBuckets(
  local: SerializedLineTools | undefined,
  remote: SerializedLineTools | undefined,
): SerializedLineTools {
  const sources = new Map<string, unknown>();
  const groups = new Map<string, unknown>();
  const versions: Record<string, number> = {};
  const revives: Record<string, number> = {};
  const apply = (bucket: SerializedLineTools | undefined, into: Map<string, unknown>, entries: Array<[string, unknown]> | null | undefined) => {
    if (!bucket) return;
    for (const [id, value] of entries ?? []) {
      if (into === sources) {
        const version = Number(bucket.sourceVersions?.[id]) || 0;
        const revive = Number(bucket.sourceRevives?.[id]) || 0;
        const previous = versions[id] ?? 0;
        const priorRevive = revives[id] ?? 0;
        if (into.has(id)) {
          const priorNull = into.get(id) == null;
          if (priorNull && value != null && revive <= previous) continue;
          if (!priorNull && value == null && priorRevive > version) continue;
          if (priorNull === (value == null) && previous > version) continue;
          if (value != null && !priorNull && version > 0 && version === previous &&
              JSON.stringify(value) < JSON.stringify(into.get(id))) continue;
        }
        versions[id] = version;
        revives[id] = value == null ? 0 : Math.max(priorRevive,revive);
      } else if (into.has(id) && into.get(id) == null) continue;
      into.set(id, value == null ? null : value);
    }
  };
  apply(local, sources, local?.sources);
  apply(remote, sources, remote?.sources);
  apply(local, groups, local?.groups);
  apply(remote, groups, remote?.groups);
  const byId = (entries: Array<[string, unknown]>) =>
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return compactLineToolBucket({
    sources: byId([...sources.entries()]),
    groups: byId([...groups.entries()]),
    symbol: remote?.symbol || local?.symbol,
    sourceVersions: Object.fromEntries(Object.entries(versions).filter(([, value]) => value > 0)),
    sourceRevives: Object.fromEntries(Object.entries(revives).filter(([, value]) => value > 0)),
  });
}

/** Keep every symbol's drawings from both devices. A deleted drawing stays deleted. */
export function mergeLineToolStores(local: unknown, remote: unknown): LineToolStore {
  const preserve = (store: LineToolStore): LineToolStore => {
    const out = {...store};
    const symbols = new Set<string>();
    for (const [key,bucket] of Object.entries(store)) {
      if (!key.startsWith("layoutsave::")) continue;
      for (const [,value] of bucket.sources ?? []) {
        const symbol = value && typeof value === "object" ? drawingSymbolKey((value as {symbol?:string}).symbol) : "";
        if (exchangeOf(symbol)) symbols.add(symbol);
      }
    }
    for (const symbol of symbols) {
      const key = symbolBucket(symbol);
      out[key] = portableBuckets(store,symbol).reduce<SerializedLineTools>((acc,b)=>mergeLineToolBuckets(acc,b),
        {sources:[],groups:[],symbol});
    }
    return out;
  };
  const left = preserve(asLineToolStore(local));
  const right = preserve(asLineToolStore(remote));
  const out: LineToolStore = {};
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const l=left[key], r=right[key];
    out[key] = !l ? r! : !r || JSON.stringify(l)===JSON.stringify(r) ? l : mergeLineToolBuckets(l,r);
  }
  return out;
}

function asLineToolStore(value: unknown): LineToolStore {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as LineToolStore;
}

function serializeLineTools(state: LineToolsAndGroupsState): SerializedLineTools {
  return {
    sources: state.sources ? [...state.sources.entries()] : null,
    groups: [...state.groups.entries()],
    symbol: state.symbol,
  };
}

function omitKey<T extends Record<string, unknown>>(record: T, key: string): T {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key)) as T;
}

function deserializeLineTools(data: SerializedLineTools): Partial<LineToolsAndGroupsState> {
  return {
    sources: data.sources ? (new Map(data.sources) as LineToolsAndGroupsState["sources"]) : null,
    groups: new Map(data.groups) as LineToolsAndGroupsState["groups"],
    symbol: data.symbol,
  };
}

/** Stable id for the user’s primary named layout. The visible name is theirs. */
export const RADIAR_LAYOUT_ID = "radiar-layout";
export const RADIAR_LAYOUT_NAME = "Radiar";

const AUTOSAVE_FLAG = "forge.layout.autosave";
export const CURRENT_LAYOUT_KEY = "forge.layout.current.v1";

/** Names the library invents from the Save button. They must not replace a name the user typed. */
const PLACEHOLDER_LAYOUT =
  /^(save|saved|save layout|layout|untitled|unnamed|new layout|radiar|forge|trader)$/i;

export function isPlaceholderLayoutName(name: string): boolean {
  return !name.trim() || PLACEHOLDER_LAYOUT.test(name.trim());
}

/**
 * The library chart snapshot lives at `charts`. A saved layout sometimes stores
 * that snapshot inside a symbol wrapper (`{ symbol, name, content }`). Passing
 * the wrapper to the widget as `saved_data` leaves the chart blank.
 */
export function libraryChartState(value: unknown): object | null {
  let current = value;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof current === "string") {
      const trimmed = current.trim();
      if (!trimmed || trimmed === "{}" || trimmed === "null") return null;
      try {
        current = JSON.parse(trimmed) as unknown;
      } catch {
        return null;
      }
      continue;
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) return null;
    const record = current as Record<string, unknown>;
    if (Array.isArray(record.charts) && record.charts.length > 0) return record;
    if (typeof record.content === "string") {
      current = record.content;
      continue;
    }
    return null;
  }
  return null;
}

interface CurrentLayout {
  readonly id: string | number;
  readonly name: string;
}

/**
 * Implements TradingView's save/load contract on top of `KeyValueStorage`, so
 * layouts, study templates and drawings survive reloads with no backend.
 */
export class LocalSaveLoadAdapter implements IExternalSaveLoadAdapter {
  private onChange: (() => void) | null = null;
  private defaultLayoutName = "Layout";
  private explicitSave = false;

  constructor(private readonly storage: KeyValueStorage) {}

  /**
   * The name on the layout menu. “Radiar” was the old forced title; a saved
   * chart under that title takes the signed-in name (Mohammad, and so on).
   */
  setDefaultLayoutName(name: string): void {
    const next = name.trim();
    if (!next || isPlaceholderLayoutName(next)) return;
    this.defaultLayoutName = next;
    const chosen = this.readCurrent();
    if (chosen && !isPlaceholderLayoutName(chosen.name)) return;
    try {
      const list = this.charts();
      if (list.some((chart) => chart.name === next && String(chart.id) !== RADIAR_LAYOUT_ID)) return;
      let changed = false;
      const renamed = list.map((chart) => {
        const forced = String(chart.id) === RADIAR_LAYOUT_ID || isPlaceholderLayoutName(chart.name);
        if (!forced || chart.name === next) return chart;
        changed = true;
        return { ...chart, name: next };
      });
      if (changed) this.storage.set(KEYS.charts, renamed);
    } catch {
      /* ignore */
    }
  }

  /** The name the user typed (Mohammad). Survives a refresh; “Save” does not replace it. */
  currentLayoutName(): string {
    const current = this.readCurrent();
    return current && !isPlaceholderLayoutName(current.name) ? current.name : "";
  }

  currentLayoutId(): string | number | undefined {
    return this.readCurrent()?.id;
  }

  /** Remember a name the user chose, and put it back on a chart the library renamed to Save. */
  rememberLayout(name: string): string | number {
    const next = name.trim();
    const current = this.readCurrent();
    const id = current?.id ?? RADIAR_LAYOUT_ID;
    if (!next || isPlaceholderLayoutName(next)) return id;
    this.storage.set(CURRENT_LAYOUT_KEY, { id, name: next } satisfies CurrentLayout);
    try {
      const list = this.charts();
      let changed = false;
      const renamed = list.map((chart) => {
        const mine = String(chart.id) === String(id);
        if (!mine || chart.name === next) return chart;
        changed = true;
        return { ...chart, name: next };
      });
      if (changed) this.storage.set(KEYS.charts, renamed);
    } catch {
      /* ignore */
    }
    return id;
  }

  /**
   * After a refresh the library only restores the candle snapshot, not the layout title.
   * Copy that snapshot into the named chart so Recently used still lists Mohammad.
   */
  ensureNamedLayout(symbol: string, resolution: string): void {
    const current = this.readCurrent();
    if (!current || isPlaceholderLayoutName(current.name)) return;
    const list = this.charts();
    const found = list.find((chart) => String(chart.id) === String(current.id));
    if (found?.content && found.content !== "{}" && found.content !== "null" && found.name === current.name) return;
    const autosave = libraryChartState(this.storage.get<unknown>(siteChartAutosaveKey(isDevSite()), undefined));
    if (!autosave) return;
    let content = "";
    try {
      content = JSON.stringify(autosave);
    } catch {
      return;
    }
    if (content.length < 40 || content === "{}" || content === "null") return;
    const record: ChartData = {
      ...(found ?? {}),
      id: current.id,
      name: current.name,
      symbol: found?.symbol || symbol,
      resolution: (found?.resolution || resolution) as ChartData["resolution"],
      content: found?.content && found.content !== "{}" && found.content !== "null" ? found.content : content,
      timestamp: Math.round(Date.now() / 1000),
    };
    this.storage.set(KEYS.charts, [
      ...list.filter((chart) => String(chart.id) !== String(current.id) && chart.name !== record.name),
      record,
    ]);
  }

  /** The next `saveChart` is a Save / Rename / Copy, not the timer. */
  markExplicitSave(): void {
    this.explicitSave = true;
  }

  isAutosaveEnabled(): boolean {
    return this.storage.get<boolean>(AUTOSAVE_FLAG, true) !== false;
  }

  setAutosaveEnabled(on: boolean): void {
    this.storage.set(AUTOSAVE_FLAG, on);
  }

  /** Fired after drawings change so the account can push them to the other device. */
  setOnChange(listener: (() => void) | null): void {
    this.onChange = listener;
  }

  /* ── chart layouts ─────────────────────────────────────────────────── */

  async getAllCharts(): Promise<ChartMetaInfo[]> {
    const stored = this.charts();
    const withContent = stored.filter((chart) => chart.content && chart.content !== "{}" && chart.content !== "null");
    const named = withContent.filter((chart) => !isPlaceholderLayoutName(chart.name));
    // “Layout” is the name the Save button invents. Once a real name exists, drop it.
    if (named.length > 0 && named.length < withContent.length) {
      const keep = new Set(named.map((chart) => String(chart.id)));
      this.storage.set(
        KEYS.charts,
        stored.filter((chart) => keep.has(String(chart.id)) || !isPlaceholderLayoutName(chart.name)),
      );
    }
    const visible = named.length > 0 ? named : withContent;
    return visible.map(({ id, name, symbol, resolution, timestamp }) => ({
      id: id!,
      name,
      symbol,
      resolution,
      timestamp,
    }));
  }

  async removeChart(id: string | number): Promise<void> {
    const existing = this.charts().find(c => String(c.id) === String(id));
    this.storage.set(KEYS.charts, this.charts().filter((c) => String(c.id) !== String(id)));
    if (existing?.name) {
      markProfileFieldDirty(this.storage, "namedLayout:" + existing.name);
      this.onChange?.();
    }
  }

  async saveChart(chartData: ChartData): Promise<string | number> {
    const explicit = this.explicitSave;
    this.explicitSave = false;
    const requested = (chartData.name || "").trim();
    const placeholder = isPlaceholderLayoutName(requested);
    const current = this.readCurrent();
    const list = this.charts();
    const existing =
      (chartData.id != null ? list.find((chart) => String(chart.id) === String(chartData.id)) : undefined) ??
      (!explicit && current?.id != null
        ? list.find((chart) => String(chart.id) === String(current.id))
        : undefined) ??
      (!placeholder ? list.find((chart) => chart.name === requested) : undefined);
    const kept =
      (existing && !isPlaceholderLayoutName(existing.name) ? existing.name : "") ||
      (current && !isPlaceholderLayoutName(current.name) ? current.name : "") ||
      (!isPlaceholderLayoutName(this.defaultLayoutName) ? this.defaultLayoutName : "");
    const name = !placeholder ? requested : explicit ? kept || requested || "Layout" : kept || requested || "Layout";
    if (!explicit && !this.isAutosaveEnabled()) {
      return existing?.id ?? chartData.id ?? current?.id ?? name;
    }
    // A copy asks for a new id. Autosave must keep the chart the user already named.
    const id =
      chartData.id ??
      existing?.id ??
      (explicit ? Date.now().toString(36) : current?.id ?? RADIAR_LAYOUT_ID);
    const content = typeof chartData.content === "string" ? chartData.content.trim() : "";
    // Never overwrite a saved layout with an empty payload (a blank chart after a
    // failed history fetch used to wipe indicators and drawings).
    if (!content || content === "{}" || content === "null") {
      if (existing?.content) {
        if (name && name !== existing.name) {
          const renamed: ChartData = { ...existing, id: existing.id ?? id, name, timestamp: Math.round(Date.now() / 1000) };
          this.writeChart(renamed);
          if (explicit) {
            markProfileFieldDirty(this.storage, "namedLayout:" + existing.name);
            markProfileFieldDirty(this.storage, "namedLayout:" + name);
            this.onChange?.();
          }
          if (!isPlaceholderLayoutName(name)) this.storage.set(CURRENT_LAYOUT_KEY, { id: renamed.id ?? id, name });
        }
        return existing.id ?? id;
      }
      if (!placeholder) this.storage.set(CURRENT_LAYOUT_KEY, { id, name });
      return id;
    }
    let protectedContent = content;
    if (!isDevSite() && existing?.content) {
      const prior=libraryChartState(existing.content);
      if (prior && containsVipStudy(prior)) {
        const next=libraryChartState(content);
        const merged=next && preserveVipStudies(prior,next);
        if(!merged) {
          if(!explicit) return existing.id ?? id;
          throw new Error("Cannot safely save this changed layout in Product. Save a copy or edit it in Development.");
        }
        protectedContent=JSON.stringify(merged);
      }
    }
    const carried = existing as (ChartData & { forgeLayout?: unknown }) | undefined;
    const incoming = chartData as ChartData & { forgeLayout?: unknown };
    const record: ChartData & { forgeLayout?: unknown } = {
      ...chartData,
      content: protectedContent,
      id,
      name,
      timestamp: Math.round(Date.now() / 1000),
      // The library autosave does not know about layers. Keep the arrangement
      // that was stored with this named layout.
      forgeLayout: incoming.forgeLayout ?? carried?.forgeLayout,
    };
    this.writeChart(record);
    if (!isPlaceholderLayoutName(name)) {
      this.storage.set(CURRENT_LAYOUT_KEY, { id, name } satisfies CurrentLayout);
    }
    this.rememberLayoutDrawings(id, record.symbol);
    if (explicit) {
      if (existing?.name && existing.name !== name) markProfileFieldDirty(this.storage, "namedLayout:" + existing.name);
      markProfileFieldDirty(this.storage, "namedLayout:" + name);
      this.onChange?.();
    }
    return id;
  }

  async getChartContent(chartId: number | string): Promise<string> {
    const chart = this.charts().find((c) => String(c.id) === String(chartId));
    if (!chart) throw new Error(`Chart ${chartId} not found`);
    const state = libraryChartState(chart.content);
    const raw = state ? JSON.stringify(productRestoreWithoutVip(state,isDevSite()).value) : chart.content;
    return packLibrarySessionJson(raw);
  }

  /* ── study templates ───────────────────────────────────────────────── */

  async getAllStudyTemplates(): Promise<StudyTemplateMetaInfo[]> {
    return this.studyTemplates().filter(t=>isDevSite() || !containsVipStudy(t.content)).map(({ name }) => ({ name }));
  }

  async removeStudyTemplate({ name }: StudyTemplateMetaInfo): Promise<void> {
    if (!isDevSite() && containsVipStudy(this.studyTemplates().find(t=>t.name===name)?.content)) throw new Error("This study template requires the development chart.");
    this.storage.set(
      KEYS.studyTemplates,
      this.studyTemplates().filter((t) => t.name !== name),
    );
    markProfileFieldDirty(this.storage, "studyTemplate:" + name);
    this.onChange?.();
  }

  async saveStudyTemplate(template: StudyTemplateData): Promise<void> {
    const content = typeof template.content === "string" ? template.content.trim() : "";
    if (!content || content === "{}" || content === "null") return;
    if (!isDevSite() && (containsVipStudy(content) || containsVipStudy(this.studyTemplates().find(t=>t.name===template.name)?.content))) throw new Error("This study template requires the development chart.");
    this.storage.set(KEYS.studyTemplates, [...this.studyTemplates().filter((t) => t.name !== template.name), template]);
    markProfileFieldDirty(this.storage, "studyTemplate:" + template.name);
    this.onChange?.();
  }

  async getStudyTemplateContent({ name }: StudyTemplateMetaInfo): Promise<string> {
    const template = this.studyTemplates().find((t) => t.name === name);
    if (!template) throw new Error(`Study template "${name}" not found`);
    if (!isDevSite()) {
      const parsed = JSON.parse(template.content);
      if (productRestoreWithoutVip(parsed,false).removed) throw new Error("This study template requires the development chart.");
    }
    return template.content;
  }

  /* ── drawing templates ─────────────────────────────────────────────── */

  async getDrawingTemplates(toolName: string): Promise<string[]> {
    return Object.keys(this.drawingTemplates()[toolName] ?? {});
  }

  async loadDrawingTemplate(toolName: string, templateName: string): Promise<string> {
    const content = this.drawingTemplates()[toolName]?.[templateName];
    if (content === undefined) throw new Error(`Drawing template "${templateName}" not found`);
    return drawingTemplateStyleOnly(content);
  }

  async removeDrawingTemplate(toolName: string, templateName: string): Promise<void> {
    const all = this.drawingTemplates();
    this.storage.set(KEYS.drawingTemplates, { ...all, [toolName]: omitKey(all[toolName] ?? {}, templateName) });
    markProfileFieldDirty(this.storage, "drawingTemplate:" + JSON.stringify([toolName, templateName]));
    this.onChange?.();
  }

  async saveDrawingTemplate(toolName: string, templateName: string, content: string): Promise<void> {
    const all = this.drawingTemplates();
    const style = drawingTemplateStyleOnly(content);
    this.storage.set(KEYS.drawingTemplates, { ...all, [toolName]: { ...all[toolName], [templateName]: style } });
    markProfileFieldDirty(this.storage, "drawingTemplate:" + JSON.stringify([toolName, templateName]));
    this.onChange?.();
  }

  /* ── chart templates (themes) ──────────────────────────────────────── */

  async getChartTemplateContent(templateName: string): Promise<ChartTemplate> {
    return { content: this.chartTemplates()[templateName] };
  }

  async getAllChartTemplates(): Promise<string[]> {
    return Object.keys(this.chartTemplates());
  }

  async saveChartTemplate(newName: string, theme: ChartTemplateContent): Promise<void> {
    this.storage.set(KEYS.chartTemplates, { ...this.chartTemplates(), [newName]: theme });
    markProfileFieldDirty(this.storage, "chartTemplate:" + newName);
    this.onChange?.();
  }

  async removeChartTemplate(templateName: string): Promise<void> {
    this.storage.set(KEYS.chartTemplates, omitKey(this.chartTemplates(), templateName));
    markProfileFieldDirty(this.storage, "chartTemplate:" + templateName);
    this.onChange?.();
  }

  /* ── drawings per layout ───────────────────────────────────────────── */

  async saveLineToolsAndGroups(
    layoutId: string | undefined,
    chartId: string | number,
    state: LineToolsAndGroupsState,
  ): Promise<void> {
    const all = this.lineToolStore();
    const serialized = this.dropUnsavedRemovals(all, serializeLineTools(state));
    const bySymbol = new Map<string, SerializedLineTools>();
    const looseSources: Array<[string, unknown]> = [];
    for (const [id, value] of serialized.sources ?? []) {
      const fromTool =
        value && typeof value === "object" && "symbol" in value
          ? drawingSymbolKey((value as { symbol?: string }).symbol)
          : "";
      const symbol = preferSymbol(fromTool, drawingSymbolKey(state.symbol));
      if (!symbol) {
        looseSources.push([id, value]);
        continue;
      }
      const stamped =
        value && typeof value === "object" && drawingSymbolKey((value as { symbol?: string }).symbol) !== symbol
          ? { ...(value as Record<string, unknown>), symbol }
          : value;
      const bucket = bySymbol.get(symbol) ?? { sources: [], groups: [], symbol };
      bucket.sources = [...(bucket.sources ?? []), [id, stamped]];
      bySymbol.set(symbol, bucket);
    }
    for (const [id, value] of serialized.groups ?? []) {
      const fromGroup =
        value && typeof value === "object" && "symbol" in value
          ? drawingSymbolKey((value as { symbol?: string }).symbol)
          : "";
      const symbol = preferSymbol(fromGroup, drawingSymbolKey(state.symbol));
      if (!symbol) continue;
      const bucket = bySymbol.get(symbol) ?? { sources: [], groups: [], symbol };
      bucket.groups = [...(bucket.groups ?? []), [id, value]];
      bySymbol.set(symbol, bucket);
    }
    if (bySymbol.size === 0) {
      const key = this.lineToolsKey(layoutId, chartId);
      all[key] = mergeLineToolBuckets(all[key], {
        ...serialized,
        sources: looseSources.length ? looseSources : serialized.sources,
      });
    } else {
      for (const [symbol, delta] of bySymbol) {
        const key = symbolBucket(symbol);
        const edited = this.markEditedVersions(all,delta);
        all[key] = mergeLineToolBuckets(all[key], edited);
        Object.assign(all, refreshLayoutSnapshots(all, edited));
      }
      if (looseSources.length) {
        const key = this.lineToolsKey(layoutId, chartId);
        all[key] = mergeLineToolBuckets(all[key], { sources: looseSources, groups: [], symbol: state.symbol, sourceVersions: serialized.sourceVersions, sourceRevives: serialized.sourceRevives });
      }
    }
    this.storage.set(KEYS.lineTools, all);
    this.onChange?.();
  }

  /**
   * The chart's current drawings are the whole set. Anything missing was deleted
   * and must stay deleted when the account syncs.
   */
  saveFullLineToolsState(state: LineToolsAndGroupsState): Promise<void> {
    if (!state.sources) return Promise.resolve();
    const all = this.lineToolStore();
    const serialized = this.dropUnsavedRemovals(all, serializeLineTools(state));
    const bySymbol = new Map<string, SerializedLineTools>();
    for (const [id, value] of serialized.sources ?? []) {
      const fromTool =
        value && typeof value === "object" && "symbol" in value
          ? drawingSymbolKey((value as { symbol?: string }).symbol)
          : "";
      const symbol = preferSymbol(fromTool, drawingSymbolKey(state.symbol));
      if (!symbol) continue;
      const bucket = bySymbol.get(symbol) ?? { sources: [], groups: [], symbol };
      const stamped = value && typeof value === "object" ? { ...value as Record<string, unknown>, symbol } : value;
      bucket.sources = [...(bucket.sources ?? []), [id, stamped ?? null]];
      bySymbol.set(symbol, bucket);
    }
    for (const [id, value] of serialized.groups ?? []) {
      const fromGroup =
        value && typeof value === "object" && "symbol" in value
          ? drawingSymbolKey((value as { symbol?: string }).symbol)
          : "";
      const symbol = preferSymbol(fromGroup, drawingSymbolKey(state.symbol));
      if (!symbol) continue;
      const bucket = bySymbol.get(symbol) ?? { sources: [], groups: [], symbol };
      bucket.groups = [...(bucket.groups ?? []), [id, value ?? null]];
      bySymbol.set(symbol, bucket);
    }
    const touched = new Set<string>(bySymbol.keys());
    const currentSymbol = drawingSymbolKey(state.symbol);
    if (currentSymbol) touched.add(currentSymbol);
    for (const symbol of touched) {
      const key = symbolBucket(symbol);
      const existing = all[key];
      const incoming = bySymbol.get(symbol) ?? { sources: [], groups: [], symbol };
      const incomingLive = (incoming.sources ?? []).filter((entry) => entry[1] != null).length;
      const storedLive = (existing?.sources ?? []).filter((entry) => entry[1] != null).length;
      // An empty read happens before the chart has put the saved lines back.
      // Treating that as "the user deleted everything" wiped ASIA, BOS and the
      // session boxes on refresh and on the other computer. A real delete
      // already goes through forgetLineTool.
      if (incomingLive === 0 && storedLive > 0) continue;
      const edited = this.markEditedVersions(all,incoming);
      all[key] = mergeLineToolBuckets(existing, edited);
      Object.assign(all, refreshLayoutSnapshots(all, edited));
    }
    this.storage.set(KEYS.lineTools, all);
    this.onChange?.();
    return Promise.resolve();
  }

  /** Resolve older unscoped callers only when the ID has a single proven owner. */
  private mutationSymbol(all: LineToolStore, id: string, symbol?: string): string {
    const exact = drawingSymbolKey(symbol);
    if (exchangeOf(exact)) return exact;
    const candidates = new Set<string>();
    for (const [key, bucket] of Object.entries(all)) {
      for (const [sourceId, value] of bucket.sources ?? []) {
        if (sourceId !== id) continue;
        const own = value && typeof value === "object" ? drawingSymbolKey((value as {symbol?:string}).symbol) : "";
        const label = own || (key.startsWith("symbol::") ? bucketLabel(key, bucket) : "");
        if (exchangeOf(label)) candidates.add(label);
      }
    }
    return candidates.size === 1 ? [...candidates][0]! : "";
  }

  private scope(symbol: string, id: string): string { return JSON.stringify([symbol, id]); }
  private versionFor(all: LineToolStore, symbol: string, id: string): number {
    return Math.max(0, ...portableBuckets(all, symbol).filter(bucket => (bucket.sources ?? []).some(([sid]) => sid === id))
      .map(bucket => Number(bucket.sourceVersions?.[id]) || 0));
  }
  /** Explicit deletion only; native save callbacks can contain transient nulls. */
  forgetLineTool(id: string, symbol?: string): void {
    if (!id) return;
    const all = this.lineToolStore();
    const want = this.mutationSymbol(all, id, symbol);
    if (!want) return;
    const scope = this.scope(want, id);
    this.forgotten.add(scope);
    this.editedLineTools.delete(scope);
    this.revivedLineTools.delete(scope);
    if (!portableBuckets(all, want).some(bucket => (bucket.sources ?? []).some(([sid,value]) => sid === id && value != null))) return;
    const delta: SerializedLineTools = { sources: [[id,null]], groups: [], symbol: want,
      sourceVersions: { [id]: this.versionFor(all, want, id)+1 }};
    const key = symbolBucket(want);
    all[key] = mergeLineToolBuckets(all[key], delta);
    this.storage.set(KEYS.lineTools, refreshLayoutSnapshots(all, delta));
    this.onChange?.();
  }

  private readonly editedLineTools = new Set<string>();
  private readonly revivedLineTools = new Set<string>();
  private readonly forgotten = new Set<string>();

  markLineToolEdited(id: string, symbol?: string): void {
    if (!id) return;
    const want = this.mutationSymbol(this.lineToolStore(), id, symbol);
    this.editedLineTools.add(this.scope(want, id));
  }

  private markEditedVersions(all: LineToolStore, state: SerializedLineTools): SerializedLineTools {
    const versions: Record<string, number> = {};
    const revives: Record<string, number> = {};
    for (const [id, value] of state.sources ?? []) {
      if (value == null) continue;
      const symbol = preferSymbol(typeof value === "object" ? drawingSymbolKey((value as {symbol?:string}).symbol) : "", drawingSymbolKey(state.symbol));
      if (!exchangeOf(symbol)) continue;
      const scope = this.scope(symbol,id);
      const revive = this.revivedLineTools.delete(scope);
      const edited = this.editedLineTools.delete(scope) || this.editedLineTools.delete(this.scope("", id));
      if (!edited && !revive) continue;
      versions[id] = this.versionFor(all, symbol, id)+1;
      const previousRevive = Math.max(0, ...portableBuckets(all, symbol).filter(b => (b.sources ?? []).some(([sid]) => sid === id))
        .map(b => Number(b.sourceRevives?.[id]) || 0));
      if (revive || previousRevive) revives[id] = revive ? versions[id]! : previousRevive;
    }
    return { ...state, sourceVersions: versions, sourceRevives: revives };
  }

  private dropUnsavedRemovals(_all: LineToolStore, serialized: SerializedLineTools): SerializedLineTools {
    const sources = (serialized.sources ?? []).filter(([id, value]) => {
      if (value == null) return false;
      const symbol = preferSymbol(typeof value === "object" ? drawingSymbolKey((value as {symbol?:string}).symbol) : "", drawingSymbolKey(serialized.symbol));
      return !this.forgotten.has(this.scope(symbol,id));
    });
    return { ...serialized, sources: serialized.sources ? sources : null, groups: serialized.groups.filter(([,v]) => v != null) };
  }

  /** Explicit undo/new drawing can supersede an earlier tombstone only with its actual state. */
  reviveLineTool(id: string, symbol?: string): void {
    if (!id) return;
    const all = this.lineToolStore();
    const want = this.mutationSymbol(all,id,symbol);
    if (!want) return;
    const scope = this.scope(want,id);
    this.forgotten.delete(scope);
    if (portableBuckets(all,want).some(b=>(b.sources ?? []).some(([sid,value])=>sid===id && value==null))) {
      this.revivedLineTools.add(scope);
    }
    this.editedLineTools.add(scope);
  }

  async loadLineToolsAndGroups(
    layoutId: string | undefined,
    chartId: string | number,
    requestType: LineToolsAndGroupsLoadRequestType,
    context: LineToolsAndGroupsLoadRequestContext,
  ): Promise<Partial<LineToolsAndGroupsState> | null> {
    // Indicator-pane drawings are not the trendline on the symbol. Returning them
    // here would paint the same line twice.
    if (requestType === "studiesLineTools") return null;
    const all = this.lineToolStore();
    const want = drawingSymbolKey(context.symbol);
    const chunks: SerializedLineTools[] = [];
    if (requestType === "lineToolsWithoutSymbol") {
      for (const bucket of Object.values(all)) {
        const sources = (bucket.sources ?? []).filter((entry) => {
          const value = entry[1];
          if (!value || typeof value !== "object") return false;
          return !drawingSymbolKey((value as { symbol?: string }).symbol);
        });
        if (sources.length) chunks.push({ ...bucket, sources });
      }
    } else if (want) {
      // The layout snapshot is the older copy. The symbol copy has the latest
      // colors, levels and line styles, so it has to be applied last.
      chunks.push(...portableBuckets(all, want));
    } else if (requestType === "allLineTools") {
      const ranked = Object.entries(all).sort(([a], [b]) => {
        const rank = (key: string) => (key.startsWith("symbol::") ? 2 : key.startsWith("layoutsave::") ? 0 : 1);
        return rank(a) - rank(b);
      });
      chunks.push(...ranked.map(([, bucket]) => bucket));
    } else if (requestType === "mainSeriesLineTools") {
      const symbolBuckets = Object.entries(all).filter(([key]) => key.startsWith("symbol::"));
      const only = symbolBuckets.length === 1 ? symbolBuckets[0]?.[1] : undefined;
      if (only) chunks.push(only);
    } else {
      const legacy = all[this.lineToolsKey(layoutId, chartId)];
      if (legacy) chunks.push(legacy);
    }
    const merged = chunks.reduce<SerializedLineTools>(
      (acc, bucket) => mergeLineToolBuckets(acc, bucket),
      { sources: [], groups: [] },
    );
    const sources = (merged.sources ?? []).filter((entry) => {
      const value = entry[1];
      if (value == null) return false;
      if (!want || requestType === "allLineTools") return true;
      if (!value || typeof value !== "object") return false;
      const symbol = drawingSymbolKey((value as { symbol?: string }).symbol || merged.symbol);
      return !symbol || drawingSymbolsMatch(symbol, want);
    });
    const groups = (merged.groups ?? []).filter((entry) => entry[1] != null);
    if (!sources.length && !groups.length) return null;
    return deserializeLineTools({ ...merged, sources, groups });
  }

  /** For the Forge repaint path: apply proven remote tombstones as well as additions. */
  loadPortableDrawingState(symbol: string): LineToolsAndGroupsState | null {
    const want = drawingSymbolKey(symbol);
    if (!exchangeOf(want)) return null;
    const chunks = portableBuckets(this.lineToolStore(), want);
    if (!chunks.length) return null;
    const merged = chunks.reduce<SerializedLineTools>((acc, bucket) => mergeLineToolBuckets(acc, bucket), { sources: [], groups: [], symbol: want });
    return deserializeLineTools({ ...merged, symbol: want }) as LineToolsAndGroupsState;
  }

  /* ── internals ─────────────────────────────────────────────────────── */

  private charts(): ChartData[] {
    return this.storage.get<ChartData[]>(KEYS.charts, []);
  }

  private readCurrent(): CurrentLayout | null {
    const raw = this.storage.get<CurrentLayout | null>(CURRENT_LAYOUT_KEY, null);
    if (!raw || raw.id == null || typeof raw.name !== "string") return null;
    return raw;
  }

  private writeChart(record: ChartData): void {
    const id = record.id;
    const dropPlaceholders = !isPlaceholderLayoutName(record.name);
    this.storage.set(KEYS.charts, [
      ...this.charts().filter((chart) => {
        if (String(chart.id) === String(id) || chart.name === record.name) return false;
        if (dropPlaceholders && isPlaceholderLayoutName(chart.name)) return false;
        return true;
      }),
      record,
    ]);
  }

  private studyTemplates(): StudyTemplateData[] {
    return this.storage.get<StudyTemplateData[]>(KEYS.studyTemplates, []);
  }

  private drawingTemplates(): DrawingTemplates {
    return this.storage.get<DrawingTemplates>(KEYS.drawingTemplates, {});
  }

  private chartTemplates(): ChartTemplates {
    return this.storage.get<ChartTemplates>(KEYS.chartTemplates, {});
  }

  /**
   * Autosave is on: the drawing just made on this layer belongs to the open
   * layout. Other symbols already on that layout stay.
   */
  saveDrawingsOntoLayout(symbol: string, force = false): void {
    if (!force && !this.isAutosaveEnabled()) return;
    const id = this.readCurrent()?.id;
    if (id == null || !symbol.trim()) return;
    this.rememberLayoutDrawings(id, symbol);
  }

  /** Keep the drawings that belonged to this named layout, as well as the symbol copy. */
  private rememberLayoutDrawings(chartId: string | number, symbol: string): void {
    const all = this.lineToolStore();
    const chunks = portableBuckets(all, drawingSymbolKey(symbol));
    if (!chunks.length) return;
    const merged = chunks.reduce<SerializedLineTools>(
      (acc, bucket) => mergeLineToolBuckets(acc, bucket),
      { sources: [], groups: [], symbol },
    );
    const key = `layoutsave::${chartId}::${drawingSymbolKey(symbol)}`;
    all[key] = mergeLineToolBuckets(all[key], merged);
    const legacy = `layoutsave::${chartId}`;
    const current = all[legacy];
    const owned = new Map(current?.sources ?? []);
    const safeSources = (merged.sources ?? []).filter(([id,value]) => {
      if (!owned.has(id)) return value != null; // unscoped tombstones are ambiguous
      const old = owned.get(id);
      return old != null && typeof old === "object" && drawingSymbolKey((old as {symbol?:string}).symbol) === drawingSymbolKey(symbol);
    });
    const groupIds = new Set((current?.groups ?? []).map(([id])=>id));
    const safeGroups = (merged.groups ?? []).filter(([id])=>!groupIds.has(id));
    all[legacy] = mergeLineToolBuckets(current,{...merged,sources:safeSources,groups:safeGroups});
    this.storage.set(KEYS.lineTools, all);
  }

  private lineToolsKey(layoutId: string | undefined, chartId: string | number): string {
    return `${layoutId ?? "default"}::${chartId}`;
  }

  private lineToolStore(): LineToolStore {
    const raw = asLineToolStore(this.storage.get<unknown>(KEYS.lineTools, {}));
    const compact = compactLineToolStore(raw);
    if (compact !== raw) this.storage.set(KEYS.lineTools, compact);
    return compact;
  }
}
