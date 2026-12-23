import { isDevSite } from "@/dev-site";
import { containsVipStudy, preserveVipStudies, productRestoreWithoutVip, siteChartAutosaveKey } from "@/features/chart/indicator-study-actions";
/**
 * Pack / unpack the per-account chart state that must look identical on every PC.
 */

import type { KeyValueStorage } from "@/application";
import { readProfileDirty, type ProfileDirty } from "@/application/profile-dirty";
import { LAYOUT_STAMP_KEY, sanitizeSettings } from "@/application";
import {
  CURRENT_LAYOUT_KEY,
  isPlaceholderLayoutName,
  libraryChartState,
  mergeLineToolStores,
} from "@/infrastructure/tradingview/local-save-load-adapter";
import { mergeDrawingStyles } from "@/infrastructure/tradingview/drawing-styles";
import { mergeToolStyles } from "@/infrastructure/tradingview/tool-styles";
import {
  DEALING_RANGE_FAVORITE_KEY,
  DEALING_RANGE_IDS_KEY,
  DEALING_RANGE_STYLE_KEY,
  FIB_RETRACEMENT_STYLE_KEY,
  mergeDealingRangeFavorite,
  mergeDealingRangeIds,
  mergeDealingRangeStyles,
} from "@/features/chart/dealing-range";
import { packSavedChartState } from "@/infrastructure/tradingview/pack-session";
import {
  USER_SETTINGS_KEY,
  USER_SETTINGS_META_KEY,
  mergeUserSettings,
  readSettingsStamps,
  readUserSettings,
  writeSettingsStamps,
  writeUserSettings,
  type SettingsStamp,
} from "./settings-adapter";

export const PROFILE_BLOB_KEYS = [
  "forge.settings.v1",
  "forge.tv.autosave.v3",
  "forge.tv.autosave.v3.bak",
  "forge.tv.autosave.v3.pane.1",
  "forge.tv.autosave.v3.pane.2",
  "forge.tv.autosave.v3.pane.3",
  "forge.tv.autosave.v3.pane.4",
  "forge.tv.autosave.v3.pane.5",
  "forge.tv.autosave.v3.pane.6",
  "forge.tv.autosave.v3.pane.7",
  "forge.tv.charts",
  CURRENT_LAYOUT_KEY,
  LAYOUT_STAMP_KEY,
  "forge.tv.studyTemplates",
  "forge.tv.drawingTemplates",
  "forge.tv.chartTemplates",
  "forge.tv.lineTools",
  "forge.tv.drawingStyles.v1",
  "forge.tv.toolStyles.v1",
  FIB_RETRACEMENT_STYLE_KEY,
  DEALING_RANGE_STYLE_KEY,
  DEALING_RANGE_IDS_KEY,
  DEALING_RANGE_FAVORITE_KEY,
  USER_SETTINGS_KEY,
  USER_SETTINGS_META_KEY,
  // Own-account safety PII only — scoped storage + syncKey gate keep it private.
  "forge.auth.safetyProfile.v1",
] as const;

export type ProfileBlobKey = (typeof PROFILE_BLOB_KEYS)[number];

export interface ProfilePayload {
  readonly version: 1;
  readonly keys: Partial<Record<ProfileBlobKey, unknown>>;
}

export interface LocalProfileStamp {
  readonly updatedAt: number;
}

const STAMP_KEY = "forge.profile.sync.stamp.v1";

export function readLocalStamp(storage: KeyValueStorage): number {
  const raw = storage.get<LocalProfileStamp | null>(STAMP_KEY, null);
  return raw && Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : 0;
}

export function touchLocalStamp(storage: KeyValueStorage, at = Date.now()): number {
  // A slow pull must not move the stamp backwards and re-apply the same profile forever.
  const next = Math.max(readLocalStamp(storage), at);
  storage.set(STAMP_KEY, { updatedAt: next } satisfies LocalProfileStamp);
  return next;
}

