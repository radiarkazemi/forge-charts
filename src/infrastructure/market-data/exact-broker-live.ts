import { parseInterval, type Bar, type BarRange, type Interval, type SymbolInfo } from "@/domain";
import type { Unsubscribe } from "@/application";
import { buildUrl, fetchJson } from "../http/fetch-json";
import { startPolling } from "./polling";
import { aggregateBars } from "./synthesize-seconds";
import { aggregateSessionBars, intradaySessionOpenHour } from "./broker-session";
import { aggregateWeekBars, aggregateMonthBars } from "./calendar-bars";
import { exactBrokerSymbolFor } from "./tv-broker-symbols";

const NATIVE_INTERVAL: Record<string, string> = {
  "1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "240":"4h",
  "1D":"1d", "1W":"1w", "1M":"1M",
};
type ExactResponse = { symbol?: string; resolution?: string; interval?: string; source?: string; detail?: string; bars?: unknown[] };
type Plan = { resolution: string; group: number; step: number; unit: string };

/** Opt in only for the dev build. Seconds need a separate exact tick feed. */
export function exactBrokerEnabled(symbol: SymbolInfo, interval: Interval): boolean {
  return import.meta.env.VITE_FORGE_EXACT_BROKER_CANDLES === "1" &&
    parseInterval(interval).unit !== "seconds" && exactBrokerSymbolFor(symbol) !== null;
}

export function exactPlan(interval: Interval): Plan {
  const { unit, count, seconds } = parseInterval(interval);
  const native = unit === "minutes" ? ([240, 60, 30, 15, 5, 1].find(n => count % n === 0) ?? 1) : 1;
  return { resolution: unit === "minutes" ? String(native) : unit === "days" ? "1D" : unit === "weeks" ? "1W" : "1M",
    group: unit === "minutes" ? count / native : count, step: seconds, unit };
}

/** No price smoothing, no cross-broker substitution, no timestamp repair. */
export function readExactBars(json: ExactResponse, ticker: string, exchange: string, resolution: string, native: boolean, now = Date.now()/1000): Bar[] {
  const expected = native ? ticker : exchange + ":" + ticker;
  if (json.detail || json.symbol?.toUpperCase() !== expected.toUpperCase()) return [];
  if (native) {
    if (json.source !== "tv-" + exchange.toLowerCase() || json.interval !== NATIVE_INTERVAL[resolution]) return [];
  } else if (json.resolution !== resolution) return [];
  if (!Array.isArray(json.bars)) return [];
  const out = new Map<number, Bar>();
  for (const row of json.bars) {
    if (!Array.isArray(row) || row.length < 5 || row.slice(0,5).some(v => typeof v !== "number" && (typeof v !== "string" || !v.trim()))) continue;
    const [ts,o,h,l,c,v=0] = row.map(Number);
    const time = ts! > 1e12 ? Math.floor(ts!/1000) : ts!;
    if (![time,o,h,l,c].every(Number.isFinite) || time <= 0 || time > now+60 ||
        Math.min(o!,h!,l!,c!) <= 0 || h! < Math.max(o!,c!) || l! > Math.min(o!,c!)) continue;
    out.set(time,{time,open:o!,high:h!,low:l!,close:c!,volume:Number.isFinite(v)?Math.max(v,0):0});
  }
  return [...out.values()].sort((a,b)=>a.time-b.time);
}

export function rollExactBars(symbol: SymbolInfo, interval: Interval, bars: Bar[]): Bar[] {
  const p = exactPlan(interval);
  if (p.group === 1) return bars;
  let rolled: Bar[];
  if (p.unit === "weeks") rolled=aggregateWeekBars(bars,p.group);
  else if (p.unit === "months") rolled=aggregateMonthBars(bars,p.group);
  else {
    const session=p.unit==="minutes"?intradaySessionOpenHour(symbol.exchange,symbol.ticker,interval):null;
    rolled=session==null?aggregateBars(bars,p.step):aggregateSessionBars(bars,p.step,session);
  }
  // Oldest group may be partial because of the finite parent history page.
  return rolled.length && rolled[0]!.time < bars[0]!.time ? rolled.slice(1) : rolled;
}

