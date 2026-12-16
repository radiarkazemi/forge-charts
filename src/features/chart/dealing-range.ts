/**
 * ICT / SMC Dealing Range — Fib Retracement styled as:
 *   0.0 Discount (range low when drawn low→high)
 *   0.5 EQ / equilibrium
 *   1.0 Premium (range high)
 * Upper half of the range = premium, lower half = discount.
 *
 * Charting Library cannot register a new left-toolbar tool, so we:
 *  1) Seed a drawing template named "Dealing Range"
 *  2) Inject a menu row under Pitchfan in the Fib flyout
 *  3) Activate via selectLineTool("fib_retracement") + applyOverrides
 */

import type { KeyValueStorage } from "@/application";
import type { IChartingLibraryWidget } from "@/infrastructure/tradingview";

const TOOL_NAME = "LineToolFibRetracement";
const TEMPLATE_NAME = "Dealing Range";
const SEED_KEY = "forge.dealingRange.template.v1";

/** Overrides applied when Dealing Range mode is active. */
export const DEALING_RANGE_OVERRIDES: Record<string, string | number | boolean> = {
  "linetoolfibretracement.coeffsAsPercents": false,
  "linetoolfibretracement.extendLines": false,
  "linetoolfibretracement.extendLinesLeft": false,
  "linetoolfibretracement.fillBackground": true,
  "linetoolfibretracement.showCoeffs": true,
  "linetoolfibretracement.showPrices": true,
  "linetoolfibretracement.showText": true,
  "linetoolfibretracement.transparency": 80,
  "linetoolfibretracement.horzLabelsAlign": "left",
  "linetoolfibretracement.labelFontSize": 12,
  // 0 — Discount
  "linetoolfibretracement.level1.coeff": 0,
  "linetoolfibretracement.level1.color": "#26a69a",
  "linetoolfibretracement.level1.text": "Discount",
  "linetoolfibretracement.level1.visible": true,
  // hide standard fib fractions
  "linetoolfibretracement.level2.visible": false,
  "linetoolfibretracement.level3.visible": false,
  // 0.5 — EQ
  "linetoolfibretracement.level4.coeff": 0.5,
  "linetoolfibretracement.level4.color": "#ff9800",
  "linetoolfibretracement.level4.text": "EQ",
  "linetoolfibretracement.level4.visible": true,
  "linetoolfibretracement.level5.visible": false,
  "linetoolfibretracement.level6.visible": false,
  // 1.0 — Premium
  "linetoolfibretracement.level7.coeff": 1,
  "linetoolfibretracement.level7.color": "#ef5350",
  "linetoolfibretracement.level7.text": "Premium",
  "linetoolfibretracement.level7.visible": true,
  "linetoolfibretracement.level8.visible": false,
  "linetoolfibretracement.level9.visible": false,
  "linetoolfibretracement.level10.visible": false,
  "linetoolfibretracement.level11.visible": false,
  "linetoolfibretracement.level12.visible": false,
  "linetoolfibretracement.level13.visible": false,
  "linetoolfibretracement.level14.visible": false,
  "linetoolfibretracement.level15.visible": false,
  "linetoolfibretracement.level16.visible": false,
  "linetoolfibretracement.level17.visible": false,
  "linetoolfibretracement.level18.visible": false,
  "linetoolfibretracement.level19.visible": false,
  "linetoolfibretracement.level20.visible": false,
  "linetoolfibretracement.level21.visible": false,
  "linetoolfibretracement.level22.visible": false,
  "linetoolfibretracement.level23.visible": false,
  "linetoolfibretracement.level24.visible": false,
};

const DRAWING_TEMPLATES_KEY = "forge.tv.drawingTemplates";

/** Persist Dealing Range as a Fib Retracement drawing template (once). */
export function seedDealingRangeTemplate(storage: KeyValueStorage): void {
  try {
    if (storage.get<string>(SEED_KEY, "") === "1") return;
    const all = storage.get<Record<string, Record<string, string>>>(DRAWING_TEMPLATES_KEY, {});
    const toolBucket = { ...(all[TOOL_NAME] ?? {}) };
    toolBucket[TEMPLATE_NAME] = JSON.stringify(DEALING_RANGE_OVERRIDES);
    storage.set(DRAWING_TEMPLATES_KEY, { ...all, [TOOL_NAME]: toolBucket });
    storage.set(SEED_KEY, "1");
  } catch {
    /* ignore */
  }
}

/**
 * Fib Retracement and Dealing Range are the same charting-library tool, so they
 * used to share one template: a fib edit rewrote the dealing range. Each one
 * keeps its own override map. The live template is put back to Fib after a
 * Dealing Range is drawn.
 */
export const DEALING_RANGE_STYLE_KEY = "forge.dealingRange.style.v1";
export const FIB_RETRACEMENT_STYLE_KEY = "forge.tv.fibRetracementStyle.v1";
export const DEALING_RANGE_IDS_KEY = "forge.dealingRange.ids.v1";
export const DEALING_RANGE_FAVORITE_KEY = "forge.dealingRange.favorite.v1";
/** The chart library stores Fib Retracement and Dealing Range under this one key. */
export const FIB_DEFAULTS_KEY = "linetoolfibretracement";
export const FIB_DEFAULTS_BACKUP_KEY = "forge.linetoolfibretracement.fib";
export const DEALING_DEFAULTS_BACKUP_KEY = "forge.linetoolfibretracement.dealing";
/** Same name shape as LineToolFibRetracement, so the chart's own favorite star accepts it. */
export const DEALING_RANGE_FAVORITE_TOOL = "LineToolDealingRange";
const USER_SETTINGS_MAP = "forge.tv.userSettings.v1";
const LINE_TOOLS_INFO_MODULE = 2627;
const FAVORITES_MODULE = 26744;
const LINE_TOOL_LOADER_MODULE = 77336;
/** The set `isLineToolName` reads. A name outside it cannot be drawn or favorited. */
const LINE_TOOL_NAMES_MODULE = 15764;
/** The watched value the favorite bar and the chart both select with. */
const ACTIVE_TOOL_MODULE = 928;

