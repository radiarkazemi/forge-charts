/**
 * Pull / push Radiar (account) chart state across devices.
 */

import { LAYOUT_STAMP_KEY, type KeyValueStorage } from "@/application";
import { acknowledgeProfileDirty, readProfileDirty } from "@/application/profile-dirty";
import { CURRENT_LAYOUT_KEY } from "@/infrastructure/tradingview/local-save-load-adapter";
import { isDevSite } from "@/dev-site";
import { readAccessToken } from "@/features/auth/dev-access";
import {
  applyProfilePayload,
  collectProfilePayload,
  mergeAccountLayout,
  mergePortableDrawingAssets,
  mergeNamedStudyTemplates,
  mergeNamedChartTemplates,
  mergeNamedLayouts,
  readLocalStamp,
  touchLocalStamp,
  type ProfilePayload,
} from "./profile-blob";
import {
  holdProfilePersist,
  mergeUserSettings,
  readSettingsStamps,
  readUserSettings,
  writeSettingsStamps,
  writeUserSettings,
  USER_SETTINGS_KEY,
  USER_SETTINGS_META_KEY,
} from "./settings-adapter";

const SYNC_KEY_SESSION = "forge.profile.syncKey.v1";
const ACCOUNT_KEY_SESSION = "forge.profile.accountKey.v1";
const USERNAME_SESSION = "forge.profile.username.v1";
const CREDS_LOCAL = "forge.profile.syncCreds.v1";
const SIGNED_OUT_KEY = "forge.auth.signedOut.v1";

/** Fired when a cloud conflict merged drawings into this browser. The chart repaints them. */
export const DRAWINGS_UPDATED_EVENT = "forge:drawings-updated";
/** Fired when chart properties arrived from the other computer. The chart reloads them. */
export const SETTINGS_UPDATED_EVENT = "forge:settings-updated";

export interface ProfileSyncCredentials {
  readonly accountKey: string;
  readonly syncKey: string;
}

/** Development profiles live on the dev host and need its signed-in session as well. */
function accessHeader(): Record<string, string> {
  const token = readAccessToken();
  return token ? { "X-Forge-Access": token } : {};
}

function apiBase(): string {
  // Development profiles are stored on the dev host, apart from the product ones.
  if (isDevSite()) return "/api/forge-dev-profile";
  // Same-origin when served from forgechart.ir; Vite proxies /api/forge-profile in dev.
  return "/api/forge-profile";
}

function rememberCreds(creds: ProfileSyncCredentials | null): void {
  try {
    if (!creds) localStorage.removeItem(CREDS_LOCAL);
    else localStorage.setItem(CREDS_LOCAL, JSON.stringify({ ...creds, username: readProfileUsername() }));
  } catch {
    /* private mode */
  }
}

function readProfileUsername(): string {
  try {
    const fromSession = (sessionStorage.getItem(USERNAME_SESSION) || "").trim().toLowerCase();
    if (fromSession) return fromSession;
  } catch {
    /* private mode */
  }
  try {
    const raw = localStorage.getItem(CREDS_LOCAL);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { username?: string };
    return String(parsed.username || "").trim().toLowerCase();
  } catch {
    return "";
  }
}

function validCreds(syncKey: string, accountKey: string): ProfileSyncCredentials | null {
  if (syncKey.length === 64 && accountKey.length === 64) return { syncKey, accountKey };
  return null;
}

export function storeSyncCredentials(creds: ProfileSyncCredentials, username?: string): void {
  try {
    sessionStorage.setItem(SYNC_KEY_SESSION, creds.syncKey);
    sessionStorage.setItem(ACCOUNT_KEY_SESSION, creds.accountKey);
    if (username?.trim()) sessionStorage.setItem(USERNAME_SESSION, username.trim().toLowerCase());
  } catch {
    /* private mode */
  }
  // Survive a closed phone browser. The password itself is never stored.
  rememberCreds(creds);
}

export function clearSyncCredentials(): void {
  try {
    sessionStorage.removeItem(SYNC_KEY_SESSION);
    sessionStorage.removeItem(ACCOUNT_KEY_SESSION);
    sessionStorage.removeItem(USERNAME_SESSION);
  } catch {
    /* ignore */
  }
  rememberCreds(null);
}

