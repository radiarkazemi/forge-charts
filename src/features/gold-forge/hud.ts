import type { GoldHudRow } from "./time";

/** Extra Gold Forge table rows: time, alignment, and signal. */
export interface GoldHudState {
  readonly rows: readonly GoldHudRow[];
}

let hudState: GoldHudState | null = null;
const hudListeners = new Set<() => void>();

export function publishGoldHud(next: GoldHudState | null): void {
  if (JSON.stringify(hudState) === JSON.stringify(next)) return;
  hudState = next;
  for (const listener of hudListeners) listener();
}

export function getGoldHud(): GoldHudState | null {
  return hudState;
}

export function subscribeGoldHud(listener: () => void): () => void {
  hudListeners.add(listener);
  return () => {
    hudListeners.delete(listener);
  };
}
