import type { CustomIndicator } from "@/infrastructure/tradingview";
import { ORIGINAL_ORCA_DEFAULTS as D, ORCA_HTF_CHOICES } from "@/features/orca-structure/original-runtime";
import { EDITED_ORCA_DEFAULTS as E } from "@/features/orca-structure/edited-runtime";
import { buildStylePlots, stylePlotNaNs } from "./study-style-plots";

export const ORCA_STRUCTURE_STUDY_NAME = "Forge Orca";
// Preserve existing saved layouts, visibility and input/style IDs.
export const ORCA_STRUCTURE_STUDY_ID = "ForgeOrcaStructure@tv-basicstudies-1";
export const ORCA_STYLES = [
  {id:"orca_bos",title:"BOS",color:E.bosColor,visible:true,linewidth:2,legendHidden:false},
  {id:"orca_mss",title:"MSS",color:E.mssColor,visible:true,linewidth:2,legendHidden:false},
  {id:"orca_protected",title:"Active MSS extreme",color:D.protectedColor,visible:true,linewidth:2,legendHidden:false},
  {id:"orca_midpoint",title:"Dealing Range 50%",color:D.midpointColor,visible:true,linewidth:2,legendHidden:false},
  {id:"orca_rank",title:"Swing rank",color:D.rankColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_bull",title:"Bullish setup",color:D.bullColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_bear",title:"Bearish setup",color:D.bearColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_circle",title:"MSS extreme circle",color:D.circleColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_htf_circle",title:"Selected HTF circle",color:D.htfCircleColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_after_mss",title:"BOS after MSS",color:D.afterMssColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_liq_plus",title:"ERL+/IRL+",color:D.liquidityPlusColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_liq_minus",title:"ERL−/IRL−",color:D.liquidityMinusColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_fib618",title:"OTE 0.618",color:D.fib618Color,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_fib786",title:"Legacy OTE 0.786",color:D.fib786Color,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_edited_bull_circle",title:"Bullish sweep circle",color:E.bullCircleColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_edited_bear_circle",title:"Bearish sweep circle",color:E.bearCircleColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_edited_premium",title:"Premium (upper 50%)",color:E.premiumColor,transparency:85,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_edited_discount",title:"Discount (lower 50%)",color:E.discountColor,transparency:85,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_edited_eq",title:"Equilibrium (50%)",color:E.eqColor,visible:true,linewidth:1,legendHidden:false},
  {id:"orca_edited_liquidity",title:"Liquidity Zone",color:E.liqZoneColor,visible:true,linewidth:2,legendHidden:false},
  {id:"orca_edited_erl",title:"Multi-timeframe ERL",color:E.erlColor,transparency:20,visible:true,linewidth:1,legendHidden:false},
] as const;
const {plots,stylesMeta,stylesDefaults}=buildStylePlots(ORCA_STYLES);
const BOOLS = [
  ["breakOnWick","Wick break (off = close)"],["showProtected","Show active MSS extreme"],
  ["showMidpoint","Show Dealing Range 0.5"],["showRanks","Show MSS extreme ranks"],
  ["showLabels","Show BOS/MSS labels"],["showDealingRange","Show Dealing Range"],
  ["showDrFibs","Show OTE 0.618 / 0.786"],["showLiquidity","Show IRL / ERL"],
  ["showCircle","Show setup / MSS circles"],["onlySetupCircles","Only setup circles (clean view)"],
  ["showGuides","Connect original setup extremes"],["drawHTFLevels","Show extreme levels until touch"],
  ["showHTFLabels","Label HTF levels"],["addHTFOnBOS","Add BOS pivot levels"],
  ["showHTFSelectedCircles","Show selected HTF MSS circles"],["showAfterMSSLabel","Label first BOS after MSS"],
  ["extendMidline","Extend 0.5 midpoint"],
  ["detectBullishPattern","Detect Bullish Reversal"],["detectBullishRev_HL","Detect Bullish HL Reversal"],
  ["detectBullishCont","Detect Bullish Continuation"],["detectBearishPattern","Detect Bearish Reversal"],
  ["detectBearishCont","Detect Bearish Continuation"],
] as const;
const EDITED_BOOLS = [
  ["showStructLines","Show BOS/MSS Lines"],["showCircles","Show Sweep Circles"],["showEQ","Show 50% Equilibrium Line"],
  ["showZoneLabels","Show Premium/Discount Labels"],["showLiquidityZone","Show Liquidity Zone Line (MSS level)"],
  ["showERL","Show ERL Levels"],["erl1","ERL 1m"],["erl5","ERL 5m"],["erl15","ERL 15m"],["erl60","ERL 1H"],["erl240","ERL 4H"],
] as const;
const DEFAULT_INPUTS={legacyMode:false,swingStrength:E.swingStrength,structWidth:E.structWidth,circleSizeStr:E.circleSizeStr,
  maxDealingRanges:E.maxDealingRanges,liqZoneStyleStr:E.liqZoneStyleStr,maxERL:E.maxERL,textSizeStr:E.textSizeStr,
  ...Object.fromEntries(EDITED_BOOLS.map(([id])=>[id,E[id]])),
  left:D.left,right:D.right,history:D.history,rangeHistory:D.rangeHistory,
  selectedHTF:D.selectedHTF,...Object.fromEntries(BOOLS.map(([id])=>[id,D[id]]))};