export function collectProfilePayload(storage: KeyValueStorage): ProfilePayload {
  const keys: Partial<Record<ProfileBlobKey, unknown>> = {};
  for (const key of PROFILE_BLOB_KEYS) {
    if (key === USER_SETTINGS_KEY) {
      keys[key] = readUserSettings(storage);
      continue;
    }
    try {
      const value = storage.get<unknown>(key, undefined);
      if (value !== undefined) keys[key] = value;
    } catch {
      /* ignore */
    }
  }
  return { version: 1, keys };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Union of drawing templates. The other computer's copy wins when both saved the same name. */
export function mergeDrawingTemplates(local: unknown, remote: unknown): Record<string, Record<string, string>> {
  const left = asRecord(local) ?? {};
  const right = asRecord(remote) ?? {};
  const out: Record<string, Record<string, string>> = {};
  for (const tool of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const localTool = asRecord(left[tool]) ?? {};
    const remoteTool = asRecord(right[tool]) ?? {};
    const templates: Record<string, string> = {};
    for (const name of new Set([...Object.keys(localTool), ...Object.keys(remoteTool)])) {
      const chosen = remoteTool[name] !== undefined ? remoteTool[name] : localTool[name];
      if (typeof chosen === "string") templates[name] = chosen;
    }
    out[tool] = templates;
  }
  return out;
}

/** Explicit drawing-template edits/deletes survive incoming stale copies. */
export function mergeNamedDrawingTemplates(local: unknown, remote: unknown, dirty: ProfileDirty): Record<string,Record<string,string>> {
  const merged = mergeDrawingTemplates(local, remote);
  const own = asRecord(local) ?? {};
  for (const field of Object.keys(dirty)) {
    if (!field.startsWith("drawingTemplate:")) continue;
    try {
      const pair = JSON.parse(field.slice("drawingTemplate:".length)) as unknown;
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some(v=>typeof v!=="string")) continue;
      const [tool,name] = pair as [string,string];
      const localValue = asRecord(own[tool])?.[name];
      const templates = { ...(merged[tool] ?? {}) };
      if (typeof localValue === "string") templates[name] = localValue;
      else delete templates[name];
      merged[tool] = templates;
    } catch { /* malformed device-local marker is harmless */ }
  }
  return merged;
}
/** Named assets: distinct local-only names are retained; existing remote names
 * win over a stale local copy unless the user explicitly edited/deleted it. */
export function mergeNamedStudyTemplates(local: unknown, remote: unknown, dirty: ProfileDirty): unknown[] {
  const toMap = (value: unknown) => new Map((Array.isArray(value) ? value : []).flatMap(item => {
    const name = asRecord(item)?.name;
    return typeof name === "string" && name ? [[name, item] as [string, unknown]] : [];
  }));
  const left = toMap(local), right = toMap(remote);
  const out = new Map([...left, ...right]);
  for (const field of Object.keys(dirty)) {
    if (!field.startsWith("studyTemplate:")) continue;
    const name = field.slice("studyTemplate:".length);
    // A Product template collision cannot erase a hidden remote Dev study.
    if (!isDevSite() && containsVipStudy(asRecord(right.get(name))?.content)) continue;
    if (left.has(name)) out.set(name, left.get(name));
    else out.delete(name);
  }
  return [...out.values()];
}

export function mergeNamedChartTemplates(local: unknown, remote: unknown, dirty: ProfileDirty): Record<string, unknown> {
  const left = asRecord(local) ?? {}, right = asRecord(remote) ?? {};
  const out = { ...left, ...right };
  for (const field of Object.keys(dirty)) {
    if (!field.startsWith("chartTemplate:")) continue;
    const name = field.slice("chartTemplate:".length);
    if (Object.hasOwn(left, name)) out[name] = left[name];
    else delete out[name];
  }
  return out;
}

