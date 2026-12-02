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

const GENERIC_NAMES = new Set([
  "layout",
  "untitled",
  "chart",
  "default",
  "new layout",
  "my layout",
]);

/** A saved layout title that belongs to a person, not a symbol or a placeholder. */
export function isHumanName(value) {
  const name = String(value ?? "").trim();
  if (name.length < 2 || name.length > 48) return false;
  if (looksLikeSymbol(name)) return false;
  if (GENERIC_NAMES.has(name.toLowerCase())) return false;
  return true;
}

/**
 * Who a saved profile belongs to.
 * A missing username stays tied to that profile's own layout name.
 * A symbol such as XAUUSD is never the owner.
 */
export function profileOwner(profile) {
  const username = String(profile?.username || "").trim().toLowerCase();
  if (isPersonAccount(username)) {
    return { key: username, label: personLabel(username, profile?.displayName), registered: true };
  }
  const charts = Array.isArray(profile?.charts) ? profile.charts : [];
  const names = charts.map(chart => String(chart?.name || "").trim()).filter(Boolean);
  const email = names.find(name => name.includes("@") && isPersonAccount(name));
  if (email) return { key: email.toLowerCase(), label: email.split("@")[0], registered: true };
  const human = names.find(isHumanName);
  if (human) return { key: `name:${human.toLowerCase()}`, label: human, registered: false };
  return null;
}

/** Name to show. Never a symbol. */
export function personLabel(username, displayName) {
  const account = String(username || "").trim();
  const name = String(displayName || "").trim();
  if (name && !looksLikeSymbol(name)) return name;
  if (account.includes("@")) return account.split("@")[0];
  return account;
}
