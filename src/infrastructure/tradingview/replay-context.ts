import { intervalSeconds, normalizeTicker } from "@/domain";
import { chartPeriodOpen } from "@/infrastructure/market-data/calendar-bars";

/** Replay's broker identity must never be inferred from a bare ticker. */
export function replaySymbolKey(value:string|null|undefined): string {
  const raw=(value??"").trim(), split=raw.lastIndexOf(":");
  if(split<=0||split===raw.length-1)return "";
  return raw.slice(0,split).trim().toUpperCase()+":"+normalizeTicker(raw.slice(split+1)).replace(/\s+/g,"");
}
/** Explicit qualified display fallback only for CL versions without symbolExt. */
export function replayChartSymbol(chart:{symbol():string;symbolExt?:()=>{ticker?:string;exchange?:string;name?:string}|null}):string{
  try {
    const shown=chart.symbol(), explicit=replaySymbolKey(shown);
    if(!chart.symbolExt)return explicit;
    const ext=chart.symbolExt(), ticker=ext?.ticker??ext?.name??"";
    const qualified=replaySymbolKey(ticker)||replaySymbolKey((ext?.exchange??"")+":"+ticker);
    if(!qualified)return "";
    if(ext?.exchange&&qualified.split(":")[0]!==ext.exchange.toUpperCase())return "";
    if(explicit&&explicit!==qualified)return "";
    if(!explicit&&normalizeTicker(shown).replace(/\s+/g,"")!==qualified.split(":").at(-1))return "";
    return qualified;
  }catch{return "";}
}
/** Close boundary: monthly calendar lengths, not a fixed 30-day shortcut.
 * Higher daily/week timestamps exported by CL are UTC calendar opens.
 * Conservatively wait through the normalized period's end. */
export function replayClosedAt(time:number,resolution:string):number{
  const step=intervalSeconds(resolution);
  if(!Number.isFinite(time)||!Number.isFinite(step)||step<=0)return Infinity;
  if(step>=2_592_000){
    const start=chartPeriodOpen(time,step), d=new Date(start*1000), months=Math.max(1,Math.round(step/2_592_000));
    return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+months,1)/1000;
  }
  return time+step;
}
export function latestClosedReplayIndex(bars:readonly {time:number}[], resolution:string, asOf:number):number{
  for(let i=bars.length-1;i>=0;i--)if(replayClosedAt(bars[i]!.time,resolution)<=asOf)return i;
  return -1;
}
