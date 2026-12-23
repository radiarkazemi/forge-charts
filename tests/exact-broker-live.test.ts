import { afterEach, describe, expect, it, vi } from "vitest";
import type { SymbolInfo } from "@/domain";
import { exactBrokerEnabled, exactPlan, readExactBars, subscribeExactBroker } from "@/infrastructure/market-data/exact-broker-live";
import { exactBrokerSymbolFor } from "@/infrastructure/market-data/tv-broker-symbols";
import { presentCandleSeries } from "@/infrastructure/market-data/candle-series";

const gold: SymbolInfo={ticker:"XAUUSD",name:"Gold",exchange:"FXPRO",type:"forex",pricePrecision:2,session:"1800-1700",timezone:"America/New_York"};
const t=1700000040;
const rows=[[t,3700,3702,3699,3700,0],[t+60,3708,3710,3705,3709,0]];
const native={symbol:"XAUUSD",source:"tv-fxpro",interval:"1m",bars:rows};
const read=(p:typeof native)=>readExactBars(p,"XAUUSD","FXPRO","1",true,t+120);

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers();});
describe("exact broker dev candle integrity",()=>{
  it("uses the chosen broker and is opt-in only",()=>{
    expect(exactBrokerSymbolFor(gold)).toBe("FXPRO:XAUUSD");
    vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","0");
    expect(exactBrokerEnabled(gold,"5")).toBe(false);
    vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
    expect(exactBrokerEnabled(gold,"5")).toBe(true);
    expect(exactBrokerEnabled(gold,"1S")).toBe(false);
  });
  it("rejects foreign, repaired and untagged sources",()=>{
    expect(read({...native,source:"tv-forexcom"})).toEqual([]);
    expect(read({...native,source:"iran-forexcom"})).toEqual([]);
    expect(read({...native,source:""})).toEqual([]);
    expect(readExactBars({symbol:"FOREXCOM:XAUUSD",resolution:"1",bars:rows},"XAUUSD","FXPRO","1",false,t+120)).toEqual([]);
  });
  it("preserves actual opening gap and raw wick",()=>{
    vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
    const bars=read(native);
    expect(bars[1]).toMatchObject({open:3708,high:3710,low:3705,close:3709});
    expect(presentCandleSeries(gold,"1",bars,60)).toEqual(bars);
    expect(presentCandleSeries(gold,"1",bars,60)[1]!.low).toBe(3705);
  });
  it("rejects future, malformed and wrong-resolution bars; accepts valid flat candles",()=>{
    expect(read({...native,interval:"5m"})).toEqual([]);
    expect(read({...native,bars:[[t,3708,3707,3705,3709,0],[t+999,3709,3709,3709,3709,0]]})).toEqual([]);
    expect(read({...native,bars:[[t,3700,3700,3700,3700,0]]})[0]!.high).toBe(3700);
  });
  it("uses only divisible native parents and distinguishes minute from month",()=>{
    expect(exactPlan("180")).toMatchObject({resolution:"60",group:3});
    expect(exactPlan("240")).toMatchObject({resolution:"240",group:1});
    expect(exactPlan("1W")).toMatchObject({resolution:"1W",group:1});
    expect(exactPlan("1M")).toMatchObject({resolution:"1M",group:1});
  });
  it("replaces a same-time snapshot, drops foreign update and stops cleanly",async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date((t+120)*1000));
    const replacement={...native,bars:[[t+60,3708,3709,3705,3709,0]]};
    const foreign={...native,source:"tv-forexcom",bars:[[t+60,3708,3800,3705,3799,0]]};
    const fn=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>native})
      .mockResolvedValueOnce({ok:true,json:async()=>replacement})
      .mockResolvedValueOnce({ok:true,json:async()=>foreign})
      .mockResolvedValueOnce({ok:true,json:async()=>({symbol:"FOREXCOM:XAUUSD",resolution:"1",bars:rows})});
    vi.stubGlobal("fetch",fn);
    const received=vi.fn();const stop=subscribeExactBroker(gold,"1",received);
    await vi.advanceTimersByTimeAsync(100);
    expect(received.mock.calls.at(-1)?.[0]).toMatchObject({time:t+60,high:3710});
    await vi.advanceTimersByTimeAsync(2900);
    expect(received.mock.calls.at(-1)?.[0]).toMatchObject({time:t+60,high:3709});
    const count=received.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(received.mock.calls.length).toBe(count);
    stop();await vi.advanceTimersByTimeAsync(6000);
    expect(received.mock.calls.length).toBe(count);
  });
});


import type { MarketDataService } from "@/application";
import { TradingViewDatafeed } from "@/infrastructure/tradingview/datafeed";
import { StaticSymbolRepository } from "@/infrastructure/symbols/static-symbol-repository";
import type { LibrarySymbolInfo } from "@/infrastructure/tradingview/types";
import type { Bar } from "@/domain";

