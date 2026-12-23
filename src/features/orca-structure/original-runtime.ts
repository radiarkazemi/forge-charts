/**
 * Restored Original Orca: established Pine port is the computation engine.
 * This module only traces semantic results and projects a bounded clean display.
 */
import {
  computeOrcaAnalysis, originalOrcaPortInputs,
  type OrcaBar, type OrcaTraceEvent, type OrcaPattern, type ConfirmedDealingRange, type DrawCmd,
} from "@/features/pine/orca-runtime";
import { detectIrlErl, irlErlDrawCmds, IRL_ERL_DEFAULTS, type IrlErlLevel } from "@/features/irl-erl/runtime";
import { intervalSeconds } from "@/domain";
import { selectOrcaClosedBars, type OrcaStructureInputs } from "./runtime";

type Break = Extract<OrcaTraceEvent,{kind:"break"}>;
type Extreme = Extract<OrcaTraceEvent,{kind:"extreme"}>;
type Setup = Extract<OrcaTraceEvent,{kind:"setup"}>;
export interface OriginalOrcaInputs extends OrcaStructureInputs {
  readonly minTick:number;
  readonly showLabels:boolean;
  readonly showDealingRange:boolean;
  readonly showDrFibs:boolean;
  readonly rangeHistory:number;
  readonly showLiquidity:boolean;
  readonly showCircle:boolean;
  readonly onlySetupCircles:boolean;
  readonly showGuides:boolean;
  readonly drawHTFLevels:boolean;
  readonly showHTFLabels:boolean;
  readonly addHTFOnBOS:boolean;
  readonly showHTFSelectedCircles:boolean;
  readonly selectedHTF:string;
  readonly showAfterMSSLabel:boolean;
  readonly extendMidline:boolean;
  readonly detectBullishPattern:boolean;
  readonly detectBullishRev_HL:boolean;
  readonly detectBullishCont:boolean;
  readonly detectBearishPattern:boolean;
  readonly detectBearishCont:boolean;
  readonly bullColor:string;
  readonly bearColor:string;
  readonly circleColor:string;
  readonly htfCircleColor:string;
  readonly afterMssColor:string;
  readonly liquidityPlusColor:string;
  readonly liquidityMinusColor:string;
  readonly fib618Color:string;
  readonly fib786Color:string;
  readonly showBullSetup:boolean;
  readonly showBearSetup:boolean;
  readonly showFib618:boolean;
  readonly showFib786:boolean;
  readonly showLiquidityPlus:boolean;
  readonly showLiquidityMinus:boolean;
}
export const ORIGINAL_ORCA_DEFAULTS:OriginalOrcaInputs={
  left:2,right:2,breakOnWick:true,history:3,showProtected:true,
  showMidpoint:true,showRanks:false,showBos:true,showMss:true,
  bosColor:"#FFFF00",mssColor:"#00FFFF",protectedColor:"#8797A7",
  midpointColor:"#FF9800",rankColor:"#FFFFFF",linewidth:2,minTick:0.01,
  showLabels:true,showDealingRange:true,showDrFibs:true,rangeHistory:1,
  showLiquidity:true,showCircle:true,onlySetupCircles:true,showGuides:false,
  drawHTFLevels:true,showHTFLabels:true,addHTFOnBOS:false,
  showHTFSelectedCircles:true,selectedHTF:"15",showAfterMSSLabel:true,extendMidline:true,
  detectBullishPattern:true,detectBullishRev_HL:true,detectBullishCont:true,
  detectBearishPattern:true,detectBearishCont:true,
  bullColor:"#76FF03",bearColor:"#F44336",circleColor:"#FF9800",htfCircleColor:"#E040FB",
  afterMssColor:"#E040FB",liquidityPlusColor:IRL_ERL_DEFAULTS.erlPlusColor,
  liquidityMinusColor:IRL_ERL_DEFAULTS.erlMinusColor,fib618Color:"#A5D6A7",fib786Color:"#4DD0E1",
  showBullSetup:true,showBearSetup:true,showFib618:true,showFib786:true,showLiquidityPlus:true,showLiquidityMinus:true,
};
export const ORCA_HTF_CHOICES=["1","5","15","30","60","120","240","1D","1W","1M"] as const;
const bound=(v:number,lo:number,hi:number,fallback:number)=>Number.isFinite(v)?Math.max(lo,Math.min(hi,Math.floor(v))):fallback;
const sign=(dir:number)=>dir>0?"+":"−";
export const orcaPatternName=(p:OrcaPattern)=>({
  "bull-reversal":"Bullish Reversal","bull-hl-reversal":"Bullish HL Reversal",
  "bull-continuation":"Bullish Continuation","bear-reversal":"Bearish Reversal",
  "bear-continuation":"Bearish Continuation",
})[p];

