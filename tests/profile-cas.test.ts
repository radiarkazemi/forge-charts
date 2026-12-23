import { describe, expect, it, vi } from "vitest";
import { collectProfilePayload, type ProfilePayload } from "../src/features/profile-sync/profile-blob";
import { createProfileSyncPusher, storeSyncCredentials } from "../src/features/profile-sync/profile-sync-client";
import { LocalSaveLoadAdapter } from "../src/infrastructure/tradingview/local-save-load-adapter";
import { markProfileFieldDirty, readProfileDirty } from "../src/application/profile-dirty";
import type { LineToolsAndGroupsState } from "../public/charting_library/charting_library";
const creds={accountKey:"a".repeat(64),syncKey:"b".repeat(64)};
const memory=()=>{
  const values=new Map<string,unknown>();
  return {get<T>(key:string,fallback:T):T{return values.has(key)?structuredClone(values.get(key)) as T:fallback},
    set(key:string,value:unknown){values.set(key,structuredClone(value))},remove(key:string){values.delete(key)}};
};
const shape=(id:string)=>({id,symbol:"FXPRO:XAUUSD",ownerSource:"_seriesId",state:{type:"LineToolRectangle",state:{text:id}}});
const state=(...ids:string[])=>({symbol:"FXPRO:XAUUSD",sources:new Map(ids.map(id=>[id,shape(id)])),groups:new Map()}) as unknown as LineToolsAndGroupsState;
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
function setup(){
  vi.useFakeTimers();
  const webStore=()=>{const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)};};
  vi.stubGlobal("localStorage",webStore()); vi.stubGlobal("sessionStorage",webStore());
  vi.stubGlobal("window",{setTimeout,clearTimeout,dispatchEvent:vi.fn()});
  storeSyncCredentials(creds);
}
function teardown(){ vi.unstubAllGlobals(); vi.useRealTimers(); }
describe("profile CAS pusher",()=>{
  it("initial profile creation sends explicit expected revision zero",async()=>{
    setup();
    const local=memory(); local.set("forge.tv.autosave.v3",{charts:[{id:"initial"}]});
    let put:Record<string,unknown>|null=null;
    vi.stubGlobal("fetch",vi.fn(async(_url:string, init:RequestInit)=>{
      if(init.method==="GET")return response({casVersion:1,updatedAt:0,payload:null});
      put=JSON.parse(String(init.body)); return response({casVersion:1,updatedAt:100});
    }));
    const p=createProfileSyncPusher(local);
    try{p.notifyLocalChange(1); await vi.advanceTimersByTimeAsync(200); expect(put).toMatchObject({expectedUpdatedAt:0,updatedAt:0});}
    finally{p.dispose();teardown();}
  });
  it("old server without CAS capability and malformed remote read cannot write",async()=>{
    setup();
    const local=memory();local.set("forge.tv.autosave.v3",{charts:[{id:"x"}]});
    const methods:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(_url:string,init:RequestInit)=>{
      methods.push(String(init.method));
      return response({updatedAt:101,payload:{version:1,keys:{}}}); // legacy server
    }));
    const p=createProfileSyncPusher(local);
    try{p.notifyLocalChange(1);await vi.advanceTimersByTimeAsync(8000);expect(methods.length).toBeGreaterThan(1);expect(methods.every(x=>x==="GET")).toBe(true);}
    finally{p.dispose();teardown();}
  });
  it("malformed/null 409 is never used as the basis for retry PUT",async()=>{
    setup();
    const local=memory();local.set("forge.tv.autosave.v3",{charts:[{id:"x"}]});
    const methods:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(_url:string,init:RequestInit)=>{
      methods.push(String(init.method));
      if(init.method==="GET")return response({casVersion:1,updatedAt:100,payload:{version:1,keys:{}}});
      return response({casVersion:1,updatedAt:101,payload:null,error:"stale"},409);
    }));
    const p=createProfileSyncPusher(local);
    try{p.notifyLocalChange(1);await vi.advanceTimersByTimeAsync(100);expect(methods).toEqual(["GET","PUT"]);}
    finally{p.dispose();teardown();}
  });
  it("preserves unrelated remote layout/templates/safety during drawing-only push",async()=>{
    setup();
    const local=memory(), remote=memory(), mobile=new LocalSaveLoadAdapter(local), desktop=new LocalSaveLoadAdapter(remote);
    await desktop.saveFullLineToolsState(state("desktop"));await mobile.saveFullLineToolsState(state("mobile"));
    const deskSettings={chartLayout:"4",paneSymbols:["FXPRO:XAUUSD","NASDAQ:AAPL"],layoutSync:{drawings:false,symbol:false},lastSymbol:"FXPRO:XAUUSD",lastInterval:"60",watchlist:["XAUUSD"],theme:"light"};
    remote.set("forge.settings.v1",deskSettings);
    local.set("forge.settings.v1",{chartLayout:"s",paneSymbols:["FXPRO:XAUUSD"],layoutSync:{drawings:true},lastSymbol:"FXPRO:XAUUSD",lastInterval:"5",theme:"dark"});
    remote.set("forge.settings.layoutStamp.v1",999);
    local.set("forge.settings.layoutStamp.v1",9999);
    remote.set("forge.tv.studyTemplates",[{name:"shared",content:"remote"},{name:"desktop",content:"desktop"}]);
    local.set("forge.tv.studyTemplates",[{name:"shared",content:"stale"},{name:"mobile",content:"mobile"}]);
    remote.set("forge.tv.chartTemplates",{"shared":"remote","desktop":"desktop"});
    local.set("forge.tv.chartTemplates",{"shared":"stale","mobile":"mobile"});
    remote.set("forge.auth.safetyProfile.v1",{synthetic:"remote"});
    local.set("forge.auth.safetyProfile.v1",{synthetic:"stale"});
    remote.set("forge.tv.autosave.v3",{charts:[{id:"desktop"}]});
    local.set("forge.tv.autosave.v3",{charts:[{id:"mobile"}]});
    remote.set("forge.tv.charts",[{name:"Shared",id:"one",content:"remote layout",timestamp:1}]);
    local.set("forge.tv.charts",[{name:"Shared",id:"one",content:"stale autosave",timestamp:999}]);
    let put:ProfilePayload|null=null;
    vi.stubGlobal("fetch",vi.fn(async(_url:string,init:RequestInit)=>{
      if(init.method==="GET")return response({casVersion:1,updatedAt:100,payload:collectProfilePayload(remote)});
      put=JSON.parse(String(init.body)).payload;return response({casVersion:1,updatedAt:101});
    }));
    const p=createProfileSyncPusher(local);
    try{
      p.notifyLocalChange(1);await vi.advanceTimersByTimeAsync(100);
      expect(put).not.toBeNull(); const keys=(put as unknown as ProfilePayload).keys;
      expect(keys["forge.settings.v1"]).toMatchObject(deskSettings);
      expect(keys["forge.settings.layoutStamp.v1"]).toBe(999);
      expect(keys["forge.tv.studyTemplates"]).toEqual(expect.arrayContaining([{name:"shared",content:"remote"},{name:"desktop",content:"desktop"},{name:"mobile",content:"mobile"}]));
      expect(keys["forge.tv.chartTemplates"]).toEqual({"shared":"remote","desktop":"desktop","mobile":"mobile"});
      expect(keys["forge.auth.safetyProfile.v1"]).toEqual({synthetic:"remote"});
      expect(keys["forge.tv.charts"]).toEqual([{name:"Shared",id:"one",content:"remote layout",timestamp:1}]);
      expect(keys["forge.tv.autosave.v3"]).toEqual({charts:[{id:"desktop"}]});
      expect(local.get("forge.tv.autosave.v3",null)).toEqual({charts:[{id:"mobile"}]});
    }finally{p.dispose();teardown();}
  });
  it("a mobile edit during the deferred conflict-retry PUT triggers a third GET/PUT, not silently acknowledged",async()=>{
    setup();
    const local=memory(), r=memory(), remote=new LocalSaveLoadAdapter(r), mobile=new LocalSaveLoadAdapter(local);
    await remote.saveFullLineToolsState(state("base"));await mobile.saveFullLineToolsState(state("mobile"));
    const firstRemote=collectProfilePayload(r);
    await remote.saveFullLineToolsState(state("desktop"));const conflict=collectProfilePayload(r);
    let resolveSecond:((r:Response)=>void)|undefined;
    let revision=102; let saved=conflict; const events:string[]=[];const puts:any[]=[];
    vi.stubGlobal("fetch",vi.fn(async(_url:string,init:RequestInit)=>{
      events.push(String(init.method));
      if(init.method==="GET") return response({casVersion:1,updatedAt:puts.length?revision:100,payload:puts.length?saved:firstRemote});
      const body=JSON.parse(String(init.body));puts.push(body);
      if(puts.length===1)return response({casVersion:1,updatedAt:101,payload:conflict,error:"stale"},409);
      if(puts.length===2){saved=body.payload;return new Promise<Response>(resolve=>{resolveSecond=resolve});}
      saved=body.payload;return response({casVersion:1,updatedAt:++revision});
    }));
    const p=createProfileSyncPusher(local);
    try{
      p.notifyLocalChange(1);await vi.advanceTimersByTimeAsync(100);
      expect(events).toEqual(["GET","PUT","PUT"]);expect(puts[1].expectedUpdatedAt).toBe(101);
      // A genuine new edit while the conflict retry is still on the wire.
      await mobile.saveFullLineToolsState(state("in-flight-new"));
      p.notifyLocalChange(1);await vi.advanceTimersByTimeAsync(20);
      resolveSecond!(response({casVersion:1,updatedAt:102}));
      await vi.advanceTimersByTimeAsync(1000);
      expect(events).toEqual(["GET","PUT","PUT","GET","PUT"]);
      expect(puts[2].expectedUpdatedAt).toBe(102);
      const ids=puts[2].payload.keys["forge.tv.lineTools"]["symbol::FXPRO:XAUUSD"].sources.map((x:[string,unknown])=>x[0]);
      expect(ids).toEqual(expect.arrayContaining(["base","mobile","desktop","in-flight-new"]));
    }finally{p.dispose();teardown();}
  });
  it("explicit layout/template dirty survives in-flight edit and only sent generation acknowledged",async()=>{
    setup();
    const local=memory(), remote=memory();
    local.set("forge.settings.v1",{chartLayout:"s",paneSymbols:["FXPRO:XAUUSD"],layoutSync:{drawings:true}});
    remote.set("forge.settings.v1",{chartLayout:"4",paneSymbols:["OANDA:XAUUSD"],layoutSync:{drawings:false}});
    local.set("forge.tv.chartTemplates",{shared:"new-local"});
    remote.set("forge.tv.chartTemplates",{shared:"remote-old"});
    markProfileFieldDirty(local,"layout");markProfileFieldDirty(local,"chartTemplate:shared");
    let resolvePut:((r:Response)=>void)|undefined;let put:any;
    vi.stubGlobal("fetch",vi.fn(async(_url:string,init:RequestInit)=>{
      if(init.method==="GET")return response({casVersion:1,updatedAt:100,payload:collectProfilePayload(remote)});
      put=JSON.parse(String(init.body));return new Promise<Response>(resolve=>{resolvePut=resolve});
    }));
    const p=createProfileSyncPusher(local);
    try{
      p.notifyLocalChange(1);await vi.advanceTimersByTimeAsync(100);
      expect(put.payload.keys["forge.settings.v1"].chartLayout).toBe("s");
      expect(put.payload.keys["forge.tv.chartTemplates"].shared).toBe("new-local");
      markProfileFieldDirty(local,"chartTemplate:shared");
      resolvePut!(response({casVersion:1,updatedAt:101}));
      await vi.advanceTimersByTimeAsync(100);
      expect(readProfileDirty(local).layout).toBeUndefined();
      expect(readProfileDirty(local)["chartTemplate:shared"]).toBeDefined();
    }finally{p.dispose();teardown();}
  });
});