/** Fib template restored when nobody has saved a fib of their own yet. */
export const FIB_TEMPLATE_AFTER_DEALING_RANGE: Record<string, string | number | boolean> = {
  "linetoolfibretracement.coeffsAsPercents": false,
  "linetoolfibretracement.extendLines": false,
  "linetoolfibretracement.extendLinesLeft": false,
  "linetoolfibretracement.fillBackground": true,
  "linetoolfibretracement.showCoeffs": true,
  "linetoolfibretracement.showPrices": true,
  "linetoolfibretracement.transparency": 85,
  "linetoolfibretracement.level1.coeff": 0,
  "linetoolfibretracement.level1.color": "#787B86",
  "linetoolfibretracement.level1.text": "",
  "linetoolfibretracement.level1.visible": true,
  "linetoolfibretracement.level2.coeff": 0.236,
  "linetoolfibretracement.level2.text": "",
  "linetoolfibretracement.level2.visible": true,
  "linetoolfibretracement.level3.coeff": 0.382,
  "linetoolfibretracement.level3.text": "",
  "linetoolfibretracement.level3.visible": true,
  "linetoolfibretracement.level4.coeff": 0.5,
  "linetoolfibretracement.level4.color": "#4CAF50",
  "linetoolfibretracement.level4.text": "",
  "linetoolfibretracement.level4.visible": true,
  "linetoolfibretracement.level5.coeff": 0.618,
  "linetoolfibretracement.level5.text": "",
  "linetoolfibretracement.level5.visible": true,
  "linetoolfibretracement.level6.coeff": 0.786,
  "linetoolfibretracement.level6.text": "",
  "linetoolfibretracement.level6.visible": true,
  "linetoolfibretracement.level7.coeff": 1,
  "linetoolfibretracement.level7.color": "#787B86",
  "linetoolfibretracement.level7.text": "",
  "linetoolfibretracement.level7.visible": true,
  "linetoolfibretracement.level8.coeff": 1.618,
  "linetoolfibretracement.level8.text": "",
  "linetoolfibretracement.level8.visible": true,
  "linetoolfibretracement.level9.coeff": 2.618,
  "linetoolfibretracement.level9.visible": true,
  "linetoolfibretracement.level10.coeff": 3.618,
  "linetoolfibretracement.level10.visible": true,
  "linetoolfibretracement.level11.coeff": 4.236,
  "linetoolfibretracement.level11.visible": true,
};

export type FibOverrideMap = Record<string, string | number | boolean>;

interface StoredOverrides {
  readonly overrides: FibOverrideMap;
  readonly at: number;
}

interface StoredFavorite {
  readonly on: boolean;
  readonly at: number;
}

const SKIP_PROP_KEYS = new Set([
  "points",
  "intervalsVisibilities",
  "ownerSource",
  "frozen",
  "title",
  "symbol",
  "interval",
]);

let dealingRangeArmed = false;
let writingShapes = false;
let echoUntil = 0;
let defaultsOwner: "fib" | "dealing" = "fib";
let writingDefaults = false;
let chartWin: Window | null = null;

export function dealingRangeDefaultsOwner(): "fib" | "dealing" {
  return defaultsOwner;
}

export function isWritingFibDefaults(): boolean {
  return writingDefaults;
}

export function bindChartWindow(win: Window | null): void {
  chartWin = win;
  if (!win) return;
  installDealingRangeTool(win);
  registerDealingRangeName(win);
  installDealingRangeFavorite(win);
}

export function isDealingRangeArmed(): boolean {
  return dealingRangeArmed;
}

export function isDealingRangeProperties(props: Record<string, unknown> | null | undefined): boolean {
  if (!props) return false;
  const texts = new Set(levelTexts(props));
  return texts.has("Discount") && texts.has("Premium");
}

function levelTexts(props: Record<string, unknown>): string[] {
  const out: string[] = [];
  const visit = (node: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(node)) {
      if (SKIP_PROP_KEYS.has(key) || value == null) continue;
      if (typeof value === "string" && key === "text" && value.trim()) out.push(value.trim());
      else if (typeof value === "object" && !Array.isArray(value)) visit(value as Record<string, unknown>);
    }
  };
  visit(props);
  return out;
}

/** Flat `linetoolfibretracement.*` keys from a shape's properties. */
export function flattenFibOverrides(props: Record<string, unknown>): FibOverrideMap {
  const out: FibOverrideMap = {};
  const walk = (node: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      if (SKIP_PROP_KEYS.has(key) || value == null) continue;
      if (!prefix && (key === "visible" || key === "id" || key === "zOrder")) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        out[`linetoolfibretracement.${path}`] = value;
      } else if (typeof value === "object" && !Array.isArray(value)) {
        walk(value as Record<string, unknown>, path);
      }
    }
  };
  walk(props, "");
  return out;
}

export function nestedPropertiesFromOverrides(overrides: FibOverrideMap): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const parts = key.replace(/^linetoolfibretracement\./, "").split(".").filter(Boolean);
    if (parts.length === 0) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i] ?? "";
      const next = node[part];
      if (!next || typeof next !== "object" || Array.isArray(next)) node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1] ?? "";
    node[leaf] = value;
  }
  return root;
}

function asOverrideMap(value: unknown): FibOverrideMap | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const source =
    record.overrides && typeof record.overrides === "object" && !Array.isArray(record.overrides)
      ? (record.overrides as Record<string, unknown>)
      : record;
  const out: FibOverrideMap = {};
  for (const [key, entry] of Object.entries(source)) {
    if (!key.startsWith("linetoolfibretracement.")) continue;
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function stampOf(value: unknown): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  const at = (value as { at?: unknown }).at;
  return typeof at === "number" && Number.isFinite(at) ? at : 0;
}

export function readDealingRangeOverrides(storage: KeyValueStorage): FibOverrideMap {
  const saved = asOverrideMap(storage.get(DEALING_RANGE_STYLE_KEY, null));
  return saved ? { ...DEALING_RANGE_OVERRIDES, ...saved } : { ...DEALING_RANGE_OVERRIDES };
}

export function readFibRetracementOverrides(storage: KeyValueStorage): FibOverrideMap | null {
  return asOverrideMap(storage.get(FIB_RETRACEMENT_STYLE_KEY, null));
}

export function writeDealingRangeOverrides(
  storage: KeyValueStorage,
  props: Record<string, unknown>,
  at = Date.now(),
): FibOverrideMap {
  const overrides = { ...readDealingRangeOverrides(storage), ...flattenFibOverrides(props) };
  storage.set(DEALING_RANGE_STYLE_KEY, { overrides, at } satisfies StoredOverrides);
  return overrides;
}

export function writeFibRetracementOverrides(
  storage: KeyValueStorage,
  props: Record<string, unknown>,
  at = Date.now(),
): FibOverrideMap {
  const overrides = { ...(readFibRetracementOverrides(storage) ?? {}), ...flattenFibOverrides(props) };
  storage.set(FIB_RETRACEMENT_STYLE_KEY, { overrides, at } satisfies StoredOverrides);
  return overrides;
}

export function fibTemplateOverrides(storage: KeyValueStorage): FibOverrideMap {
  return readFibRetracementOverrides(storage) ?? { ...FIB_TEMPLATE_AFTER_DEALING_RANGE };
}

export function readDealingRangeIds(storage: KeyValueStorage): string[] {
  const raw = storage.get<unknown>(DEALING_RANGE_IDS_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is string => typeof id === "string" && id.length > 0);
}

export function rememberDealingRangeId(storage: KeyValueStorage, id: string): void {
  if (!id) return;
  const ids = readDealingRangeIds(storage);
  if (ids.includes(id)) return;
  storage.set(DEALING_RANGE_IDS_KEY, [...ids, id]);
}

export function forgetDealingRangeId(storage: KeyValueStorage, id: string): void {
  const ids = readDealingRangeIds(storage).filter((item) => item !== id);
  storage.set(DEALING_RANGE_IDS_KEY, ids);
}

