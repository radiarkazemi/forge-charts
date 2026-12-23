import { describe, expect, it, vi } from "vitest";
import { LocalSaveLoadAdapter, compactLineToolBucket, mergeLineToolStores, resolvedDrawingSymbol, resolvedLineToolsState } from "../src/infrastructure/tradingview/local-save-load-adapter";
import { applyProfilePayload, collectProfilePayload, mergePortableDrawingAssets } from "../src/features/profile-sync/profile-blob";
import { createPortableDrawingHydrator } from "../src/features/chart/portable-drawing-hydrator";
import { phoneChartLayout } from "../src/features/chart/chart-layouts";
import { pinSavedChartSymbol } from "../src/infrastructure/tradingview/pack-session";
import type { IChartWidgetApi, EntityId, LineToolsAndGroupsState } from "../public/charting_library/charting_library";

const memory = () => {
  const bag = new Map<string, unknown>();
  return { bag, get<T>(key: string, fallback: T): T { return bag.has(key) ? structuredClone(bag.get(key)) as T : fallback; },
    set(key: string, value: unknown) { bag.set(key, structuredClone(value)); }, remove(key: string) { bag.delete(key); } };
};
const XAU = "FXPRO:XAUUSD";
const types = ["LineToolRectangle","LineToolTrendLine","LineToolFibRetracement","LineToolRiskRewardLong","LineToolHorzLine","LineToolText"];
const shape = (id: string, symbol = XAU, price = 3700, type = types[Number(id.replace(/\D/g,"")) % types.length] ?? types[0]) =>
  ({ id, symbol, ownerSource: "_seriesId", state: { type, state: { text:id, color:"#00ffaa", linewidth:2, levels:[{coeff:.5}], intervalsVisibilities:{minutes:true}, points:[{ time:1790000000, price }, {time:1790000300, price:price+2}] } } });
const state = (items: ReturnType<typeof shape>[], symbol = XAU) => ({sources:new Map(items.map(v=>[v.id,v])), groups:new Map(),symbol}) as unknown as LineToolsAndGroupsState;