function asSettingsMap(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

const PANE_AUTOSAVE_KEYS = [
  "forge.tv.autosave.v3.pane.1",
  "forge.tv.autosave.v3.pane.2",
  "forge.tv.autosave.v3.pane.3",
  "forge.tv.autosave.v3.pane.4",
  "forge.tv.autosave.v3.pane.5",
  "forge.tv.autosave.v3.pane.6",
  "forge.tv.autosave.v3.pane.7",
] as const;

const LAYOUT_MERGE_KEYS = new Set<string>([
  "forge.settings.v1",
  "forge.tv.charts",
  CURRENT_LAYOUT_KEY,
  LAYOUT_STAMP_KEY,
  ...PANE_AUTOSAVE_KEYS,
]);

interface SavedChartRecord {
  id?: string | number;
  name?: string;
  content?: string;
  symbol?: string;
  resolution?: string;
  timestamp?: number;
}

interface CurrentLayoutRef {
  id: string | number;
  name: string;
}

function asCharts(value: unknown): SavedChartRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is SavedChartRecord => Boolean(item) && typeof item === "object");
}

function chartContent(chart: SavedChartRecord | undefined): string {
  return typeof chart?.content === "string" ? chart.content.trim() : "";
}

function chartTimestamp(chart: SavedChartRecord | undefined): number {
  const ts = Number(chart?.timestamp);
  return Number.isFinite(ts) ? ts : 0;
}

function namedChart(chart: SavedChartRecord): boolean {
  const name = typeof chart.name === "string" ? chart.name.trim() : "";
  return Boolean(name) && !isPlaceholderLayoutName(name) && chartContent(chart).length > 2;
}

/** Keep every named layout. The same name keeps the newer save, and never an empty body. */
export function mergeSavedCharts(local: unknown, remote: unknown): SavedChartRecord[] {
  const byKey = new Map<string, SavedChartRecord>();
  const take = (chart: SavedChartRecord) => {
    const name = typeof chart.name === "string" ? chart.name.trim().toLowerCase() : "";
    const key = name && !isPlaceholderLayoutName(name)
      ? `name:${name}`
      : chart.id != null
        ? `id:${chart.id}`
        : "";
    if (!key) return;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, chart);
      return;
    }
    const newer = chartTimestamp(chart) >= chartTimestamp(prev) ? chart : prev;
    const older = newer === chart ? prev : chart;
    const content = chartContent(newer).length > 2 ? chartContent(newer) : chartContent(older);
    byKey.set(key, { ...newer, content });
  };
  for (const chart of asCharts(local)) take(chart);
  for (const chart of asCharts(remote)) take(chart);
  return [...byKey.values()];
}

export function mergeNamedLayouts(local: unknown, remote: unknown, dirty: ProfileDirty, strictProductSave=false): SavedChartRecord[] {
  const key = (chart: SavedChartRecord) => chart.name?.trim().toLowerCase() || String(chart.id ?? "");
  const left = new Map(asCharts(local).map(c => [key(c), c]));
  const right = new Map(asCharts(remote).map(c => [key(c), c]));
  const merged = new Map([...left, ...right]);
  for (const field of Object.keys(dirty)) {
    if (!field.startsWith("namedLayout:")) continue;
    const name = field.slice("namedLayout:".length).trim().toLowerCase();
    const chosen = left.get(name);
    if (chosen && chartContent(chosen).length > 2) {
      // The GET/CAS winner owns the exact hidden VIP state, even if Product
      // opened before Dev changed or deleted it. Rebase only the visible edit.
      const current=right.get(name) ?? (chosen.id!=null ? [...right.values()].find(c=>c.id!=null && String(c.id)===String(chosen.id)):undefined);
      if (!isDevSite() && current) {
        const original=libraryChartState(current.content);
        const edited=libraryChartState(chosen.content);
        if (original && edited && (containsVipStudy(original) || containsVipStudy(edited))) {
          const clean=productRestoreWithoutVip(edited,false).value;
          const rebased=preserveVipStudies(original,clean);
          if(!rebased) {
            if(strictProductSave) throw new Error("Cannot safely merge the Development studies into this changed Product layout. Save a copy or edit it in Development.");
            // Keep the unacknowledged local intent for the strict push to
            // reject; replacing it here would silently mark the edit saved.
            merged.set(name,chosen);
            continue;
          }
          merged.set(name,{...chosen,content:JSON.stringify(rebased)});
          continue;
        }
        if(original && containsVipStudy(original) && !edited) {
          if(strictProductSave) throw new Error("Cannot safely merge an incomplete Product layout.");
          merged.set(name,chosen);
          continue;
        }
      }
      merged.set(name, chosen);
    }
    else if (!chosen) merged.delete(name);
  }
  // Existing named chart body never replaced with an empty copy.
  for (const [id, chart] of merged) {
    if (chartContent(chart).length <= 2 && chartContent(left.get(id)).length > 2) merged.set(id, left.get(id)!);
  }
  return [...merged.values()];
}