export function createOrcaStructureIndicator(PineJS:{Std:{close:(ctx:unknown)=>number}}):CustomIndicator {
  return {
    name:ORCA_STRUCTURE_STUDY_NAME,
    metainfo:{
      _metainfoVersion:53,id:ORCA_STRUCTURE_STUDY_ID,name:ORCA_STRUCTURE_STUDY_NAME,description:ORCA_STRUCTURE_STUDY_NAME,
      shortDescription:"Forge Orca · edited Dealing Range & ERL Liquidity · live only (hidden in replay)",
      isCustomIndicator:true,is_price_study:true,linkedToSeries:true,format:{type:"inherit"},
      plots,styles:stylesMeta,defaults:{styles:stylesDefaults,inputs:DEFAULT_INPUTS},
      inputs:[
        {id:"legacyMode",name:"Use previous Original Orca logic (off = edited Pine)",defval:false,type:"bool"},
        {id:"swingStrength",name:"Swing Strength (Left/Right)",defval:E.swingStrength,type:"integer",min:1,max:1000},
        {id:"structWidth",name:"Line Width",defval:E.structWidth,type:"integer",min:1,max:5},
        {id:"circleSizeStr",name:"Circle Size",defval:E.circleSizeStr,type:"text",options:["Tiny","Small","Normal","Large","Huge"]},
        {id:"maxDealingRanges",name:"Max Active Dealing Ranges",defval:E.maxDealingRanges,type:"integer",min:1,max:20},
        {id:"liqZoneStyleStr",name:"Liquidity Zone Line Style",defval:E.liqZoneStyleStr,type:"text",options:["Solid","Dashed","Dotted"]},
        {id:"maxERL",name:"Max Active ERL Levels",defval:E.maxERL,type:"integer",min:5,max:150},
        {id:"textSizeStr",name:"Label Text Size",defval:E.textSizeStr,type:"text",options:["Tiny","Small","Normal","Large"]},
        ...EDITED_BOOLS.map(([id,name])=>({id,name,defval:E[id],type:"bool"})),
        {id:"left",name:"Legacy: Pivot left bars",defval:D.left,type:"integer",min:1,max:20},
        {id:"right",name:"Legacy: Pivot right bars",defval:D.right,type:"integer",min:1,max:20},
        {id:"history",name:"Legacy: Recent BOS/MSS events",defval:D.history,type:"integer",min:1,max:12},
        {id:"rangeHistory",name:"Legacy: Recent Dealing Ranges",defval:D.rangeHistory,type:"integer",min:1,max:4},
        {id:"selectedHTF",name:"Legacy: Selected HTF",defval:D.selectedHTF,type:"text",options:[...ORCA_HTF_CHOICES]},
        ...BOOLS.map(([id,name])=>({id,name:id==="breakOnWick"||id==="showDealingRange"?name:"Legacy: "+name,defval:D[id],type:"bool"})),
      ],
    } as never,
    constructor:function(this:{main?:(ctx:unknown)=>number[]}){
      this.main=function(ctx:unknown){const close=Number(PineJS.Std.close(ctx));return[Number.isFinite(close)?close:NaN,...stylePlotNaNs(ORCA_STYLES.length)]};
    } as never,
  };
}