export interface OriginalOrcaAnalysis {
  readonly bars:readonly OrcaBar[];
  readonly direction:1|-1|0;
  readonly events:readonly (Break&{afterMss:boolean})[];
  readonly extremes:readonly Extreme[];
  /** Every matched input-enabled semantic pattern, including overlapping predicates. */
  readonly patterns:readonly Setup[];
  /** Single displayed setup per identical actual confirmation and bounds. */
  readonly setups:readonly Setup[];
  readonly levels:readonly OriginalOrcaLevel[];
  readonly ranges:readonly ConfirmedDealingRange[];
}
export interface OriginalOrcaLevel {
  readonly type:"MSS"|"BOS";
  readonly direction:1|-1;
  readonly price:number;
  readonly origin:number;
  readonly confirmedAt:number;
  readonly end:number;
  readonly cut:boolean;
}

/** Preserve full pattern trace; select one visual when predicates overlap. */
export function cleanOrcaSetups(patterns:readonly Setup[]):Setup[]{
  const byKey=new Map<string,Setup>();
  const priority=(p:OrcaPattern)=>p.endsWith("continuation")?3:p==="bull-reversal"||p==="bear-reversal"?2:1;
  for(const s of patterns){
    if(!(s.high>s.low) || s.highTime===s.lowTime)continue;
    const key=[s.direction,s.low,s.high,s.lowTime,s.highTime,s.confirmedAt].join("|");
    const prior=byKey.get(key);
    if(!prior||priority(s.pattern)>priority(prior.pattern))byKey.set(key,s);
  }
  return [...byKey.values()].sort((a,b)=>a.confirmedAt-b.confirmedAt);
}

export function analyzeOriginalOrca(closed:readonly OrcaBar[], values:Partial<OriginalOrcaInputs>={}):OriginalOrcaAnalysis {
  const o={...ORIGINAL_ORCA_DEFAULTS,...values};
  // This method accepts committed bars only. Sort/de-dup/validate without
  // dropping the last already-confirmed bar a second time.
  const bars=selectOrcaClosedBars(closed,Number.MAX_SAFE_INTEGER,1);
  const events: (Break&{afterMss:boolean})[]=[];
  const extremes:Extreme[]=[];
  const patterns:Setup[]=[];
  let pending:1|-1|null=null;
  const analysis=computeOrcaAnalysis(bars,originalOrcaPortInputs({
    left:bound(o.left,1,20,2),right:bound(o.right,1,20,2),breakOnWick:o.breakOnWick,
    // Always compute DR/OTE and all enabled patterns; visibility is projection only.
    showDealingRange:true,showDrFibs:true,rangesOnly:true,maxDealingRanges:1,
    detectBullishPattern:o.detectBullishPattern,detectBullishRev_HL:o.detectBullishRev_HL,
    detectBullishCont:o.detectBullishCont,detectBearishPattern:o.detectBearishPattern,detectBearishCont:o.detectBearishCont,
  }),{
    epsilon:Number.isFinite(o.minTick)&&o.minTick>0?o.minTick*0.5:0,
    emit(event){
      if(event.kind==="extreme"){extremes.push(event);return;}
      if(event.kind==="setup"){patterns.push(event);return;}
      const afterMss=!event.mss&&pending===event.direction;
      events.push({...event,afterMss});
      if(event.mss)pending=event.direction;
      else if(afterMss)pending=null;
    },
  });
  const last=bars.at(-1)?.time??0;
  const levels: OriginalOrcaLevel[]=[];
  const add=(type:"MSS"|"BOS",direction:1|-1,price:number,origin:number,confirmedAt:number,index:number)=>{
    // Start at the original tracked extreme/pivot. Cut only on a subsequent
    // completed candle, never the confirmation candle (which can contain the level).
    const touch=bars.slice(index+1).find(b=>b.low<=price&&b.high>=price);
    levels.push({type,direction,price,origin,confirmedAt,end:touch?.time??last,cut:Boolean(touch)});
  };
  for(const e of extremes)add("MSS",e.direction===2?1:-1,e.price,e.time,e.confirmedAt,e.index);
  if(o.addHTFOnBOS)for(const e of events)if(!e.mss)add("BOS",e.direction,e.price,e.pivotTime,e.time,e.index);
  levels.sort((a,b)=>a.confirmedAt-b.confirmedAt);
  return {bars,direction:analysis.structureDir,events,extremes,patterns,setups:cleanOrcaSetups(patterns),levels,ranges:analysis.ranges};
}