export function readSyncCredentials(): ProfileSyncCredentials | null {
  try {
    if (sessionStorage.getItem(SIGNED_OUT_KEY) === "1") return null;
  } catch {
    /* ignore */
  }
  try {
    const fromSession = validCreds(
      sessionStorage.getItem(SYNC_KEY_SESSION) || "",
      sessionStorage.getItem(ACCOUNT_KEY_SESSION) || "",
    );
    if (fromSession) {
      // A refresh keeps the tab key. Copy it so the next closed browser can still sync.
      rememberCreds(fromSession);
      return fromSession;
    }
  } catch {
    /* ignore */
  }
  try {
    const raw = localStorage.getItem(CREDS_LOCAL);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ProfileSyncCredentials> & { username?: string };
    const creds = validCreds(parsed.syncKey || "", parsed.accountKey || "");
    if (!creds) return null;
    const savedName = String(parsed.username || "").trim().toLowerCase();
    if (savedName) {
      try {
        sessionStorage.setItem(USERNAME_SESSION, savedName);
      } catch {
        /* private mode */
      }
    }
    try {
      sessionStorage.setItem(SYNC_KEY_SESSION, creds.syncKey);
      sessionStorage.setItem(ACCOUNT_KEY_SESSION, creds.accountKey);
    } catch {
      /* ignore */
    }
    return creds;
  } catch {
    return null;
  }
}

interface RemoteProfile {
  readonly updatedAt: number;
  readonly payload: ProfilePayload | null;
}

export interface ProfilePullResult {
  readonly appliedRemote: boolean;
  readonly drawingsChanged: boolean;
  readonly settingsChanged: boolean;
}

function stableSettings(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}

function asSettings(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

function asStamps(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "number" && Number.isFinite(entry)) out[key] = entry;
  }
  return out;
}

/** Fold the other computer's drawings and settings in before this device publishes. */
function absorbRemoteEdits(storage: KeyValueStorage, payload: ProfilePayload | null | undefined): {
  drawingsChanged: boolean;
  settingsChanged: boolean;
} {
  if (!payload?.keys) return { drawingsChanged: false, settingsChanged: false };
  const beforeSettings = stableSettings(readUserSettings(storage));
  const drawingsChanged = mergePortableDrawingAssets(storage, payload.keys);
  const dirty = readProfileDirty(storage);
  if (payload.keys["forge.tv.studyTemplates"] !== undefined) storage.set("forge.tv.studyTemplates",
    mergeNamedStudyTemplates(storage.get("forge.tv.studyTemplates", []), payload.keys["forge.tv.studyTemplates"], dirty));
  if (payload.keys["forge.tv.chartTemplates"] !== undefined) storage.set("forge.tv.chartTemplates",
    mergeNamedChartTemplates(storage.get("forge.tv.chartTemplates", {}), payload.keys["forge.tv.chartTemplates"], dirty));
  if (payload.keys[USER_SETTINGS_KEY] !== undefined || payload.keys[USER_SETTINGS_META_KEY] !== undefined) {
    const merged = mergeUserSettings(
      readUserSettings(storage),
      asSettings(payload.keys[USER_SETTINGS_KEY]),
      readSettingsStamps(storage),
      asStamps(payload.keys[USER_SETTINGS_META_KEY]),
    );
    writeUserSettings(storage, merged.map);
    writeSettingsStamps(storage, merged.stamps);
  }
  const layoutChanged = mergeAccountLayout(storage, payload.keys, false);
  return {
    drawingsChanged,
    settingsChanged: beforeSettings !== stableSettings(readUserSettings(storage)) || layoutChanged,
  };
}

async function fetchRemote(creds: ProfileSyncCredentials, meta = false): Promise<RemoteProfile | null> {
  const stamp = meta ? "&meta=1" : "";
  const url = `${apiBase()}/v1/profile?accountKey=${encodeURIComponent(creds.accountKey)}${stamp}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${creds.syncKey}`,
      ...accessHeader(),
      Accept: "application/json",
      "X-Forge-Profile-CAS": "1",
    },
    cache: "no-store",
  });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`profile pull failed (${res.status})`);
  const data = (await res.json()) as {
    updatedAt?: number;
    payload?: ProfilePayload | null;
    casVersion?: number;
  };
  if (data.casVersion !== 1) throw new Error("Profile server does not support CAS; reload after server upgrade");
  if (!Number.isSafeInteger(data.updatedAt) || (data.updatedAt ?? -1) < 0 ||
      (!meta && !("payload" in data)) ||
      (data.payload != null && (data.payload.version !== 1 || !data.payload.keys || typeof data.payload.keys !== "object" || Array.isArray(data.payload.keys))) ||
      (!meta && Number(data.updatedAt) > 0 && data.payload == null)) {
    throw new Error("Malformed profile response");
  }
  return { updatedAt: Number(data.updatedAt), payload: data.payload ?? null };

}