function asCurrentLayout(value: unknown): CurrentLayoutRef | null {
  const record = asRecord(value);
  if (!record || record.id == null || typeof record.name !== "string") return null;
  if (isPlaceholderLayoutName(record.name)) return null;
  return { id: record.id as string | number, name: record.name };
}

export function chooseCurrentLayout(
  local: unknown,
  remote: unknown,
  charts: readonly SavedChartRecord[],
): CurrentLayoutRef | null {
  const findChart = (ref: CurrentLayoutRef | null) =>
    ref
      ? charts.find((chart) => String(chart.id) === String(ref.id) || chart.name === ref.name)
      : undefined;
  const localRef = asCurrentLayout(local);
  const remoteRef = asCurrentLayout(remote);
  const localChart = findChart(localRef);
  const remoteChart = findChart(remoteRef);
  if (remoteRef && remoteChart && (!localRef || !localChart || chartTimestamp(remoteChart) >= chartTimestamp(localChart))) {
    return { id: remoteChart.id ?? remoteRef.id, name: remoteChart.name || remoteRef.name };
  }
  if (localRef && localChart) return { id: localChart.id ?? localRef.id, name: localChart.name || localRef.name };
  const newest = charts
    .filter(namedChart)
    .sort((a, b) => chartTimestamp(b) - chartTimestamp(a))[0];
  return newest && newest.id != null && newest.name ? { id: newest.id, name: newest.name } : null;
}

function readLayoutStamp(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function unionWatchlist(local: readonly string[], remote: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ticker of [...remote, ...local]) {
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    out.push(ticker);
  }
  return out;
}

function parseChartBody(content: string): object | null {
  return libraryChartState(content);
}

/**
 * Bring the saved layout (Mohammad) and the layer arrangement across.
 * Returns true when this computer should reload the chart to show them.
 */
