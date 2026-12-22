import type { Bar } from "@/domain";

const intervals: Record<string, string> = {
  "1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "240":"4h", "1D":"1d",
};

/** Exercise the public native endpoint used by the exact chart. No TLS bypass,
 * generic ticker fallback, retries to other feeds, or synthetic fixtures. */
export async function loadNativeMarket(symbol: string, interval: string, limit: number, exchange = "FOREXCOM"): Promise<Bar[]> {
  const base = process.env.FORGE_TEST_BASE_URL ?? "https://forgechart.ir";
  const url = new URL("/market-api/ohlc/", base);
  url.search = new URLSearchParams({ symbol, exchange, interval, limit: String(limit), compat: "forge" }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${symbol} ${interval} HTTP ${response.status}`);
  const body = await response.json() as { symbol?: string; source?: string; interval?: string; bars?: number[][] };
  const expectedSource = exchange === "BINANCE" ? "binance" : "tv-" + exchange.toLowerCase();
  if (body.source !== expectedSource || body.symbol !== symbol || body.interval !== intervals[interval]) {
    throw new Error(`${symbol} ${interval} unexpected source/identity: ${body.source}/${body.symbol}/${body.interval}`);
  }
  if (!Array.isArray(body.bars)) throw new Error(`${symbol} ${interval}: missing bars`);
  return body.bars.map(([time, open, high, low, close, volume]) => {
    const row = {time: Number(time), open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: Number(volume ?? 0)};
    if (![row.time,row.open,row.high,row.low,row.close,row.volume].every(Number.isFinite) ||
        row.high < Math.max(row.open,row.close) || row.low > Math.min(row.open,row.close)) {
      throw new Error(`${symbol} ${interval}: invalid bar ${JSON.stringify(row)}`);
    }
    return row;
  });
}
