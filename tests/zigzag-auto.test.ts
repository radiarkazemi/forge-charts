import { afterEach, describe, expect, it, vi } from "vitest";
import { automaticZigzagInputs, buildZigzagPoints, paintZigzag, ZIGZAG_DEFAULTS } from "@/features/zigzag/runtime";
import { computeAutomaticZigzag } from "@/features/chart/useZigzagStudy";
import { buildWidgetOptions } from "@/infrastructure/tradingview/widget-options";
import { ZIGZAG_STUDY_ID } from "@/features/chart/zigzag-indicator";

const prices = [3600,3601,3602,3604,3602,3600,3598,3600,3602,3605,3603,3601,3599,3601,3603,3604];
const bars = prices.map((price,i)=>({time:1700000000+i*300,open:price,high:price+0.35,low:price-0.35,close:price,volume:10}));
const lines = (data:typeof bars) => computeAutomaticZigzag(data).cmds.filter(c=>c.kind==='line');

describe('automatic native Zigzag',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it('displays narrow XAUUSD M5 movement that legacy 1.5% misses, including live tail',()=>{
    const legacy = buildZigzagPoints(bars,{...ZIGZAG_DEFAULTS,project:false});
    expect(legacy.length).toBeLessThan(2);
    const actual = lines(bars);
    expect(actual.filter(c=>!c.dashed).length).toBeGreaterThanOrEqual(3);
    expect(actual.at(-1)?.dashed).toBe(true);
    expect(automaticZigzagInputs(bars).deviationPct).toBeLessThan(0.15);
    for(let i=1;i<actual.length;i++) expect([actual[i]!.t1,actual[i]!.p1]).toEqual([actual[i-1]!.t2,actual[i-1]!.p2]);
  });
  it('shows a dashed-only current leg in a monotonic market before any pivot confirms',()=>{
    const rising=bars.map((b,i)=>({...b,open:3600+i,close:3600+i,high:3600+i+.1,low:3600+i-.1}));
    const projected=lines(rising);
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({dashed:true,p1:3599.9,p2:3615.1});
  });
  it('recomputes when the open live candle changes only its endpoint',()=>{
    const next=bars.map((b,i)=>i===bars.length-1?{...b,high:b.high+0.2}:b);
    expect(computeAutomaticZigzag(next).fingerprint).not.toBe(computeAutomaticZigzag(bars).fingerprint);
  });
  it('keeps already confirmed historical legs when later volatility increases',()=>{
    const historical=lines(bars).filter(c=>!c.dashed).slice(0,-1);
    const extra=Array.from({length:20},(_,i)=>({time:bars.at(-1)!.time+(i+1)*300,open:3600,close:3600,high:3615+i,low:3585-i,volume:10}));
    expect(lines([...bars,...extra]).slice(0,historical.length)).toEqual(historical);
  });
  it('uses the real Charting Library renderer, nonpersistent lines and dashed provisional leg',async()=>{
    vi.stubGlobal('window',{setTimeout});
    const createMultipointShape=vi.fn(async()=>`leg-${createMultipointShape.mock.calls.length}`);
    const createShape=vi.fn(async()=>`label-${createShape.mock.calls.length}`);
    const cmds=computeAutomaticZigzag(bars).cmds;
    await paintZigzag({createMultipointShape,createShape} as never,cmds,{ownerStudyId:'zz' as never});
    expect(createMultipointShape).toHaveBeenCalledTimes(lines(bars).length);
    expect(createMultipointShape).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({disableSave:true,disableUndo:true,ownerStudyId:'zz',overrides:expect.objectContaining({linestyle:0})}));
    expect(createMultipointShape).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({overrides:expect.objectContaining({linestyle:2})}));
  });
  it('does not invent intrabar order for outside-bar dual highs/lows',()=>{
    const outside=bars.map((b,i)=>i===8?{...b,high:3615,low:3585}:b);
    const points=buildZigzagPoints(outside,automaticZigzagInputs(outside));
    expect(new Set(points.map(p=>p.time)).size).toBe(points.length);
    expect(computeAutomaticZigzag(outside).cmds.every(c=>c.kind==='line')).toBe(true);
  });
  it('rolls back labels and requests retry when all leg shapes fail',async()=>{
    vi.stubGlobal('window',{setTimeout});
    const removeEntity=vi.fn();
    const chart={createMultipointShape:vi.fn(async()=>{throw new Error('not ready');}),createShape:vi.fn(async()=> 'label'),removeEntity};
    await expect(paintZigzag(chart as never,[...computeAutomaticZigzag(bars).cmds,{kind:'label',t1:bars[0]!.time,p1:3600,text:'test',color:'#ffffff',above:true}])).rejects.toThrow('no leg could be painted');
    expect(removeEntity).toHaveBeenCalledWith('label',{disableUndo:true});
  });
  it.each(['/chart/','/dev/'])('registers same native ID without user inputs on %s',async(pathname)=>{
    vi.stubGlobal('window',{location:{hostname:'forgechart.ir',pathname}});
    const options=buildWidgetOptions({container:{}as HTMLElement,datafeed:{}as never,saveLoadAdapter:{}as never,libraryPath:'/charting_library/',symbol:'FXPRO:XAUUSD',interval:'5',theme:'dark'});
    const study=(await options.custom_indicators_getter!({Std:{close:()=>3600}} as never)).find(s=>s.name==='Zigzag')!;
    expect(study.metainfo.id).toBe(ZIGZAG_STUDY_ID);
    expect(study.metainfo.inputs).toEqual([]);
    expect(study.metainfo.defaults.inputs).toEqual({});
  });
});
