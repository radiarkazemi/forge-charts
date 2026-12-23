import { describe,it,expect,vi } from "vitest";
import {LocalSaveLoadAdapter,mergeLineToolStores} from "../src/infrastructure/tradingview/local-save-load-adapter";
import {createPortableDrawingHydrator,isPortableDrawingRestore,markPortableDrawingContextChange} from "../src/features/chart/portable-drawing-hydrator";
import type {IChartWidgetApi,LineToolsAndGroupsState,EntityId} from "../public/charting_library/charting_library";
const F="FXPRO:XAUUSD", O="OANDA:XAUUSD", id="shared-id" as EntityId;
const shape=(symbol:string,price:number)=>({id,symbol,state:{price}});
const state=(symbol:string,value:unknown)=>({symbol,sources:new Map([[id,value]]),groups:new Map()}) as LineToolsAndGroupsState;
const storage=()=>{const bag=new Map<string,unknown>();return {get<T>(k:string,f:T):T{return bag.has(k)?structuredClone(bag.get(k)) as T:f;},set(k:string,v:unknown){bag.set(k,structuredClone(v));},remove(k:string){bag.delete(k);}};};
describe("broker-qualified drawing mutation",()=>{
  it("preserves same ID in a second broker and both named layouts; unsolicited null, delete, stale replay and explicit revive",async()=>{
    const s=storage(), a=new LocalSaveLoadAdapter(s);
    s.set("forge.tv.lineTools",{
      "layoutsave::one":{symbol:F,sources:[[id,shape(F,11)]],groups:[]},
      "layoutsave::two":{symbol:O,sources:[[id,shape(O,22)]],groups:[]},
    });
    const read=(symbol:string)=>a.loadPortableDrawingState(symbol)?.sources?.get(id);
    await a.saveLineToolsAndGroups(undefined,"1",state(F,null));
    expect(read(F)).toEqual(shape(F,11));
    a.markLineToolEdited(id,F);
    await a.saveFullLineToolsState(state(F,shape(F,33)));
    const stale=s.get("forge.tv.lineTools",{});
    const unchanged=s.get<Record<string,unknown>>("forge.tv.lineTools",{})["layoutsave::two"];
    a.forgetLineTool(id,F);
    expect(read(F)).toBeNull();
    expect(read(O)).toEqual(shape(O,22));
    s.set("forge.tv.lineTools",mergeLineToolStores(s.get("forge.tv.lineTools",{}),stale));
    expect(read(F)).toBeNull();
    const deleted=s.get("forge.tv.lineTools",{});
    a.reviveLineTool(id,F);
    await a.saveFullLineToolsState(state(F,shape(F,44)));
    s.set("forge.tv.lineTools",mergeLineToolStores(s.get("forge.tv.lineTools",{}),deleted));
    expect(read(F)).toEqual(shape(F,44));
    expect(read(O)).toEqual(shape(O,22));
    expect(s.get<Record<string,unknown>>("forge.tv.lineTools",{})["layoutsave::two"]).toEqual(unchanged);
  });
  it("preserves colliding entity IDs in two devices sharing one legacy layout ID",()=>{
    const left={"layoutsave::same":{symbol:F,sources:[[id,shape(F,11)]],groups:[]}};
    const right={"layoutsave::same":{symbol:O,sources:[[id,shape(O,22)]],groups:[]}};
    const s=storage();s.set("forge.tv.lineTools",mergeLineToolStores(left,right));
    const a=new LocalSaveLoadAdapter(s);
    expect(a.loadPortableDrawingState(F)?.sources?.get(id)).toEqual(shape(F,11));
    expect(a.loadPortableDrawingState(O)?.sources?.get(id)).toEqual(shape(O,22));
  });
});
describe("async hydration guard",()=>{
  it("does not suppress an unrelated local gesture or commit stale completion after a broker switch",async()=>{
    vi.useFakeTimers();
    try {
      let symbol=F,live={symbol:F,sources:new Map(),groups:new Map()} as LineToolsAndGroupsState;
      let release!:()=>void;
      const after=vi.fn();
      const apply=vi.fn(async(next:LineToolsAndGroupsState)=>{
        if(next.symbol===F) await new Promise<void>(r=>{release=r;});
        // Native API accepts a symbol-scoped delta and skips mismatched series.
        if(next.symbol===symbol) live={...next,sources:new Map([...(live.sources??[]),...(next.sources??[])])};
      });
      const api={symbol:()=>symbol,symbolExt:()=>({ticker:symbol,exchange:symbol.split(":")[0]}),getLineToolsState:()=>live,applyLineToolsState:apply} as unknown as IChartWidgetApi;
      const h=createPortableDrawingHydrator({chart:()=>api,load:s=>state(s,shape(s,1)),blocked:()=>false,onApplyStart:()=>{},onApplyEnd:()=>{},afterApply:after});
      h.request(0); await vi.advanceTimersByTimeAsync(1);
      expect(isPortableDrawingRestore(api,id,"create")).toBe(true);
      expect(isPortableDrawingRestore(api,"new-local","create")).toBe(false);
      symbol=O;live={symbol:O,sources:new Map([["new-local" as EntityId,shape(O,7) as never]]),groups:new Map()};
      markPortableDrawingContextChange(api);h.invalidate();
      release(); await vi.advanceTimersByTimeAsync(10);
      expect(after).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3000);
      expect(live.sources?.get("new-local" as EntityId)).toEqual(shape(O,7));
      expect(live.sources?.get(id)).toEqual(shape(O,1));
      h.dispose();
    } finally {vi.useRealTimers();}
  });
});
