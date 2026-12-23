import {describe,expect,it,vi} from "vitest";
import {analyzeOriginalOrca,originalOrcaDraws,originalOrcaLiquidity,originalOrcaHtfStatus,validOriginalOrcaHtf,cleanOrcaSetups,ORIGINAL_ORCA_DEFAULTS as D} from "@/features/orca-structure/original-runtime";
import {computeOrcaAnalysis,originalOrcaPortInputs,paintOrcaOnChart,type OrcaTraceEvent} from "@/features/pine/orca-runtime";
import {selectOrcaClosedBars} from "@/features/orca-structure/runtime";
const t=(i:number)=>1_700_000_000+i*60;
const values=[10,12,8,14,16,11,17,7,5,10,4,13,16,12,18,6,3,7,11,8,14,19,15,20,7,2,9,15,12,21];
const bars=values.map((p,i)=>({time:t(i),open:p,close:p,high:p+.2,low:p-.2}));
const opts={left:1,right:1,breakOnWick:false};
describe("restored original Forge Orca semantic trace",()=>{
  it("uses MSS run extremes rather than ordinary pivots and retains original last-BOS tracker",()=>{
    const a=analyzeOriginalOrca(bars,opts);
    expect(a.events.map(e=>[e.mss,e.direction,e.index])).toEqual([[false,1,3],[false,1,6],[true,-1,7],[false,-1,10],[true,1,11],[false,1,14],[true,-1,15],[true,1,20],[false,1,23],[true,-1,24],[true,1,29]]);
    expect(a.extremes.map(e=>[e.direction,e.price,e.index])).toEqual([[-2,17.2,7],[2,3.8,11],[-2,18.2,15],[2,2.8,20],[-2,20.2,24],[2,1.8,29]]);
    expect(a.events.filter(e=>e.afterMss).map(e=>e.index)).toEqual([10,14,23]);
    expect(a.extremes[0]).toMatchObject({time:t(6),confirmedAt:t(7)});
    expect(a.extremes[2]?.rank).toBe("HH");expect(a.extremes[3]?.rank).toBe("LL");
  });
  it("keeps all four-extreme patterns, exact legacy range and actual confirmation index separately",()=>{
    const a=analyzeOriginalOrca(bars,opts);
    expect(a.patterns.map(s=>[s.pattern,s.low,s.high,s.index])).toEqual([["bear-reversal",2.8,18.2,20],["bull-reversal",2.8,20.2,24],["bear-reversal",1.8,20.2,29]]);
    const previous=computeOrcaAnalysis(bars,originalOrcaPortInputs({...opts,showDealingRange:true,showDrFibs:true,rangesOnly:true,maxDealingRanges:1}));
    expect(a.ranges).toEqual(previous.ranges);
    const s=a.setups.at(-1)!;
    expect(s).toMatchObject({confirmedAt:t(29),lowTime:t(25),highTime:t(23)});
    expect(s.range).toMatchObject({top:20.2,bot:1.8,mid:11,confirmBar:25});
    expect(s.range!.ote618).toBeCloseTo(13.1712);expect(s.range!.ote786).toBeCloseTo(16.2624);
    expect(analyzeOriginalOrca(bars.slice(0,29),opts).setups.at(-1)?.pattern).toBe("bull-reversal");
  });
  it("overlapping bullish HL/continuation predicates keep trace and only render one strongest classification",()=>{
    const continuationBars=bars.map((b,i)=>i===16?{...b,open:5,close:5,high:5.2,low:4.8}:b);
    const matches=analyzeOriginalOrca(continuationBars,opts);
    expect(matches.patterns.some(p=>p.pattern==="bull-hl-reversal")).toBe(true);
    expect(matches.patterns.some(p=>p.pattern==="bull-continuation")).toBe(true);
    expect(matches.setups.some(p=>p.pattern==="bull-continuation")).toBe(true);
    const a=analyzeOriginalOrca(bars,opts).patterns[1]!;
    const example=[{...a,pattern:"bull-hl-reversal" as const},{...a,pattern:"bull-continuation" as const}];
    expect(cleanOrcaSetups(example)).toHaveLength(1);
    expect(cleanOrcaSetups(example)[0]?.pattern).toBe("bull-continuation");
    // Disabling continuation keeps the explicitly enabled HL classification.
    expect(cleanOrcaSetups(example.slice(0,1))[0]?.pattern).toBe("bull-hl-reversal");
  });
  it("display toggles and counts do not modify semantic events or legacy range math",()=>{
    const a=analyzeOriginalOrca(bars,opts);
    const hidden=analyzeOriginalOrca(bars,{...opts,history:1,rangeHistory:1,showCircle:false,showDealingRange:false,showMidpoint:false,showDrFibs:false,showLiquidity:false});
    expect(hidden.events).toEqual(a.events);expect(hidden.patterns).toEqual(a.patterns);expect(hidden.ranges).toEqual(a.ranges);
    const cmds=originalOrcaDraws(a);
    expect(cmds.some(c=>c.kind==="rect")).toBe(true);
    for(const text of ["DR · Bearish Reversal 0.5","0.618","0.786","ERL+","ERL−"])expect(cmds.some(c=>c.text===text)).toBe(true);
    expect(cmds.find(c=>c.text==="ERL+")?.p1).toBe(20.2);expect(cmds.find(c=>c.text==="ERL−")?.p1).toBe(1.8);
    expect(originalOrcaDraws(a,{showDealingRange:false,showMidpoint:false,showDrFibs:false,showLiquidity:false,showCircle:false}).some(c=>c.kind==="rect"||c.text?.startsWith("ERL")||c.text?.includes("0.5"))).toBe(false);
    expect(cmds.length).toBeLessThan(25);
  });
  it("liquidity detector uses exact Orca bounds, not unrelated generic range",()=>{
    const a=analyzeOriginalOrca(bars,opts);
    const liq=originalOrcaLiquidity(a,D);
    expect(liq.find(l=>l.kind==="ERL+")?.price).toBe(20.2);expect(liq.find(l=>l.kind==="ERL-")?.price).toBe(1.8);
    expect(liq.filter(l=>!l.kind.startsWith("ERL")).every(l=>l.price>1.8&&l.price<20.2)).toBe(true);
    const extra=[15,11,16,12,14,10,15,11,13,9].map((p,i)=>({time:t(30+i),open:p,close:p,high:p+.2,low:p-.2}));
    const later={...a,bars:[...a.bars,...extra]};
    const internal=originalOrcaLiquidity(later,D).filter(l=>!l.kind.startsWith("ERL"));
    expect(internal.length).toBeGreaterThan(0);
    expect(internal.every(l=>l.price>1.8&&l.price<20.2)).toBe(true);
  });
  it("cuts levels only on the first subsequent candle that actually trades their price",()=>{
    const a=analyzeOriginalOrca(bars,{...opts,addHTFOnBOS:true});
    for(const l of a.levels){
      const later=bars.find(b=>b.time>l.confirmedAt&&b.low<=l.price&&b.high>=l.price);
      expect(l.cut).toBe(Boolean(later));expect(l.end).toBe(later?.time??t(29));
    }
    expect(a.levels.some(l=>l.type==="BOS")).toBe(true);
    expect(a.levels.filter(l=>l.type==="MSS")).toHaveLength(a.extremes.length);
  });
  it("uses closed bars only, exact selectable HTF and original close/2/2 status",()=>{
    expect(validOriginalOrcaHtf("5","15")).toBe("15");expect(validOriginalOrcaHtf("60","15")).toBeNull();
    expect(validOriginalOrcaHtf("5","invalid")).toBeNull();expect(validOriginalOrcaHtf("unknown","15")).toBeNull();
    const closed=selectOrcaClosedBars(bars,t(29),null);
    expect(closed.at(-1)?.time).toBe(t(28));
    expect(analyzeOriginalOrca(closed,opts).events.at(-1)?.index).toBe(24);
    const status=originalOrcaHtfStatus(bars);const last=analyzeOriginalOrca(bars,{left:2,right:2,breakOnWick:false}).events.at(-1);
    expect(status).toBe(last?(last.mss?"MSS":"BOS")+(last.direction>0?"+":"-"):"None");
  });
  it("native extension and clipping are explicit nonpersistent shape overrides",async()=>{
    const createMultipointShape=vi.fn(async()=>"shape");
    const mock={createMultipointShape,symbolExt:()=>({minmov:1,pricescale:100})}as never;
    await paintOrcaOnChart(mock,[{kind:"line",t1:t(0),t2:t(1),p1:12,p2:12,color:"#00FFFF",extendRight:true,text:"HTF MSS+"}],{ownerStudyId:"study" as never});
    expect(createMultipointShape).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({disableSave:true,disableUndo:true,showInObjectsTree:false,ownerStudyId:"study",overrides:expect.objectContaining({extendRight:true,extendLeft:false})}));
  });
});