describe("desktop/mobile drawing exchange", () => {
  it("preserves all 96 drawings across distinct layouts, exact brokers, timeframes and native shape states", async () => {
    const desktop = memory(), mobile = memory();
    const d = new LocalSaveLoadAdapter(desktop), m = new LocalSaveLoadAdapter(mobile);
    const original = Array.from({length:96},(_,i)=>shape("id"+i));
    // Legacy named-layout-only desktop record, no symbol bucket yet.
    desktop.set("forge.tv.lineTools", {"layoutsave::desktop-only": {sources: original.map(v=>[v.id,v]), groups:[],symbol:XAU},
      "layoutsave::other-broker": {sources:[["other",shape("other","FOREXCOM:XAUUSD")]],groups:[],symbol:"FOREXCOM:XAUUSD"},
      "symbol::XAUUSD": {sources:[["unknown",shape("unknown","XAUUSD")]],groups:[],symbol:"XAUUSD"}});
    desktop.set("forge.settings.v1", {chartLayout:"4s", lastSymbol:XAU, paneSymbols:[XAU]});
    mobile.set("forge.tv.autosave.v3",{charts:[{id:"phone-local"}]});
    mobile.set("forge.tv.lineTools",{"layoutsave::phone-only":{sources:[["mobile-first",shape("mobile-first")]],groups:[],symbol:XAU}});
    const originalBlob = JSON.stringify(desktop.get("forge.tv.lineTools",{}));
    applyProfilePayload(mobile,collectProfilePayload(desktop));
    expect(mobile.get("forge.tv.autosave.v3",null)).toEqual({charts:[{id:"phone-local"}]});
    const loaded = await m.loadLineToolsAndGroups("phone-only","1","mainSeriesLineTools",{symbol:XAU});
    expect(loaded?.sources?.size).toBe(97);
    for (const v of original) expect(loaded?.sources?.get(v.id as EntityId)).toEqual(v);
    expect(loaded?.sources?.has("other" as EntityId)).toBe(false);
    expect(loaded?.sources?.has("unknown" as EntityId)).toBe(false);
    expect(JSON.stringify(desktop.get("forge.tv.lineTools",{}))).toBe(originalBlob);
    // Phone adds an OB and returns to desktop through the same account payload.
    m.markLineToolEdited("phone-created");
    await m.saveFullLineToolsState(state([shape("phone-created",XAU,3701,"LineToolRectangle")]));
    applyProfilePayload(desktop,collectProfilePayload(mobile));
    const returned = await d.loadLineToolsAndGroups("desktop-only","1","mainSeriesLineTools",{symbol:XAU});
    expect(returned?.sources?.size).toBe(98);
    expect(returned?.sources?.get("phone-created" as EntityId)).toEqual(shape("phone-created",XAU,3701,"LineToolRectangle"));
    expect(phoneChartLayout("4s" as never)).not.toBe("4s");
  });
  it("never infers venue from a mixed layout's last symbol or attaches unknown broker data", () => {
    const storage=memory(), a=new LocalSaveLoadAdapter(storage);
    storage.set("forge.tv.lineTools",{ "layoutsave::mix":{symbol:XAU,groups:[],sources:[["bare",shape("bare","XAUUSD")],["fx",shape("fx",XAU)],["oanda",shape("oanda","OANDA:XAUUSD")]]}});
    expect([...a.loadPortableDrawingState(XAU)!.sources!.keys()]).toEqual(["fx"]);
    expect([...a.loadPortableDrawingState("OANDA:XAUUSD")!.sources!.keys()]).toEqual(["oanda"]);
    expect(a.loadPortableDrawingState("XAUUSD")).toBeNull();
  });
  it("sequential mobile edit wins over a stale desktop read, without dropping another drawing", async () => {
    const dStore=memory(), mStore=memory(), d=new LocalSaveLoadAdapter(dStore), m=new LocalSaveLoadAdapter(mStore);
    d.markLineToolEdited("id1");
    await d.saveFullLineToolsState(state([shape("id1"),shape("id2")]));
    const old = collectProfilePayload(dStore);
    applyProfilePayload(mStore,old);
    m.markLineToolEdited("id1");
    const moved=shape("id1",XAU,3713,"LineToolTrendLine");
    await m.saveFullLineToolsState(state([moved]));
    mergePortableDrawingAssets(mStore,old.keys); // old remote response arrives late
    expect(m.loadPortableDrawingState(XAU)?.sources?.get("id1" as EntityId)).toEqual(moved);
    expect(m.loadPortableDrawingState(XAU)?.sources?.has("id2" as EntityId)).toBe(true);
    applyProfilePayload(dStore,collectProfilePayload(mStore));
    await d.saveFullLineToolsState(state([shape("id1")])); // incomplete/stale widget restore, no edit
    expect(d.loadPortableDrawingState(XAU)?.sources?.get("id1" as EntityId)).toEqual(moved);
    expect(d.loadPortableDrawingState(XAU)?.sources?.has("id2" as EntityId)).toBe(true);
    m.forgetLineTool("id1");
    applyProfilePayload(dStore,collectProfilePayload(mStore));
    expect(d.loadPortableDrawingState(XAU)?.sources?.get("id1" as EntityId)).toBeNull();
  });
  it("keeps explicit and legacy tombstones until provenance is proven", () => {
    const sources: Array<[string,unknown]> = Array.from({length:1100},(_,i)=>["old"+i,null]);
    sources.push(["deleted-by-user",null],["keep",shape("keep")]);
    const result=compactLineToolBucket({sources, groups:[],symbol:XAU,sourceVersions:{"deleted-by-user":2}});
    expect(result.sources).toEqual(sources);
    const stale=mergeLineToolStores({"symbol::FXPRO:XAUUSD":result},{"symbol::FXPRO:XAUUSD":{sources:[["deleted-by-user",shape("deleted-by-user")]],groups:[],symbol:XAU}});
    expect(stale["symbol::FXPRO:XAUUSD"]?.sources?.find(([id])=>id==="deleted-by-user")?.[1]).toBeNull();
  });
  it("canonical resolved symbol rejects transient and conflicting broker reports", () => {
    const api=(shown:string,ticker:string,exchange:string)=>({symbol:()=>shown,symbolExt:()=>({ticker,exchange}),getLineToolsState:()=>state([],"XAUUSD")});
    expect(resolvedDrawingSymbol(api("XAUUSD","XAUUSD","FXPRO"))).toBe(XAU);
    expect(resolvedDrawingSymbol(api("FOREXCOM:XAUUSD",XAU,"FXPRO"))).toBe("");
    expect(resolvedDrawingSymbol(api("XAUUSD",XAU,"OANDA"))).toBe("");
    expect(resolvedLineToolsState(api("XAUUSD",XAU,"FXPRO"))?.symbol).toBe(XAU);
    const pinned=pinSavedChartSymbol({charts:[{panes:[{sources:[{type:"MainSeries",state:{symbol:"FOREXCOM:XAUUSD",shortName:"XAUUSD"}}]}]}]},XAU);
    expect(JSON.stringify(pinned)).toContain(XAU);
    expect(JSON.stringify(pinned)).not.toContain("FOREXCOM:XAUUSD");
  });
  it("drawing templates and presets travel independently of desktop UI", () => {
    const d=memory(), m=memory();
    d.set("forge.tv.drawingTemplates",{"LineToolRectangle":{"OB":"desktop custom"}});
    m.set("forge.tv.drawingTemplates",{"LineToolRectangle":{"FVG":"phone custom"}});
    m.set("forge.tv.autosave.v3",{charts:[{id:"phone"}]});
    d.set("forge.tv.autosave.v3",{charts:[{id:"desktop"}]});
    expect(mergePortableDrawingAssets(m,collectProfilePayload(d).keys)).toBe(true);
    expect(m.get("forge.tv.drawingTemplates",{})).toEqual({"LineToolRectangle":{"OB":"desktop custom","FVG":"phone custom"}});
    expect(m.get("forge.tv.autosave.v3",null)).toEqual({charts:[{id:"phone"}]});
  });
});

