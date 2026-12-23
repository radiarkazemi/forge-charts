import {describe,expect,it} from "vitest";
import {aggregateHtfBars,computeHtfCandles,htfRemainText,HTF_CANDLES_DEFAULTS} from "@/features/htf-candles/runtime";
import {computeSessions,isSessionActive,SESSIONS_DEFAULTS} from "@/features/sessions/runtime";
import {scanSweepSetups} from "@/features/fractal-time/sweep-setup";
import {nyWallToUtc} from "@/features/fractal-time/ict-time";
import {detectWilliamsFractals,computeFractal,FRACTAL_DEFAULTS} from "@/features/fractal/runtime";
import {buildZigzagPoints,zigzagDrawCmds,ZIGZAG_DEFAULTS} from "@/features/zigzag/runtime";
import {computeIctTimeDraws,FRACTAL_TIME_DEFAULTS} from "@/features/fractal-time/runtime";
import {computeIfvgBpr,detectIfvgBpr,IFVG_BPR_DEFAULTS} from "@/features/ifvg-bpr/runtime";
import {computeOrderBlockCisd,OB_CISD_DEFAULTS} from "@/features/order-block-cisd/runtime";
import {computeBosMss,BOS_MSS_DEFAULTS} from "@/features/bos-mss/runtime";
import {computeIrlErl,IRL_ERL_DEFAULTS} from "@/features/irl-erl/runtime";
import {computeRealSwings,REAL_SWING_DEFAULTS} from "@/features/real-swings/runtime";
import {computeMultiTfDealingRanges,MULTI_TF_DR_DEFAULTS} from "@/features/dealing-ranges/runtime";
import {detectGoldStructure} from "@/features/gold-forge/structure";
import {detectGoldArrays} from "@/features/gold-forge/arrays";
import {detectGoldLiquidity} from "@/features/gold-forge/liquidity";
import {detectGoldSignals} from "@/features/gold-forge/signals";
import {computeStructureIntelligence} from "@/features/structure-intelligence/runtime";
import {computeTradingAssistant} from "@/features/trading-assistant/runtime";
import {computeCertainty} from "@/features/certainty/runtime";
import {computeReplayMentor} from "@/features/replay-mentor/runtime";
import {withTransparency} from "@/features/watermark/runtime";
const stamp=(s:string)=>Date.parse(s)/1000;
const bar=(time:number,open=100,high=open+1,low=open-1,close=open,volume=1)=>({time,open,high,low,close,volume});
const get=(s:string,p=100)=>bar(stamp(s),p);
describe("calendar HTF OHLC and countdown",()=>{
  it("keeps a custom daily session across month/year boundary and groups by calendar months",()=>{
    const bars=[get("2026-12-31T08:30:00Z",100),get("2027-01-01T08:25:00Z",105),get("2027-01-01T08:30:00Z",110)];
    expect(aggregateHtfBars(bars,"1D","830",0)).toEqual([
      {time:bars[0]!.time,open:100,high:106,low:99,close:105,volume:2}, bars[2]
    ]);
    const months=[get("2026-01-01T00:00:00Z"),get("2026-01-31T23:55:00Z",105),get("2026-02-01T00:00:00Z",110)];
    expect(aggregateHtfBars(months,"1M","midnight",0)).toHaveLength(2);
    expect(htfRemainText("1M",months[1]!.time,true,stamp("2026-01-31T23:59:00Z")*1000,{dailyOpenMode:"midnight",timezoneOffset:0})).toBe("(01:00)");
    expect(htfRemainText("1D",bars[1]!.time,true,stamp("2027-01-01T08:29:00Z")*1000,{dailyOpenMode:"830",timezoneOffset:0})).toBe("(01:00)");
  });
  it("keeps a Sunday week through a year boundary and handles NY DST for exact exchange days",()=>{
    const week=[get("2026-12-27T00:00:00Z"),get("2027-01-01T00:00:00Z",104),get("2027-01-03T00:00:00Z",110)];
    expect(aggregateHtfBars(week,"1W","midnight",0)).toHaveLength(2);
    for(const [a,b] of [["2026-03-08T21:59:00Z","2026-03-08T22:00:00Z"],["2026-11-01T22:59:00Z","2026-11-01T23:00:00Z"]]){
      const bars=[get(a!),get(b!,110)];
      expect(aggregateHtfBars(bars,"1D","exchange",0,18)).toHaveLength(2);
      expect(htfRemainText("1D",bars[0]!.time,true,bars[0]!.time*1000,{dailyOpenMode:"exchange",timezoneOffset:0,sessionOpenHour:18})).toBe("(01:00)");
    }
    const a=stamp("2026-12-23T03:00:00Z");
    const bars=[bar(a),bar(a+3600,105),bar(a+10800,110)];
    expect(aggregateHtfBars(bars,"240","exchange",0,18)).toHaveLength(1);
    expect(aggregateHtfBars(bars,"240","exchange",0,17)).toHaveLength(2);
  });
});
describe("session instances and daylight saving",()=>{
  const opts={...SESSIONS_DEFAULTS,sessions:[{enable:true,name:"Asia",hours:"2300-0200",range:true,trendline:true,mean:true,vwap:true,maxMin:false,color:"#000000"}],showMidnightLine:false,historyLimit:1,useExchangeTimezone:false,timezoneOffset:0};
  it("separates overnight sessions even with every inactive candle missing, and limits whole ranges",()=>{
    const bars=[get("2026-12-30T23:00:00Z"),get("2026-12-31T01:00:00Z",105),get("2026-12-31T23:00:00Z",200),get("2027-01-01T01:00:00Z",205)];
    const r=computeSessions(bars,opts);
    const rects=r.cmds.filter(c=>c.kind==="rect");
    expect(rects.map(c=>[c.t1,c.p1,c.p2])).toEqual([[bars[0]!.time,106,99],[bars[2]!.time,206,199]]);
    expect(r.stable.filter(c=>c.kind==="line")).toHaveLength(3);
  });
  it("pins midnight to the correct spring/fall NY open, not the last bar's DST offset",()=>{
    for(const day of ["2026-03-08","2026-11-01"]){
      const start=stamp(day+(day.includes("03-08")?"T05:00:00Z":"T04:00:00Z"));
      const bars=Array.from({length:300},(_,i)=>bar(start+i*60,i===0?123:200));
      const r=computeSessions(bars,{...opts,sessions:[],showMidnightLine:true,useExchangeTimezone:true,exchangeTimezone:"America/New_York"});
      expect(r.live.find(c=>c.kind==="line")?.t1).toBe(start);
      expect(r.live.find(c=>c.kind==="line")?.p1).toBe(123);
      expect(isSessionActive(start,"0000-0100",{...opts,useExchangeTimezone:true,exchangeTimezone:"America/New_York"})).toBe(true);
    }
  });
});
describe("sweep setup as-of",()=>{
  it("does not use later candles or an unclosed M5 confirmation",()=>{
    const date=stamp("2026-12-23T00:00:00Z"), at=(m:number)=>nyWallToUtc(date,m);
    // Closed M5 prior to London; construct H4 swing high and subsequent break.
    const history=Array.from({length:6*48},(_,i)=>{
      const t=at(-1860)+i*300, block=Math.floor(i/48);
      return bar(t,100,[103,105,110,104,103,116][block]!,95,[100,100,100,100,100,115][block]!);
    });
    const london=Array.from({length:36},(_,i)=>bar(at(120)+i*300,100,103,99,100));
    const sweep=bar(at(530),102,103,95,100);
    const confirm=bar(at(535),100,107,99,106);
    const future=bar(at(540),106,120,105,120);
    const all=[...history.filter(b=>b.time<at(120)),...london,sweep,confirm,future].sort((a,b)=>a.time-b.time);
    const cutoff=at(537);
    const withFuture=scanSweepSetups(all,cutoff);
    const withoutFuture=scanSweepSetups(all.filter(b=>b.time+300<=cutoff),cutoff);
    expect(withFuture).toEqual(withoutFuture);
    expect(withFuture.setups).toHaveLength(0);
    // Fixture is intentionally full London and confirmed bullish H4 bias.
    expect(withFuture.today?.bias).toBe(1);
    expect(withFuture.today?.stage).toBe("armed");
    const confirmed=scanSweepSetups(all,at(540));
    expect(confirmed.today?.setup?.entry).toBe(106);
    expect(confirmed.today?.setup?.entryTime).toBe(at(540));
    expect(confirmed.today?.setup?.outcome).toBe("open");
    const flatOnly=all.filter(b=>b.time<at(540));
    flatOnly.push(bar(at(660),107,200,1,1));
    const flat=scanSweepSetups(flatOnly,at(660));
    expect(flat.today?.setup?.outcome).toBe("time");
    expect(flat.today?.setup?.exitPrice).toBe(107);
  });
});
describe("additional concrete indicator boundaries",()=>{
  it("uses the broker trading date for previous-month Gold Forge liquidity",()=>{
    const bars=[
      bar(stamp("2026-11-29T23:00:00Z"),100,160,50,100),
      bar(stamp("2026-12-29T23:00:00Z"),100,150,60,100),
      bar(stamp("2026-12-30T23:00:00Z"),100,140,70,100),
      bar(stamp("2026-12-31T23:00:00Z"),100,120,80,100),
      bar(stamp("2027-01-03T23:00:00Z"),100,110,90,100),
    ];
    const map=detectGoldLiquidity(bars,"1D",18,null);
    expect(map.levels.find(l=>l.names.includes("PMH"))?.price).toBe(150);
    expect(map.levels.find(l=>l.names.includes("PML"))?.price).toBe(60);
  });
  it("inverts a fair value gap only on a close and projects by typical bar spacing after a gap",()=>{
    const start=stamp("2026-12-23T00:00:00Z");
    const bars=[
      bar(start,100,101,99,100),bar(start+300,100,110,100,109),
      bar(start+600,110,111,108,110),bar(start+900,110,111,99,108),
      bar(start+1200,108,109,98,99),bar(start+1500,99,100,98,99),
      bar(start+1800,99,100,98,99),bar(start+2100,99,100,98,99),
      bar(start+2400,99,100,98,99),
    ];
    const cfg={...IFVG_BPR_DEFAULTS,minGapAtr:0,displacement:0,showBpr:false,projectBars:12};
    const wickOnly=[...bars.slice(0,4),...Array.from({length:5},(_,i)=>bar(start+1200+i*300,108,110,99,108))];
    expect(detectIfvgBpr(wickOnly,cfg).some(z=>z.lo===101&&z.hi===108)).toBe(false);
    const weekend=[...bars.slice(0,-1),{...bars.at(-1)!,time:start+3*86400}];
    const zones=detectIfvgBpr(weekend,cfg);
    const zone=zones.find(z=>z.lo===101&&z.hi===108);
    expect(zone?.t1).toBe(weekend.at(-1)!.time+12*300);
    expect(zone?.dir).toBe(-1);
  });
});

