/**
 * Saved layouts keep each symbol's real session.
 * A layout that was stored as 24x7 makes the library draw the New York
 * 17:00–18:00 break and the weekend as empty candles. FX, metals, and oil
 * go back to Sunday 18:00–Friday 17:00. Bitcoin and the other 24-hour
 * books stay 24x7.
 */
const FX_SESSION = "1800-1700:123456";
const FX_TICKERS = new Set([
  "XAUUSD",
  "XAGUSD",
  "USOIL",
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCHF",
  "USDCAD",
  "NZDUSD",
  "EURGBP",
  "EURJPY",
  "GBPJPY",
  "GC1!",
]);

function tickerOf(value: unknown): string {
  const raw = String(value ?? "").toUpperCase();
  const short = raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1) : raw;
  return short.replace(/[^A-Z0-9!]/g, "");
}

function restoreSession(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) restoreSession(item);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  const ticker = tickerOf(record.symbol ?? record.ticker ?? record.short_name ?? record.name);
  if (FX_TICKERS.has(ticker) && record.session === "24x7") {
    record.session = FX_SESSION;
  }
  for (const value of Object.values(record)) restoreSession(value);
}

export function packLibrarySessionJson(json: string): string {
  try {
    const parsed = JSON.parse(json) as unknown;
    restoreSession(parsed);
    return JSON.stringify(parsed);
  } catch {
    return json;
  }
}

export function packSavedChartState(saved: object | undefined): object | undefined {
  if (!saved) return saved;
  try {
    return JSON.parse(packLibrarySessionJson(JSON.stringify(saved))) as object;
  } catch {
    return saved;
  }
}
