import type { KeyValueStorage } from "./ports";

/** Device-local intent marker, never included in a cloud profile payload. */
const KEY = "forge.profile.explicitDirty.v1";
export type ProfileDirty = Record<string, string>;
let sequence = 0;
export function readProfileDirty(storage: KeyValueStorage): ProfileDirty {
  const raw = storage.get<unknown>(KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => typeof value === "string")) as ProfileDirty;
}
export function markProfileFieldDirty(storage: KeyValueStorage, field: string): void {
  if (!field) return;
  const nonce = [Date.now(), ++sequence, Math.random().toString(36).slice(2)].join(":");
  storage.set(KEY, { ...readProfileDirty(storage), [field]: nonce });
}
export function acknowledgeProfileDirty(storage: KeyValueStorage, sent: ProfileDirty): void {
  const current = readProfileDirty(storage);
  for (const [field, nonce] of Object.entries(sent)) if (current[field] === nonce) delete current[field];
  storage.set(KEY, current);
}
