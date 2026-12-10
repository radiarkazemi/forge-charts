import { SYMBOL_TYPE_LABELS, type SymbolType } from "@/domain";

/** Section order used by the TradingView watchlist. */
export const WATCHLIST_SECTIONS: readonly SymbolType[] = [
  "stock",
  "futures",
  "index",
  "commodity",
  "forex",
  "crypto",
  "fund",
  "bond",
  "option",
  "economic",
];

export function watchlistSectionLabel(type: SymbolType): string {
  return SYMBOL_TYPE_LABELS[type].toUpperCase();
}

export function groupWatchlist<T extends { type: SymbolType }>(rows: readonly T[]): { type: SymbolType; rows: T[] }[] {
  const buckets = new Map<SymbolType, T[]>();
  for (const row of rows) {
    const list = buckets.get(row.type);
    if (list) list.push(row);
    else buckets.set(row.type, [row]);
  }
  return WATCHLIST_SECTIONS.filter((type) => buckets.has(type)).map((type) => ({
    type,
    rows: buckets.get(type)!,
  }));
}

/** Session change in price units, from the quote's percent move. */
export function sessionChange(price: number, changePercent: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(changePercent) || changePercent <= -100) return 0;
  return price - price / (1 + changePercent / 100);
}