export function isDealingRangeFavorite(storage: KeyValueStorage): boolean {
  const raw = storage.get<unknown>(DEALING_RANGE_FAVORITE_KEY, null);
  if (raw === true) return true;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  return (raw as { on?: unknown }).on === true;
}

export function setDealingRangeFavorite(storage: KeyValueStorage, on: boolean, at = Date.now()): boolean {
  storage.set(DEALING_RANGE_FAVORITE_KEY, { on, at } satisfies StoredFavorite);
  return on;
}

export function toggleDealingRangeFavorite(storage: KeyValueStorage, at = Date.now()): boolean {
  return setDealingRangeFavorite(storage, !isDealingRangeFavorite(storage), at);
}

/** Newer edit wins. Shape ids from both devices stay. */
export function mergeDealingRangeStyles(local: unknown, remote: unknown): StoredOverrides | null {
  const left = asOverrideMap(local);
  const right = asOverrideMap(remote);
  if (!left && !right) return null;
  if (!left) return { overrides: right as FibOverrideMap, at: stampOf(remote) };
  if (!right) return { overrides: left, at: stampOf(local) };
  const newerRemote = stampOf(remote) >= stampOf(local);
  return {
    overrides: newerRemote ? { ...left, ...right } : { ...right, ...left },
    at: Math.max(stampOf(local), stampOf(remote)),
  };
}

export function mergeDealingRangeIds(local: unknown, remote: unknown): string[] {
  const ids = new Set<string>();
  for (const list of [local, remote]) {
    if (!Array.isArray(list)) continue;
    for (const id of list) if (typeof id === "string" && id) ids.add(id);
  }
  return [...ids];
}

export function mergeDealingRangeFavorite(local: unknown, remote: unknown): StoredFavorite {
  const leftOn = local === true || (local as { on?: unknown } | null)?.on === true;
  const rightOn = remote === true || (remote as { on?: unknown } | null)?.on === true;
  const leftAt = stampOf(local);
  const rightAt = stampOf(remote);
  const on = rightAt >= leftAt ? rightOn : leftOn;
  return { on, at: Math.max(leftAt, rightAt) };
}

/**
 * A selected fib edit is stored as the fib template and the dealing range is
 * stamped back. A selected dealing-range edit never replaces the fib template.
 * An edit that landed on a shape the user did not select is put back.
 */
export function assignFibFamilyEdit(
  stores: { fib: FibOverrideMap | null; dealing: FibOverrideMap },
  input: { dealingRange: boolean; selected: boolean; props: FibOverrideMap },
): { fib: FibOverrideMap | null; dealing: FibOverrideMap; restampDealing: boolean; restampFib: boolean } {
  if (input.dealingRange && input.selected) {
    return { fib: stores.fib, dealing: { ...stores.dealing, ...input.props }, restampDealing: false, restampFib: true };
  }
  if (!input.dealingRange && input.selected) {
    return {
      fib: { ...(stores.fib ?? {}), ...input.props },
      dealing: stores.dealing,
      restampDealing: true,
      restampFib: false,
    };
  }
  return {
    fib: stores.fib,
    dealing: stores.dealing,
    restampDealing: input.dealingRange,
    restampFib: !input.dealingRange,
  };
}

