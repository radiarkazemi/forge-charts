/**
 * Saved layouts keep each symbol's real session.
 * A layout that was stored as 24x7 makes the library draw the New York
 * 17:00–18:00 break and the weekend as empty candles. FX, metals, and oil
 * go back to Sunday 18:00–Friday 17:00. Bitcoin and the other 24-hour
 * books stay 24x7.
 */
const FX_SESSION = "1800-1700:23456";
const INDEX_SESSION = "1700-1700:23456";
/** Books whose 4h candles open at 17:00 New York, same as TradingView. */
const INDEX_17_EXCHANGES = new Set(["FOREXCOM", "OANDA", "FXPRO", "FXCM", "TVC", ""]);
const INDEX_TICKERS = new Set(["NAS100", "US30", "US500", "SPX500", "GER40", "UK100", "JPN225", "AUS200"]);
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

function exchangeOf(value: unknown): string {
  const raw = String(value ?? "").toUpperCase();
  return raw.includes(":") ? raw.slice(0, raw.indexOf(":")) : "";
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

/**
 * A saved 3M/6M/12M chart is what keeps /dev/ on the loading screen.
 * Open that layout on the daily candles and a normal zoom. 3M stays in the
 * interval list, so it can be selected after the page is up.
 */
function releaseMultiMonthChart(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) releaseMultiMonthChart(item);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  const heavy = Array.isArray(record.panes) && chartUsesMultiMonth(record);
  if (heavy) record.timeScale = { m_barSpacing: 6, m_rightOffset: 10 };
  if (typeof record.interval === "string" && MULTI_MONTH.has(record.interval)) record.interval = "1D";
  if (typeof record.resolution === "string" && MULTI_MONTH.has(record.resolution)) record.resolution = "1D";
  for (const value of Object.values(record)) releaseMultiMonthChart(value);
}

function restoreSession(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) restoreSession(item);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  const symbol = record.symbol ?? record.ticker ?? record.short_name ?? record.name;
  const ticker = tickerOf(symbol);
  const exchange = exchangeOf(symbol);
  const saved = typeof record.session === "string" ? record.session : "";
  if (
    INDEX_TICKERS.has(ticker) &&
    INDEX_17_EXCHANGES.has(exchange) &&
    (saved === "24x7" || saved.startsWith("1800-1700") || saved.startsWith("1700-1700"))
  ) {
    record.session = INDEX_SESSION;
  } else if (
    (FX_TICKERS.has(ticker) || INDEX_TICKERS.has(ticker)) &&
    (saved === "24x7" || saved.startsWith("1800-1700"))
  ) {
    record.session = FX_SESSION;
  }
  for (const value of Object.values(record)) restoreSession(value);
}

export function packLibrarySessionJson(json: string): string {
  try {
    const parsed = JSON.parse(json) as unknown;
    restoreSession(parsed);
    releaseMultiMonthChart(parsed);
    return JSON.stringify(parsed);
  } catch {
    return json;
  }
}

/**
 * The library paints `saved_data` and ignores the symbol we pass in.
 * A chart file saved on US30 was opening again after every reload, on top of gold.
 * The main series follows the symbol this chart is actually on.
 */
function bareTicker(symbol: string): string {
  const full = symbol.trim().toUpperCase();
  const bare = full.includes(":") ? full.slice(full.lastIndexOf(":") + 1) : full;
  return bare.replace(/[^A-Z0-9!]/g, "");
}

export function pinSavedChartSymbol(saved: object, symbol: string): object {
  const wanted = symbol.trim();
  const wantedBare = bareTicker(wanted);
  if (!wantedBare) return saved;
  let copy: object;
  try {
    copy = JSON.parse(JSON.stringify(saved)) as object;
  } catch {
    return saved;
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "MainSeries" && record.state && typeof record.state === "object") {
      const state = record.state as Record<string, unknown>;
      const current = typeof state.symbol === "string" ? state.symbol : "";
      // Same market: leave the saved symbol alone. Rewriting FOREXCOM:XAUUSD
      // to XAUUSD made the chart load without the drawings stored for it.
      if (current && bareTicker(current) === wantedBare) {
        // A broker-qualified explicit target must not reopen an old broker's
        // chart (desktop and mobile can have different last-used series).
        if (!wanted.includes(":") || current === wanted) return;
      }
      const exchange = current.includes(":") ? current.slice(0, current.indexOf(":")) : "";
      const next = wanted.includes(":") ? wanted : exchange ? `${exchange}:${wantedBare}` : wantedBare;
      state.symbol = next;
      if (typeof state.shortName === "string") state.shortName = wantedBare;
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(copy);
  return copy;
}

export function packSavedChartState(saved: object | undefined): object | undefined {
  if (!saved) return saved;
  try {
    return JSON.parse(packLibrarySessionJson(JSON.stringify(saved))) as object;
  } catch {
    return saved;
  }
}
