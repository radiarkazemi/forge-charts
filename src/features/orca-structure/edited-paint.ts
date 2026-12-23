/** Native projection of the edited Pine objects. Kept separate from the
 * established Original Orca painter, so other indicators do not change. */
import type { EntityId,IChartWidgetApi } from "@/infrastructure/tradingview";
import { replayClosedAt } from "@/infrastructure/tradingview/replay-context";
import { EDITED_ORCA_DEFAULTS as D,type EditedOrcaInputs,type EditedOrcaResult } from "./edited-runtime";

type Style="Solid"|"Dashed"|"Dotted";
type Kind="line"|"ray"|"box"|"label"|"dot";
export interface EditedOrcaCommand {
  readonly key:string;readonly kind:Kind;readonly createdIndex:number;
  readonly t1:number;readonly p1:number;readonly t2?:number;readonly p2?:number;
  readonly color:string;readonly opacity?:number;readonly width?:number;readonly style?:Style;
  readonly text?:string;readonly fontSize?:number;
  readonly align?:"left"|"center";readonly valign?:"top"|"middle"|"bottom";
  readonly live?:boolean;readonly labelAlpha?:number;
}
const font=(s:string)=>({Tiny:9,Small:11,Normal:14,Large:18,Huge:24})[s]??11;
const styleNumber:Record<Style,number>={Solid:0,Dashed:2,Dotted:1};
function rgba(color:string,opacity=1):string{
  if(opacity>=1)return color;
  const m=/^#([0-9a-f]{6})$/i.exec(color);
  if(!m)return color;
  const n=Number.parseInt(m[1]!,16);
  return `rgba(${(n>>16)&255},${(n>>8)&255},${n&255},${Math.max(0,Math.min(1,opacity))})`;
}

/** Pine max_boxes/lines/labels_count=500 GC, not a smaller invented history cap. */
function trimNativeLimits(commands:EditedOrcaCommand[]):EditedOrcaCommand[]{
  const groups=(kind:Kind)=>kind==="box"?"box":kind==="ray"||kind==="line"?"line":"label";
  const sorted=commands.map((c,index)=>({c,index})).sort((a,b)=>a.c.createdIndex-b.c.createdIndex||a.index-b.index);
  const keys=new Set<string>();
  for(const category of ["box","line","label"])for(const {c} of sorted.filter(x=>groups(x.c.kind)===category).slice(-500))keys.add(c.key);
  // Paint active DR geometry and ERL first; then recent-to-old structure.
  // Limits and membership still exactly follow chronological Pine GC above.
  const priority=(c:EditedOrcaCommand)=>c.kind==="box"?0:c.key.startsWith("dr:")?1:c.key.startsWith("erl:")?2:c.key==="diagnostics"?3:4;
  return commands.filter(c=>keys.has(c.key)).sort((a,b)=>priority(a)-priority(b)||b.createdIndex-a.createdIndex);
}

/** The live rectangle viewport extension is visual only, never a mitigation
 * time. Frozen boxes use exact chart bar time from the runtime. Because the
 * CL rectangle tool does not expose Pine extend.right explicitly, extend the
 * visible rectangle through current viewport and refresh on range changes. */
