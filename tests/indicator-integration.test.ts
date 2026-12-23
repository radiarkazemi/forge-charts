import { afterEach, describe, expect, it, vi } from "vitest";
import type { IChartWidgetApi } from "@/infrastructure/tradingview";
import { bindChartStudyReplayContext, exportChartBarsCached, invalidateChartExportCache, unbindChartStudyReplayContext } from "@/features/chart/chart-export-cache";
import { FORGE_INDICATORS, indicatorsForThisSite, isVipForgeIndicator, studyIdForName } from "@/features/chart/forge-indicators-catalog";
import { createCatalogStudy, migrateStudySafely, productRestoreWithoutVip } from "@/features/chart/indicator-study-actions";
import { buildWidgetOptions } from "@/infrastructure/tradingview/widget-options";
import { TradingViewDatafeed } from "@/infrastructure/tradingview/datafeed";
import { StaticSymbolRepository } from "@/infrastructure/symbols/static-symbol-repository";
import { studyIsVisible } from "@/features/chart/study-paint-gate";
import type { Bar } from "@/domain";

vi.mock("@/infrastructure/market-data/history-page", async importOriginal => {
  const actual = await importOriginal<typeof import("@/infrastructure/market-data/history-page")>();
  return {...actual, isTfSwitching:()=>false};
});

