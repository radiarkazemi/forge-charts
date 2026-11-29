/**
 * Saved layouts keep the symbol's real session.
 * Rewriting FX `1800-1700` to `24x7` made the library open a new candle on
 * Saturday and Sunday while the metal and currency books were closed.
 */
export function packLibrarySessionJson(json: string): string {
  return json;
}

export function packSavedChartState(saved: object | undefined): object | undefined {
  if (!saved) return saved;
  try {
    return JSON.parse(packLibrarySessionJson(JSON.stringify(saved))) as object;
  } catch {
    return saved;
  }
}