export function editedOrcaCommands(
  state:EditedOrcaResult,values:Partial<EditedOrcaInputs>={},chartRes="5",
  visibleRight?:number,diagnostics:readonly string[]=[],
):EditedOrcaCommand[]{
  const o={...D,...values},last=state.bars.at(-1);
  if(!last)return [];
  const out:EditedOrcaCommand[]=[];
  const viewEnd=Math.max(last.time,Number.isFinite(visibleRight)?Number(visibleRight):last.time);
  const nextEndpoint=(time:number)=>Math.max(time+1,replayClosedAt(time,chartRes));
  const line=(key:string,createdIndex:number,t1:number,t2:number,p:number,color:string,width:number,style:Style,live=false,opacity=1)=>{
    if(!live&&!(t2>t1))return;
    out.push({key,kind:live?"ray":"line",createdIndex,t1,t2,p1:p,p2:p,color,width,style,opacity,live});
  };
  const label=(key:string,createdIndex:number,time:number,price:number,text:string,color:string,size=o.textSizeStr as string,align:"left"|"center"="center",valign:"top"|"middle"|"bottom"="middle",opacity=1)=>{
    out.push({key,kind:"label",createdIndex,t1:time,p1:price,color,text,fontSize:font(size),align,valign,opacity});
  };
  if(o.showStructLines)for(const e of state.structures.filter(e=>e.mss?o.showEditedMss:o.showEditedBos)){
    const key=`struct:${e.direction}:${e.time}:${e.pivot.time}`;
    const color=e.mss?o.mssColor:o.bosColor;
    line(key,e.index,e.pivot.time,e.time,e.pivot.price,color,o.structWidth,e.mss?"Dashed":"Dotted");
    label(key+":label",e.index,e.labelTime,e.pivot.price,(e.mss?"MSS":"BOS")+(e.direction===1?" +":" -"),color,o.textSizeStr,"center",e.direction===1?"bottom":"top");
  }
  if(o.showCircles)for(const s of state.sweeps.filter(s=>s.direction===1?o.showBullCircle:o.showBearCircle))out.push({key:`sweep:${s.direction}:${s.confirmedAt}`,kind:"dot",createdIndex:s.confirmedIndex,t1:s.time,p1:s.price,color:s.direction===1?o.bullCircleColor:o.bearCircleColor,fontSize:font(o.circleSizeStr)});
  for(const r of state.ranges){
    const edge=r.live?Math.max(viewEnd,r.createdTime):r.endTime;
    // A same-bar sweep/break produces a zero-width box initially in Pine;
    // for native rectangle anchor geometry use the end of that real candle
    // while active only. Never move a frozen endpoint.
    const right=r.live&&edge<=r.originTime?nextEndpoint(r.originTime):edge;
    if(o.showDealingRange&&right>r.originTime){
      if(o.premiumAlpha>0)out.push({key:r.id+":premium",kind:"box",createdIndex:r.createdIndex,t1:r.originTime,p1:r.top,t2:right,p2:r.eq,color:o.premiumColor,opacity:o.premiumAlpha,live:r.live});
      if(o.discountAlpha>0)out.push({key:r.id+":discount",kind:"box",createdIndex:r.createdIndex,t1:r.originTime,p1:r.eq,t2:right,p2:r.bottom,color:o.discountColor,opacity:o.discountAlpha,live:r.live});
    }
    if(o.showDealingRange&&o.showEQ)line(r.id+":eq",r.createdIndex,r.originTime,r.endTime,r.eq,o.eqColor,1,"Dotted",r.live);
    if(o.showDealingRange&&o.showZoneLabels){
      label(r.id+":premium-label",r.createdIndex,r.originTime,r.top,"Premium",D.premiumColor,"Tiny","center","bottom",.8);
      label(r.id+":discount-label",r.createdIndex,r.originTime,r.bottom,"Discount",D.discountColor,"Tiny","center","top",.8);
    }
    if(o.showLiquidityZone){
      line(r.id+":liq",r.createdIndex,r.createdTime,r.endTime,r.liquidity,o.liqZoneColor,2,o.liqZoneStyleStr,r.live);
      // Source's liquidity label stays at its creation bar even after mitigation.
      label(r.id+":liq-label",r.createdIndex,r.createdTime,r.liquidity,"Liquidity Zone",o.liqZoneColor,o.textSizeStr,"left");
    }
  }
  if(o.showERL)for(const e of state.erl){
    const opacity=1-Math.max(0,Math.min(100,o.erlTransparency))/100;
    line(e.id,e.chartIndex,e.createdTime,last.time,e.price,o.erlColor,1,"Dashed",true,opacity);
    label(e.id+":label",e.chartIndex,last.time,e.price,"ERL "+e.tf,o.erlColor,o.textSizeStr,"left","middle",opacity);
  }
  if(diagnostics.length)label("diagnostics",state.bars.length-1,last.time,last.close,diagnostics.join(" · "),"#9099A3","Tiny","left");
  return trimNativeLimits(out.filter(c=>Number.isFinite(c.p1)&&c.t1>0&&(c.p2==null||Number.isFinite(c.p2))));
}

