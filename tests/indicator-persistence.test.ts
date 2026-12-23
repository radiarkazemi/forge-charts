import { afterEach, describe, expect, it, vi } from "vitest";
import { containsVipStudy, preserveVipStudies, productRestoreWithoutVip, siteChartAutosaveKey } from "@/features/chart/indicator-study-actions";
import { LocalSaveLoadAdapter } from "@/infrastructure/tradingview/local-save-load-adapter";
import { collectProfilePayload, mergeNamedLayouts, mergeNamedStudyTemplates } from "@/features/profile-sync/profile-blob";
import { layoutSyncBus } from "@/features/chart/layout-sync";

const site=(dev=false)=>vi.stubGlobal("window",{location:{hostname:"forgechart.ir",pathname:dev?"/dev/":"/chart/"},setTimeout,clearTimeout});
const storage=()=>{
  const values=new Map<string,unknown>();
  return {get<T>(key:string,fallback:T):T{return values.has(key)?structuredClone(values.get(key)) as T:fallback},
    set(key:string,value:unknown){values.set(key,structuredClone(value))},remove(key:string){values.delete(key)}};
};
const vip=(length=17)=>({id:"vip-1",type:"Study",state:{studyId:"GoldForge@tv-basicstudies-1",inputs:{length},styles:{fill:"#123456",width:4}}});
const main={id:"main",type:"MainSeries",state:{symbol:"FXPRO:XAUUSD"}};
const shared=(text="old")=>({id:"shared",type:"Study",state:{studyId:"ForgeSessions@tv-basicstudies-1",inputs:{text}}});
const body=(sources:unknown[])=>({charts:[{id:"chart1",panes:[{id:"pane1",sources}]}]});
const sources=(state:unknown)=>(state as ReturnType<typeof body>).charts[0]!.panes[0]!.sources;
const record=(st:unknown)=>({id:"named",name:"Mohammad",content:JSON.stringify(st),symbol:"FXPRO:XAUUSD",resolution:"5",timestamp:1});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe("Product/Dev non-destructive indicator persistence",()=>{
  it("isolates Product mobile/desktop autosave and backup from canonical account seeds",()=>{
    const s=storage(), canonical=body([main,vip(),shared()]);
    for(const key of [siteChartAutosaveKey(true),siteChartAutosaveKey(true,0,true),siteChartAutosaveKey(true,1)])s.set(key,canonical);
    for(const key of [siteChartAutosaveKey(false),siteChartAutosaveKey(false,0,true),siteChartAutosaveKey(false,1)])s.set(key,body([main,shared("changed")]));
    const keys=collectProfilePayload(s).keys;
    expect(keys["forge.tv.autosave.v3"]).toEqual(canonical);
    expect(keys["forge.tv.autosave.v3.bak"]).toEqual(canonical);
    expect(keys["forge.tv.autosave.v3.pane.1"]).toEqual(canonical);
    expect(Object.keys(keys).some(k=>k.includes("product.v1"))).toBe(false);
  });
  it("Product adapter auto-save and explicit save roundtrip original VIP styles/inputs and shared edits into Dev",async()=>{
    site();
    const s=storage();s.set("forge.tv.charts",[record(body([main,vip(),shared()]))]);
    const adapter=new LocalSaveLoadAdapter(s);
    expect(containsVipStudy(JSON.parse(await adapter.getChartContent("named")))).toBe(false);
    await adapter.saveChart(record(body([main,shared("autosave")])) as never);
    adapter.markExplicitSave();
    await adapter.saveChart(record(body([main,shared("explicit")])) as never);
    const saved=s.get<ReturnType<typeof record>[]>("forge.tv.charts",[]);
    expect(sources(JSON.parse(saved[0]!.content))).toEqual([main,vip(),shared("explicit")]);
    expect(containsVipStudy(JSON.parse(await adapter.getChartContent("named")))).toBe(false);
    site(true);
    expect(sources(JSON.parse(await adapter.getChartContent("named")))).toEqual([main,vip(),shared("explicit")]);
    // Dev explicitly deletes VIP; Product can't resurrect stale copies later.
    adapter.markExplicitSave();await adapter.saveChart(record(body([main,shared()])) as never);
    expect(containsVipStudy(JSON.parse(await adapter.getChartContent("named")))).toBe(false);
  });
  it("rebases Product visible edits on the latest remote VIP state and preserves explicit shared deletion",()=>{
    site();
    const remote=[record(body([main,vip(91),shared()]))], local=[record(body([main,vip(17)]))];
    const dirty={"namedLayout:Mohammad":"intent"};
    const result=mergeNamedLayouts(local,remote,dirty,true);
    expect(sources(JSON.parse(result[0]!.content!))).toEqual([main,vip(91)]);
    const afterDevDelete=mergeNamedLayouts(local,[record(body([main,shared()]))],dirty,true);
    expect(sources(JSON.parse(afterDevDelete[0]!.content!))).toEqual([main]);
  });
  it("rejects ambiguous missing pane or duplicate ID without editing the original",async()=>{
    const original=body([main,vip(),shared()]);
    const wrong={charts:[{id:"chart1",panes:[{id:"another",sources:[main,shared()]}]}]};
    expect(preserveVipStudies(original,wrong)).toBeNull();
    expect(preserveVipStudies(original,body([main,{...shared(),id:"vip-1"}]))).toBeNull();
    site();const s=storage();s.set("forge.tv.charts",[record(original)]);
    const a=new LocalSaveLoadAdapter(s);
    a.markExplicitSave();await expect(a.saveChart(record(wrong) as never)).rejects.toThrow("Cannot safely save");
    expect(s.get("forge.tv.charts",[])).toEqual([record(original)]);
    const pending=mergeNamedLayouts([record(wrong)],[record(original)],{"namedLayout:Mohammad":"x"});
    expect(pending[0]!.content).toEqual(record(wrong).content);
    expect(()=>mergeNamedLayouts(pending,[record(original)],{"namedLayout:Mohammad":"x"},true)).toThrow("Cannot safely merge");
  });
  it("named rename preserves latest remote VIP by exact layout ID, while explicit user deletion remains deletion",async()=>{
    site();
    const old=record(body([main,vip(91),shared()]));
    const edited={...record(body([main,vip(17),shared("renamed")])),name:"Renamed"};
    const merged=mergeNamedLayouts([edited],[old],{"namedLayout:Mohammad":"delete old","namedLayout:Renamed":"rename"},true);
    expect(merged).toHaveLength(1);expect(merged[0]!.name).toBe("Renamed");
    expect(sources(JSON.parse(merged[0]!.content!))).toEqual([main,vip(91),shared("renamed")]);
    expect(mergeNamedLayouts([],[old],{"namedLayout:Mohammad":"explicit delete"},true)).toEqual([]);
  });
  it("protects hidden Dev templates from Product save/delete and remote collision",async()=>{
    site();const s=storage();const hidden={name:"VIP",content:JSON.stringify({studies:[vip()]})};
    const normal={name:"Shared",content:JSON.stringify({studies:[shared()]})};
    s.set("forge.tv.studyTemplates",[hidden,normal]);const a=new LocalSaveLoadAdapter(s);
    expect(await a.getAllStudyTemplates()).toEqual([{name:"Shared"}]);
    await expect(a.getStudyTemplateContent({name:"VIP"})).rejects.toThrow("development");
    await expect(a.saveStudyTemplate({...normal,name:"VIP"})).rejects.toThrow("development");
    await expect(a.removeStudyTemplate({name:"VIP"})).rejects.toThrow("development");
    expect(mergeNamedStudyTemplates([{...normal,name:"VIP"}],[hidden],{"studyTemplate:VIP":"x"})).toEqual([hidden]);
    site(true);expect(await a.getStudyTemplateContent({name:"VIP"})).toBe(hidden.content);
  });
});
describe("native study migration context",()=>{
  for(const changed of ["venue","interval","target","sync"] as const)it("keeps origin study when destination "+changed+" changes during creation",async()=>{
    vi.useFakeTimers();site(true);
    const Bus=layoutSyncBus.constructor as new()=>typeof layoutSyncBus;
    const b=new Bus() as any;
    let venue="FXPRO:XAUUSD",tf="5";
    const sourceApi={symbol:()=>"FXPRO:XAUUSD",symbolExt:()=>({ticker:"FXPRO:XAUUSD",exchange:"FXPRO"}),resolution:()=>"60"};
    const destApi={symbol:()=>venue,symbolExt:()=>({ticker:venue,exchange:venue.split(":")[0]}),resolution:()=>tf,removeEntity:vi.fn()};
    const sw={activeChart:()=>sourceApi},dw={activeChart:()=>destApi};
    let resolve!:(x:string)=>void;
    const src={isReady:true,getWidget:()=>sw,snapshotStudy:()=>({name:"Gold Forge",inputs:{length:2},visible:true}),removeEntity:vi.fn()};
    const dst={isReady:true,getWidget:()=>dw,createStudyFromSnapshot:vi.fn(()=>new Promise(r=>resolve=r))};
    b.panes.set(0,{index:0,controller:src});b.panes.set(1,{index:1,controller:dst});b.activeCount=2;b.activePane=1;
    const action=b.onPrimaryStudyEvent("source","create");await vi.advanceTimersByTimeAsync(81);
    expect(dst.createStudyFromSnapshot).toHaveBeenCalledOnce();
    if(changed==="venue")venue="OANDA:XAUUSD";
    if(changed==="interval")tf="15";
    if(changed==="target")b.activePane=0;
    if(changed==="sync")b.flags={...b.flags,indicators:true};
    resolve("created");await action;
    expect(src.removeEntity).not.toHaveBeenCalled();expect(destApi.removeEntity).toHaveBeenCalledWith("created",{disableUndo:true});
  });
});