/** Pine HTF status always uses Close, 2/2, in contrast with selectable circles. */
export function originalOrcaHtfStatus(closed:readonly OrcaBar[]):"BOS+"|"BOS-"|"MSS+"|"MSS-"|"None" {
  const last=analyzeOriginalOrca(closed,{left:2,right:2,breakOnWick:false,addHTFOnBOS:false}).events.at(-1);
  return last?((last.mss?"MSS":"BOS")+(last.direction>0?"+":"-")) as "BOS+"|"BOS-"|"MSS+"|"MSS-":"None";
}

/** Lower-than-chart security requests are not reconstructed from coarse candles. */
export function validOriginalOrcaHtf(chartResolution:string,selected:string):string|null{
  if(!ORCA_HTF_CHOICES.includes(selected as typeof ORCA_HTF_CHOICES[number])||!(/^(?:[1-9]\d*|[1-9]?\d*[SDWM])$/i.test(chartResolution)))return null;
  try{return intervalSeconds(selected)>=intervalSeconds(chartResolution)?selected:null;}catch{return null;}
}

/** Exact legacy IRL/ERL detector applied to the displayed Orca DR, not a second unrelated DR. */
export function originalOrcaLiquidity(a:OriginalOrcaAnalysis,o:OriginalOrcaInputs):IrlErlLevel[]{
  const last=a.setups.at(-1)?.range;
  if(!last)return [];
  return detectIrlErl(a.bars,{...IRL_ERL_DEFAULTS,maxRanges:1,
    leftBars:o.left,rightBars:o.right},[last]);
}

function cleanProjection(commands:DrawCmd[]):DrawCmd[]{
  const out:DrawCmd[]=[];
  const keys=new Set<string>();
  for(const c of commands){
    if(!Number.isFinite(c.p1)||!Number.isFinite(c.t1)||c.t1<=0)continue;
    if(c.t2!=null&&(!Number.isFinite(c.t2)||c.t2<=c.t1))continue;
    if(c.p2!=null&&!Number.isFinite(c.p2))continue;
    if(c.kind==="rect"&&(!(c.p2!<c.p1)))continue;
    const key=[c.kind,c.t1,c.p1,c.t2??"",c.p2??"",c.extendRight??false].join("|");
    if(keys.has(key))continue;keys.add(key);out.push(c);
  }
  return out;
}