export function mergeAccountLayout(
  storage: KeyValueStorage,
  remoteKeys: Partial<Record<string, unknown>> | null | undefined,
  preferRemoteBase: boolean,
): boolean {
  if (!remoteKeys) return false;
  const layoutSnapshot = () => {
    const settings = asRecord(storage.get("forge.settings.v1", null));
    return {
      layout: settings?.chartLayout ?? null,
      panes: settings?.paneSymbols ?? null,
      current: storage.get(CURRENT_LAYOUT_KEY, null),
      charts: asCharts(storage.get("forge.tv.charts", [])).map((chart) => [chart.id, chart.name, chartTimestamp(chart)]),
    };
  };
  const before = JSON.stringify(layoutSnapshot());
  const dirty = readProfileDirty(storage);
  const charts = mergeNamedLayouts(storage.get("forge.tv.charts", []), remoteKeys["forge.tv.charts"], dirty);
  storage.set("forge.tv.charts", charts);
  const chosen = chooseCurrentLayout(
    storage.get(CURRENT_LAYOUT_KEY, null),
    remoteKeys[CURRENT_LAYOUT_KEY],
    charts,
  );
  const previous = asCurrentLayout(storage.get(CURRENT_LAYOUT_KEY, null));
  if (chosen && !storage.get(CURRENT_LAYOUT_KEY, undefined)) storage.set(CURRENT_LAYOUT_KEY, chosen);

  const localSettings = sanitizeSettings(storage.get("forge.settings.v1", {}));
  const remoteSettingsRaw = remoteKeys["forge.settings.v1"];
  const remoteSettings = remoteSettingsRaw && typeof remoteSettingsRaw === "object"
    ? sanitizeSettings(remoteSettingsRaw)
    : localSettings;
  // Existing device arrangements never get replaced by another viewport's
  // routine drawing/profile update. Cold devices can seed the account layout.
  const hasDeviceView = Boolean(dirty.layout || storage.get(siteChartAutosaveKey(isDevSite()), undefined) || storage.get("forge.tv.autosave.v3", undefined) ||
    previous || readLayoutStamp(storage.get(LAYOUT_STAMP_KEY, 0)));
  const layoutSide = hasDeviceView ? localSettings : remoteSettings;
  const base = preferRemoteBase ? { ...localSettings, ...remoteSettings } : { ...remoteSettings, ...localSettings };
  const chosenChart = chosen
    ? charts.find((item) => String(item.id) === String(chosen.id) || item.name === chosen.name)
    : undefined;
  const merged = sanitizeSettings({
    ...base,
    chartLayout: layoutSide.chartLayout,
    // The chart file keeps the symbols from the last explicit save. The live
    // settings are what the user is looking at. Restoring the file on every
    // sync made the open chart jump to those other symbols.
    paneSymbols: layoutSide.paneSymbols,
    lastSymbol: layoutSide.lastSymbol,
    lastInterval: layoutSide.lastInterval,
    layoutSync: layoutSide.layoutSync,
    theme: dirty.theme ? localSettings.theme : base.theme,
    language: dirty.language ? localSettings.language : base.language,
    watchlist: dirty.watchlist ? localSettings.watchlist : unionWatchlist(localSettings.watchlist, remoteSettings.watchlist),
  });
  storage.set("forge.settings.v1", merged);
  const remoteStamp = readLayoutStamp(remoteKeys[LAYOUT_STAMP_KEY]);
  const localStamp = readLayoutStamp(storage.get(LAYOUT_STAMP_KEY, 0));
  if (!dirty.layout && remoteStamp > localStamp) storage.set(LAYOUT_STAMP_KEY, remoteStamp);

  for (const key of PANE_AUTOSAVE_KEYS) {
    const remotePane = remoteKeys[key];
    if (remotePane === undefined) continue;
    // A chart this browser already has stays. Copying the saved file over it
    // put US30 back on a window that was showing gold.
    if (storage.get(key, undefined) !== undefined) continue;
    const pane =
      remotePane && typeof remotePane === "object" ? (packSavedChartState(remotePane) ?? remotePane) : remotePane;
    storage.set(key, pane);
  }

  const currentChanged = !previous || !chosen || String(previous.id) !== String(chosen.id) || previous.name !== chosen.name;
  if (currentChanged && chosen && storage.get("forge.tv.autosave.v3", undefined) === undefined) {
    const body = packSavedChartState(parseChartBody(chartContent(chosenChart)) ?? undefined);
    if (body) {
      storage.set("forge.tv.autosave.v3", body);
      storage.set("forge.tv.autosave.v3.bak", body);
    }
  }

  return before !== JSON.stringify(layoutSnapshot());
}

function asStamps(value: unknown): SettingsStamp {
  const record = asRecord(value);
  if (!record) return {};
  const out: SettingsStamp = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "number" && Number.isFinite(entry)) out[key] = entry;
  }
  return out;
}

/** Merge portable drawing assets without applying another device's UI layout. */
export function mergePortableDrawingAssets(storage: KeyValueStorage, keys: ProfilePayload["keys"]): boolean {
  const relevant = ["forge.tv.lineTools", "forge.tv.drawingTemplates", "forge.tv.drawingStyles.v1", "forge.tv.toolStyles.v1",
    FIB_RETRACEMENT_STYLE_KEY, DEALING_RANGE_STYLE_KEY, DEALING_RANGE_IDS_KEY, DEALING_RANGE_FAVORITE_KEY] as const;
  const before = JSON.stringify(relevant.map(key => storage.get(key, null)));
  for (const key of relevant) {
    const value = keys[key];
    if (value === undefined) continue;
    if (key === "forge.tv.lineTools") storage.set(key, mergeLineToolStores(storage.get(key, {}), value));
    else if (key === "forge.tv.drawingTemplates") storage.set(key, mergeNamedDrawingTemplates(storage.get(key, {}), value, readProfileDirty(storage)));
    else if (key === "forge.tv.drawingStyles.v1") storage.set(key, mergeDrawingStyles(storage.get(key, {}), value));
    else if (key === "forge.tv.toolStyles.v1") storage.set(key, mergeToolStyles(storage.get(key, {}), value));
    else if (key === FIB_RETRACEMENT_STYLE_KEY || key === DEALING_RANGE_STYLE_KEY) {
      const merged = mergeDealingRangeStyles(storage.get(key, null), value);
      if (merged) storage.set(key, merged);
    } else if (key === DEALING_RANGE_IDS_KEY) storage.set(key, mergeDealingRangeIds(storage.get(key, []), value));
    else if (key === DEALING_RANGE_FAVORITE_KEY) {
      const merged = mergeDealingRangeFavorite(storage.get(key, null), value);
      if (merged) storage.set(key, merged);
    }
  }
  return before !== JSON.stringify(relevant.map(key => storage.get(key, null)));
}