describe("real hydration scheduler with a simulated delayed native API",()=>{
  it("waits for mobile symbol resolution, retries failed paint, rehydrates after broker change without mixing", async()=>{
    vi.useFakeTimers();
    try {
      let ticker=""; let blocked=true; let live=state([]); let attempts=0;
      const apply=vi.fn(async(next:LineToolsAndGroupsState)=>{ if (++attempts===1) throw Error("history still loading"); live=next; });
      const api={symbol:()=>ticker,symbolExt:()=>ticker?{ticker,exchange:ticker.split(":")[0]}:null,getLineToolsState:()=>live,applyLineToolsState:apply} as unknown as IChartWidgetApi;
      const h=createPortableDrawingHydrator({chart:()=>api,load:symbol=>state([shape("fixture",symbol)],symbol),blocked:()=>blocked,onApplyStart:()=>{},onApplyEnd:()=>{}});
      h.request(0); await vi.advanceTimersByTimeAsync(500);
      expect(apply).not.toHaveBeenCalled();
      ticker=XAU; blocked=false; await vi.advanceTimersByTimeAsync(4000);
      expect(apply).toHaveBeenCalledTimes(2);
      expect(live.symbol).toBe(XAU);
      ticker="OANDA:XAUUSD"; live=state([],ticker); h.invalidate(); await vi.advanceTimersByTimeAsync(2000);
      expect(live.symbol).toBe("OANDA:XAUUSD");
      expect((live.sources?.get("fixture" as EntityId) as {symbol?:string}).symbol).toBe(ticker);
      h.dispose(); await vi.runAllTimersAsync();
    } finally { vi.useRealTimers(); }
  });
});

describe("profile network write safety",()=>{
  it("does not PUT after failed GET; recovers and uploads union, preserving remote UI seed",async()=>{
    vi.useFakeTimers();
    const local=memory(), phone=new LocalSaveLoadAdapter(local);
    const remote=memory(), desktop=new LocalSaveLoadAdapter(remote);
    const creds={accountKey:"a".repeat(64),syncKey:"b".repeat(64)};
    const {createProfileSyncPusher, storeSyncCredentials}=await import("../src/features/profile-sync/profile-sync-client");
    const webStore=()=>{const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)};};
    vi.stubGlobal("localStorage",webStore()); vi.stubGlobal("sessionStorage",webStore());
    vi.stubGlobal("window",{setTimeout,clearTimeout,dispatchEvent:vi.fn()});
    const requests:Array<{method:string; body?:any}>=[]; let failures=1;
    const history=Array.from({length:96},(_,i)=>shape("id"+i));
    await desktop.saveFullLineToolsState(state(history));
    remote.set("forge.tv.autosave.v3",{charts:[{id:"desktop-layout"}]});
    local.set("forge.tv.autosave.v3",{charts:[{id:"phone-layout"}]});
    phone.markLineToolEdited("phone-created"); await phone.saveFullLineToolsState(state([shape("phone-created")]));
    const fetchMock=vi.fn(async(_url: string, init?:RequestInit)=>{
      const method=init?.method??"GET";
      requests.push({method,body:init?.body ? JSON.parse(String(init.body)) : undefined});
      if(method==="GET"){
        if(failures-->0)throw Error("offline");
        return new Response(JSON.stringify({casVersion:1,updatedAt:12345,payload:collectProfilePayload(remote)}),{status:200});
      }
      return new Response(JSON.stringify({casVersion:1,updatedAt:12346}),{status:200});
    });
    vi.stubGlobal("fetch",fetchMock);
    storeSyncCredentials(creds);
    const pusher=createProfileSyncPusher(local);
    try{
      pusher.notifyLocalChange(1); await vi.advanceTimersByTimeAsync(100);
      expect(requests.map(r=>r.method)).toEqual(["GET"]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(requests.map(r=>r.method)).toEqual(["GET","GET","PUT"]);
      const pushed=requests[2]!.body;
      expect(pushed.updatedAt).toBe(12345); expect(pushed.expectedUpdatedAt).toBe(12345); // observed server stamp, not client clock
      expect(pushed.payload.keys["forge.tv.autosave.v3"]).toEqual({charts:[{id:"desktop-layout"}]});
      expect(local.get("forge.tv.autosave.v3",null)).toEqual({charts:[{id:"phone-layout"}]});
      expect(pushed.payload.keys["forge.tv.lineTools"]["symbol::FXPRO:XAUUSD"].sources).toHaveLength(97);
    }finally{pusher.dispose(); vi.unstubAllGlobals(); vi.useRealTimers();}
  });
});
