/**
 * Direct native port of the user's authoritative Pine v6
 * "Orca - Dealing Range & ERL Liquidity" (source SHA256 83a858ab...07d8a).
 * No legacy four-MSS setup, OTE, or IRL logic enters this edited mode.
 */
import type { OrcaBar } from "@/features/pine/orca-runtime";
import { intervalSeconds } from "@/domain";
import { replayClosedAt } from "@/infrastructure/tradingview/replay-context";

export const EDITED_ERL_TFS = ["1","5","15","60","240"] as const;
export type EditedErlTf = typeof EDITED_ERL_TFS[number];
export type EditedLineStyle = "Solid"|"Dashed"|"Dotted";
export type EditedCircleSize = "Tiny"|"Small"|"Normal"|"Large"|"Huge";
export type EditedLabelSize = Exclude<EditedCircleSize,"Huge">;
export interface EditedOrcaInputs {
  readonly swingStrength:number;
  readonly breakOnWick:boolean;
  readonly showStructLines:boolean;
  readonly showEditedBos:boolean;readonly showEditedMss:boolean;
  readonly bosColor:string;
  readonly mssColor:string;
  readonly structWidth:number;
  readonly showCircles:boolean;
  readonly showBullCircle:boolean;readonly showBearCircle:boolean;
  readonly circleSizeStr:EditedCircleSize;
  readonly bullCircleColor:string;
  readonly bearCircleColor:string;
  readonly showDealingRange:boolean;
  readonly premiumColor:string;
  readonly premiumAlpha:number;
  readonly discountColor:string;
  readonly discountAlpha:number;
  readonly showEQ:boolean;
  readonly eqColor:string;
  readonly showZoneLabels:boolean;
  readonly maxDealingRanges:number;
  readonly showLiquidityZone:boolean;
  readonly liqZoneColor:string;
  readonly liqZoneStyleStr:EditedLineStyle;
  readonly showERL:boolean;
  readonly erl1:boolean;readonly erl5:boolean;readonly erl15:boolean;readonly erl60:boolean;readonly erl240:boolean;
  readonly erlColor:string;
  readonly erlTransparency:number;
  readonly maxERL:number;
  readonly textSizeStr:EditedLabelSize;
}
export const EDITED_ORCA_DEFAULTS:EditedOrcaInputs={
  swingStrength:2,breakOnWick:true,showStructLines:true,showEditedBos:true,showEditedMss:true,bosColor:"#FDD835",mssColor:"#00BCD4",structWidth:2,
  showCircles:true,showBullCircle:true,showBearCircle:true,circleSizeStr:"Normal",bullCircleColor:"#00E676",bearCircleColor:"#F23645",
  showDealingRange:true,premiumColor:"#F23645",premiumAlpha:.15,discountColor:"#00E676",discountAlpha:.15,
  showEQ:true,eqColor:"#FF9800",showZoneLabels:true,maxDealingRanges:5,
  showLiquidityZone:true,liqZoneColor:"#E040FB",liqZoneStyleStr:"Dashed",
  showERL:true,erl1:false,erl5:true,erl15:false,erl60:false,erl240:false,
  erlColor:"#FF9800",erlTransparency:20,maxERL:30,textSizeStr:"Small",
};
const cap=(value:number,min:number,max:number,fallback:number)=>Number.isFinite(value)?Math.min(max,Math.max(min,Math.floor(value))):fallback;
export const editedOrcaEnabledTfs=(o:EditedOrcaInputs):EditedErlTf[]=>o.showERL?EDITED_ERL_TFS.filter(tf=>o[`erl${tf}`]):[];

export interface EditedPivot {readonly price:number;readonly index:number;readonly time:number}
export interface EditedPivotSample {readonly index:number;readonly time:number;readonly high:EditedPivot|null;readonly low:EditedPivot|null}
export interface EditedStructureEvent {readonly direction:1|-1;readonly mss:boolean;readonly pivot:EditedPivot;readonly index:number;readonly time:number;readonly labelTime:number}
export interface EditedSweep {readonly direction:1|-1;readonly price:number;readonly index:number;readonly time:number;readonly confirmedAt:number;readonly confirmedIndex:number}
export interface EditedRange {
  readonly id:string;
  readonly direction:1|-1;
  readonly top:number;readonly bottom:number;readonly eq:number;readonly liquidity:number;
  readonly originTime:number;readonly originIndex:number;readonly createdTime:number;readonly createdIndex:number;
  readonly live:boolean;readonly endTime:number;readonly endIndex:number;readonly mitigatedAt:number|null;
}
export interface EditedErlEvent {readonly tf:EditedErlTf;readonly isHigh:boolean;readonly price:number;readonly chartIndex:number;readonly confirmedTime:number;readonly sourceConfirmationTime:number;readonly sourceClose:number}
export interface EditedErlLevel extends EditedErlEvent {readonly id:string;readonly createdTime:number}
export interface EditedOrcaResult {
  readonly bars:readonly OrcaBar[];readonly direction:1|-1|0;
  readonly structures:readonly EditedStructureEvent[];readonly sweeps:readonly EditedSweep[];
  readonly ranges:readonly EditedRange[];readonly erl:readonly EditedErlLevel[];
}
export function normalizeEditedOrcaBars(input:readonly OrcaBar[]):OrcaBar[]{
  const byTime=new Map<number,OrcaBar>();
  for(const b of input)if([b.time,b.high,b.low,b.open,b.close].every(Number.isFinite)&&b.time>0&&b.high>=Math.max(b.low,b.open,b.close)&&b.low<=Math.min(b.high,b.open,b.close))byTime.set(b.time,b);
  return [...byTime.values()].sort((a,b)=>a.time-b.time);
}
/** Completed native bars only, with successor proof for a forming tail.
 * Historical bars closing before the explicit as-of are retained; no fabricated
 * bars or aggregation. A native successor confirms the earlier candle even
 * across an exchange session gap. */