it("chart callback does not invent an open, merge a stale close or retain a corrected wick",()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
  let emit=(_b:Bar)=>{};
  const md={subscribe:(_symbol:SymbolInfo,_interval:string,onBar:(b:Bar)=>void)=>{emit=onBar;return ()=>{};}} as unknown as MarketDataService;
  const df=new TradingViewDatafeed(md,new StaticSymbolRepository());
  const s={name:"XAUUSD",ticker:"FXPRO:XAUUSD",exchange:"FXPRO",type:"forex",session:"1800-1700",timezone:"America/New_York"} as LibrarySymbolInfo;
  const cb=vi.fn();
  df.subscribeBars(s,"1" as never,cb,"test-exact");
  emit({time:t,open:3700,high:3702,low:3699,close:3700,volume:0});
  emit({time:t+60,open:3708,high:3710,low:3705,close:3709,volume:0});
  expect(cb.mock.calls.at(-1)?.[0]).toMatchObject({time:(t+60)*1000,open:3708,high:3710,low:3705,close:3709});
  emit({time:t,open:3700,high:3800,low:3690,close:3799,volume:0});
  expect(cb).toHaveBeenCalledTimes(2);
  emit({time:t+60,open:3708,high:3709,low:3705,close:3709,volume:0});
  expect(cb.mock.calls.at(-1)?.[0]).toMatchObject({time:(t+60)*1000,high:3709,low:3705});
  df.unsubscribeBars("test-exact");
});

function snapshot5(bars: number[][]) {
  return {symbol:"XAUUSD",source:"tv-fxpro",interval:"5m",bars};
}
function installSnapshots(...payloads: ReturnType<typeof snapshot5>[]) {
  const fn=vi.fn();
  payloads.forEach(payload=>fn.mockResolvedValueOnce({ok:true,json:async()=>payload}));
  fn.mockResolvedValue({ok:true,json:async()=>payloads[payloads.length-1]});
  vi.stubGlobal("fetch",fn);
  return fn;
}
const old5=1798027200;
const next5=old5+300;

it("seals the exact previous M5 close before advancing the TradingView right edge",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
  vi.useFakeTimers();vi.setSystemTime(new Date((next5+1)*1000));
  const incomplete=[old5,3603.23,3604.115,3602.41,3603.71,0];
  const final=[old5,3603.23,3604.115,3602.41,3603.725,0];
  const newBar=[next5,3603.725,3603.735,3603.675,3603.725,0];
  const latest=[next5,3603.725,3603.735,3603.415,3603.515,0];
  // The new candle appears before the previous source close gets its last correction.
  installSnapshots(snapshot5([incomplete]),snapshot5([incomplete,newBar]),
    snapshot5([final,latest]),snapshot5([final,latest]));
  const md={subscribe:(symbol:SymbolInfo,interval:string,onBar:(b:Bar)=>void)=>
    subscribeExactBroker(symbol,interval,onBar)} as unknown as MarketDataService;
  const df=new TradingViewDatafeed(md,new StaticSymbolRepository());
  const s={name:"XAUUSD",ticker:"FXPRO:XAUUSD",exchange:"FXPRO",type:"forex",
    session:"1800-1700",timezone:"America/New_York"} as LibrarySymbolInfo;
  const delivered=vi.fn();
  const reset=vi.fn();
  df.subscribeBars(s,"5" as never,delivered,"rollover",reset);
  await vi.advanceTimersByTimeAsync(0);
  expect(delivered.mock.calls).toHaveLength(1);
  expect(delivered.mock.calls[0]?.[0]).toMatchObject({time:old5*1000,close:3603.71});
  await vi.advanceTimersByTimeAsync(3000);
  // No new timestamp yet: a broker correction to the old bar can still be accepted.
  expect(delivered.mock.calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(delivered.mock.calls).toHaveLength(2);
  expect(delivered.mock.calls.at(-1)?.[0]).toMatchObject({time:old5*1000,close:3603.725});
  await vi.advanceTimersByTimeAsync(3000);
  expect(delivered.mock.calls).toHaveLength(3);
  expect(delivered.mock.calls.at(-1)?.[0]).toMatchObject({time:next5*1000,open:3603.725,low:3603.415,close:3603.515});
  expect(reset).not.toHaveBeenCalled();
  df.unsubscribeBars("rollover");
});

it("bounds rollover hold while preserving real opening gap and callback ordering",async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date((next5+1)*1000));
  const prior=(close:number)=>[old5,3603.23,3604.115,3602.41,close,0];
  const next=[next5,3606,3606.25,3605.75,3606,0];
  installSnapshots(snapshot5([prior(3603.71)]),snapshot5([prior(3603.72),next]),
    snapshot5([prior(3603.73),next]),snapshot5([prior(3603.74),next]),snapshot5([prior(3603.75),next]));
  const arrived: Array<{ time: number; bar: Bar }>=[];
  const stop=subscribeExactBroker(gold,"5",bar=>arrived.push({time:Date.now(),bar}));
  await vi.advanceTimersByTimeAsync(11_999);
  expect(arrived.every(x=>x.bar.time===old5)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(arrived.at(-1)?.bar).toMatchObject({time:old5,close:3603.75});
  await vi.advanceTimersByTimeAsync(50);
  expect(arrived.at(-1)?.bar).toMatchObject({time:next5,open:3606,low:3605.75,close:3606});
  expect(arrived.at(-1)!.time-arrived.at(-2)!.time).toBeGreaterThanOrEqual(50);
  stop();
});

it("cancels a reserved callback on unsubscribe",async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date((next5+1)*1000));
  installSnapshots(snapshot5([[old5,3603,3604,3602,3603,0],[next5,3605,3606,3604,3605,0]]));
  const received=vi.fn();
  const stop=subscribeExactBroker(gold,"5",received);
  await vi.advanceTimersByTimeAsync(0);
  expect(received).toHaveBeenCalledTimes(1);
  stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(received).toHaveBeenCalledTimes(1);
});
