/** Local synthetic-only vendor registration/integration fixture; no real authentication or profile. */
const query = new URLSearchParams(location.search);
const dev = query.get("site") === "dev";
history.replaceState(null,"",dev ? "/dev/indicator-fixture" : "/chart/indicator-fixture");
const { buildWidgetOptions } = await import("@/infrastructure/tradingview/widget-options");
const { loadChartingLibrary } = await import("@/infrastructure/tradingview/library-loader");
const { LocalSaveLoadAdapter } = await import("@/infrastructure/tradingview/local-save-load-adapter");
const { indicatorsForThisSite, FORGE_INDICATORS } = await import("@/features/chart/forge-indicators-catalog");
const { createCatalogStudy } = await import("@/features/chart/indicator-study-actions");
const { mountIndicatorsIntercept } = await import("@/features/chart/indicators-intercept");
const result = document.getElementById("result")!;
const report:any = {site:dev?"dev":"product",data:"synthetic only",status:"RUNNING",created:[],failed:[],vendorList:[],picker:{}};
const output=()=>{result.textContent=JSON.stringify(report);(window as any).__indicatorHarnessReport=report;};
output();
const memory = new Map<string,unknown>();
const storage = {get:(k:string,f:any)=>memory.has(k)?memory.get(k):f,set:(k:string,v:unknown)=>memory.set(k,v),remove:(k:string)=>memory.delete(k)};
const datafeed = {
  onReady: (cb:Function)=>setTimeout(()=>cb({supported_resolutions:["1","5","15","60","240","1D"],supports_search:true,supports_group_request:false,supports_time:true,exchanges:[{value:"FXPRO",name:"FXPRO",desc:"Synthetic"}],symbols_types:[{name:"Forex",value:"forex"}]}),0),
  searchSymbols: (_q:any,_e:any,_t:any,cb:Function)=>cb([]),
  resolveSymbol: (ticker:string,cb:Function)=>setTimeout(()=>cb({name:"XAUUSD",ticker:"FXPRO:XAUUSD",description:"Synthetic gold",exchange:"FXPRO",listed_exchange:"FXPRO",type:"forex",session:"24x7",timezone:"Etc/UTC",minmov:1,pricescale:100,has_intraday:true,has_daily:true,supported_resolutions:["1","5","15","60","240","1D"],data_status:"streaming",format:"price"}),0),
  getBars: (_info:any,res:string,params:any,cb:Function)=>{
    const step=res.endsWith("D")?86400:Number(res)*60;
    const end=Math.floor(params.to/step)*step, count=Math.min(4000,Math.max(params.countBack||300,300));
    const bars=Array.from({length:count},(_,i)=>{const s=end-(count-i)*step;const p=3600+6*Math.sin(s/1800)+2*Math.cos(s/331);return{time:s*1000,open:p,high:p+1.5,low:p-.8,close:p+.3,volume:50+i%13};});
    setTimeout(()=>cb(bars,{noData:false}),0);
  },
  subscribeBars:()=>{},unsubscribeBars:()=>{},getServerTime:(cb:Function)=>cb(Math.floor(Date.now()/1000)),
};
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));
try{
  const W=await loadChartingLibrary("/charting_library/");
  const widget=new W(buildWidgetOptions({container:document.getElementById("chart")!,datafeed:datafeed as any,saveLoadAdapter:new LocalSaveLoadAdapter(storage as any),libraryPath:"/charting_library/",symbol:"FXPRO:XAUUSD",interval:"5",theme:"dark",isMobile:query.get("mobile")==="1"}));
  await Promise.race([new Promise<void>(r=>widget.onChartReady(r)),wait(45000).then(()=>{throw Error("native chart ready timeout")})]);
  const chart=widget.activeChart();
  await Promise.race([new Promise<void>(r=>chart.dataReady(()=>r())),wait(12000).then(()=>{throw Error("synthetic candles not ready")})]);
  const list=chart.getStudiesList?.()??[];report.vendorList=list;
  const entries=indicatorsForThisSite(dev);
  report.customExpected=entries.filter(e=>FORGE_INDICATORS.some(f=>f.id===e.id)).length;
  output();
  const dispose=mountIndicatorsIntercept(widget);
  try{
    // Invoke the exact intercepted native action; verify it opens a real iframe picker.
    chart.executeActionById("insertIndicator");await wait(250);
    const doc=(widget as any)._iFrame?.contentDocument as Document|undefined;
    const overlay=doc?.getElementById("forge-indicators-overlay");
    report.picker.opened=Boolean(overlay);
    if(overlay){
      const favorite=overlay.querySelector<HTMLElement>('[data-nav="favorites"]');favorite?.click();await wait(50);
      report.picker.favorites=[...overlay.querySelectorAll<HTMLElement>("[data-study-name]")].map(e=>e.dataset.studyName);
      overlay.querySelector<HTMLElement>('button[aria-label="Close"]')?.click();
    }
    for(const entry of entries){
      const added=await createCatalogStudy(chart,entry.studyId,entry.name,undefined,false,dev);
      if(added.ok){
        let visibility: boolean|null=null;
        try{const api=chart.getStudyById(added.id);api.setVisible(false);visibility=api.isVisible()===false;api.setVisible(true);}catch{}
        report.created.push({name:entry.name,custom:FORGE_INDICATORS.some(f=>f.id===entry.id),visibility});
        try{chart.removeEntity(added.id,{disableUndo:true});}catch{}
      }else report.failed.push({name:entry.name,message:added.message,custom:FORGE_INDICATORS.some(f=>f.id===entry.id)});
      output(); await wait(15);
    }
    report.status="DONE";
  }finally{dispose();output();widget.remove();}
}catch(e){report.status="ERROR";report.error=String(e);output();}