describe("all custom math entry points",()=>{
  const bars=Array.from({length:600},(_,i)=>{const p=100+Math.sin(i/9)*4+i/60;return bar(stamp("2026-12-22T00:00:00Z")+i*300,p,p+1,p-1,p+Math.sin(i),i%4);});
  const checks=[
    ["Williams Fractals",(b:typeof bars)=>detectWilliamsFractals(b,2)],
    ["Zigzag",(b:typeof bars)=>zigzagDrawCmds(b,ZIGZAG_DEFAULTS)],
    ["Sessions",(b:typeof bars)=>computeSessions(b,{...SESSIONS_DEFAULTS,sessions:[]})],
    ["Fractal time",(b:typeof bars)=>computeIctTimeDraws(b,300,FRACTAL_TIME_DEFAULTS,bars.at(-1)!.time)],
    ["Sweep",(b:typeof bars)=>scanSweepSetups(b,bars.at(-1)!.time+300)],
    ["IFVG BPR",(b:typeof bars)=>computeIfvgBpr(b,IFVG_BPR_DEFAULTS)],
    ["OB CISD",(b:typeof bars)=>computeOrderBlockCisd(b,OB_CISD_DEFAULTS)],
    ["BOS MSS",(b:typeof bars)=>computeBosMss(b,BOS_MSS_DEFAULTS)],
    ["IRL ERL",(b:typeof bars)=>computeIrlErl(b,IRL_ERL_DEFAULTS)],
    ["Real swings",(b:typeof bars)=>computeRealSwings(b,REAL_SWING_DEFAULTS)],
    ["Fractal Igor",(b:typeof bars)=>computeFractal(b,FRACTAL_DEFAULTS)],
    ["Dealing ranges",(b:typeof bars)=>computeMultiTfDealingRanges(b,"5",MULTI_TF_DR_DEFAULTS)],
    ["Gold Forge structure",(b:typeof bars)=>detectGoldStructure(b,2)],
    ["Gold Forge arrays",(b:typeof bars)=>detectGoldArrays(b,"5")],
    ["Gold Forge liquidity",(b:typeof bars)=>detectGoldLiquidity(b,"5",18,null)],
    ["Gold Forge signals",(b:typeof bars)=>detectGoldSignals(b,"5",{chartSec:300,itf:null,htf:null})],
    ["Structure Intelligence",(b:typeof bars)=>computeStructureIntelligence(b)],
    ["HTF candles",(b:typeof bars)=>computeHtfCandles(b,300,HTF_CANDLES_DEFAULTS,bars.at(-1)!.time*1000)],
    ["Trading Assistant",(b:typeof bars)=>computeTradingAssistant(b)],
    ["Certainty",(b:typeof bars)=>computeCertainty(b)],
    ["Replay Mentor",(b:typeof bars)=>computeReplayMentor(b)],
  ] as const;
  it.each(checks)("%s returns deterministic output and tolerates warmup",(_name,fn)=>{
    expect(()=>fn([])).not.toThrow();
    expect(()=>fn(bars.slice(0,3))).not.toThrow();
    const res=fn(bars);
    expect(res).toEqual(fn(bars));
    const verify=(value:unknown):void=>{
      if(!value||typeof value!=="object")return;
      for(const [key,v] of Object.entries(value)){
        if(["p1","p2","price","open","high","low","close","entry","stop","target"].includes(key)&&typeof v==="number")expect(Number.isFinite(v)).toBe(true);
        verify(v);
      }
    };
    verify(res);
  });
  it("watermark alpha and confirmed fractal have expected output; projection is optional",()=>{
    expect(withTransparency("#ffffff",100)).toBe("rgba(255,255,255,0.000)");
    const ys=[1,2,5,2,1].map((p,i)=>bar(i*60,p,p,p-1,p));
    expect(detectWilliamsFractals(ys.slice(0,4),2)).toEqual([]);
    expect(detectWilliamsFractals(ys,2).some(p=>p.kind==="high"&&p.index===2)).toBe(true);
    expect(buildZigzagPoints(ys,{...ZIGZAG_DEFAULTS,project:false}).every(p=>!p.projected)).toBe(true);
  });
});