async function pushRemote(
  creds: ProfileSyncCredentials,
  storage: KeyValueStorage,
  updatedAt: number,
  remotePayload?: ProfilePayload | null,
): Promise<{ ok: boolean; updatedAt: number; conflict?: RemoteProfile; sentLocal?: string }> {
  const local = collectProfilePayload(storage);
  const sentLocal = JSON.stringify(local);
  const dirty = readProfileDirty(storage);
  // Device-local live view snapshots are not an account's drawing identity.
  // Keep the existing remote seed and its other-device panes intact; explicit
  // named layout saves and portable drawing state continue to synchronize.
  const keys = { ...local.keys, ...(remotePayload?.keys ?? {}) };
  const remote = remotePayload?.keys;
  if (remote) {
    // Only independently merged drawing/style state and explicit account
    // intent may replace an existing remote key. Unknown keys and unrelated
    // safety data cannot be clobbered by a routine drawing update.
    const portable = ["forge.tv.lineTools", "forge.tv.drawingStyles.v1", "forge.tv.toolStyles.v1",
      "forge.tv.drawingTemplates", "forge.dealingRange.style.v1", "forge.tv.fibRetracementStyle.v1",
      "forge.dealingRange.ids.v1", "forge.dealingRange.favorite.v1",
      USER_SETTINGS_KEY, USER_SETTINGS_META_KEY] as const;
    for (const key of portable) {
      const typed = key as keyof typeof keys;
      if (local.keys[typed] !== undefined) keys[typed] = local.keys[typed];
    }
    keys["forge.tv.charts"] = mergeNamedLayouts(local.keys["forge.tv.charts"], remote["forge.tv.charts"], dirty, true);
    keys["forge.tv.studyTemplates"] = mergeNamedStudyTemplates(local.keys["forge.tv.studyTemplates"], remote["forge.tv.studyTemplates"], dirty);
    keys["forge.tv.chartTemplates"] = mergeNamedChartTemplates(local.keys["forge.tv.chartTemplates"], remote["forge.tv.chartTemplates"], dirty);
    const l = local.keys["forge.settings.v1"] as Record<string, unknown> | undefined;
    const r = remote["forge.settings.v1"] as Record<string, unknown> | undefined;
    if (r && l) {
      const settings = { ...r };
      for (const field of ["watchlist", "theme", "language"]) {
        if (dirty[field] && Object.hasOwn(l, field)) settings[field] = l[field];
      }
      if (dirty.layout) {
        for (const field of ["chartLayout", "paneSymbols", "layoutSync", "lastSymbol", "lastInterval"]) {
          if (Object.hasOwn(l, field)) settings[field] = l[field];
        }
        keys[LAYOUT_STAMP_KEY] = local.keys[LAYOUT_STAMP_KEY];
      }
      keys["forge.settings.v1"] = settings;
    }
    if (dirty.layout || Object.keys(dirty).some(field => field.startsWith("namedLayout:"))) {
      keys[CURRENT_LAYOUT_KEY] = local.keys[CURRENT_LAYOUT_KEY] ?? remote[CURRENT_LAYOUT_KEY];
    }
  }
  const payload: ProfilePayload = { version: 1, keys };
  const res = await fetch(`${apiBase()}/v1/profile`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${creds.syncKey}`,
      ...accessHeader(),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      accountKey: creds.accountKey,
      // Send both for old servers; only expectedUpdatedAt is the strict CAS
      // protocol. Zero must be serialized, not omitted.
      updatedAt,
      expectedUpdatedAt: updatedAt,
      payload,
      // Lets the owner directory name this profile. The server keeps it only
      // when it hashes to accountKey. The password is not sent.
      ...(readProfileUsername() ? { username: readProfileUsername() } : {}),
    }),
  });
  if (res.status === 409) {
    const data = (await res.json()) as { updatedAt?: number; payload?: ProfilePayload | null; casVersion?: number };
    // A vanished or malformed conflict body cannot be merged safely.
    if (data.casVersion !== 1 || !Number.isSafeInteger(data.updatedAt) || Number(data.updatedAt) <= 0 ||
        !data.payload || data.payload.version !== 1 || !data.payload.keys ||
        typeof data.payload.keys !== "object" || Array.isArray(data.payload.keys)) {
      throw new Error("Unmergeable profile conflict");
    }
    return { ok: false, updatedAt: Number(data.updatedAt),
      conflict: { updatedAt: Number(data.updatedAt), payload: data.payload } };
  }
  if (!res.ok) throw new Error(`profile push failed (${res.status})`);
  const data = (await res.json()) as { updatedAt?: number; casVersion?: number };
  if (data.casVersion !== 1 || !Number.isSafeInteger(data.updatedAt) || Number(data.updatedAt) <= updatedAt) {
    throw new Error("Profile server did not advance revision");
  }
  acknowledgeProfileDirty(storage, dirty);
  return { ok: true, updatedAt: Number(data.updatedAt), sentLocal };

}

/**
 * On login: pull remote if newer, else push local.
 * Returns whether local storage was replaced (caller should remount chart services).
 */
export async function syncProfileOnLogin(
  storage: KeyValueStorage,
  creds: ProfileSyncCredentials,
): Promise<{ appliedRemote: boolean }> {
  storeSyncCredentials(creds);
  let remote: RemoteProfile | null = null;
  try {
    remote = await fetchRemote(creds);
  } catch {
    // Offline / API down — keep local, still try a later push.
    return { appliedRemote: false };
  }
  if (!remote) return { appliedRemote: false };

  const localAt = readLocalStamp(storage);
  const hasLocalAutosave = Boolean(
    storage.get<unknown>("forge.tv.autosave.v3", undefined) ||
      storage.get<unknown>("forge.tv.charts", undefined),
  );

  if (remote.payload && remote.updatedAt > localAt) {
    const remoteTools = JSON.stringify(remote.payload.keys?.["forge.tv.lineTools"] ?? null);
    holdProfilePersist();
    applyProfilePayload(storage, remote.payload);
    touchLocalStamp(storage, remote.updatedAt);
    // This device had a trendline the other one did not. Publish the union.
    const merged = JSON.stringify(storage.get("forge.tv.lineTools", null));
    if (merged !== remoteTools || Object.keys(readProfileDirty(storage)).length) {
      try {
        const result = await pushRemote(creds, storage, remote.updatedAt, remote.payload);
        if (result.ok) touchLocalStamp(storage, result.updatedAt);
      } catch {
        /* offline */
      }
    }
    return { appliedRemote: true };
  }

  // Remote empty or older — publish this device if we have anything.
  if (hasLocalAutosave || localAt > 0) {
    // Even apparently older remote data can contain drawings from another
    // device; a client clock is not proof that its local snapshot is complete.
    if (remote.payload) absorbRemoteEdits(storage, remote.payload);
    try {
      const result = await pushRemote(creds, storage, remote.updatedAt, remote.payload);
      if (result.conflict?.payload) {
        holdProfilePersist();
        applyProfilePayload(storage, result.conflict.payload);
        touchLocalStamp(storage, result.conflict.updatedAt);
        return { appliedRemote: true };
      }
      if (result.ok) touchLocalStamp(storage, result.updatedAt);
    } catch {
      /* ignore offline */
    }
  }
  return { appliedRemote: false };
}

/**
 * Pull the account when another device saved more recently.
 * Does not push, so an open chart does not overwrite the other device's trendline.
 */
export async function pullProfileIfNewer(
  storage: KeyValueStorage,
  creds: ProfileSyncCredentials,
): Promise<ProfilePullResult> {
  const unchanged: ProfilePullResult = { appliedRemote: false, drawingsChanged: false, settingsChanged: false };
  let remote: RemoteProfile | null = null;
  try {
    const head = await fetchRemote(creds, true);
    if (!head || !(head.updatedAt > readLocalStamp(storage))) return unchanged;
    remote = head.payload ? head : await fetchRemote(creds);
  } catch {
    return unchanged;
  }
  if (!remote?.payload || !(remote.updatedAt > readLocalStamp(storage))) {
    return unchanged;
  }
  const beforeSettings = stableSettings(readUserSettings(storage));
  const layoutFields = () => {
    const settings = storage.get<Record<string, unknown> | null>("forge.settings.v1", null);
    return JSON.stringify({
      chartLayout: settings?.chartLayout ?? null,
      paneSymbols: settings?.paneSymbols ?? null,
      layoutSync: settings?.layoutSync ?? null,
      current: storage.get("forge.layout.current.v1", null),
    });
  };
  const beforeLayout = layoutFields();
  holdProfilePersist();
  const drawingsChanged = mergePortableDrawingAssets(storage, remote.payload.keys);
  applyProfilePayload(storage, remote.payload);
  touchLocalStamp(storage, remote.updatedAt);
  const layoutChanged = beforeLayout !== layoutFields();
  const settingsChanged = beforeSettings !== stableSettings(readUserSettings(storage)) || layoutChanged;
  return { appliedRemote: drawingsChanged || settingsChanged, drawingsChanged, settingsChanged };
}

/** Debounced background push after local chart/settings changes. */
export function createProfileSyncPusher(storage: KeyValueStorage): {
  readonly notifyLocalChange: (delayMs?: number) => void;
  readonly dispose: () => void;
} {
  let timer: number | undefined;
  let disposed = false;
  let flushing = false;
  let queued = false;
  let lastSent = "";
  let retries = 0;
  const retry = () => { if (!disposed && retries < 4) notifySoon([2000,5000,10000,30000][retries++]!); };

  const flush = () => {
    if (disposed) return;
    if (flushing) {
      queued = true;
      return;
    }
    flushing = true;
    void (async () => {
      try {
        const creds = readSyncCredentials();
        if (!creds) return;
        if (JSON.stringify(collectProfilePayload(storage)) === lastSent && !Object.keys(readProfileDirty(storage)).length) return;
        let remote: RemoteProfile | null;
        try {
          remote = await fetchRemote(creds);
        } catch {
          retry(); return; // Cannot prove safe union. Keep local edits and retry without writing.
        }
        if (!remote || disposed) return;
        // Keep the other device's drawings and the settings this device did not edit.
        const absorbed = absorbRemoteEdits(storage, remote?.payload);
        const payload = collectProfilePayload(storage);
        const packed = JSON.stringify(payload);
        if (packed === lastSent && remote.updatedAt === readLocalStamp(storage) && !Object.keys(readProfileDirty(storage)).length) return;
        if (absorbed.settingsChanged) {
          holdProfilePersist();
          window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: { keepChart: true } }));
        }
        if (absorbed.drawingsChanged) {
          window.dispatchEvent(new CustomEvent(DRAWINGS_UPDATED_EVENT));
        }
        const at = remote.updatedAt;
        const result = await pushRemote(creds, storage, at, remote.payload);
        if (disposed) return;
        if (result.conflict?.payload) {
          const before = JSON.stringify(storage.get("forge.tv.lineTools", null));
          const beforeSettings = stableSettings(readUserSettings(storage));
          holdProfilePersist();
          applyProfilePayload(storage, result.conflict.payload);
          const again = await pushRemote(creds, storage, result.conflict.updatedAt, result.conflict.payload);
          touchLocalStamp(storage, again.ok ? again.updatedAt : result.conflict.updatedAt);
          const after = JSON.stringify(storage.get("forge.tv.lineTools", null));
          const settingsChanged = beforeSettings !== stableSettings(readUserSettings(storage));
          if (settingsChanged) {
            window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: { keepChart: true } }));
          }
          if (before !== after) window.dispatchEvent(new CustomEvent(DRAWINGS_UPDATED_EVENT));
          if (again.ok) { retries = 0; lastSent = again.sentLocal ?? ""; }
          else retry();
        } else if (result.ok) {
          touchLocalStamp(storage, result.updatedAt);
          lastSent = result.sentLocal ?? ""; retries = 0;
        } else retry();
      } catch {
        retry();
      } finally {
        flushing = false;
        if (queued && !disposed) {
          queued = false;
          notifySoon(400);
        }
      }
    })();
  };

  const notifySoon = (delayMs: number) => {
    if (disposed) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, delayMs);
  };

  return {
    notifyLocalChange(delayMs = 6_000) {
      retries = 0; notifySoon(delayMs);
    },
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
    },
  };
}
