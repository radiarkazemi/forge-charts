import {afterEach,describe,expect,it,vi} from "vitest";
import {TradingViewDatafeed} from "@/infrastructure/tradingview/datafeed";
import {scopeDatafeed} from "@/infrastructure/tradingview/scoped-datafeed";
import {StaticSymbolRepository} from "@/infrastructure/symbols/static-symbol-repository";
import type {Bar} from "@/domain";
import type {MarketDataService} from "@/application";
import type {LibrarySymbolInfo} from "@/infrastructure/tradingview/types";
const t=1798040220;
const draft:Bar={time:t,open:3580,high:3580,low:3580,close:3580,volume:0};
const final:Bar={...draft,high:3581,low:3579,close:3580.5,volume:20};
const next:Bar={time:t+60,open:3580.5,high:3582,low:3580,close:3581.5,volume:10};
const s={ticker:"FXPRO:XAUUSD",name:"XAUUSD",exchange:"FXPRO",type:"forex",session:"1800-1700",timezone:"America/New_York"} as LibrarySymbolInfo;
const params={from:0,to:t+120,countBack:30,firstDataRequest:true};
function feed(){
 const callbacks:Array<(bar:Bar)=>void>=[];
 let history:Bar[]=[draft];
 const md={subscribe:(_symbol:unknown,_interval:unknown,cb:(b:Bar)=>void)=>{callbacks.push(cb);return()=>{};},
 fetchHistory:async()=>({bars:history,providerId:"exact-broker",isSynthetic:false})} as unknown as MarketDataService;
 const df=new TradingViewDatafeed(md,new StaticSymbolRepository());
 return {df,callbacks,history:(bars:Bar[])=>{history=bars;}};
}
function last(cb:ReturnType<typeof vi.fn>){return cb.mock.calls.at(-1)?.[0];}
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});
describe("exact broker pane-specific right edge",()=>{
 it("a faster same-symbol pane cannot suppress slower pane's final predecessor correction",()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
  const {df,callbacks}=feed(),a=scopeDatafeed(df),b=scopeDatafeed(df),ac=vi.fn(),bc=vi.fn();
  a.subscribeBars(s,"1" as never,ac,"same");b.subscribeBars(s,"1" as never,bc,"same");
  callbacks[0]!(draft);callbacks[1]!(draft);
  callbacks[0]!(final);callbacks[0]!(next);
  callbacks[1]!(final);
  expect(last(bc)).toMatchObject({time:t*1000,high:3581,low:3579,close:3580.5});
  callbacks[1]!(next);
  callbacks[1]!(draft);
  expect(bc.mock.calls.map(x=>x[0].time)).toEqual([t*1000,t*1000,(t+60)*1000]);
  df.dispose();
 });
 it("another pane's first history request cannot suppress this pane's forming correction",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
  const {df,callbacks,history}=feed(),a=scopeDatafeed(df),b=scopeDatafeed(df),ac=vi.fn();
  await a.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  a.subscribeBars(s,"1" as never,ac,"same");callbacks[0]!(draft);
  history([final,next]);await b.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  callbacks[0]!(final);
  expect(last(ac)).toMatchObject({time:t*1000,high:3581,low:3579,close:3580.5});
  df.dispose();
 });
 it("late first page of this pane seeds its initial callback to avoid sending history backwards",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
  const {df,callbacks,history}=feed(),pane=scopeDatafeed(df),cb=vi.fn();
  pane.subscribeBars(s,"1" as never,cb,"same");
  history([final,next]);await pane.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  callbacks[0]!(final);callbacks[0]!(next);
  expect(cb.mock.calls.map(x=>x[0].time)).toEqual([(t+60)*1000]);
  df.dispose();
 });
 it("holds same-widget resetData generation while subscribed, then dispatches only after separate task",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");vi.useFakeTimers();
  let resolve!: (v:unknown)=>void;
  const callbacks:Array<(b:Bar)=>void>=[];
  const fetchHistory=vi.fn().mockResolvedValueOnce({bars:[draft],providerId:"exact-broker",isSynthetic:false})
   .mockImplementationOnce(()=>new Promise(r=>resolve=r));
  const df=new TradingViewDatafeed({fetchHistory,subscribe:(_s:unknown,_r:unknown,on:(b:Bar)=>void)=>{callbacks.push(on);return()=>{};}} as never,new StaticSymbolRepository());
  const pane=scopeDatafeed(df),cb=vi.fn(),loaded=vi.fn();
  await pane.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  pane.subscribeBars(s,"1" as never,cb,"same");callbacks[0]!(draft);
  const pending=pane.getBars(s,"1" as never,params,loaded,vi.fn());
  callbacks[0]!(draft);callbacks[0]!(next);
  expect(cb).toHaveBeenCalledTimes(1);
  resolve({bars:[final],providerId:"exact-broker",isSynthetic:false});await pending;
  expect(loaded).toHaveBeenCalled();expect(cb).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(50);
  expect(cb.mock.calls.map(c=>c[0].time)).toEqual([t*1000,(t+60)*1000]);
  expect(last(cb)).toMatchObject({close:3581.5});
  // Old queued flat draft never rewrote the final first-page OHLC.
  callbacks[0]!(final);expect(cb).toHaveBeenCalledTimes(2);
  df.dispose();
 });
 it("nonfirst older history and another scope's live tail cannot poison a reconnect; dispose cancels pending",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");
  const {df,callbacks,history}=feed(),a=scopeDatafeed(df),b=scopeDatafeed(df),ac=vi.fn(),bc=vi.fn();
  await a.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  a.subscribeBars(s,"1" as never,ac,"same");callbacks[0]!(draft);callbacks[0]!(final);
  b.subscribeBars(s,"1" as never,bc,"same");callbacks[1]!(next);
  history([draft]);await a.getBars(s,"1" as never,{...params,firstDataRequest:false},vi.fn(),vi.fn());
  a.unsubscribeBars("same");const again=vi.fn();
  a.subscribeBars(s,"1" as never,again,"same");callbacks[2]!(final);
  expect(last(again)).toMatchObject({time:t*1000,high:3581,low:3579});
  df.dispose();callbacks[2]!(next);expect(again).toHaveBeenCalledTimes(1);
 });

 it("drops superseded first page and cancels buffered callbacks on unsubscribe",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");vi.useFakeTimers();
  let first!: (v:unknown)=>void,second!: (v:unknown)=>void;
  const callbacks:Array<(b:Bar)=>void>=[];
  const fetchHistory=vi.fn().mockImplementationOnce(()=>new Promise(r=>first=r)).mockImplementationOnce(()=>new Promise(r=>second=r));
  const df=new TradingViewDatafeed({fetchHistory,subscribe:(_s:unknown,_r:unknown,on:(b:Bar)=>void)=>{callbacks.push(on);return()=>{};}} as never,new StaticSymbolRepository());
  const pane=scopeDatafeed(df),cb=vi.fn(),older=vi.fn(),newer=vi.fn();
  const stale=pane.getBars(s,"1" as never,params,older,vi.fn());
  const current=pane.getBars(s,"1" as never,params,newer,vi.fn());
  pane.subscribeBars(s,"1" as never,cb,"same");callbacks[0]!(draft);callbacks[0]!(next);
  second({bars:[final],providerId:"exact-broker",isSynthetic:false});await current;
  first({bars:[draft],providerId:"exact-broker",isSynthetic:false});await stale;
  expect(newer.mock.calls[0]?.[0]).toEqual([expect.objectContaining({close:3580.5})]);
  expect(older.mock.calls[0]?.[0]).toEqual([]);
  pane.unsubscribeBars("same");await vi.advanceTimersByTimeAsync(100);
  expect(cb).not.toHaveBeenCalled();df.dispose();
 });

 it("delayed flat history cannot discard a buffered sealed predecessor before successor",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");vi.useFakeTimers();
  let resolve!: (v:unknown)=>void;
  const callbacks:Array<(b:Bar)=>void>=[];
  const fetchHistory=vi.fn(()=>new Promise(r=>resolve=r));
  const df=new TradingViewDatafeed({fetchHistory,subscribe:(_s:unknown,_r:unknown,on:(b:Bar)=>void)=>{callbacks.push(on);return()=>{};}} as never,new StaticSymbolRepository());
  const pane=scopeDatafeed(df),cb=vi.fn();
  const pending=pane.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  pane.subscribeBars(s,"1" as never,cb,"same");
  callbacks[0]!(draft);callbacks[0]!(final);callbacks[0]!(next);
  resolve({bars:[draft],providerId:"exact-broker",isSynthetic:false});await pending;
  expect(cb).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(50);
  expect(last(cb)).toMatchObject({time:t*1000,high:3581,low:3579,close:3580.5});
  await vi.advanceTimersByTimeAsync(50);
  expect(cb.mock.calls.map(c=>c[0].time)).toEqual([t*1000,(t+60)*1000]);
  df.dispose();
 });
 it("same-time buffered final waits until the ordered successor appears after history callback",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");vi.useFakeTimers();
  let resolve!: (v:unknown)=>void;
  const callbacks:Array<(b:Bar)=>void>=[];
  const fetchHistory=vi.fn(()=>new Promise(r=>resolve=r));
  const df=new TradingViewDatafeed({fetchHistory,subscribe:(_s:unknown,_r:unknown,on:(b:Bar)=>void)=>{callbacks.push(on);return()=>{};}} as never,new StaticSymbolRepository());
  const pane=scopeDatafeed(df),cb=vi.fn();
  const pending=pane.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  pane.subscribeBars(s,"1" as never,cb,"same");callbacks[0]!(final);
  resolve({bars:[draft],providerId:"exact-broker",isSynthetic:false});await pending;
  await vi.advanceTimersByTimeAsync(100);expect(cb).not.toHaveBeenCalled();
  callbacks[0]!(next);await vi.advanceTimersByTimeAsync(100);
  expect(cb.mock.calls.map(c=>c[0].time)).toEqual([t*1000,(t+60)*1000]);
  expect(cb.mock.calls[0]?.[0]).toMatchObject({high:3581,low:3579,close:3580.5});
  df.dispose();
 });

 it("a previously accepted settled candle still corrects a stale same-widget fresh history page",async()=>{
  vi.stubEnv("VITE_FORGE_EXACT_BROKER_CANDLES","1");vi.useFakeTimers();
  let resolve!: (v:unknown)=>void;
  const callbacks:Array<(b:Bar)=>void>=[];
  const fetchHistory=vi.fn().mockResolvedValueOnce({bars:[draft],providerId:"exact-broker",isSynthetic:false})
   .mockImplementationOnce(()=>new Promise(r=>resolve=r));
  const df=new TradingViewDatafeed({fetchHistory,subscribe:(_s:unknown,_r:unknown,on:(b:Bar)=>void)=>{callbacks.push(on);return()=>{};}} as never,new StaticSymbolRepository());
  const pane=scopeDatafeed(df),cb=vi.fn();
  await pane.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  pane.subscribeBars(s,"1" as never,cb,"same");callbacks[0]!(final);
  const pending=pane.getBars(s,"1" as never,params,vi.fn(),vi.fn());
  callbacks[0]!(final);callbacks[0]!(next);
  resolve({bars:[draft],providerId:"exact-broker",isSynthetic:false});await pending;
  await vi.advanceTimersByTimeAsync(100);
  expect(cb.mock.calls.map(c=>c[0].time)).toEqual([t*1000,t*1000,(t+60)*1000]);
  expect(cb.mock.calls[1]?.[0]).toMatchObject({high:3581,low:3579,close:3580.5});
  df.dispose();
 });

});