export function editedOrcaClosedBars(input:readonly OrcaBar[],resolution:string,asOf:number):OrcaBar[]{
  if(!Number.isFinite(asOf)||!validResolution(resolution))return [];
  const all=normalizeEditedOrcaBars(input).filter(b=>b.time<asOf);
  return all.filter((b,i)=>replayClosedAt(b.time,resolution)<=asOf || (i+1<all.length&&all[i+1]!.time<=asOf));
}
function validResolution(r:string):boolean{return /^(?:[1-9]\d*(?:[SDWM])?|[SDWM])$/i.test(r.trim());}
/** Pine's most recent equal pivot is the candidate: ties on the right
 * invalidate the older candidate. Explicit fixtures document plateau handling. */
export function editedPivotAt(bars:readonly OrcaBar[],index:number,strength:number,high:boolean):EditedPivot|null {
  const p=index-strength;if(p<strength||index>=bars.length)return null;
  const price=high?bars[p]!.high:bars[p]!.low;
  for(let i=p-strength;i<=index;i++){
    if(i===p)continue;
    const value=high?bars[i]!.high:bars[i]!.low;
    if(high ? (value>price||(i>p&&value===price)) : (value<price||(i>p&&value===price)))return null;
  }
  return {price,index:p,time:bars[p]!.time};
}
export function editedPivotSamples(source:readonly OrcaBar[],strength:number):EditedPivotSample[]{
  const s=cap(strength,1,1000,2);
  return source.map((b,index)=>({index,time:b.time,high:editedPivotAt(source,index,s,true),low:editedPivotAt(source,index,s,false)}));
}

/**
 * Pine security(..., gaps_on, default lookahead_off):
 * HTF confirmation appears at the chart bar whose close reaches the source
 * confirmation close. LTF security returns the *last intrabar*, including an
 * na sample, not the last non-na pivot. Require an exact closed last slot;
 * absent/gappy lower data never produces a guessed ERL.
 */
export function alignEditedErlEvents(chart:readonly OrcaBar[],chartRes:string,source:readonly OrcaBar[],tf:EditedErlTf,strength:number):EditedErlEvent[]{
  if(!chart.length||!source.length||!validResolution(chartRes))return [];
  const chartStep=intervalSeconds(chartRes),sourceStep=intervalSeconds(tf);
  const samples=editedPivotSamples(source,strength);
  const out:EditedErlEvent[]=[];
  let cursor=0;
  const emit=(sample:EditedPivotSample,chartIndex:number)=>{
    const sourceClose=replayClosedAt(sample.time,tf),confirmedTime=chart[chartIndex]!.time;
    if(sample.high)out.push({tf,isHigh:true,price:sample.high.price,chartIndex,confirmedTime,sourceConfirmationTime:sample.time,sourceClose});
    if(sample.low)out.push({tf,isHigh:false,price:sample.low.price,chartIndex,confirmedTime,sourceConfirmationTime:sample.time,sourceClose});
  };
  if(sourceStep<chartStep){
    for(let i=0;i<chart.length;i++){
      const b=chart[i]!,end=replayClosedAt(b.time,chartRes);
      while(cursor<samples.length&&samples[cursor]!.time<b.time)cursor++;
      let last:EditedPivotSample|undefined;
      while(cursor<samples.length&&samples[cursor]!.time<end){
        const s=samples[cursor++]!;
        if(replayClosedAt(s.time,tf)<=end)last=s;
      }
      // Never use an earlier non-na pivot when the last intrabar was absent
      // or had no confirmed pivot.
      if(last&&replayClosedAt(last.time,tf)===end)emit(last,i);
    }
  }else{
    for(const s of samples){
      const close=replayClosedAt(s.time,tf);
      while(cursor<chart.length&&replayClosedAt(chart[cursor]!.time,chartRes)<close)cursor++;
      if(cursor>=chart.length)break;
      const b=chart[cursor]!;
      if(b.time<close&&replayClosedAt(b.time,chartRes)>=close)emit(s,cursor);
    }
  }
  return out;
}

