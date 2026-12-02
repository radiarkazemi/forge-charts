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

const MULTI_MONTH = new Set(["3M", "6M", "12M"]);

function chartUsesMultiMonth(chart: Record<string, unknown>): boolean {
  const panes = chart.panes;
  if (!Array.isArray(panes)) return false;
  for (const pane of panes) {
    const sources = (pane as { sources?: unknown[] } | null)?.sources;
    if (!Array.isArray(sources)) continue;
    for (const source of sources) {
      const interval = (source as { state?: { interval?: unknown } } | null)?.state?.interval;
      if (typeof interval === "string" && MULTI_MONTH.has(interval)) return true;
    }
  }
  return false;
}

/** A saved 3M/6M/12M chart can store a tiny bar spacing and a huge right offset. Restoring that asks the library to build tens of thousands of candles and the page never appears. */
function lightenMultiMonthChart(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) lightenMultiMonthChart(item);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  if (Array.isArray(record.panes) && chartUsesMultiMonth(record)) {
    const scale = record.timeScale;
    if (scale && typeof scale === "object") {
      const timeScale = scale as Record<string, unknown>;
      const spacing = Number(timeScale.m_barSpacing);
      if (!Number.isFinite(spacing) || spacing < 6) timeScale.m_barSpacing = 8;
      const right = Number(timeScale.m_rightOffset);
      if (!Number.isFinite(right) || right < 0 || right > 80) timeScale.m_rightOffset = 10;
    }
  }
  for (const value of Object.values(record)) lightenMultiMonthChart(value);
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
    lightenMultiMonthChart(parsed);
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