const fixture = (price:number, times=[1800,2100])=>({
  schema:[{type:"time"},{plotTitle:"Open"},{plotTitle:"High"},{plotTitle:"Low"},{plotTitle:"Close"},{plotTitle:"Volume"}],
  data:times.map(t=>[t,price,price+2,price-1,price+1,1]),
});
function pane(symbol:string, interval:string, price:number) {
  let exact=symbol, res=interval;
  const exportData=vi.fn(async()=>fixture(price));
  const chart={symbol:()=>exact,symbolExt:()=>({ticker:exact,exchange:exact.split(":")[0]}),resolution:()=>res,exportData} as unknown as IChartWidgetApi;
  return {chart,exportData, set:(next:string,tf:string)=>{exact=next;res=tf;}};
}
afterEach(()=>{invalidateChartExportCache(); vi.unstubAllGlobals();});
describe("pane and replay isolated indicator OHLC",()=>{
  it("dedupes same pane but never serves simultaneous FXPRO M5 to OANDA H1",async()=>{
    const fx=pane("FXPRO:XAUUSD","5",3600), oa=pane("OANDA:XAUUSD","60",3900);
    const [a,b,c]=await Promise.all([exportChartBarsCached(fx.chart),exportChartBarsCached(oa.chart),exportChartBarsCached(fx.chart)]);
    expect(a[0]?.open).toBe(3600);expect(c[0]?.open).toBe(3600);expect(b[0]?.open).toBe(3900);
    expect(fx.exportData).toHaveBeenCalledTimes(1);expect(oa.exportData).toHaveBeenCalledTimes(1);
    (a[0]! as {open:number}).open=42;expect((await exportChartBarsCached(fx.chart))[0]?.open).toBe(3600);
  });
  it("discards delayed result after same bare ticker broker switch",async()=>{
    const p=pane("FXPRO:XAUUSD","5",3600);
    let resolve!:(x:ReturnType<typeof fixture>)=>void;
    p.exportData.mockImplementationOnce(()=>new Promise(r=>resolve=r));
    const old=exportChartBarsCached(p.chart);await Promise.resolve();
    p.set("OANDA:XAUUSD","5");p.exportData.mockResolvedValueOnce(fixture(3900));
    const next=await exportChartBarsCached(p.chart);
    resolve(fixture(3600));expect(await old).toEqual([]);expect(next[0]?.open).toBe(3900);
    expect((await exportChartBarsCached(p.chart))[0]?.open).toBe(3900);
  });
  it("replay clips future and partial HTF bars, invalidates late cursor and restores live separately",async()=>{
    const p=pane("FXPRO:XAUUSD","60",3600);
    const rows=[3600,7200,10800,14400];
    p.exportData.mockResolvedValue(fixture(3600,rows));
    expect((await exportChartBarsCached(p.chart)).map(b=>b.time)).toEqual(rows);
    let replay={active:true,cutoff:7500,resolution:"5",cursor:2,phase:"ready",formProgress:0};
    bindChartStudyReplayContext(p.chart,()=>replay);
    // 7200 bar doesn't close by driver cutoff+300=7800.
    expect((await exportChartBarsCached(p.chart)).map(b=>b.time)).toEqual([3600]);
    replay={...replay,cutoff:11100,cursor:4};
    let resolve!:(x:ReturnType<typeof fixture>)=>void;
    p.exportData.mockImplementationOnce(()=>new Promise(r=>resolve=r));
    const stale=exportChartBarsCached(p.chart);await Promise.resolve();
    replay={...replay,cutoff:3900,cursor:1};
    const rewound=await exportChartBarsCached(p.chart);resolve(fixture(3600,rows));
    expect(await stale).toEqual([]);expect(rewound).toEqual([]);
    replay={...replay,active:false};
    expect((await exportChartBarsCached(p.chart)).map(b=>b.time)).toEqual(rows);
    unbindChartStudyReplayContext(p.chart);
  });
  it("failed synchronous export recovers; teardown invalidates late promise",async()=>{
    const p=pane("FXPRO:XAUUSD","5",3600);
    p.exportData.mockImplementationOnce(()=>{throw Error("vendor not ready")});
    expect(await exportChartBarsCached(p.chart)).toEqual([]);
    expect((await exportChartBarsCached(p.chart))[0]?.open).toBe(3600);
    invalidateChartExportCache(p.chart);
    let resolve!:(x:ReturnType<typeof fixture>)=>void;
    p.exportData.mockImplementationOnce(()=>new Promise(r=>resolve=r));
    const old=exportChartBarsCached(p.chart);await Promise.resolve();unbindChartStudyReplayContext(p.chart);
    resolve(fixture(3600));expect(await old).toEqual([]);
  });
});
describe("study history uses explicit venue and closed replay boundary",()=>{
  const bar=(time:number):Bar=>({time,open:1,high:2,low:0,close:1.5,volume:1});
  it("never guesses an absent broker and clips future/partial external HTF candles",async()=>{
    const fetchHistory=vi.fn(async()=>({bars:[bar(3600),bar(7200),bar(10800)],providerId:"exact-broker",isSynthetic:false}));
    const datafeed=new TradingViewDatafeed({fetchHistory} as never,new StaticSymbolRepository());
    expect(await datafeed.fetchStudyHistory("XAUUSD","60",10)).toEqual([]);
    expect(await datafeed.fetchStudyHistory("UNKNOWN:XAUUSD","60",10)).toEqual([]);
    expect(fetchHistory).not.toHaveBeenCalled();
    await datafeed.fetchStudyHistory("OANDA:XAUUSD","60",10);
    expect(fetchHistory.mock.calls[0]?.[0]).toMatchObject({ticker:"XAUUSD",exchange:"OANDA"});
    datafeed.beginReplay({ticker:"FXPRO:XAUUSD",resolution:"5"});
    datafeed.setReplayBuffer([bar(7500)],"5");datafeed.setReplayCutoff(7500);
    expect((await datafeed.fetchStudyHistory("FXPRO:XAUUSD","60",10)).map(b=>b.time)).toEqual([3600]);
    expect(fetchHistory.mock.calls.at(-1)?.[0]).toMatchObject({exchange:"FXPRO"});
    expect(fetchHistory.mock.calls.at(-1)?.[2]).toMatchObject({to:7800});
    fetchHistory.mockResolvedValueOnce({bars:[bar(3600)],providerId:"synthetic",isSynthetic:true});
    expect(await datafeed.fetchStudyHistory("FXPRO:XAUUSD","60",10)).toEqual([]);
  });
  it("rejects late study history after replay rewind",async()=>{
    let resolve!:(result:unknown)=>void;
    const fetchHistory=vi.fn(()=>new Promise(r=>resolve=r));
    const datafeed=new TradingViewDatafeed({fetchHistory} as never,new StaticSymbolRepository());
    datafeed.beginReplay({ticker:"FXPRO:XAUUSD",resolution:"5"});
    datafeed.setReplayBuffer([bar(7500)],"5");datafeed.setReplayCutoff(7500);
    const old=datafeed.fetchStudyHistory("FXPRO:XAUUSD","60",10);datafeed.setReplayCutoff(3900);
    resolve({bars:[bar(3600)],providerId:"exact-broker",isSynthetic:false});
    expect(await old).toEqual([]);
  });
});
describe("registered and gated indicators",()=>{
  it("matches all 20 Dev registrations and exact five shared Product",async()=>{
    const options=()=>buildWidgetOptions({container:{} as HTMLElement,datafeed:{} as never,saveLoadAdapter:{} as never,libraryPath:"/charting_library/",symbol:"FXPRO:XAUUSD",interval:"5",theme:"dark"});
    const get=async(dev:boolean)=>{
      vi.stubGlobal("window",{location:{hostname:"forgechart.ir",pathname:dev?"/dev/":"/chart/"}});
      const result=await options().custom_indicators_getter!({} as never);
      return result.map(ind=>ind.metainfo.id).sort();
    };
    expect(await get(true)).toHaveLength(20);
    expect(await get(false)).toHaveLength(5);
    expect(await get(true)).toEqual(FORGE_INDICATORS.map(e=>e.studyId).sort());
    expect(await get(false)).toEqual(indicatorsForThisSite(false).filter(e=>FORGE_INDICATORS.some(f=>f.id===e.id)).map(e=>e.studyId).sort());
  });
  it("canonical registered aliases, Product deny before native API, and duplicate protection",async()=>{
    for(const entry of FORGE_INDICATORS){
      expect(studyIdForName(entry.name)).toBe(entry.studyId);
      expect(studyIdForName(entry.studyId.replace(/-\d+$/,"-99"))).toBe(entry.studyId);
    }
    const createStudy=vi.fn(async()=>"created");
    const mock={createStudy,getAllStudies:()=>[]} as unknown as IChartWidgetApi;
    for(const entry of FORGE_INDICATORS.filter(e=>isVipForgeIndicator(e.name))){
      expect((await createCatalogStudy(mock,entry.name,undefined,undefined,false,false)).ok).toBe(false);
    }
    expect(createStudy).not.toHaveBeenCalled();
    expect((await createCatalogStudy(mock,"Gold Forge",undefined,undefined,false,true)).ok).toBe(true);
    expect(createStudy).toHaveBeenCalledWith(studyIdForName("Gold Forge"),false,false,undefined);
    createStudy.mockRejectedValue(new Error("not available"));
    expect((await createCatalogStudy(mock,"BOS / MSS",undefined,undefined,false,true)).ok).toBe(false);
    const duplicate={createStudy,getAllStudies:()=>[{name:"Williams Fractals"}]} as unknown as IChartWidgetApi;
    expect(await createCatalogStudy(duplicate,"Williams Fractals",undefined,undefined,false,false)).toMatchObject({ok:false,message:expect.stringContaining("already")});
  });
  it("preserves Dev saved layout/template and original drawing text; strips only explicit VIP in Product restore copy",()=>{
    const original={charts:[{panes:[{sources:[
      {type:"Study",state:{studyId:"GoldForge@tv-basicstudies-1"}},
      {type:"Study",metaInfo:{id:"ForgeSessions@tv-basicstudies-1"}},
      {type:"LineToolText",state:{text:"Gold Forge"}},
      {type:"MainSeries",state:{symbol:"FXPRO:XAUUSD"}},
    ]}]}]};
    const before=JSON.stringify(original);
    expect(productRestoreWithoutVip(original,true)).toEqual({value:original,removed:0});
    const result=productRestoreWithoutVip(original,false);
    expect(result.removed).toBe(1);expect(result.value.charts[0]?.panes[0]?.sources).toHaveLength(3);
    expect(JSON.stringify(original)).toBe(before);
  });
  it("failed or stale destination never removes original, successful current migration does",async()=>{
    const snap={name:"Gold Forge",inputs:{a:1}};
    const remove=vi.fn();let current=true;
    expect(await migrateStudySafely({snapshot:()=>snap,create:async()=>false,current:()=>true,remove})).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    expect(await migrateStudySafely({snapshot:()=>snap,create:async()=>{current=false;return true},current:()=>current,remove})).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    expect(await migrateStudySafely({snapshot:()=>snap,create:async()=>true,current:()=>true,remove})).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
    let changed = snap;
    const rollback=vi.fn();
    expect(await migrateStudySafely({snapshot:()=>changed,create:async()=>{changed={...snap,inputs:{a:2}};return "new-id"},current:()=>true,remove,rollback})).toBe(false);
    expect(rollback).toHaveBeenCalledWith("new-id");
    expect(remove).toHaveBeenCalledOnce();
  });
  it("unavailable/hidden native study cannot paint with guessed settings",()=>{
    expect(studyIsVisible(null)).toBe(false);
    expect(studyIsVisible({isVisible:()=>false})).toBe(false);
    expect(studyIsVisible({isVisible:()=>{throw Error("gone")}})).toBe(false);
    expect(studyIsVisible({isVisible:()=>true})).toBe(true);
  });
});
