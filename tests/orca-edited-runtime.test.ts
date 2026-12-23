import {describe,expect,it,vi} from "vitest";
import {analyzeEditedOrca,alignEditedErlEvents,editedOrcaClosedBars,editedOrcaEnabledTfs,editedPivotAt,EDITED_ORCA_DEFAULTS as D,type EditedErlEvent,type EditedErlTf} from "@/features/orca-structure/edited-runtime";
import {editedOrcaCommands,paintEditedOrcaCommand,reconcileEditedOrca,type EditedPaintEntry} from "@/features/orca-structure/edited-paint";
import {fetchEditedOrcaErl,readEditedOrcaInputs} from "@/features/chart/useOrcaStructureStudy";
import type {OrcaBar} from "@/features/pine/orca-runtime";
import type {EntityId} from "@/infrastructure/tradingview";
const base=1_700_000_100, t=(i:number,step=60)=>base+i*step;
const series=(p:number[],step=60):OrcaBar[]=>p.map((x,i)=>({time:t(i,step),open:x,close:x,high:x+.2,low:x-.2}));
const prices=[10,12,8,14,16,11,17,7,5,10,4,13,16,12,18,6,3,7,11,8,14,19,15,20,7,2,9,15,12,21];
const rows=series(prices);
const opts={swingStrength:1,breakOnWick:false,showERL:false};
describe("authoritative edited Orca Pine logic",()=>{
  it("uses MSS sweep extreme and broken pivot directly; excludes previous four-extreme/OTE model",()=>{
    const a=analyzeEditedOrca(rows.slice(0,12),opts);
    expect(a.structures.map(e=>[e.mss,e.direction,e.index])).toEqual([[false,1,3],[false,1,6],[true,-1,7],[false,-1,10],[true,1,11]]);
    expect(a.sweeps.map(e=>[e.direction,e.price,e.time,e.confirmedAt])).toEqual([[-1,17.2,t(6),t(7)],[1,3.8,t(10),t(11)]]);
    expect(a.ranges[0]).toMatchObject({direction:-1,top:17.2,bottom:10.8,eq:14,liquidity:10.8,originTime:t(6),createdTime:t(7),endTime:t(8),live:false,mitigatedAt:t(8)});
    expect(a.ranges[1]).toMatchObject({direction:1,top:10.2,bottom:3.8,eq:7,liquidity:10.2,originTime:t(10),createdTime:t(11),live:true,mitigatedAt:null});
    expect(a.structures.at(-1)?.labelTime).toBe(t(10));
    const cmds=editedOrcaCommands(a,opts,"1",t(15));
    expect(cmds.some(c=>c.text?.includes("OTE")||c.text?.includes("IRL")||c.text?.includes("Reversal"))).toBe(false);
  });
  it("skips confirmation candle mitigation for both directions and freezes exactly first subsequent touch",()=>{
    const bear=analyzeEditedOrca(rows.slice(0,8),opts).ranges[0]!;
    expect(rows[7]!.low).toBeLessThan(bear.liquidity);
    expect(bear.live).toBe(true);
    const bearNext=analyzeEditedOrca(rows.slice(0,9),opts).ranges[0]!;
    expect(bearNext.mitigatedAt).toBe(t(8));expect(bearNext.endTime).toBe(t(8));
    const bull=analyzeEditedOrca(rows.slice(0,12),opts).ranges[1]!;
    expect(rows[11]!.high).toBeGreaterThan(bull.liquidity);expect(bull.live).toBe(true);
    const bullNext=analyzeEditedOrca(rows.slice(0,13),opts).ranges[1]!;
    expect(bullNext.mitigatedAt).toBe(t(12));expect(bullNext.endTime).toBe(t(12));
  });
  it("trim total stored DR including mitigated; original default five",()=>{
    const all=analyzeEditedOrca(rows,{...opts,maxDealingRanges:20});
    expect(all.ranges.length).toBeGreaterThan(5);
    expect(analyzeEditedOrca(rows,opts).ranges).toEqual(all.ranges.slice(-5));
    expect(analyzeEditedOrca(rows,{...opts,maxDealingRanges:2}).ranges).toEqual(all.ranges.slice(-2));
  });
  it("preserves wick vs close and rightmost equal pivot without duplicate consumption",()=>{
    const b=[{time:t(0),open:9,close:9,high:10,low:8},{time:t(1),open:11,close:11,high:12,low:9},{time:t(2),open:8,close:8,high:11,low:7},{time:t(3),open:11,close:11,high:13,low:9},{time:t(4),open:11,close:11,high:14,low:10}];
    expect(analyzeEditedOrca(b,opts).structures).toEqual([]);
    expect(analyzeEditedOrca(b,{...opts,breakOnWick:true}).structures.map(e=>[e.direction,e.index])).toEqual([[1,3]]);
    const equal=series([5,8,8,5]);
    expect(editedPivotAt(equal,2,1,true)).toBeNull();expect(editedPivotAt(equal,3,1,true)?.index).toBe(2);
  });
  it("native colors and all exact edited defaults, existing legacy mode defaults off",()=>{
    const {inputs,legacyMode}=readEditedOrcaInputs({});
    expect(legacyMode).toBe(false);expect(inputs).toMatchObject(D);
    expect(editedOrcaEnabledTfs(inputs)).toEqual(["5"]);
    expect(D.premiumAlpha).toBe(.15);expect(D.discountAlpha).toBe(.15);expect(D.erlTransparency).toBe(20);
    const chosen=readEditedOrcaInputs({getInputValues:()=>[{id:"legacyMode",value:true},{id:"breakOnWick",value:false},{id:"maxDealingRanges",value:7}]});
    expect(chosen.legacyMode).toBe(true);expect(chosen.inputs.breakOnWick).toBe(false);expect(chosen.inputs.maxDealingRanges).toBe(7);
  });
});
describe("edited multi-timeframe ERL",()=>{
  const makeEvent=(tf:EditedErlTf,isHigh:boolean,price:number,index:number,sourceOffset=0):EditedErlEvent=>({tf,isHigh,price,chartIndex:index,confirmedTime:t(index),sourceConfirmationTime:t(index)+sourceOffset,sourceClose:t(index+1)});
  it("HTF confirmed pivot maps to chart bar at confirmation close, never origin",()=>{
    const source=series([2,5,3],300),chart=series(Array(15).fill(2),60);
    const events=alignEditedErlEvents(chart,"1",source,"5",1);
    expect(events).toMatchObject([{tf:"5",isHigh:true,price:5.2,chartIndex:14,confirmedTime:t(14),sourceConfirmationTime:t(2,300),sourceClose:t(15)}]);
    expect(alignEditedErlEvents(chart.slice(0,14),"1",source,"5",1)).toEqual([]);
  });
  it("LTF semantics use only final intrabar, not last non-na pivot, fail unavailable lower data closed",()=>{
    const chart=series([3,3],300);
    expect(alignEditedErlEvents(chart,"5",series([2,5,3,6,2,4,3,4,3,4]),"1",1)[0]).toMatchObject({chartIndex:0,tf:"1",price:6.2,isHigh:true,sourceConfirmationTime:t(4)});
    // Earlier confirmed pivot (at minute 2) is not sampled when minute 4 is na.
    const earlier=alignEditedErlEvents(chart.slice(0,1),"5",series([2,5,3,4,5]),"1",1);
    expect(earlier.filter(e=>e.isHigh)).toEqual([]);
    expect(alignEditedErlEvents(chart.slice(0,1),"5",series([2,5,3,4]),"1",1)).toEqual([]);
  });
  it("immediate ERL mitigation includes creation bar, global cap trims before mitigation in TF high-first order",()=>{
    const chart=series([10,10,10]);
    const e=[makeEvent("5",true,10.2,0),makeEvent("5",false,9.8,0),makeEvent("5",true,15,0),makeEvent("5",false,5,0)];
    const a=analyzeEditedOrca(chart,{swingStrength:1},e);
    expect(a.erl.map(x=>[x.isHigh,x.price])).toEqual([[true,15],[false,5]]);
    const all:EditedErlEvent[]=[];
    for(const tf of ["240","60","15","5","1"] as const)all.push(makeEvent(tf,false,4,0),makeEvent(tf,true,16,0));
    const b=analyzeEditedOrca(chart,{maxERL:5,erl1:true,erl5:true,erl15:true,erl60:true,erl240:true},all);
    expect(b.erl.map(x=>[x.tf,x.isHigh])).toEqual([["15",false],["60",true],["60",false],["240",true],["240",false]]);
  });
  it("pages older native lower-TF history with exact broker and cache; no paging while cache-only or stale",async()=>{
    const chart=series(Array(130).fill(10),3600);
    const all=series(Array(10000).fill(9),300);
    // Source page function yields exact timestamp-filtered last 1000.
    const fetch=vi.fn(async(_sym:string,_tf:string,count:number,before:number)=>all.filter(b=>b.time<before).slice(-Math.min(1000,count)));
    const cache=new Map(),asOf=chart.at(-1)!.time+3600;
    await fetchEditedOrcaErl(chart,"FXPRO:XAUUSD","60",D,asOf,fetch,cache,{cacheOnly:true});
    expect(fetch).not.toHaveBeenCalled();
    const res=await fetchEditedOrcaErl(chart,"FXPRO:XAUUSD","60",D,asOf,fetch,cache);
    expect(fetch.mock.calls.length).toBeGreaterThan(1);expect(fetch.mock.calls.length).toBeLessThanOrEqual(4);
    expect(fetch.mock.calls.every(c=>c[0]==="FXPRO:XAUUSD"&&c[1]==="5"&&c[2]<=1000)).toBe(true);
    expect(res.diagnostics).toContain("ERL 5 partial history"); // chart starts at source floor; no fabricated prehistory
    const n=fetch.mock.calls.length;
    await fetchEditedOrcaErl(chart,"FXPRO:XAUUSD","60",D,asOf,fetch,cache);
    expect(fetch.mock.calls.length).toBe(n);
    await fetchEditedOrcaErl(chart,"OANDA:XAUUSD","60",D,asOf,fetch,new Map(),{fresh:()=>false});
    expect(fetch.mock.calls.length).toBe(n);
  });
  it("fetches each exact enabled broker-native interval, no bare ticker/proxy and missing input diagnostics",async()=>{
    const chart=series([3,3,3],300),now=t(15);
    const fetch=vi.fn(async(_sym:string,tf:string)=>tf==="1"?series([2,5,3,6,2,4,3,4,3,4,3,4,3,4,3]):[]);
    const cache=new Map();
    const result=await fetchEditedOrcaErl(chart,"FXPRO:XAUUSD","5",{...D,erl1:true,erl5:true,erl15:true},now,fetch,cache);
    expect([...new Set(fetch.mock.calls.map(c=>c.slice(0,2).join(":")))].sort()).toEqual(["FXPRO:XAUUSD:1","FXPRO:XAUUSD:15"]);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(8);
    expect(result.diagnostics).toContain("ERL 15 unavailable");
    expect(await fetchEditedOrcaErl(chart,"XAUUSD","5",D,now,fetch,cache)).toMatchObject({events:[],diagnostics:["ERL exact source unavailable"]});
    expect(editedOrcaClosedBars(series([1,2,3]),"1",t(2)+20)).toHaveLength(2);
  });
});
describe("edited native owner projection",()=>{
  it("keeps origin/freeze geometries, half boxes, EQ, liquidity label and current-edge ERL exactly",()=>{
    const a=analyzeEditedOrca(rows.slice(0,12),opts),cmds=editedOrcaCommands(a,opts,"1",t(15));
    const bear=a.ranges[0]!,bull=a.ranges[1]!;
    const cmd=(key:string)=>cmds.find(c=>c.key===key);
    expect(cmd(bear.id+":premium")).toMatchObject({kind:"box",t1:t(6),t2:t(8),p1:17.2,p2:14,opacity:.15,live:false});
    expect(cmd(bear.id+":discount")).toMatchObject({t1:t(6),t2:t(8),p1:14,p2:10.8});
    expect(cmd(bear.id+":eq")).toMatchObject({kind:"line",t1:t(6),t2:t(8),style:"Dotted"});
    expect(cmd(bear.id+":liq")).toMatchObject({kind:"line",t1:t(7),t2:t(8),p1:10.8,style:"Dashed",width:2});
    expect(cmd(bear.id+":liq-label")).toMatchObject({t1:t(7),text:"Liquidity Zone"});
    expect(cmd(bull.id+":premium")).toMatchObject({t1:t(10),t2:t(15),live:true});
    expect(cmd(bull.id+":liq")).toMatchObject({kind:"ray",t1:t(11),p1:10.2});
    expect(cmd(bull.id+":premium-label")).toMatchObject({text:"Premium",t1:t(10)});
  });
  it("native ray, box and label owner IDs are nonpersistent",async()=>{
    const createShape=vi.fn(async()=>"ray"),createMultipointShape=vi.fn(async()=>"box");
    const mock={createShape,createMultipointShape} as never;
    const owner="study" as EntityId;
    await paintEditedOrcaCommand(mock,{key:"r",kind:"ray",createdIndex:1,t1:t(1),p1:10,color:"#FF9800",opacity:.8,style:"Dashed"},owner);
    expect(createShape).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({shape:"horizontal_ray",ownerStudyId:owner,disableSave:true,disableUndo:true,showInObjectsTree:false,overrides:expect.objectContaining({linecolor:"rgba(255,152,0,0.8)",linestyle:2})}));
    await paintEditedOrcaCommand(mock,{key:"b",kind:"box",createdIndex:1,t1:t(0),t2:t(1),p1:10,p2:5,color:"#00E676",opacity:.15},owner);
    expect(createMultipointShape).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({shape:"rectangle",ownerStudyId:owner,disableSave:true,overrides:expect.objectContaining({transparency:85,linewidth:0})}));
  });
  it("incrementally updates only changed objects, retries missing shapes and removes stale asynchronous result",async()=>{
    const current=new Map<string,EditedPaintEntry>(),removed:string[]=[];
    const cmd={key:"a",kind:"ray" as const,createdIndex:0,t1:t(0),p1:10,color:"#fff"};
    let n=0,fresh=true;
    const paint=vi.fn(async()=>`id${++n}` as EntityId),remove=(id:EntityId)=>removed.push(String(id));
    expect(await reconcileEditedOrca([cmd],current,paint,remove,()=>fresh)).toBe(true);
    expect(await reconcileEditedOrca([cmd],current,paint,remove,()=>fresh)).toBe(true);
    expect(paint).toHaveBeenCalledOnce();
    expect(await reconcileEditedOrca([{...cmd,p1:11}],current,async()=>null,remove,()=>fresh)).toBe(false);
    expect(current.get("a")?.id).toBe("id1");
    expect(await reconcileEditedOrca([{...cmd,p1:11}],current,paint,remove,()=>fresh)).toBe(true);
    expect(removed).toEqual(["id1"]);
    expect(await reconcileEditedOrca([{...cmd,p1:12}],current,async()=>{fresh=false;return "late" as EntityId;},remove,()=>fresh)).toBe(false);
    expect(removed).toEqual(["id1","late"]);expect(current.get("a")?.id).toBe("id2");
  });
});
