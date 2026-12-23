import { afterEach, describe, expect, it, vi } from "vitest";
import { createDrawingStyleMemory } from "../src/features/chart/drawing-style-memory";
import { readToolStyles, styleFromProperties, shapeProperties, parseColor, overridesFromStyles } from "../src/infrastructure/tradingview/tool-styles";
import { readDrawingStyles, stylesEqual } from "../src/infrastructure/tradingview/drawing-styles";
import type { KeyValueStorage } from "../src/application";
import type { IChartingLibraryWidget } from "../src/infrastructure/tradingview";

function fixture(storage?: KeyValueStorage) {
  const values = new Map<string, unknown>();
  storage ??= {get: (key:string, fallback:unknown)=>values.get(key)??fallback, set:(key:string,v:unknown)=>values.set(key,v)} as KeyValueStorage;
  const shapes = new Map<string,{name:string;props:Record<string,unknown>;editable:boolean;points:number[]}>();
  let selected: string[] = [];
  let memory: ReturnType<typeof createDrawingStyleMemory>;
  const overrides: Record<string,unknown> = {};
  const chart = {
    symbol: () => "FXPRO:XAUUSD",
    getAllShapes: () => [...shapes].map(([id,s])=>({id,name:s.name})),
    selection:()=>({allSources:()=>selected}),
    getShapeById:(id:string)=>{
      const s=shapes.get(id); if(!s) throw new Error("gone");
      return {
        isSavingEnabled:()=>s.editable,
        isSelectionEnabled:()=>s.editable,
        getProperties:()=>({...s.props}),
        setProperties:(props:Record<string,unknown>)=>{Object.assign(s.props,props);memory.captureToolColor(id);}
      };
    },
  };
  memory=createDrawingStyleMemory({activeChart:()=>chart,applyOverrides:(o:Record<string,unknown>)=>Object.assign(overrides,o)} as unknown as IChartingLibraryWidget,storage);
  return {storage, shapes, overrides, memory,
    create(id:string,name:string,props:Record<string,unknown>,editable=true){
      shapes.set(id,{name,props:{...props},editable,points:[12,34]}); selected=editable?[id]:[];memory.captureToolColor(id,true);
    },
    edit(id:string,props:Record<string,unknown>,select=true){selected=select?[id]:[];Object.assign(shapes.get(id)!.props,props);memory.captureToolColor(id);},
    props:(id:string)=>shapes.get(id)!.props
  };
}
const factory = {color:"#ffeb3b",backgroundColor:"#ffeb3b",fillBackground:true,transparency:0,linewidth:2};
const factoryLine={linecolor:"#2962ff",linewidth:2};
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
describe("native drawing style memory event path",()=>{
  it("inherits a rectangle's color and 25% opacity immediately in another pane and survives delayed factory reset",()=>{
    vi.useFakeTimers();
    const a=fixture();
    a.create("one","Rectangle",factory);
    a.edit("one",{color:"#cc00aa",backgroundColor:"#00aa55",transparency:75});
    expect(readToolStyles(a.storage).rectangle).toMatchObject({color:"#cc00aa",backgroundColor:"#00aa55",transparency:75});
    const b=fixture(a.storage);
    b.create("two","LineToolRectangle",factory);
    expect(b.props("two")).toMatchObject({color:"#cc00aa",backgroundColor:"#00aa55",transparency:75});
    b.edit("two",factory); // vendor applies its deferred template
    vi.advanceTimersByTime(1800);
    expect(b.props("two")).toMatchObject({color:"#cc00aa",backgroundColor:"#00aa55",transparency:75});
    expect(b.shapes.get("two")!.points).toEqual([12,34]);
    expect(readToolStyles(a.storage).rectangle?.color).toBe("#cc00aa");
    expect(readDrawingStyles(b.storage).two.props.transparency).toBe(75);
  });
  it("keeps a trend line's independent stroke opacity through a new drawing and persisted default",()=>{
    vi.useFakeTimers();
    const a=fixture();
    a.create("one","trend_line",factoryLine);
    a.edit("one",{linecolor:"rgba(220, 30, 80, 0.25)",linewidth:3});
    a.create("two","LineToolTrendLine",factoryLine);
    expect(a.props("two").linecolor).toBe("rgba(220, 30, 80, 0.25)");
    expect(a.props("two").linewidth).toBe(3);
    expect(readToolStyles(a.storage).trendline).toMatchObject({color:"#dc1e50",strokeOpacity:25,linewidth:3});
    expect(overridesFromStyles(readToolStyles(a.storage))["linetooltrendline.linecolor"]).toBe("rgba(220, 30, 80, 0.25)");
    expect(a.props("two")).not.toHaveProperty("backgroundColor");
  });
  it("does not capture non-editable indicator shape or unselected older shape as default",()=>{
    vi.useFakeTimers();
    const a=fixture();a.create("one","Rectangle",factory);
    a.edit("one",{color:"#00ff00",backgroundColor:"#00ff00",transparency:75});
    a.create("orca","Rectangle",{...factory,color:"#000000",transparency:20},false);
    expect(a.props("orca").color).toBe("#000000");
    expect(readDrawingStyles(a.storage).orca).toBeUndefined();
    a.edit("one",factory,false);
    expect(readToolStyles(a.storage).rectangle?.color).toBe("#00ff00");
    a.create("two","Rectangle",factory);
    expect(a.props("two").color).toBe("#00ff00");
  });
  it("a genuinely newer edit on the second drawing wins over delayed timers for the first",()=>{
    vi.useFakeTimers();
    const a=fixture();
    a.create("one","Rectangle",factory);
    a.edit("one",{color:"#aabbcc",backgroundColor:"#aabbcc",transparency:70});
    a.create("two","Rectangle",factory);
    a.edit("two",{color:"#4988cc",backgroundColor:"#4988cc",transparency:90});
    vi.advanceTimersByTime(2200);
    a.create("three","Rectangle",factory);
    expect(a.props("three")).toMatchObject({color:"#4988cc",transparency:90});
    expect(a.props("two")).toMatchObject({color:"#4988cc",transparency:90});
    expect(a.props("one")).toMatchObject({color:"#aabbcc",transparency:70});
  });
  it("preserves separate border alpha, background alpha and explicit fill transparency",()=>{
    const props={color:"#aabbcc40",backgroundColor:"rgba(34, 56, 78, 0.25)",fillBackground:true,transparency:60};
    const style=styleFromProperties(props)!;
    expect(style).toMatchObject({strokeOpacity:25,backgroundOpacity:25,transparency:60});
    const reapplied=shapeProperties(style,props);
    expect(parseColor(reapplied.color)?.opacity).toBe(25);
    expect(parseColor(reapplied.backgroundColor)?.opacity).toBe(25);
    expect(reapplied.transparency).toBe(60);
    expect(stylesEqual({linecolor:"rgba(34, 56, 78, 0.25)"},{linecolor:"rgba(34, 56, 78, 0.5)"})).toBe(false);
  });
});
