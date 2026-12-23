/** Pane-local causal live overlay; old shared export cache is deliberately not used. */
import {useEffect} from "react";
import {useServices} from "@/app/use-services";
import type {EntityId,IChartWidgetApi} from "@/infrastructure/tradingview";
import {barsFromChartExport,paintOrcaOnChart,type DrawCmd} from "@/features/pine/orca-runtime";
import {selectOrcaClosedBars} from "@/features/orca-structure/runtime";
import {analyzeOriginalOrca,originalOrcaDraws,validOriginalOrcaHtf,ORIGINAL_ORCA_DEFAULTS as D,type OriginalOrcaInputs} from "@/features/orca-structure/original-runtime";
import {intervalSeconds} from "@/domain";
import {EDITED_ORCA_DEFAULTS as E,editedOrcaEnabledTfs,editedOrcaClosedBars,alignEditedErlEvents,analyzeEditedOrca,type EditedOrcaInputs,type EditedErlTf,type EditedErlEvent} from "@/features/orca-structure/edited-runtime";
import {editedOrcaCommands,paintEditedOrcaCommand,reconcileEditedOrca,type EditedPaintEntry} from "@/features/orca-structure/edited-paint";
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
/** Read additive edited inputs and retain saved legacy values without using
 * them in authoritative edited calculations. */
export function readEditedOrcaInputs(api:StudyApi):{legacyMode:boolean;inputs:EditedOrcaInputs}{
  const m=new Map((api.getInputValues?.()??[]).map(v=>[String(v.id),v.value]));
  const bool=(k:string,f:boolean)=>{const v=m.get(k);if(typeof v==="boolean")return v;if(v===1||v==="1"||v==="true")return true;if(v===0||v==="0"||v==="false")return false;return f;};
  const num=(k:string,f:number)=>{const v=m.get(k);const n=Number(v);return v==null||v===""||!Number.isFinite(n)?f:n;};
  const choose=<T extends string>(k:string,allowed:readonly T[],f:T):T=>allowed.includes(m.get(k) as T)?m.get(k) as T:f;
  const read=(id:string,color:string,transparency=0,width=1)=>readStylePlot(api,id,{color,visible:true,transparency,linewidth:width,linestyle:0});
  const visible=(v:ReturnType<typeof read>)=>v.visible&&v.transparency<100;
  const bos=read("orca_bos",E.bosColor,0,2),mss=read("orca_mss",E.mssColor,0,2);
  const bull=read("orca_edited_bull_circle",E.bullCircleColor),bear=read("orca_edited_bear_circle",E.bearCircleColor);
  const premium=read("orca_edited_premium",E.premiumColor,85),discount=read("orca_edited_discount",E.discountColor,85);
  const eq=read("orca_edited_eq",E.eqColor),liq=read("orca_edited_liquidity",E.liqZoneColor,0,2),erl=read("orca_edited_erl",E.erlColor,20);
  return {legacyMode:bool("legacyMode",false),inputs:{
    ...E,swingStrength:num("swingStrength",E.swingStrength),breakOnWick:bool("breakOnWick",E.breakOnWick),
    showStructLines:bool("showStructLines",E.showStructLines),showEditedBos:visible(bos),showEditedMss:visible(mss),
    bosColor:bos.color,mssColor:mss.color,structWidth:num("structWidth",E.structWidth),
    showCircles:bool("showCircles",E.showCircles),showBullCircle:visible(bull),showBearCircle:visible(bear),
    circleSizeStr:choose("circleSizeStr",["Tiny","Small","Normal","Large","Huge"],E.circleSizeStr),
    bullCircleColor:bull.color,bearCircleColor:bear.color,showDealingRange:bool("showDealingRange",E.showDealingRange),
    premiumColor:premium.color,premiumAlpha:visible(premium)?(100-premium.transparency)/100:0,
    discountColor:discount.color,discountAlpha:visible(discount)?(100-discount.transparency)/100:0,
    showEQ:bool("showEQ",E.showEQ)&&visible(eq),eqColor:eq.color,showZoneLabels:bool("showZoneLabels",E.showZoneLabels),
    maxDealingRanges:num("maxDealingRanges",E.maxDealingRanges),
    showLiquidityZone:bool("showLiquidityZone",E.showLiquidityZone)&&visible(liq),liqZoneColor:liq.color,
    liqZoneStyleStr:choose("liqZoneStyleStr",["Solid","Dashed","Dotted"],E.liqZoneStyleStr),
    showERL:bool("showERL",E.showERL)&&visible(erl),erl1:bool("erl1",E.erl1),erl5:bool("erl5",E.erl5),
    erl15:bool("erl15",E.erl15),erl60:bool("erl60",E.erl60),erl240:bool("erl240",E.erl240),
    erlColor:erl.color,erlTransparency:erl.transparency,maxERL:num("maxERL",E.maxERL),
    textSizeStr:choose("textSizeStr",["Tiny","Small","Normal","Large"],E.textSizeStr),
  }};
}
interface EditedHistoryCache {at:number;bars:readonly OrcaBar[];historyAt?:number}
const mergeEditedSource=(a:readonly OrcaBar[],b:readonly OrcaBar[]):OrcaBar[]=>[...new Map([...a,...b].map(x=>[x.time,x])).values()].sort((x,y)=>x.time-y.time);
/** Exact broker native paging, bounded and cached. Initial load at most four
 * pages, progressive older coverage one page/minute; latest refresh small.
 * A stale chart context stops paging and cannot populate the new chart. */