/** Direct source-order main structure, DR creation/trim/mitigate, then ERL add/trim/delete. */
export function analyzeEditedOrca(closed:readonly OrcaBar[],values:Partial<EditedOrcaInputs>={},erlEvents:readonly EditedErlEvent[]=[]):EditedOrcaResult {
  const o={...EDITED_ORCA_DEFAULTS,...values}, bars=normalizeEditedOrcaBars(closed);
  const strength=cap(o.swingStrength,1,1000,2),maxDR=cap(o.maxDealingRanges,1,20,5),maxERL=cap(o.maxERL,5,150,30);
  const structures:EditedStructureEvent[]=[],sweeps:EditedSweep[]=[],ranges:EditedRange[]=[],erl:EditedErlLevel[]=[];
  const byBar=new Map<number,EditedErlEvent[]>();
  const enabled=editedOrcaEnabledTfs(o);
  for(const event of erlEvents)if(enabled.includes(event.tf)&&bars[event.chartIndex]?.time===event.confirmedTime){
    const same=byBar.get(event.chartIndex)??[];same.push(event);byBar.set(event.chartIndex,same);
  }
  let sh:EditedPivot|null=null,sl:EditedPivot|null=null,brokenSH=-1,brokenSL=-1;
  let direction:1|-1|0=0,lastBOSDir:1|-1|0=0;
  let highTracker:EditedPivot|null=null,lowTracker:EditedPivot|null=null;
  const create=(origin:EditedPivot,boundary:EditedPivot,dir:1|-1,index:number)=>{
    const b=bars[index]!,top=dir===1?boundary.price:origin.price,bottom=dir===1?origin.price:boundary.price;
    if(!(top>bottom))return;
    ranges.push({id:`dr:${dir}:${b.time}`,direction:dir,top,bottom,eq:(top+bottom)/2,liquidity:boundary.price,
      originTime:origin.time,originIndex:origin.index,createdTime:b.time,createdIndex:index,live:true,endTime:b.time,endIndex:index,mitigatedAt:null});
    if(ranges.length>maxDR)ranges.shift();
  };
  for(let i=0;i<bars.length;i++){
    const b=bars[i]!;
    sh=editedPivotAt(bars,i,strength,true)??sh;
    sl=editedPivotAt(bars,i,strength,false)??sl;
    const preStruct=direction,preBOS=lastBOSDir;
    if(preBOS===1&&(!highTracker||b.high>highTracker.price))highTracker={price:b.high,time:b.time,index:i};
    if(preBOS===-1&&(!lowTracker||b.low<lowTracker.price))lowTracker={price:b.low,time:b.time,index:i};
    const bull=sh!==null&&(o.breakOnWick?b.high:b.close)>sh.price&&brokenSH!==sh.index;
    const bear=sl!==null&&(o.breakOnWick?b.low:b.close)<sl.price&&brokenSL!==sl.index;
    const mssPlus=bull&&preStruct===-1,mssMinus=bear&&preStruct===1;
    if(mssPlus&&preBOS===-1&&lowTracker&&sh){
      sweeps.push({...lowTracker,direction:1,confirmedAt:b.time,confirmedIndex:i});
      create(lowTracker,sh,1,i);lowTracker=null;
    }
    if(mssMinus&&preBOS===1&&highTracker&&sl){
      sweeps.push({...highTracker,direction:-1,confirmedAt:b.time,confirmedIndex:i});
      create(highTracker,sl,-1,i);highTracker=null;
    }
    if(bull&&sh){
      structures.push({direction:1,mss:mssPlus,pivot:sh,index:i,time:b.time,labelTime:bars[Math.round((sh.index+i)/2)]!.time});
      brokenSH=sh.index;direction=1;
    }
    if(bear&&sl){
      structures.push({direction:-1,mss:mssMinus,pivot:sl,index:i,time:b.time,labelTime:bars[Math.round((sl.index+i)/2)]!.time});
      brokenSL=sl.index;direction=-1;
    }
    if(bull){lastBOSDir=1;highTracker={price:b.high,time:b.time,index:i};}
    if(bear){lastBOSDir=-1;lowTracker={price:b.low,time:b.time,index:i};}
    for(let k=ranges.length-1;k>=0;k--){
      const r=ranges[k]!;
      if(!r.live||r.createdIndex===i)continue;
      const hit=r.direction===1?b.high>=r.liquidity:b.low<=r.liquidity;
      ranges[k]={...r,endTime:b.time,endIndex:i,live:!hit,mitigatedAt:hit?b.time:null};
    }
    const items=(byBar.get(i)??[]).sort((a,b)=>EDITED_ERL_TFS.indexOf(a.tf)-EDITED_ERL_TFS.indexOf(b.tf)||Number(b.isHigh)-Number(a.isHigh));
    for(const e of items){
      erl.push({...e,id:`erl:${e.tf}:${e.isHigh?"H":"L"}:${e.sourceConfirmationTime}:${e.confirmedTime}`,createdTime:b.time});
      if(erl.length>maxERL)erl.shift();
    }
    for(let k=erl.length-1;k>=0;k--){
      const e=erl[k]!;
      if(e.isHigh?b.high>=e.price:b.low<=e.price)erl.splice(k,1);
    }
  }
  return {bars,direction,structures,sweeps,ranges,erl};
}
