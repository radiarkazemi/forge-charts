import {describe,it,expect,vi} from "vitest";
import {projectBars} from "@/features/chart/bar-replay/bar-replay-controller";
import {TradingViewDatafeed} from "@/infrastructure/tradingview/datafeed";
import {StaticSymbolRepository} from "@/infrastructure/symbols/static-symbol-repository";
import {latestClosedReplayIndex,replayClosedAt,replayChartSymbol,replaySymbolKey} from "@/infrastructure/tradingview/replay-context";
import {bindChartStudyReplayContext,exportChartBarsCached,invalidateChartExportCache} from "@/features/chart/chart-export-cache";
import type {Bar} from "@/domain";
import type {IChartWidgetApi} from "@/infrastructure/tradingview";
vi.mock("@/infrastructure/market-data/history-page",async original=>({...await original<typeof import("@/infrastructure/market-data/history-page")>(),isTfSwitching:()=>false}));
const bar=(time:number,p=100):Bar=>({time,open:p,high:p+1,low:p-1,close:p,volume:1});
const sym=(exchange:string)=>({ticker:exchange+":XAUUSD",name:"XAUUSD",exchange,type:"forex",session:"1800-1700",timezone:"America/New_York"} as never);
const period={from:0,to:10_000,countBack:30,firstDataRequest:true};
const repos=()=>new StaticSymbolRepository();
describe("exact broker replay",()=>{
 it("binds exact ticker and never guesses a bare or conflicting broker",()=>{
   expect(replaySymbolKey(" fxpro:XAUUSD ")).toBe("FXPRO:XAUUSD");
   expect(replaySymbolKey("XAUUSD")).toBe("");
   expect(replayChartSymbol({symbol:()=> "XAUUSD",symbolExt:()=>({ticker:"OANDA:XAUUSD",exchange:"OANDA"})})).toBe("OANDA:XAUUSD");
   expect(replayChartSymbol({symbol:()=> "OANDA:XAUUSD",symbolExt:()=>({ticker:"FXPRO:XAUUSD",exchange:"FXPRO"})})).toBe("");
 });
 it("isolates live replay ticks by broker and resolution, and other-broker history cannot use the driver buffer",async()=>{
   const fetchHistory=vi.fn(async (symbol:{exchange:string})=>({bars:[bar(3600,symbol.exchange==="OANDA"?300:100),bar(7200,400)],providerId:"exact-broker",isSynthetic:false}));
   const df=new TradingViewDatafeed({subscribe:()=>()=>{},fetchHistory} as never,repos());
   const fx=vi.fn(),oa=vi.fn(),hour=vi.fn();
   df.subscribeBars(sym("FXPRO"),"5" as never,fx,"fx");
   df.subscribeBars(sym("OANDA"),"5" as never,oa,"oa");
   df.subscribeBars(sym("FXPRO"),"60" as never,hour,"fxh");
   try{
     df.beginReplay({ticker:"FXPRO:XAUUSD",resolution:"5"});
     df.setReplayCutoff(3900);df.setReplayBuffer([bar(3600,123),bar(3900,124)],"5");
     df.pushReplayBar(bar(4200,125));
     expect(fx).toHaveBeenCalledTimes(1);expect(oa).not.toHaveBeenCalled();expect(hour).not.toHaveBeenCalled();
     const on=vi.fn(),err=vi.fn();
     await df.getBars(sym("OANDA"),"5" as never,period,on,err);
     expect(err).not.toHaveBeenCalled();expect(fetchHistory.mock.calls[0]?.[0]).toMatchObject({exchange:"OANDA"});
     expect(on.mock.calls[0]?.[0]).toEqual([expect.objectContaining({open:300})]);
     const local=vi.fn();await df.getBars(sym("FXPRO"),"5" as never,period,local,err);
     expect(local.mock.calls[0]?.[0]).toEqual([expect.objectContaining({open:123}),expect.objectContaining({open:124})]);
     df.pushReplayBar(bar(4200,125),"60");
     expect(hour).toHaveBeenCalledTimes(1);expect(oa).not.toHaveBeenCalled();
   }finally{df.unsubscribeBars("fx");df.unsubscribeBars("oa");df.unsubscribeBars("fxh");df.endReplay();}
 });
 it("closed study boundary remains committed during per-tick form; driver resolution changes invalidate old caches",async()=>{
   const fetchHistory=vi.fn(async()=>({bars:[bar(3600),bar(3900),bar(4200),bar(4500)],providerId:"exact-broker",isSynthetic:false}));
   const df=new TradingViewDatafeed({fetchHistory} as never,repos());
   df.beginReplay({ticker:"FXPRO:XAUUSD",resolution:"60"});
   df.setReplayCutoff(3600);df.setReplayBuffer([bar(3600)],"60");
   const before=df.getReplayStudyContext();
   expect(before.closeAt).toBe(7200);
   df.setReplayPushTarget("FXPRO:XAUUSD","5");df.setReplayBuffer([bar(3600)],"5");
   df.setReplayClock(3930);
   const after=df.getReplayStudyContext();
   expect(after.closeAt).toBe(3900);expect(after.now).toBe(3930);expect(after.key).not.toBe(before.key);
   expect((await df.fetchStudyHistory("FXPRO:XAUUSD","5",20)).map(b=>b.time)).toEqual([3600]);
   const oldHour=vi.fn();
   await df.getBars(sym("FXPRO"),"60" as never,period,oldHour,vi.fn());
   expect(oldHour.mock.calls[0]?.[0]).toEqual([]);
   df.setReplayCutoff(3900);df.setReplayClock(4200);
   expect((await df.fetchStudyHistory("FXPRO:XAUUSD","5",20)).map(b=>b.time)).toEqual([3600,3900]);
 });
 it("follower preparation does not reveal the high or close of a partly elapsed lower candle",()=>{
   const candles=[bar(3600,100),bar(3660,200),bar(3720,999)];
   const noForm=projectBars(candles,300,null,3690,null,60);
   expect(noForm).toEqual([expect.objectContaining({open:100,high:101,close:100})]);
   const forming={...bar(3600,100),close:102};
   const fine=projectBars(candles,60,null,3690,forming,60,300);
   expect(fine.at(-1)?.close).toBe(102);
   expect(fine.some(c=>c.high===1000)).toBe(false);
 });
 it("calendar and timeframe switch never expose an unclosed HTF",()=>{
   const time=Date.parse("2026-01-01T00:00:00Z")/1000;
   expect(replayClosedAt(time,"1M")).toBe(Date.parse("2026-02-01T00:00:00Z")/1000);
   expect(latestClosedReplayIndex([bar(3600),bar(7200)],"60",7500)).toBe(0);
   expect(latestClosedReplayIndex([bar(3600)],"60",3900)).toBe(-1);
 });
 it("replay pane cache excludes forming bar and ignores stale driver interval key",async()=>{
   const exported=()=>Promise.resolve({schema:[{type:"time"},{plotTitle:"Open"},{plotTitle:"High"},{plotTitle:"Low"},{plotTitle:"Close"},{plotTitle:"Volume"}],
    data:[3600,3900,4200].map(t=>[t,100,101,99,100,1])});
   const api={symbol:()=> "FXPRO:XAUUSD",symbolExt:()=>({ticker:"FXPRO:XAUUSD",exchange:"FXPRO"}),resolution:()=> "5",exportData:exported} as unknown as IChartWidgetApi;
   let context={active:true,cutoff:3600,resolution:"60",cursor:0,phase:"playing",formProgress:.1,closeAt:7200,datafeedKey:"H1"};
   bindChartStudyReplayContext(api,()=>context);
   expect((await exportChartBarsCached(api)).map(b=>b.time)).toEqual([3600,3900,4200]);
   context={...context,resolution:"5",closeAt:3900,datafeedKey:"M5"};
   expect((await exportChartBarsCached(api)).map(b=>b.time)).toEqual([3600]);
   invalidateChartExportCache(api);
 });
});
