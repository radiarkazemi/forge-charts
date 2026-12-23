/** Pane-local causal live overlay; old shared export cache is deliberately not used. */
import {useEffect} from "react";
import {useServices} from "@/app/use-services";
import type {EntityId,IChartWidgetApi} from "@/infrastructure/tradingview";
import {barsFromChartExport,paintOrcaOnChart,type DrawCmd} from "@/features/pine/orca-runtime";
import {selectOrcaClosedBars} from "@/features/orca-structure/runtime";
import {analyzeOriginalOrca,originalOrcaDraws,validOriginalOrcaHtf,ORIGINAL_ORCA_DEFAULTS as D,type OriginalOrcaInputs} from "@/features/orca-structure/original-runtime";
import {intervalSeconds} from "@/domain";
import type {OrcaBar} from "@/features/pine/orca-runtime";
import type {OrcaTraceEvent} from "@/features/pine/orca-runtime";
import {readStylePlot} from "./study-style-plots";
import {markChartPaintBusy,studyIsVisible} from "./study-paint-gate";
import {useBoundChartState} from "./study-controller-bind";
import type {ChartController} from "./chart-controller";
import {resolvedDrawingSymbol} from "@/infrastructure/tradingview/local-save-load-adapter";
import {isTfSwitching} from "@/infrastructure/market-data/history-page";
interface StudyApi{getInputValues?:()=>ReadonlyArray<{id?:string;value?:unknown}>;getStyleValues?:()=>unknown;isVisible?:()=>boolean}
function match(name:string):boolean{return /(?:^|\s)forge\s+orca(?:\s|$)/i.test(name.trim())||/ForgeOrcaStructure@/i.test(name)}
export function orcaPaneIdentity(active:Pick<IChartWidgetApi,"symbol"|"symbolExt"|"resolution">):string|null {
  try {
    const exact=resolvedDrawingSymbol(active);
    const res=String(active.resolution()||"").trim();
    return exact&&res?JSON.stringify([exact,res]):null;
  } catch{return null}
}
function readInputs(api:StudyApi,chart:IChartWidgetApi):OriginalOrcaInputs {
  const values=new Map((api.getInputValues?.()??[]).map(v=>[String(v.id),v.value]));
  const num=(k:string,f:number)=>{const raw=values.get(k);if(raw==null||raw==="")return f;const n=Number(raw);return Number.isFinite(n)?n:f;};
  const bool=(k:keyof OriginalOrcaInputs,f:boolean)=>{const raw=values.get(k);if(typeof raw==="boolean")return raw;if(raw===1||raw==="1"||raw==="true")return true;if(raw===0||raw==="0"||raw==="false")return false;return f;};
  const read=(id:string,color:string,width=1)=>readStylePlot(api,id,{color,visible:true,transparency:0,linewidth:width,linestyle:0});
  const visible=(s:ReturnType<typeof read>)=>s.visible&&s.transparency<100;
  const bos=read("orca_bos",D.bosColor,2),mss=read("orca_mss",D.mssColor,2),protectedStyle=read("orca_protected",D.protectedColor),mid=read("orca_midpoint",D.midpointColor,2),rank=read("orca_rank",D.rankColor);
  const bull=read("orca_bull",D.bullColor),bear=read("orca_bear",D.bearColor),circ=read("orca_circle",D.circleColor),htf=read("orca_htf_circle",D.htfCircleColor),after=read("orca_after_mss",D.afterMssColor);
  const plus=read("orca_liq_plus",D.liquidityPlusColor),minus=read("orca_liq_minus",D.liquidityMinusColor),f618=read("orca_fib618",D.fib618Color),f786=read("orca_fib786",D.fib786Color);
  const ext=chart.symbolExt();
  const tick=Number(ext?.minmov)/Number(ext?.pricescale);
  return {...D,
    minTick:Number.isFinite(tick)&&tick>0?tick:D.minTick,
    left:num("left",D.left),right:num("right",D.right),history:num("history",D.history),rangeHistory:num("rangeHistory",D.rangeHistory),
    selectedHTF:typeof values.get("selectedHTF")==="string"?String(values.get("selectedHTF")):D.selectedHTF,
    breakOnWick:bool("breakOnWick",D.breakOnWick),showLabels:bool("showLabels",D.showLabels),
    showBos:visible(bos),showMss:visible(mss),showProtected:bool("showProtected",D.showProtected)&&visible(protectedStyle),
    showMidpoint:bool("showMidpoint",D.showMidpoint)&&visible(mid),showRanks:bool("showRanks",D.showRanks)&&visible(rank),
    showDealingRange:bool("showDealingRange",D.showDealingRange),showDrFibs:bool("showDrFibs",D.showDrFibs),
    showLiquidity:bool("showLiquidity",D.showLiquidity),showCircle:bool("showCircle",D.showCircle)&&visible(circ),
    onlySetupCircles:bool("onlySetupCircles",D.onlySetupCircles),showGuides:bool("showGuides",D.showGuides),
    drawHTFLevels:bool("drawHTFLevels",D.drawHTFLevels),showHTFLabels:bool("showHTFLabels",D.showHTFLabels),
    addHTFOnBOS:bool("addHTFOnBOS",D.addHTFOnBOS),showHTFSelectedCircles:bool("showHTFSelectedCircles",D.showHTFSelectedCircles)&&visible(htf),
    showAfterMSSLabel:bool("showAfterMSSLabel",D.showAfterMSSLabel)&&visible(after),extendMidline:bool("extendMidline",D.extendMidline),
    detectBullishPattern:bool("detectBullishPattern",D.detectBullishPattern),detectBullishRev_HL:bool("detectBullishRev_HL",D.detectBullishRev_HL),
    detectBullishCont:bool("detectBullishCont",D.detectBullishCont),detectBearishPattern:bool("detectBearishPattern",D.detectBearishPattern),detectBearishCont:bool("detectBearishCont",D.detectBearishCont),
    bosColor:bos.color,mssColor:mss.color,protectedColor:protectedStyle.color,midpointColor:mid.color,rankColor:rank.color,
    bullColor:bull.color,bearColor:bear.color,circleColor:circ.color,htfCircleColor:htf.color,afterMssColor:after.color,
    liquidityPlusColor:plus.color,liquidityMinusColor:minus.color,fib618Color:f618.color,fib786Color:f786.color,
    linewidth:Math.max(1,Math.min(5,Math.max(bos.linewidth,mss.linewidth))),
    showBullSetup:visible(bull),showBearSetup:visible(bear),showFib618:visible(f618),showFib786:visible(f786),showLiquidityPlus:visible(plus),showLiquidityMinus:visible(minus),
  };
}
export function useOrcaStructureStudy(chart:ChartController|null):void{
 const{ready,symbol,interval}=useBoundChartState(chart);const{barReplay,datafeed}=useServices();
 useEffect(()=>{if(!chart||!ready)return;const widget=chart.getWidget();if(!widget)return;let cancelled=false,generation=0,busy=false,pending=false,mutedUntil=0;let timer:ReturnType<typeof setTimeout>|null=null;let ids:EntityId[]=[];let paintedChart:IChartWidgetApi|null=null;let lastFingerprint="";let lastIdentity:string|null=null;let retryPaintAfter=0;
 let htfCache:{key:string;at:number;bars:readonly OrcaBar[]}|null=null;
 // Orca MVP is deliberately live-only, including on v149 exact replay, pending a separate causal replay review.
 const replayBlocked=()=>barReplay.state.get().active||datafeed.isReplayActive();const getActive=()=>{try{return widget.activeChart()??null}catch{return null}};const visible=(api:IChartWidgetApi,id:EntityId)=>{try{return studyIsVisible(api.getStudyById(id))}catch{return false}};const mute=()=>{mutedUntil=Date.now()+500;markChartPaintBusy(700)};const remove=(owner:IChartWidgetApi|null,current:readonly EntityId[])=>{if(!owner||!current.length)return;mute();for(const id of current){try{owner.removeEntity(id,{disableUndo:true})}catch{/* destroyed */}}};const clear=()=>{remove(paintedChart,ids);ids=[];paintedChart=null;lastFingerprint=""};const find=(api:IChartWidgetApi):EntityId|null=>{try{return api.getAllStudies().find(s=>match(`${s.name??""} ${s.id??""}`))?.id??null}catch{return null}};
 function schedule(delay=250){if(cancelled)return;if(timer!=null)clearTimeout(timer);timer=setTimeout(()=>{timer=null;void repaint()},delay)}
 async function repaint(){if(cancelled)return;if(replayBlocked()||isTfSwitching()){generation++;clear();return}if(busy){pending=true;return}const active=getActive();if(!active)return;const studyId=find(active),identity=orcaPaneIdentity(active);if(!studyId||!identity||!visible(active,studyId)){generation++;clear();return}if(identity!==lastIdentity){clear();lastIdentity=identity}const gen=++generation;busy=true;
 const fresh=()=>{if(cancelled||gen!==generation||replayBlocked()||isTfSwitching()||chart?.getWidget()!==widget)return false;try{const now=getActive();return now===active&&orcaPaneIdentity(now)===identity&&find(now)===studyId&&visible(now,studyId)}catch{return false}};
 const createdIds:EntityId[]=[];
 try {
   const inputs=readInputs(active.getStudyById(studyId) as StudyApi,active);
   const raw=await active.exportData({includeTime:true,includeSeries:true,includedStudies:[]});
   if(!fresh())return;
   const now=Math.floor(Date.now()/1000);
   const closed=selectOrcaClosedBars(barsFromChartExport(raw).slice(-1201),now,null);
   const state=analyzeOriginalOrca(closed,inputs);
   let htfExtremes:Extract<OrcaTraceEvent,{kind:"extreme"}>[]=[];
   const exact=resolvedDrawingSymbol(active);
   const chartRes=String(active.resolution());
   const selected=validOriginalOrcaHtf(chartRes,inputs.selectedHTF);
   if(inputs.showHTFSelectedCircles&&exact&&selected){
     let higher:readonly OrcaBar[]=[];
     if(intervalSeconds(selected)===intervalSeconds(chartRes))higher=closed;
     else {
       const key=JSON.stringify([exact,chartRes,selected]);
       if(htfCache?.key===key&&Date.now()-htfCache.at<30_000)higher=htfCache.bars;
       else {
         try{
           const result=await datafeed.fetchStudyHistory(exact,selected,1201,now+1);
           if(!fresh())return;
           higher=selectOrcaClosedBars(result,now,null);
           htfCache={key,at:Date.now(),bars:higher};
         }catch{/* chart-timeframe original remains available; never guess HTF. */}
       }
     }
     if(!fresh())return;
     htfExtremes=[...analyzeOriginalOrca(higher,inputs).extremes];
   }
   const cmds=originalOrcaDraws(state,inputs,htfExtremes);
   const fingerprint=JSON.stringify([identity,studyId,inputs,cmds]);
   if(!fresh()||fingerprint===lastFingerprint)return;
   // Paint replacement against the exact captured chart; old IDs remain until
   // all replacements are ready, preventing a visible clear/repaint flicker.
   for(const cmd of cmds as readonly DrawCmd[]){
     if(!fresh()){remove(active,createdIds);return;}
     mute();
     const created=await paintOrcaOnChart(active,[cmd],{ownerStudyId:studyId,maxCmds:20});
     if(!fresh()){remove(active,created);remove(active,createdIds);return;}
     createdIds.push(...created);
   }
   if(!fresh()){remove(active,createdIds);return;}
   // Do not discard previous known-good display if native paint is unavailable.
   if(cmds.length&&createdIds.length===0){retryPaintAfter=Date.now()+5000;return;}
   clear();paintedChart=active;ids=createdIds;
   // A vendor-specific unsupported shape must not permanently suppress the
   // successful ones. Remember only a complete fingerprint; partial paints retry.
   lastFingerprint=createdIds.length===cmds.length?fingerprint:"";
   retryPaintAfter=lastFingerprint?0:Date.now()+5000;
 }catch(error){remove(active,createdIds);if(!cancelled)console.warn("[forge-orca] overlay unavailable",error);}
 finally{busy=false;if(pending&&!cancelled){pending=false;schedule(100);}}}

 const onReplay=barReplay.state.subscribe(()=>{if(replayBlocked()){generation++;clear();return}schedule(300)});const invalidate=()=>{generation++;clear();lastIdentity=null;htfCache=null;retryPaintAfter=0;schedule()};const onStudy=()=>{if(Date.now()<mutedUntil)return;const active=getActive(),id=active?find(active):null;if(!active||!id||!visible(active,id)){generation++;clear()}schedule()};const onSettings=(...args:unknown[])=>{if(Date.now()<mutedUntil)return;const active=getActive();if(active&&String(find(active))===String(args[0]??"")){generation++;clear();schedule()}};const onLoaded=()=>schedule();const subscribedChart=getActive();
 try{widget.subscribe("study_event",onStudy as never);widget.subscribe("study_properties_changed",onSettings as never);subscribedChart?.onDataLoaded()?.subscribe(null,onLoaded);subscribedChart?.onSymbolChanged()?.subscribe(null,invalidate);subscribedChart?.onIntervalChanged()?.subscribe(null,invalidate)}catch{/* optional CL subscriptions */}
 const poll=setInterval(()=>{if(replayBlocked()){if(ids.length>0){generation++;clear()}return}const active=getActive();if(!active)return;const currentIdentity=orcaPaneIdentity(active),id=find(active);if(!id||!visible(active,id)){if(ids.length>0||lastFingerprint){generation++;clear()}return}if(currentIdentity!==lastIdentity){generation++;clear();lastIdentity=currentIdentity}if(!lastFingerprint&&Date.now()>=retryPaintAfter)schedule(0)},1500);const refresh=setInterval(()=>{if(!replayBlocked())void repaint()},15000);schedule(150);
 return()=>{cancelled=true;generation++;clear();onReplay();if(timer!=null)clearTimeout(timer);clearInterval(poll);clearInterval(refresh);try{widget.unsubscribe("study_event",onStudy as never);widget.unsubscribe("study_properties_changed",onSettings as never);subscribedChart?.onDataLoaded()?.unsubscribe(null,onLoaded);subscribedChart?.onSymbolChanged()?.unsubscribe(null,invalidate);subscribedChart?.onIntervalChanged()?.unsubscribe(null,invalidate)}catch{/* ignore destroyed chart */}};
 },[chart,ready,symbol,interval,barReplay,datafeed]);
}