export async function fetchEditedOrcaErl(
  closed:readonly OrcaBar[],exact:string,chartRes:string,inputs:EditedOrcaInputs,asOf:number,
  fetchHistory:(symbol:string,tf:string,count:number,before:number)=>Promise<readonly OrcaBar[]>,
  cache:Map<string,EditedHistoryCache>,
  control:{cacheOnly?:boolean;fresh?:()=>boolean}={},
):Promise<{events:EditedErlEvent[];diagnostics:string[]}>{
  if(!closed.length||!exact.includes(":"))return {events:[],diagnostics:["ERL exact source unavailable"]};
  const fresh=control.fresh??(()=>true);
  const sourceResults=await Promise.all(editedOrcaEnabledTfs(inputs).map(async(tf:EditedErlTf)=>{
    const step=intervalSeconds(tf),chartStep=intervalSeconds(chartRes);
    let source:readonly OrcaBar[]=[];
    const key=JSON.stringify([exact,tf]);
    const wantFrom=closed[0]!.time-(2*Math.max(1,inputs.swingStrength)+2)*step;
    if(step===chartStep)source=closed;
    else {
      const prior=cache.get(key);
      source=prior?.bars??[];
      let checkedAt=prior?.at??0,historyAt=prior?.historyAt??0;
      const load=async(before:number,count:number)=>{
        if(!fresh())return [];
        const raw=await fetchHistory(exact,tf,count,before);
        return fresh()?editedOrcaClosedBars(raw,tf,asOf):[];
      };
      if(!control.cacheOnly&&fresh()){
        try {
          if(!prior||Date.now()-checkedAt>=30_000){
            const latestCount=prior&&source.length?Math.max(100,Math.min(1000,Math.ceil((asOf-source.at(-1)!.time)/step)+2*Math.max(1,inputs.swingStrength)+10)):1000;
            const latest=await load(asOf+1,latestCount);
            if(!fresh())return {events:[],diagnostic:null};
            source=mergeEditedSource(source,latest).slice(-20_000);
            checkedAt=Date.now();
          }
          // Page backwards only when the chart's requested older coverage is
          // genuinely missing. The provider may cap each page at 1000.
          const pageBudget=!prior?3:Date.now()-historyAt>=60_000?1:0;
          for(let page=0;page<pageBudget&&fresh()&&source.length&&source[0]!.time>wantFrom&&source.length<20_000;page++){
            const oldest=source[0]!.time;
            const older=await load(oldest,1000);
            historyAt=Date.now();
            if(!fresh())return {events:[],diagnostic:null};
            if(!older.some(b=>b.time<oldest))break;
            source=mergeEditedSource(source,older).slice(-20_000);
          }
          if(fresh())cache.set(key,{at:checkedAt,bars:source,historyAt});
        }catch{/* preserve exact cached bars; missing source is disclosed */}
      }
    }
    const label="ERL "+tf;
    const diagnostic=!source.length?label+(control.cacheOnly?" loading":" unavailable"):
      step!==chartStep&&source[0]!.time>wantFrom?label+" partial history":null;
    return {events:alignEditedErlEvents(closed,chartRes,source,tf,inputs.swingStrength),diagnostic};
  }));
  return {events:sourceResults.flatMap(r=>r.events),diagnostics:sourceResults.flatMap(r=>r.diagnostic?[r.diagnostic]:[])};
}
export function useOrcaStructureStudy(chart:ChartController|null):void{
 const{ready,symbol,interval}=useBoundChartState(chart);const{barReplay,datafeed}=useServices();
 useEffect(()=>{if(!chart||!ready)return;const widget=chart.getWidget();if(!widget)return;let cancelled=false,generation=0,busy=false,pending=false,mutedUntil=0;let timer:ReturnType<typeof setTimeout>|null=null;let ids:EntityId[]=[];let paintedChart:IChartWidgetApi|null=null;let lastFingerprint="";let lastIdentity:string|null=null;let retryPaintAfter=0;
 let editedMode:boolean|null=null;
 const editedShapes=new Map<string,EditedPaintEntry>();
 const editedCache=new Map<string,EditedHistoryCache>();
 let htfCache:{key:string;at:number;bars:readonly OrcaBar[]}|null=null;
 // Orca MVP is deliberately live-only, including on v149 exact replay, pending a separate causal replay review.
 const replayBlocked=()=>barReplay.state.get().active||datafeed.isReplayActive();const getActive=()=>{try{return widget.activeChart()??null}catch{return null}};const visible=(api:IChartWidgetApi,id:EntityId)=>{try{return studyIsVisible(api.getStudyById(id))}catch{return false}};const mute=()=>{mutedUntil=Date.now()+500;markChartPaintBusy(700)};const remove=(owner:IChartWidgetApi|null,current:readonly EntityId[])=>{if(!owner||!current.length)return;mute();for(const id of current){try{owner.removeEntity(id,{disableUndo:true})}catch{/* destroyed */}}};const clear=()=>{remove(paintedChart,[...ids,...[...editedShapes.values()].map(e=>e.id)]);ids=[];editedShapes.clear();paintedChart=null;lastFingerprint=""};const find=(api:IChartWidgetApi):EntityId|null=>{try{return api.getAllStudies().find(s=>match(`${s.name??""} ${s.id??""}`))?.id??null}catch{return null}};
 function schedule(delay=250){if(cancelled)return;if(timer!=null)clearTimeout(timer);timer=setTimeout(()=>{timer=null;void repaint()},delay)}
 async function repaint(){if(cancelled)return;if(replayBlocked()||isTfSwitching()){generation++;clear();return}if(busy){pending=true;return}const active=getActive();if(!active)return;const studyId=find(active),identity=orcaPaneIdentity(active);if(!studyId||!identity||!visible(active,studyId)){generation++;clear();return}if(identity!==lastIdentity){clear();lastIdentity=identity}const gen=++generation;busy=true;
 const fresh=()=>{if(cancelled||gen!==generation||replayBlocked()||isTfSwitching()||chart?.getWidget()!==widget)return false;try{const now=getActive();return now===active&&orcaPaneIdentity(now)===identity&&find(now)===studyId&&visible(now,studyId)}catch{return false}};
 const createdIds:EntityId[]=[];
 try {
   const api=active.getStudyById(studyId) as StudyApi;
   const edited=readEditedOrcaInputs(api);
   const useEdited=!edited.legacyMode;
   if(editedMode!==useEdited){clear();editedMode=useEdited;}
   const raw=await active.exportData({includeTime:true,includeSeries:true,includedStudies:[]});
   if(!fresh())return;
   const now=Math.floor(Date.now()/1000);
   const chartRes=String(active.resolution());
   const exact=resolvedDrawingSymbol(active);
   if(useEdited){
     if(!exact)return;
     // Use full exported chart history, not the previously simplified cap.
     const closed=editedOrcaClosedBars(barsFromChartExport(raw),chartRes,now);
     if(!closed.length)return;
     const fetch=(symbol:string,tf:string,count:number,before:number)=>datafeed.fetchStudyHistory(symbol,tf,count,before);
     const render=async(source:{events:EditedErlEvent[];diagnostics:string[]})=>{
       if(!fresh())return;
       const state=analyzeEditedOrca(closed,edited.inputs,source.events);
       let visibleRight:number|undefined;
       try {visibleRight=active.getVisibleRange().to;}catch{/* native closed right edge fallback */}
       const cmds=editedOrcaCommands(state,edited.inputs,chartRes,visibleRight,source.diagnostics);
       const fingerprint=JSON.stringify([identity,studyId,edited.inputs,cmds]);
       if(!fresh()||fingerprint===lastFingerprint)return;
       paintedChart=active;
       const complete=await reconcileEditedOrca(cmds,editedShapes,
         cmd=>{mute();return paintEditedOrcaCommand(active,cmd,studyId);},
         id=>remove(active,[id]),fresh);
       if(!fresh())return;
       lastFingerprint=complete?fingerprint:"";
       retryPaintAfter=complete?0:Date.now()+5000;
     };
     // Show CTF structure/DR and available exact cached ERL immediately.
     // External native history can finish later without blanking the chart.
     await render(await fetchEditedOrcaErl(closed,exact,chartRes,edited.inputs,now,fetch,editedCache,{cacheOnly:true,fresh}));
     if(!fresh())return;
     await render(await fetchEditedOrcaErl(closed,exact,chartRes,edited.inputs,now,fetch,editedCache,{fresh}));
     return;
   }
   const inputs=readInputs(api,active);
   const closed=selectOrcaClosedBars(barsFromChartExport(raw).slice(-1201),now,null);
   const state=analyzeOriginalOrca(closed,inputs);
   let htfExtremes:Extract<OrcaTraceEvent,{kind:"extreme"}>[]=[];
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

 const onReplay=barReplay.state.subscribe(()=>{if(replayBlocked()){generation++;clear();return}schedule(300)});const invalidate=()=>{generation++;clear();lastIdentity=null;htfCache=null;editedCache.clear();retryPaintAfter=0;schedule()};const onStudy=()=>{if(Date.now()<mutedUntil)return;const active=getActive(),id=active?find(active):null;if(!active||!id||!visible(active,id)){generation++;clear()}schedule()};const onSettings=(...args:unknown[])=>{const active=getActive();if(active&&String(find(active))===String(args[0]??"")){generation++;clear();schedule()}};const onLoaded=()=>schedule();const onVisible=()=>{if(editedMode===true)schedule(400)};const subscribedChart=getActive();
 try{widget.subscribe("study_event",onStudy as never);widget.subscribe("study_properties_changed",onSettings as never);subscribedChart?.onDataLoaded()?.subscribe(null,onLoaded);subscribedChart?.onSymbolChanged()?.subscribe(null,invalidate);subscribedChart?.onIntervalChanged()?.subscribe(null,invalidate);subscribedChart?.onVisibleRangeChanged()?.subscribe(null,onVisible)}catch{/* optional CL subscriptions */}
 const poll=setInterval(()=>{if(replayBlocked()){if(ids.length>0||editedShapes.size>0){generation++;clear()}return}const active=getActive();if(!active)return;const currentIdentity=orcaPaneIdentity(active),id=find(active);if(!id||!visible(active,id)){if(ids.length>0||editedShapes.size>0||lastFingerprint){generation++;clear()}return}if(currentIdentity!==lastIdentity){generation++;clear();lastIdentity=currentIdentity}if(!lastFingerprint&&Date.now()>=retryPaintAfter)schedule(0)},1500);const refresh=setInterval(()=>{if(!replayBlocked())void repaint()},15000);schedule(150);
 return()=>{cancelled=true;generation++;clear();onReplay();if(timer!=null)clearTimeout(timer);clearInterval(poll);clearInterval(refresh);try{widget.unsubscribe("study_event",onStudy as never);widget.unsubscribe("study_properties_changed",onSettings as never);subscribedChart?.onDataLoaded()?.unsubscribe(null,onLoaded);subscribedChart?.onSymbolChanged()?.unsubscribe(null,invalidate);subscribedChart?.onIntervalChanged()?.unsubscribe(null,invalidate);subscribedChart?.onVisibleRangeChanged()?.unsubscribe(null,onVisible)}catch{/* ignore destroyed chart */}};
 },[chart,ready,symbol,interval,barReplay,datafeed]);
}