/** One native entity per command; no profile/layout serialization. */
export async function paintEditedOrcaCommand(chart:IChartWidgetApi,cmd:EditedOrcaCommand,ownerStudyId:EntityId):Promise<EntityId|null>{
  const common={disableSelection:true,disableSave:true,disableUndo:true,showInObjectsTree:false,lock:true,ownerStudyId} as const;
  const point={time:cmd.t1 as never,price:cmd.p1};
  const stroke=rgba(cmd.color,cmd.opacity??1);
  try{
    if(cmd.kind==="ray")return await chart.createShape(point,{...common,shape:"horizontal_ray",overrides:{linecolor:stroke,linewidth:cmd.width??1,linestyle:styleNumber[cmd.style??"Solid"],showLabel:false,showPrice:false}} as never)??null;
    if(cmd.kind==="line"&&cmd.t2!=null&&cmd.p2!=null)return await chart.createMultipointShape([point,{time:cmd.t2 as never,price:cmd.p2}],{...common,shape:"trend_line",overrides:{linecolor:stroke,linewidth:cmd.width??1,linestyle:styleNumber[cmd.style??"Solid"],showLabel:false,extendLeft:false,extendRight:false}} as never)??null;
    if(cmd.kind==="box"&&cmd.t2!=null&&cmd.p2!=null)return await chart.createMultipointShape([point,{time:cmd.t2 as never,price:cmd.p2}],{...common,shape:"rectangle",overrides:{color:rgba(cmd.color,0),linecolor:rgba(cmd.color,0),backgroundColor:cmd.color,fillBackground:true,filled:true,linewidth:0,transparency:Math.round((1-(cmd.opacity??.15))*100)}} as never)??null;
    if(cmd.kind==="label"||cmd.kind==="dot")return await chart.createShape(point,{...common,shape:"text",text:cmd.kind==="dot"?"●":cmd.text??"",overrides:{color:stroke,fontsize:cmd.fontSize??11,fillBackground:false,drawBorder:false,bold:false,horzLabelsAlign:cmd.align??"center",vertLabelsAlign:cmd.valign??"middle"}} as never)??null;
  }catch{/* return null so failed native object is retried and never fingerprinted */}
  return null;
}
export interface EditedPaintEntry {readonly id:EntityId;readonly fingerprint:string}
/** Incremental owner-only reconciliation: preserve unchanged objects; retry a
 * failed create on next refresh, never delete an unrelated user drawing. */
export async function reconcileEditedOrca(
  commands:readonly EditedOrcaCommand[],current:Map<string,EditedPaintEntry>,
  paint:(cmd:EditedOrcaCommand)=>Promise<EntityId|null>,remove:(id:EntityId)=>void,fresh:()=>boolean,
):Promise<boolean>{
  const desired=new Set(commands.map(c=>c.key));
  let mutations=0;
  const yieldAfterMutation=async()=>{
    mutations++;
    if(mutations%12===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
    return fresh();
  };
  for(const [key,old] of current){
    if(!fresh())return false;
    if(!desired.has(key)){remove(old.id);current.delete(key);if(!await yieldAfterMutation())return false;}
  }
  let complete=true;
  for(const cmd of commands){
    if(!fresh())return false;
    const fingerprint=JSON.stringify(cmd),old=current.get(cmd.key);
    if(old?.fingerprint===fingerprint)continue;
    let id:EntityId|null=null;
    try{id=await paint(cmd);}catch{/* missing object remains incomplete */}
    if(!fresh()){if(id!=null)remove(id);return false;}
    if(id==null){complete=false;continue;}
    if(old)remove(old.id);
    current.set(cmd.key,{id,fingerprint});
    if(!await yieldAfterMutation())return false;
  }
  return complete;
}