function shapeProps(widget: IChartingLibraryWidget, id: string): Record<string, unknown> | null {
  try {
    return (widget.activeChart().getShapeById(id as never).getProperties() ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function selectedShapeIds(widget: IChartingLibraryWidget): string[] {
  try {
    const api = widget.activeChart() as {
      selection?: () => { allSources?: () => readonly string[] };
    };
    return (api.selection?.().allSources?.() ?? []).map((id) => String(id));
  } catch {
    return [];
  }
}

function armEcho(ms = 120): void {
  echoUntil = Math.max(echoUntil, Date.now() + ms);
}

function applyToShape(widget: IChartingLibraryWidget, id: string, overrides: FibOverrideMap, extendEcho = true): void {
  writingShapes = true;
  if (extendEcho) armEcho();
  try {
    widget.activeChart().getShapeById(id as never).setProperties(nestedPropertiesFromOverrides(overrides));
  } catch {
    /* the shape is not on this chart */
  } finally {
    writingShapes = false;
  }
}

export function rememberDealingRangesOnChart(widget: IChartingLibraryWidget, storage: KeyValueStorage): void {
  let chart: ReturnType<IChartingLibraryWidget["activeChart"]>;
  try {
    chart = widget.activeChart();
  } catch {
    return;
  }
  let shapes: { id?: unknown; name?: unknown }[] = [];
  try {
    shapes = chart.getAllShapes();
  } catch {
    return;
  }
  const haveStyle = asOverrideMap(storage.get(DEALING_RANGE_STYLE_KEY, null)) != null;
  for (const info of shapes) {
    const name = String(info.name ?? "");
    if (!/fibretracement/i.test(name)) continue;
    const id = String(info.id ?? "");
    if (!id) continue;
    const props = shapeProps(widget, id);
    if (!props || !isDealingRangeProperties(props)) continue;
    rememberDealingRangeId(storage, id);
    if (!haveStyle) writeDealingRangeOverrides(storage, props);
  }
  if (!readFibRetracementOverrides(storage)) captureFibTemplateFromChart(widget, storage);
}

function captureFibTemplateFromChart(widget: IChartingLibraryWidget, storage: KeyValueStorage): void {
  if (readFibRetracementOverrides(storage)) return;
  let shapes: { id?: unknown; name?: unknown }[] = [];
  try {
    shapes = widget.activeChart().getAllShapes();
  } catch {
    return;
  }
  for (const info of shapes) {
    if (!/fibretracement/i.test(String(info.name ?? ""))) continue;
    const id = String(info.id ?? "");
    if (!id || readDealingRangeIds(storage).includes(id)) continue;
    const props = shapeProps(widget, id);
    if (!props || isDealingRangeProperties(props)) continue;
    writeFibRetracementOverrides(storage, props);
    return;
  }
}

function restampIds(widget: IChartingLibraryWidget, ids: string[], overrides: FibOverrideMap): void {
  for (const id of ids) applyToShape(widget, id, overrides);
}

function readSettingsMap(storage: KeyValueStorage): Record<string, string> {
  const raw = storage.get<Record<string, string> | null>(USER_SETTINGS_MAP, null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

function writeSettingsMap(storage: KeyValueStorage, map: Record<string, string>): void {
  storage.set(USER_SETTINGS_MAP, map);
}

export function parseToolPrefs(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** A dealing-range edit keeps its own copy. A fib edit keeps the fib copy. */
export function routeFibRetracementDefault(
  map: Record<string, string>,
  incoming: string,
  owner: "fib" | "dealing",
  armed = dealingRangeArmed,
): Record<string, string> {
  const props = parseToolPrefs(incoming);
  const looksDealing = props != null && isDealingRangeProperties(props);
  const next = { ...map };
  if (owner === "dealing" || looksDealing) {
    next[DEALING_DEFAULTS_BACKUP_KEY] = incoming;
    const fibBackup = next[FIB_DEFAULTS_BACKUP_KEY];
    // While the user is about to draw a dealing range, the live default has to
    // stay on that tool. An edit of one that is already on the chart must not.
    if (armed && owner === "dealing") next[FIB_DEFAULTS_KEY] = incoming;
    else if (fibBackup) next[FIB_DEFAULTS_KEY] = fibBackup;
    else next[FIB_DEFAULTS_KEY] = incoming;
    return next;
  }
  next[FIB_DEFAULTS_BACKUP_KEY] = incoming;
  next[FIB_DEFAULTS_KEY] = incoming;
  return next;
}

/** Dealing Range levels laid over the fib tool's saved preferences. */
export function withDealingRangeLevels(base: Record<string, unknown> | null): Record<string, unknown> {
  return withLevels(base, nestedPropertiesFromOverrides(DEALING_RANGE_OVERRIDES));
}

function withLevels(
  base: Record<string, unknown> | null,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    const previous = out[key];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      previous &&
      typeof previous === "object" &&
      !Array.isArray(previous)
    ) {
      out[key] = { ...(previous as Record<string, unknown>), ...(value as Record<string, unknown>) };
    } else {
      out[key] = value;
    }
  }
  return out;
}

interface TvSettingsApi {
  getJSON(key: string, fallback: unknown): unknown;
  setJSON(key: string, value: unknown): void;
}

function tvSettings(win: Window | null | undefined): TvSettingsApi | null {
  const tv = (win as { TVSettings?: TvSettingsApi } | null | undefined)?.TVSettings;
  if (!tv || typeof tv.getJSON !== "function" || typeof tv.setJSON !== "function") return null;
  return tv;
}

export function restoreLiveFibDefaults(prefs: Record<string, unknown>): void {
  const tv = tvSettings(chartWin);
  if (!tv) return;
  writingDefaults = true;
  try {
    tv.setJSON(FIB_DEFAULTS_KEY, prefs);
  } catch {
    /* the chart library has not published its settings yet */
  } finally {
    writingDefaults = false;
  }
}

export function showDealingRangeDefaults(storage: KeyValueStorage): void {
  defaultsOwner = "dealing";
  const map = readSettingsMap(storage);
  const tv = tvSettings(chartWin);
  const current = tv?.getJSON(FIB_DEFAULTS_KEY, null);
  if (current && typeof current === "object" && !Array.isArray(current) && !isDealingRangeProperties(current as Record<string, unknown>)) {
    map[FIB_DEFAULTS_BACKUP_KEY] = JSON.stringify(current);
  } else if (map[FIB_DEFAULTS_KEY] && !isDealingRangeProperties(parseToolPrefs(map[FIB_DEFAULTS_KEY]) ?? {})) {
    map[FIB_DEFAULTS_BACKUP_KEY] = map[FIB_DEFAULTS_KEY];
  }
  const saved = parseToolPrefs(map[DEALING_DEFAULTS_BACKUP_KEY] ?? "");
  const base =
    current && typeof current === "object" && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : parseToolPrefs(map[FIB_DEFAULTS_BACKUP_KEY] ?? "");
  const prefs = saved ?? withDealingRangeLevels(base);
  const encoded = JSON.stringify(prefs);
  map[DEALING_DEFAULTS_BACKUP_KEY] = encoded;
  map[FIB_DEFAULTS_KEY] = encoded;
  writeSettingsMap(storage, map);
  restoreLiveFibDefaults(prefs);
}

export function showFibRetracementDefaults(storage: KeyValueStorage): boolean {
  defaultsOwner = "fib";
  const map = readSettingsMap(storage);
  const tv = tvSettings(chartWin);
  const current = tv?.getJSON(FIB_DEFAULTS_KEY, null);
  const currentRecord =
    current && typeof current === "object" && !Array.isArray(current) ? (current as Record<string, unknown>) : null;
  if (currentRecord && isDealingRangeProperties(currentRecord)) {
    map[DEALING_DEFAULTS_BACKUP_KEY] = JSON.stringify(currentRecord);
  }
  const saved = parseToolPrefs(map[FIB_DEFAULTS_BACKUP_KEY] ?? "");
  const savedFib = saved && !isDealingRangeProperties(saved) ? saved : null;
  const fib =
    savedFib ??
    (currentRecord && isDealingRangeProperties(currentRecord) ? withFibRetracementLevels(currentRecord) : null);
  if (!fib) {
    writeSettingsMap(storage, map);
    return tv != null;
  }
  const encoded = JSON.stringify(fib);
  map[FIB_DEFAULTS_BACKUP_KEY] = encoded;
  map[FIB_DEFAULTS_KEY] = encoded;
  writeSettingsMap(storage, map);
  restoreLiveFibDefaults(fib);
  return true;
}

function withFibRetracementLevels(base: Record<string, unknown>): Record<string, unknown> {
  return withLevels(base, nestedPropertiesFromOverrides(FIB_TEMPLATE_AFTER_DEALING_RANGE));
}

export function noteSelectedFibFamily(widget: IChartingLibraryWidget, storage: KeyValueStorage): void {
  const ids = selectedShapeIds(widget);
  const id = ids[0];
  if (!id) return;
  if (isDealingRangeShape(widget, storage, id)) defaultsOwner = "dealing";
  else defaultsOwner = "fib";
}

type PropNode = {
  setValue?: (value: unknown) => void;
  childs?: () => Record<string, PropNode>;
};

/** Discount / EQ / Premium on a fresh Dealing Range, before the user has saved one. */
export function applyDealingRangeProperties(props: { childs?: () => Record<string, PropNode> }): void {
  const root = props.childs?.();
  if (!root) return;
  const write = (node: PropNode | undefined, value: unknown) => node?.setValue?.(value);
  const setLevel = (name: string, coeff: number, color: string, text: string, visible: boolean) => {
    const level = root[name]?.childs?.();
    if (!level) return;
    write(level.coeff, coeff);
    write(level.color, color);
    write(level.text, text);
    write(level.visible, visible);
  };
  setLevel("level1", 0, "#26a69a", "Discount", true);
  setLevel("level2", 0.236, "#787B86", "", false);
  setLevel("level3", 0.382, "#787B86", "", false);
  setLevel("level4", 0.5, "#ff9800", "EQ", true);
  setLevel("level5", 0.618, "#787B86", "", false);
  setLevel("level6", 0.786, "#787B86", "", false);
  setLevel("level7", 1, "#ef5350", "Premium", true);
  for (let level = 8; level <= 24; level += 1) setLevel(`level${level}`, 0, "#787B86", "", false);
  write(root.transparency, 80);
  write(root.showText, true);
  write(root.showCoeffs, true);
  write(root.showPrices, true);
  write(root.fillBackground, true);
  write(root.coeffsAsPercents, false);
}

interface FibToolClass {
  new (model: unknown, properties: unknown, source: unknown, options: unknown): { name(): string };
  createProperties(theme: unknown, state?: unknown): {
    _defaultName?: string;
    mergeAndFire?: (state: unknown) => void;
  };
}

/**
 * A line tool class in the chart iframe, with its own saved defaults.
 * Fib Retracement keeps `linetoolfibretracement`.
 */
export function dealingRangeToolClass(win: Window, Fib: FibToolClass): FibToolClass {
  const factory = (win as unknown as { Function: typeof Function }).Function(
    "Fib",
    "applyDefaults",
    `return class LineToolDealingRange extends Fib {
      constructor(model, properties, source, options) {
        var theme = null;
        try { theme = model.backgroundTheme().spawnOwnership(); } catch (e) {}
        super(model, properties != null ? properties : LineToolDealingRange.createProperties(theme), source, options);
      }
      name() { return "Dealing Range"; }
      static createProperties(theme, state) {
        var props = Fib.createProperties(theme, state);
        try { props._defaultName = "linetooldealingrange"; } catch (e) {}
        if (state) return props;
        var saved = null;
        try {
          saved = window.TVSettings && window.TVSettings.getJSON("linetooldealingrange", null);
        } catch (e) {}
        if (saved && typeof props.mergeAndFire === "function") props.mergeAndFire(saved);
        else applyDefaults(props);
        return props;
      }
    };`,
  ) as (fib: FibToolClass, apply: typeof applyDealingRangeProperties) => FibToolClass;
  return factory(Fib, applyDealingRangeProperties);
}

type LoaderFactory = ((this: unknown, ...args: unknown[]) => unknown) & { __forge?: boolean };

type WebpackRequire = ((id: number) => unknown) & {
  m?: Record<number, LoaderFactory>;
  c?: Record<number, { exports: unknown }>;
};

type ChartWindow = Window & {
  Map: {
    prototype: {
      get: (this: Map<unknown, unknown>, key: unknown) => unknown;
      set: (this: Map<unknown, unknown>, key: unknown, value: unknown) => unknown;
    };
  };
};

/** Put Dealing Range on the chart's real tool-name list, or drawing and favorites both reject it. */
export function registerDealingRangeName(win: Window): boolean {
  const holder = win as Window & {
    __forgeDealingRangeNamed?: boolean;
    webpackChunktradingview?: { push: (data: unknown) => unknown };
  };
  if (holder.__forgeDealingRangeNamed) return true;
  if (!holder.webpackChunktradingview?.push) return false;
  let named = false;
  try {
    holder.webpackChunktradingview.push([
      ["forge-dealing-range-name"],
      {},
      (req: (id: number) => { simpleLineToolNames?: { add(name: string): void } }) => {
        const names = req(LINE_TOOL_NAMES_MODULE).simpleLineToolNames;
        if (!names || typeof names.add !== "function") throw new Error("line tool names are not loaded");
        names.add(DEALING_RANGE_FAVORITE_TOOL);
        holder.__forgeDealingRangeNamed = true;
        named = true;
      },
    ]);
  } catch {
    return false;
  }
  return named;
}

/** Register LineToolDealingRange beside the other drawing tools before that list is built. */
export function installDealingRangeTool(win: Window): void {
  const holder = win as Window & {
    __forgeDealingRangeTool?: boolean;
    webpackChunktradingview?: { push: (data: unknown) => unknown };
  };
  if (holder.__forgeDealingRangeTool) return;
  const proto = (win as ChartWindow).Map?.prototype;
  if (!proto?.set || !proto.get) return;
  holder.__forgeDealingRangeTool = true;
  const originalGet = proto.get;
  proto.get = function (this: Map<unknown, unknown>, key: unknown) {
    if (
      key === DEALING_RANGE_FAVORITE_TOOL &&
      !originalGet.call(this, key) &&
      typeof originalGet.call(this, "LineToolFibRetracement") === "function"
    ) {
      const fibLoader = originalGet.call(this, "LineToolFibRetracement") as () => Promise<FibToolClass>;
      const loader = async () => dealingRangeToolClass(win, await fibLoader());
      this.set(DEALING_RANGE_FAVORITE_TOOL, loader);
      return loader;
    }
    return originalGet.call(this, key);
  };
  const original = proto.set;
  proto.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    const result = original.call(this, key, value);
    if (key === "LineToolFibRetracement" && typeof value === "function" && !this.has(DEALING_RANGE_FAVORITE_TOOL)) {
      original.call(this, DEALING_RANGE_FAVORITE_TOOL, async () => {
        const Fib = (await (value as () => Promise<FibToolClass>)()) as FibToolClass;
        return dealingRangeToolClass(win, Fib);
      });
    }
    return result;
  };
  if (!holder.webpackChunktradingview?.push) return;
  try {
    holder.webpackChunktradingview.push([
      ["forge-dealing-range-tool"],
      {},
      (req: WebpackRequire) => {
        const factory = req.m?.[LINE_TOOL_LOADER_MODULE];
        if (!factory || factory.__forge || req.c?.[LINE_TOOL_LOADER_MODULE]) return;
        const wrapped = function (this: unknown, ...args: unknown[]) {
          const current = (win as ChartWindow).Map.prototype.set;
          (win as ChartWindow).Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
            const out = current.call(this, key, value);
            if (key === "LineToolFibRetracement" && typeof value === "function" && !this.has(DEALING_RANGE_FAVORITE_TOOL)) {
              current.call(this, DEALING_RANGE_FAVORITE_TOOL, async () => {
                const Fib = (await (value as () => Promise<FibToolClass>)()) as FibToolClass;
                return dealingRangeToolClass(win, Fib);
              });
            }
            return out;
          };
          try {
            return factory.apply(this, args);
          } finally {
            (win as ChartWindow).Map.prototype.set = current;
          }
        };
        wrapped.__forge = true;
        req.m![LINE_TOOL_LOADER_MODULE] = wrapped;
      },
    ]);
  } catch {
    /* the chart library has not published its loader yet */
  }
}

export function watchDealingRangeFrame(container: HTMLElement): () => void {
  const arm = () => {
    const iframe = container.querySelector("iframe");
    const win = iframe?.contentWindow;
    if (win) {
      installDealingRangeTool(win);
      registerDealingRangeName(win);
    }
    if (iframe && iframe.dataset.forgeDealingRangeLoad !== "1") {
      iframe.dataset.forgeDealingRangeLoad = "1";
      iframe.addEventListener("load", () => {
        const next = iframe.contentWindow;
        if (next) {
          installDealingRangeTool(next);
          registerDealingRangeName(next);
        }
      });
    }
  };
  arm();
  const observer = new MutationObserver(arm);
  observer.observe(container, { childList: true, subtree: true });
  return () => observer.disconnect();
}

interface FavoriteStore {
  addFavorite(name: string): boolean;
  removeFavorite(name: string): boolean;
  isFavorite(name: string): boolean;
}

interface LineToolsModule {
  lineToolsInfo?: Record<string, { localizedName?: string; icon?: string; name?: string }>;
}

interface FavoritesModule {
  LinetoolsFavoritesStore?: FavoriteStore;
}

/** Tell the chart library that Dealing Range is a favorite-able drawing tool. */
export function installDealingRangeFavorite(win: Window): boolean {
  const holder = win as Window & {
    webpackChunktradingview?: { push: (data: unknown) => unknown };
    __forgeDealingFavorites?: FavoriteStore;
  };
  if (holder.__forgeDealingFavorites) return true;
  if (!holder.webpackChunktradingview?.push) return false;
  let installed = false;
  try {
    holder.webpackChunktradingview.push([
      ["forge-dealing-range-fav"],
      {},
      (req: (id: number) => LineToolsModule & FavoritesModule) => {
        const info = req(LINE_TOOLS_INFO_MODULE).lineToolsInfo;
        const sample = info?.LineToolFibRetracement;
        const store = req(FAVORITES_MODULE).LinetoolsFavoritesStore;
        if (!info || !store) throw new Error("drawing favorites are not loaded yet");
        info[DEALING_RANGE_FAVORITE_TOOL] = {
          ...(sample ?? {}),
          name: DEALING_RANGE_FAVORITE_TOOL,
          localizedName: "Dealing Range",
        };
        holder.__forgeDealingFavorites = store;
        installed = true;
      },
    ]);
  } catch {
    return false;
  }
  return installed;
}

/**
 * A star click adds Dealing Range to the favorite bar. If it was stored but the
 * bar never drew it, add it again so the bar rebuilds. A second click, once the
 * button is visible, takes it off.
 */
export function toggleDealingRangeFavoriteStar(doc: Document): boolean | null {
  const store = (doc.defaultView as (Window & { __forgeDealingFavorites?: FavoriteStore }) | null)
    ?.__forgeDealingFavorites;
  if (!store) return null;
  const visible = Boolean(doc.querySelector(`[data-name="FavoriteToolbar${DEALING_RANGE_FAVORITE_TOOL}"]`));
  if (store.isFavorite(DEALING_RANGE_FAVORITE_TOOL) && visible) {
    store.removeFavorite(DEALING_RANGE_FAVORITE_TOOL);
    return false;
  }
  if (store.isFavorite(DEALING_RANGE_FAVORITE_TOOL)) store.removeFavorite(DEALING_RANGE_FAVORITE_TOOL);
  store.addFavorite(DEALING_RANGE_FAVORITE_TOOL);
  return store.isFavorite(DEALING_RANGE_FAVORITE_TOOL);
}

const INIT_LINE_TOOL_MODULE = 32755;

function readInitLineTool(win: Window): ((name: string) => Promise<unknown>) | null {
  const holder = win as Window & {
    __forgeInitLineTool?: (name: string) => Promise<unknown>;
    webpackChunktradingview?: { push: (data: unknown) => unknown };
  };
  if (holder.__forgeInitLineTool) return holder.__forgeInitLineTool;
  if (!holder.webpackChunktradingview?.push) return null;
  try {
    holder.webpackChunktradingview.push([
      ["forge-init-line-tool"],
      {},
      (req: (id: number) => { initLineTool?: (name: string) => Promise<unknown> }) => {
        const fn = req(INIT_LINE_TOOL_MODULE).initLineTool;
        if (fn) holder.__forgeInitLineTool = fn;
      },
    ]);
  } catch {
    return null;
  }
  return holder.__forgeInitLineTool ?? null;
}

function readActiveToolSetter(win: Window): ((name: string) => void) | null {
  const holder = win as Window & {
    __forgeActiveTool?: { setValue?: (name: string) => void };
    webpackChunktradingview?: { push: (data: unknown) => unknown };
  };
  if (typeof holder.__forgeActiveTool?.setValue === "function") {
    const tool = holder.__forgeActiveTool;
    return (name) => tool.setValue!(name);
  }
  if (!holder.webpackChunktradingview?.push) return null;
  try {
    holder.webpackChunktradingview.push([
      ["forge-active-line-tool"],
      {},
      (req: (id: number) => { tool?: { setValue?: (name: string) => void } }) => {
        const tool = req(ACTIVE_TOOL_MODULE).tool;
        if (typeof tool?.setValue !== "function") throw new Error("active drawing tool is not ready");
        holder.__forgeActiveTool = tool;
      },
    ]);
  } catch {
    return null;
  }
  const tool = holder.__forgeActiveTool;
  if (typeof tool?.setValue !== "function") return null;
  return (name) => tool.setValue!(name);
}

async function selectDealingRangeTool(_widget: IChartingLibraryWidget, win: Window | null): Promise<boolean> {
  if (!win) return false;
  installDealingRangeTool(win);
  if (!registerDealingRangeName(win)) return false;
  const init = readInitLineTool(win);
  const setTool = readActiveToolSetter(win);
  if (!init || !setTool) return false;
  try {
    await init(DEALING_RANGE_FAVORITE_TOOL);
  } catch {
    return false;
  }
  setTool(DEALING_RANGE_FAVORITE_TOOL);
  return true;
}

/** The next click draws a Dealing Range. Fib Retracement keeps its own defaults. */
export async function activateDealingRange(
  widget: IChartingLibraryWidget,
  storage: KeyValueStorage,
): Promise<void> {
  if (chartWin) {
    installDealingRangeTool(chartWin);
    installDealingRangeFavorite(chartWin);
  }
  if (await selectDealingRangeTool(widget, chartWin)) return;
  captureFibTemplateFromChart(widget, storage);
  dealingRangeArmed = true;
  showDealingRangeDefaults(storage);
  try {
    await widget.selectLineTool("fib_retracement");
  } catch {
    /* chart not ready */
  }
}

/** The native Fib Retracement tool gets its own saved settings back. */
export function disarmDealingRange(widget: IChartingLibraryWidget, storage: KeyValueStorage): void {
  if (!dealingRangeArmed && defaultsOwner !== "dealing") return;
  dealingRangeArmed = false;
  showFibRetracementDefaults(storage);
  restampIds(widget, readDealingRangeIds(storage), readDealingRangeOverrides(storage));
}

/**
 * A new shape drawn while Dealing Range is armed belongs to Dealing Range.
 * Returns true when the generic fib color path must leave this shape alone.
 */
export function claimDealingRangeShape(
  widget: IChartingLibraryWidget,
  storage: KeyValueStorage,
  id: string,
): boolean {
  if (readDealingRangeIds(storage).includes(id)) return true;
  const props = shapeProps(widget, id);
  if (dealingRangeArmed || (props && isDealingRangeProperties(props))) {
    rememberDealingRangeId(storage, id);
    dealingRangeArmed = false;
    const style = readDealingRangeOverrides(storage);
    showFibRetracementDefaults(storage);
    const putBack = () => applyToShape(widget, id, style);
    putBack();
    for (const delay of [120, 400, 900]) window.setTimeout(putBack, delay);
    return true;
  }
  return false;
}

export function isDealingRangeShape(widget: IChartingLibraryWidget, storage: KeyValueStorage, id: string): boolean {
  if (readDealingRangeIds(storage).includes(id)) return true;
  const props = shapeProps(widget, id);
  return props != null && isDealingRangeProperties(props);
}

export function settleFibFamilyEdit(
  widget: IChartingLibraryWidget,
  storage: KeyValueStorage,
  id: string,
): void {
  if (writingShapes) return;
  const props = shapeProps(widget, id);
  if (!props) return;
  const known = readDealingRangeIds(storage).includes(id);
  if (Date.now() < echoUntil) {
    if (known && !isDealingRangeProperties(props)) {
      applyToShape(widget, id, readDealingRangeOverrides(storage), false);
    }
    return;
  }
  const dealingRange = known || isDealingRangeProperties(props);
  if (dealingRange) rememberDealingRangeId(storage, id);
  const selected = selectedShapeIds(widget).includes(id);
  if (selected) defaultsOwner = dealingRange ? "dealing" : "fib";
  const next = assignFibFamilyEdit(
    { fib: readFibRetracementOverrides(storage), dealing: readDealingRangeOverrides(storage) },
    { dealingRange, selected, props: flattenFibOverrides(props) },
  );
  if (dealingRange && selected) writeDealingRangeOverrides(storage, props);
  if (!dealingRange && selected) writeFibRetracementOverrides(storage, props);
  if (next.restampDealing) restampIds(widget, readDealingRangeIds(storage), readDealingRangeOverrides(storage));
  if (!selected && !dealingRange) {
    const fib = next.fib ?? readFibRetracementOverrides(storage);
    if (fib) restampIds(widget, [id], fib);
  }
}

/**
 * Monochrome TV-style icon (28×28, fill=currentColor) — Premium / EQ / Discount
 * bands as horizontal lines with endpoint nodes, matching Fib Retracement language.
 */
const DEALING_RANGE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><g fill="currentColor" fill-rule="nonzero"><path d="M3 6h22v-1H3z"/><path d="M3 14h22v-1H3z"/><path d="M3 22h22v-1H3z"/><path d="M3 6v15h1V6z"/><path d="M3.5 23a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm0 1a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/><path d="M24.5 7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm0 1a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/><path d="M24.5 15a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm0 1a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></g></svg>';

function toggleState(win: Window | null): boolean | null {
  const store = (win as (Window & { __forgeDealingFavorites?: { isFavorite(name: string): boolean } }) | null)
    ?.__forgeDealingFavorites;
  if (!store) return null;
  return store.isFavorite(DEALING_RANGE_FAVORITE_TOOL);
}

function paintLibraryStar(doc: Document, star: HTMLElement, on: boolean): void {
  const checked = [...(doc.querySelector("[class*='favorite-'][class*='checked-']")?.classList ?? [])].find((name) =>
    name.startsWith("checked-"),
  );
  if (checked) star.classList.toggle(checked, on);
  const filled = [...doc.querySelectorAll<HTMLElement>("[class*='favorite-'][class*='checked-']")].find(
    (node) => node !== star,
  );
  if (on && filled) star.innerHTML = filled.innerHTML;
  else if (!on && star.dataset.forgeStarEmpty) star.innerHTML = star.dataset.forgeStarEmpty;
  star.setAttribute("aria-pressed", on ? "true" : "false");
  star.style.color = on ? "#fbc02d" : "";
}

function dealingRangeFavoriteHost(doc: Document): HTMLElement {
  const named = [...doc.querySelectorAll<HTMLElement>('[data-name="favorite-drawings-toolbar"]')];
  const library = named.find((bar) => bar.dataset.forgeDealingRangeBar !== "1");
  const floating = doc
    .querySelector<HTMLElement>("[data-name^='FavoriteToolbar']")
    ?.closest<HTMLElement>(".tv-floating-toolbar");
  const host =
    library ??
    (floating && floating.dataset.forgeDealingRangeBar !== "1" ? floating : null) ??
    named[0] ??
    null;
  if (host) return host;
  const bar = doc.createElement("div");
  bar.setAttribute("data-name", "favorite-drawings-toolbar");
  bar.setAttribute("data-forge-dealing-range-bar", "1");
  bar.style.cssText =
    "position:fixed;left:64px;top:48px;z-index:100;display:flex;align-items:center;gap:2px;padding:2px;border-radius:6px;";
  doc.body.appendChild(bar);
  return bar;
}

/** A favorite Dealing Range gets its own button on the favorite-tools bar. */
export function syncDealingRangeFavorite(
  doc: Document,
  storage: KeyValueStorage,
  onActivate: () => void,
): void {
  if (doc.querySelector(`[data-name="FavoriteToolbar${DEALING_RANGE_FAVORITE_TOOL}"]`)) {
    doc.querySelector("[data-forge-dealing-range-fav]")?.remove();
    return;
  }
  const on = isDealingRangeFavorite(storage);
  const existing = doc.querySelector<HTMLElement>("[data-forge-dealing-range-fav]");
  const ownBar = doc.querySelector<HTMLElement>("[data-forge-dealing-range-bar='1']");
  if (!on) {
    existing?.remove();
    ownBar?.remove();
    return;
  }
  const host = dealingRangeFavoriteHost(doc);
  if (ownBar && ownBar !== host && ownBar.childElementCount === 0) ownBar.remove();
  if (existing?.parentElement === host) return;
  const sample = host.querySelector<HTMLElement>("[data-name^='LineTool']");
  const button = existing ?? ((sample?.cloneNode(true) as HTMLElement | undefined) ?? doc.createElement("div"));
  if (!sample && !existing) {
    button.style.cssText =
      "width:28px;height:28px;display:flex;align-items:center;justify-content:center;cursor:pointer;";
  }
  button.setAttribute("data-forge-dealing-range-fav", "1");
  button.setAttribute("data-name", "ForgeDealingRangeFavorite");
  button.setAttribute("title", "Dealing Range");
  button.setAttribute("aria-label", "Dealing Range");
  if (!button.querySelector("svg")) {
    const svg = sample?.querySelector("svg");
    if (svg) button.appendChild(svg.cloneNode(true));
  }
  const icon = button.querySelector("svg");
  if (icon) icon.outerHTML = DEALING_RANGE_ICON;
  else button.innerHTML = DEALING_RANGE_ICON;
  if (!button.dataset.forgeDealingRangeBound) {
    button.dataset.forgeDealingRangeBound = "1";
    button.addEventListener("pointerdown", (ev) => ev.stopPropagation(), true);
    button.addEventListener(
      "click",
      (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        onActivate();
      },
      true,
    );
  }
  host.appendChild(button);
  const display = doc.defaultView?.getComputedStyle(host).display;
  if (display === "none") host.style.setProperty("display", "flex", "important");
  host.style.removeProperty("visibility");
}

/**
 * Inject "Dealing Range" under Pitchfan in the Fibonacci flyout (CL has no API for this).
 * Best-effort DOM patch inside the chart iframe — clones a native row so icon/theme match.
 */
export function mountDealingRangeFlyoutInjector(
  container: HTMLElement,
  storage: KeyValueStorage,
  onActivate: () => void,
  onDisarm: () => void,
): () => void {
  let observer: MutationObserver | null = null;
  let iframeObserver: MutationObserver | null = null;
  let cancelled = false;
  let listened: Document | null = null;

  const onDocClick = (ev: Event) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    if (target.closest(`[data-name="FavoriteToolbar${DEALING_RANGE_FAVORITE_TOOL}"]`)) return;
    if (target.closest("[data-name^='FavoriteToolbar']")) {
      onDisarm();
      return;
    }
    if (target.closest("[data-forge-dealing-range], [data-forge-dealing-range-fav]")) return;
    const row = target.closest("[data-name^='LineTool']");
    if (!row) return;
    onDisarm();
  };

  const inject = (doc: Document) => {
    if (cancelled) return;
    bindChartWindow(doc.defaultView);
    const store = (doc.defaultView as (Window & { __forgeDealingFavorites?: FavoriteStore }) | null)
      ?.__forgeDealingFavorites;
    const shown = doc.defaultView as (Window & { __forgeDealingFavoriteShown?: boolean }) | null;
    if (store && shown && !shown.__forgeDealingFavoriteShown) {
      shown.__forgeDealingFavoriteShown = true;
      const wanted = isDealingRangeFavorite(storage) || store.isFavorite(DEALING_RANGE_FAVORITE_TOOL);
      if (store.isFavorite(DEALING_RANGE_FAVORITE_TOOL)) store.removeFavorite(DEALING_RANGE_FAVORITE_TOOL);
      if (wanted) store.addFavorite(DEALING_RANGE_FAVORITE_TOOL);
    }
    const libraryOn = toggleState(doc.defaultView);
    if (libraryOn === true) setDealingRangeFavorite(storage, true);
    const restored = doc.defaultView as (Window & { __forgeFibDefaultsRestored?: boolean }) | null;
    if (
      restored &&
      !restored.__forgeFibDefaultsRestored &&
      !dealingRangeArmed &&
      dealingRangeDefaultsOwner() === "fib" &&
      showFibRetracementDefaults(storage)
    ) {
      restored.__forgeFibDefaultsRestored = true;
    }
    syncDealingRangeFavorite(doc, storage, onActivate);
    // Already injected?
    if (doc.querySelector("[data-forge-dealing-range]")) return;

    // Prefer the native Pitchfan menuitem (correct classes + icon wrapper).
    const pitchfanRow =
      (doc.querySelector('[data-name="LineToolPitchfan"]') as HTMLElement | null) ??
      (() => {
        const label = Array.from(doc.querySelectorAll("div,span,button,a,li")).find((el) => {
          const t = (el.textContent ?? "").trim();
          return t === "Pitchfan" || t.startsWith("Pitchfan");
        });
        if (!label) return null;
        let row: HTMLElement | null = label as HTMLElement;
        for (let i = 0; i < 6 && row; i += 1) {
          if (row.getAttribute("data-role") === "menuitem" || row.getAttribute("role") === "menuitem") {
            return row;
          }
          if ((row.textContent ?? "").includes("Pitchfan") && row.querySelector("svg") && row.childElementCount <= 6) {
            return row;
          }
          row = row.parentElement;
        }
        return row;
      })();
    if (!pitchfanRow || !pitchfanRow.parentElement) return;

    const item = pitchfanRow.cloneNode(true) as HTMLElement;
    item.setAttribute("data-forge-dealing-range", "1");
    item.setAttribute("data-name", DEALING_RANGE_FAVORITE_TOOL);
    item.removeAttribute("data-tooltip");
    item.removeAttribute("aria-keyshortcuts");

    const iconHost = item.querySelector(".icon-jFqVJoPk, [class*='icon-']") ?? item.querySelector("svg")?.parentElement;
    if (iconHost) {
      iconHost.innerHTML = DEALING_RANGE_ICON;
    } else {
      const svg = item.querySelector("svg");
      if (svg) svg.outerHTML = DEALING_RANGE_ICON;
    }

    // Replace label text while keeping hotkey / layout spans intact when present.
    const walker = doc.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    let replaced = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const value = node.textContent ?? "";
      if (value.includes("Pitchfan")) {
        node.textContent = value.replace(/Pitchfan/g, "Dealing Range");
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      item.appendChild(doc.createTextNode("Dealing Range"));
    }

    const nativeStar = item.querySelector<HTMLElement>("[class*='favorite-']");
    if (nativeStar) {
      nativeStar.setAttribute("data-forge-dealing-range-star", "1");
      nativeStar.dataset.forgeStarEmpty = nativeStar.innerHTML;
      paintLibraryStar(doc, nativeStar, isDealingRangeFavorite(storage));
    }

    const onRowPointer = (ev: Event) => {
      const target = ev.target;
      if (target instanceof Element && target.closest("[data-forge-dealing-range-star], [class*='favorite-']")) {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof (ev as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation === "function") {
          (ev as Event & { stopImmediatePropagation: () => void }).stopImmediatePropagation();
        }
        bindChartWindow(doc.defaultView);
        const on = toggleDealingRangeFavoriteStar(doc);
        if (on == null) setDealingRangeFavorite(storage, toggleDealingRangeFavorite(storage));
        else setDealingRangeFavorite(storage, on);
        if (nativeStar) paintLibraryStar(doc, nativeStar, isDealingRangeFavorite(storage));
        syncDealingRangeFavorite(doc, storage, onActivate);
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      onActivate();
      try {
        doc.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      } catch {
        /* ignore */
      }
    };
    item.addEventListener("pointerdown", onRowPointer, true);
    item.addEventListener(
      "click",
      (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      },
      true,
    );

    if (pitchfanRow.nextSibling) pitchfanRow.parentElement.insertBefore(item, pitchfanRow.nextSibling);
    else pitchfanRow.parentElement.appendChild(item);
  };

  const watchDoc = (doc: Document) => {
    inject(doc);
    if (listened !== doc) {
      listened = doc;
      doc.addEventListener("pointerdown", onDocClick, true);
      doc.addEventListener("click", onDocClick, true);
    }
    observer?.disconnect();
    observer = new MutationObserver(() => inject(doc));
    observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });
  };

  const bindIframe = () => {
    const iframe = container.querySelector("iframe");
    if (!iframe) return false;
    const attach = () => {
      try {
        const doc = iframe.contentDocument;
        if (doc?.body) watchDoc(doc);
      } catch {
        /* cross-origin — should not happen for CL iframe */
      }
    };
    if (iframe.contentDocument?.readyState === "complete") attach();
    else iframe.addEventListener("load", attach);
    return true;
  };

  if (!bindIframe()) {
    iframeObserver = new MutationObserver(() => {
      if (bindIframe()) iframeObserver?.disconnect();
    });
    iframeObserver.observe(container, { childList: true, subtree: true });
  }

  return () => {
    cancelled = true;
    observer?.disconnect();
    iframeObserver?.disconnect();
  };
}
