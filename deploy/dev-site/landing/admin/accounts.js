/** Tickers that were showing up as if they were people. */
const TICKERS = new Set([
  "xauusd",
  "xagusd",
  "eurusd",
  "gbpusd",
  "usdjpy",
  "audusd",
  "usdchf",
  "usdcad",
  "nzdusd",
  "eurgbp",
  "eurjpy",
  "gbpjpy",
  "btcusd",
  "btcusdt",
  "ethusd",
  "ethusdt",
  "nas100",
  "us30",
  "us500",
  "usoil",
  "ukoil",
  "ger40",
  "uk100",
  "jpn225",
  "aus200",
  "paxgusdt",
]);

function folded(value) {
  return String(value ?? "").trim().toLowerCase();
}

/** A chart symbol, or a broker:symbol pair, is not an account. */
export function looksLikeSymbol(value) {
  const name = folded(value);
  if (!name) return false;
  if (name.includes(":")) return true;
  return TICKERS.has(name.replace(/[^a-z0-9]/g, ""));
}

/**
 * Someone who can sign in. Bare tickers such as XAUUSD are rejected.
 * An email whose local part is a ticker is still an account.
 */
export function isPersonAccount(value) {
  const name = folded(value);
  if (!/^[a-z0-9][a-z0-9._%+\-@]{2,63}$/.test(name)) return false;
  if (name.includes(":")) return false;
  if (!name.includes("@") && looksLikeSymbol(name)) return false;
  return true;
}

/** Name to show. Never a symbol. */
export function personLabel(username, displayName) {
  const account = String(username || "").trim();
  const name = String(displayName || "").trim();
  if (name && !looksLikeSymbol(name)) return name;
  if (account.includes("@")) return account.split("@")[0];
  return account;
}