/** Display limits never feed back into the detector. */
export function originalOrcaDraws(a:OriginalOrcaAnalysis,values:Partial<OriginalOrcaInputs>={},htfExtremes:readonly Extreme[]=[]):DrawCmd[]{
  const o={...ORIGINAL_ORCA_DEFAULTS,...values};
  const end=a.bars.at(-1)?.time;if(end==null)return [];
  const start=a.bars[0]!.time;
  const count=bound(o.history,1,12,3);
  const out:DrawCmd[]=[];
  const line=(t1:number,t2:number,price:number,color:string,text:string,style:"solid"|"dashed"|"dotted",extendRight=false,width=1)=>{
    if(t2>t1)out.push({kind:"line",t1,t2,p1:price,p2:price,color,text,style,extendRight,width,hAlign:"right",fontSize:10});
  };
  for(const e of a.events.filter(e=>e.mss?o.showMss:o.showBos).slice(-count)){
    line(e.pivotTime,e.time,e.price,e.mss?o.mssColor:o.bosColor,o.showLabels?(e.mss?"MSS":"BOS")+sign(e.direction):"",e.mss?"dashed":"dotted",false,bound(o.linewidth,1,5,2));
    if(e.afterMss&&o.showAfterMSSLabel)out.push({kind:"label",t1:e.time,p1:e.price,color:o.afterMssColor,text:"BOS after MSS",plainLabel:true,fontSize:9,vAlign:e.direction>0?"top":"bottom"});
  }
  if(o.drawHTFLevels){
    // Recent open levels first, then recent touched levels. Freeze at first touch.
    const recent=[...a.levels.filter(l=>l.cut).slice(-1),...a.levels.filter(l=>!l.cut).slice(-Math.max(1,count-1))];
    for(const l of recent){
      if(l.origin>=l.end)continue;
      line(l.origin,l.end,l.price,l.type==="MSS"?o.mssColor:o.bosColor,o.showHTFLabels?"HTF "+l.type+sign(l.direction):"",l.cut?"dashed":"solid",!l.cut,l.cut?2:1);
    }
  }
  if(o.showCircle&&!o.onlySetupCircles)for(const e of a.extremes.slice(-count)){
    out.push({kind:"dot",t1:e.time,p1:e.price,color:o.circleColor,fontSize:10});
    if(o.showRanks&&e.rank)out.push({kind:"label",t1:e.time,p1:e.price,text:e.rank,color:o.rankColor,plainLabel:true,fontSize:10,vAlign:e.direction===2?"top":"bottom"});
  }
  // Protected input existed in Pine but no separate protection algorithm was supplied.
  // Show only the uncut exact MSS extreme if user chooses it, not fabricated protection.
  if(o.showProtected&&!o.drawHTFLevels){
    const l=a.levels.filter(l=>l.type==="MSS"&&!l.cut).at(-1);
    if(l)line(l.origin,l.end,l.price,o.protectedColor,"MSS extreme","dotted",true);
  }
  for(const s of a.setups.slice(-bound(o.rangeHistory,1,4,1))){
    const color=s.direction>0?o.bullColor:o.bearColor;
    const t1=Math.min(s.lowTime,s.highTime),t2=Math.max(s.confirmedAt,Math.max(s.lowTime,s.highTime));
    const range=s.range;
    const top=range?.top??s.high,bot=range?.bot??s.low,mid=range?.mid??(top+bot)/2;
    const right=o.extendMidline?end:t2;
    const showSetupColor=s.direction>0?o.showBullSetup:o.showBearSetup;
    if(o.showDealingRange&&range&&showSetupColor)out.push({kind:"rect",t1:range.t0,t2:end,p1:top,p2:bot,color,fill:color,fillAlpha:0.04,borderWidth:0});
    if(o.showMidpoint)line(t1,right,mid,o.midpointColor,"DR · "+orcaPatternName(s.pattern)+" 0.5","dashed",o.extendMidline,2);
    if(o.showDrFibs&&o.showDealingRange&&range){
      if(o.showFib618)line(range.t0,end,range.ote618,o.fib618Color,"0.618","dotted",false);
      if(o.showFib786)line(range.t0,end,range.ote786,o.fib786Color,"0.786","dotted",false);
    }
    if(o.showCircle&&showSetupColor){out.push({kind:"dot",t1:s.lowTime,p1:s.low,color,fontSize:10},{kind:"dot",t1:s.highTime,p1:s.high,color,fontSize:10});
      if(o.showRanks&&o.onlySetupCircles)for(const e of a.extremes.filter(e=>(e.time===s.lowTime&&e.price===s.low)||(e.time===s.highTime&&e.price===s.high))){
        if(e.rank)out.push({kind:"label",t1:e.time,p1:e.price,text:e.rank,color:o.rankColor,plainLabel:true,fontSize:10,vAlign:e.direction===2?"top":"bottom"});
      }
    }
    if(o.showGuides&&showSetupColor)for(let i=1;i<s.points.length;i++){
      const p=s.points[i-1]!,q=s.points[i]!;
      if(q.time>p.time)out.push({kind:"line",t1:p.time,t2:q.time,p1:p.price,p2:q.price,color,style:"dotted",width:1});
    }
  }
  if(o.showLiquidity){
    const range=a.setups.at(-1)?.range;
    if(range){
      // These two edges always match the actual Orca range, including short history.
      if(o.showLiquidityPlus)line(range.t0,end,range.top,o.liquidityPlusColor,"ERL+","solid");
      if(o.showLiquidityMinus)line(range.t0,end,range.bot,o.liquidityMinusColor,"ERL−","solid");
      const levels=irlErlDrawCmds(originalOrcaLiquidity(a,o),IRL_ERL_DEFAULTS);
      // One recent internal level of each type, while full detector output remains available.
      const byKind=new Map<string,typeof levels[number]>();
      for(const l of levels.filter(l=>!l.levelKind.startsWith("ERL"))) {
        const previous=byKind.get(l.levelKind);if(!previous||l.t1>previous.t1)byKind.set(l.levelKind,l);
      }
      for(const l of byKind.values()){
        const plus=l.levelKind==="IRL+"||l.levelKind==="EQH";
        if(plus?o.showLiquidityPlus:o.showLiquidityMinus)line(l.t1,l.t2,l.p1,plus?o.liquidityPlusColor:o.liquidityMinusColor,l.text??l.levelKind,"dotted");
      }
    }
  }
  if(o.showHTFSelectedCircles)for(const e of htfExtremes.filter(e=>e.time>=start&&e.time<=end&&e.confirmedAt<=end).slice(-2))
    out.push({kind:"dot",t1:e.time,p1:e.price,color:o.htfCircleColor,fontSize:11});
  return cleanProjection(out);
}