export function applyProfilePayload(
  storage: KeyValueStorage,
  payload: ProfilePayload | null | undefined,
): void {
  if (!payload || payload.version !== 1 || !payload.keys) return;
  for (const key of PROFILE_BLOB_KEYS) {
    if (!(key in payload.keys)) continue;
    const value = payload.keys[key];
    if (value === undefined) continue;
    if (key === USER_SETTINGS_KEY || key === USER_SETTINGS_META_KEY || LAYOUT_MERGE_KEYS.has(key)) {
      continue;
    }
    try {
      if (key === "forge.tv.studyTemplates") {
        storage.set(key, mergeNamedStudyTemplates(storage.get(key, []), value, readProfileDirty(storage)));
        continue;
      }
      if (key === "forge.tv.chartTemplates") {
        storage.set(key, mergeNamedChartTemplates(storage.get(key, {}), value, readProfileDirty(storage)));
        continue;
      }
      if (key === "forge.auth.safetyProfile.v1" && storage.get(key, undefined) !== undefined) continue;
      if (key === "forge.tv.lineTools") {
        // Union with this device so a phone trendline is not dropped by a newer computer save.
        storage.set(key, mergeLineToolStores(storage.get(key, {}), value));
        continue;
      }
      if (key === "forge.tv.drawingTemplates") {
        storage.set(key, mergeNamedDrawingTemplates(storage.get(key, {}), value, readProfileDirty(storage)));
        continue;
      }
      if (key === "forge.tv.drawingStyles.v1") {
        storage.set(key, mergeDrawingStyles(storage.get(key, {}), value));
        continue;
      }
      if (key === "forge.tv.toolStyles.v1") {
        storage.set(key, mergeToolStyles(storage.get(key, {}), value));
        continue;
      }
      if (key === FIB_RETRACEMENT_STYLE_KEY || key === DEALING_RANGE_STYLE_KEY) {
        const merged = mergeDealingRangeStyles(storage.get(key, null), value);
        if (merged) storage.set(key, merged);
        continue;
      }
      if (key === DEALING_RANGE_IDS_KEY) {
        storage.set(key, mergeDealingRangeIds(storage.get(key, []), value));
        continue;
      }
      if (key === DEALING_RANGE_FAVORITE_KEY) {
        storage.set(key, mergeDealingRangeFavorite(storage.get(key, null), value));
        continue;
      }
      if ((key === "forge.tv.autosave.v3" || key === "forge.tv.autosave.v3.bak") && storage.get(key, undefined) !== undefined) continue;
      storage.set(key, value);
    } catch {
      /* ignore */
    }
  }
  if (USER_SETTINGS_KEY in payload.keys || USER_SETTINGS_META_KEY in payload.keys) {
    const merged = mergeUserSettings(
      readUserSettings(storage),
      asSettingsMap(payload.keys[USER_SETTINGS_KEY]),
      readSettingsStamps(storage),
      asStamps(payload.keys[USER_SETTINGS_META_KEY]),
    );
    writeUserSettings(storage, merged.map);
    writeSettingsStamps(storage, merged.stamps);
  }
  mergeAccountLayout(storage, payload.keys, true);
}