const inflight = new Map<string, Promise<Bar[]>>();
async function readPage(symbol: SymbolInfo, interval: Interval, count: number, before?: number): Promise<Bar[]> {
  const book=exactBrokerSymbolFor(symbol);
  if(!book) return [];
  const [exchange, alias]=book.split(":") as [string,string];
  const ticker=symbol.ticker.toUpperCase();
  const p=exactPlan(interval);
  const limit=Math.min(1000,Math.max(10,count*p.group+p.group*2));
  const key=[book,interval,limit,before??0].join("|");
  const pending=inflight.get(key);
  if(pending)return pending;
  const task=(async()=>{
    // Native market API exposes the actual answering venue. Reject any repair or substitute.
    let rows:Bar[]=[];
    try {
      const native=await fetchJson<ExactResponse>(buildUrl("/market-api/ohlc/",{
        symbol:ticker,exchange,interval:p.resolution,limit,compat:"forge",end:before,
      }),{timeoutMs:10000});
      rows=readExactBars(native,ticker,exchange,p.resolution,true);
    } catch { /* exact TV history is the only allowed fallback */ }
    if(!rows.length) {
      try {
        const tv=await fetchJson<ExactResponse>(buildUrl("/tv-history",{
          symbol:book,resolution:p.resolution,count:limit,before,
        }),{timeoutMs:8000});
        rows=readExactBars(tv,alias,exchange,p.resolution,false);
      } catch { /* no verified data; never invent a replacement */ }
    }
    return rollExactBars(symbol,interval,rows).filter(b=>before==null||b.time<before).slice(-count);
  })();
  inflight.set(key,task);
  try{return await task;}finally{inflight.delete(key);}
}

export async function fetchExactBrokerHistory(symbol:SymbolInfo,interval:Interval,range:BarRange):Promise<Bar[]>{
  const now=Math.floor(Date.now()/1000);
  const before=range.to>0&&range.to<now-30?Math.floor(range.to):undefined;
  return readPage(symbol,interval,Math.max(1,range.countBack),before);
}

const EXACT_POLL_MS = 3_000;
// Allow one further source snapshot to seal the previous bar. A changing
// close may need another poll, but the live stream must not stall indefinitely.
const MAX_ROLLOVER_HOLD_MS = 9_000;
const CALLBACK_GAP_MS = 50;
const snapshotKey = (bar: Bar): string =>
  JSON.stringify([bar.open, bar.high, bar.low, bar.close, bar.volume]);

export function subscribeExactBroker(symbol:SymbolInfo,interval:Interval,onBar:(bar:Bar)=>void):Unsubscribe{
  let active=true;
  const sent=new Map<number,string>();
  let releasedTime=0;
  let pending: { time: number; since: number; previous: string | null; stable: number } | null = null;
  let callbackTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeCallback: (() => void) | null = null;
  const separateCallbacks = (): Promise<void> => new Promise(resolve => {
    wakeCallback = resolve;
    callbackTimer = setTimeout(() => {
      callbackTimer = null;
      wakeCallback = null;
      resolve();
    }, CALLBACK_GAP_MS);
  });
  const stop=startPolling(async()=>{
    const rows=await readPage(symbol,interval,8);
    if(!active||!rows.length)return;
    const newest=rows[rows.length-1]!;
    const previous=rows.find(bar=>bar.time===releasedTime);
    let releaseThrough=newest.time;
    if(releasedTime>0 && newest.time>releasedTime){
      const now=Date.now();
      const previousKey=previous ? snapshotKey(previous) : null;
      if(!pending || pending.time!==newest.time){
        pending={time:newest.time,since:pending?.since??now,previous:previousKey,stable:0};
      }else if(pending.previous!==previousKey){
        pending.previous=previousKey;
        pending.stable=0;
      }else{
        pending.stable++;
      }
      if(pending.stable<1 && now-pending.since<MAX_ROLLOVER_HOLD_MS){
        // Only publish corrections to the last chart candle. Do NOT expose
        // the next timestamp until the broker has had a chance to confirm
        // the old close. TradingView cannot update an older bar after it
        // accepts a newer time.
        releaseThrough=releasedTime;
      }else{
        pending=null;
      }
    }else if(newest.time===releasedTime){
      pending=null;
    }
    const recent=rows.slice(-3);
    if(previous && previous.time<recent[0]!.time)recent.unshift(previous);
    let emittedThisPoll:number|null=null;
    for(const b of recent){
      if(b.time>releaseThrough)continue;
      const key=snapshotKey(b);
      if(sent.get(b.time)===key)continue;
      // Give the library a separate task to consume the old bar update
      // before advancing its right edge. No synthetic close, bridge,
      // remapped time, or routine widget/cache reset is needed.
      if(emittedThisPoll!==null && b.time>emittedThisPoll)await separateCallbacks();
      if(!active)return;
      onBar(b);
      sent.set(b.time,key);
      releasedTime=Math.max(releasedTime,b.time);
      emittedThisPoll=b.time;
    }
    while(sent.size>16)sent.delete(sent.keys().next().value!);
  },EXACT_POLL_MS);
  return ()=>{
    active=false;
    stop();
    if(callbackTimer!==null)clearTimeout(callbackTimer);
    callbackTimer=null;
    wakeCallback?.();
    wakeCallback=null;
  };
}
