import type { EntityId, IChartWidgetApi } from "@/infrastructure/tradingview";
import { findForgeIndicator, indicatorAllowedForSite } from "./forge-indicators-catalog";

export type IndicatorAddResult =
  | { ok: true; id: EntityId }
  | { ok: false; message: string };

/** Every Forge entry point uses the same canonical ID and access policy. */
export async function createCatalogStudy(
  chart: IChartWidgetApi | null | undefined,
  name: string,
  displayName?: string,
  inputs?: Record<string, unknown>,
  forceOverlay = false,
  dev?: boolean,
): Promise<IndicatorAddResult> {
  if (!chart) return { ok:false, message:"Chart not ready. Try again after candles load." };
  if (!indicatorAllowedForSite(name,dev) || (displayName && !indicatorAllowedForSite(displayName,dev)))
    return { ok:false, message:"This Forge indicator is only available on the development chart." };
  const entry = findForgeIndicator(name) ?? (displayName ? findForgeIndicator(displayName) : undefined);
  // Forge overlay hooks own one study per pane. Avoid a silent second instance
  // with no corresponding painter; existing duplicates are not removed.
  if (entry) {
    try {
      if (chart.getAllStudies().some(s => findForgeIndicator(s.name)?.id === entry.id)) {
        return {ok:false, message:entry.name + " is already on this chart."};
      }
    } catch { /* older native implementations */ }
  }
  const candidates = entry ? [...new Set([entry.studyId,entry.name])] : [...new Set([name,displayName].filter((v):v is string=>Boolean(v)))];
  for (const candidate of candidates) {
    try {
      const id = await chart.createStudy(candidate, forceOverlay, false, inputs as never);
      if (id != null) return {ok:true,id};
    } catch { /* try only the exact known display alias */ }
  }
  return {ok:false,message:"Could not load "+(entry?.name ?? displayName ?? name)+". This study may be unavailable in the chart library."};
}

/** Strip only explicitly identified Dev studies from a disposable Product restore
 * copy. Do not mutate original storage or match names within drawing text. */
function vipStudyRecord(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string,unknown>;
  const meta = rec.metaInfo && typeof rec.metaInfo === "object" ? rec.metaInfo as Record<string,unknown> : {};
  const state = rec.state && typeof rec.state === "object" ? rec.state as Record<string,unknown> : {};
  const innerMeta = state.metaInfo && typeof state.metaInfo === "object" ? state.metaInfo as Record<string,unknown> : {};
  const explicit = [rec.studyId, meta.id, rec.metaInfoId, state.studyId, state.metaInfoId,innerMeta.id];
  if (explicit.some(v=>typeof v==="string" && !indicatorAllowedForSite(v,false))) return true;
  if (!/^study/i.test(String(rec.type ?? ""))) return false;
  return [rec.name, rec.studyName, rec.id, state.name, state.shortName,state.id, meta.description, meta.shortDescription]
    .some(v=>typeof v==="string" && !indicatorAllowedForSite(v,false));
}
export function productRestoreWithoutVip<T>(saved: T, dev: boolean): { value: T; removed: number } {
  if (dev || !saved) return {value:saved,removed:0};
  let removed = 0;
  const walk = (node: unknown, key = ""): unknown => {
    if (Array.isArray(node)) {
      return node.filter(value=>{
        if ((key==="sources" || key==="studies") && vipStudyRecord(value)) { removed++; return false; }
        return true;
      }).map(value=>walk(value));
    }
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k,v])=>[k,walk(v,k)]));
    return node;
  };
  return {value:walk(saved) as T,removed};
}


/** Product's native snapshot is deliberately missing VIP records. Keep its
 * private live autosave separate from the canonical account seed. */
export function siteChartAutosaveKey(dev: boolean, paneIndex=0, backup=false): string {
  const base = dev ? "forge.tv.autosave.v3" : "forge.tv.autosave.product.v1";
  return base + (backup ? ".bak" : paneIndex ? ".pane."+paneIndex : "");
}

export function containsVipStudy(value: unknown): boolean {
  if (typeof value === "string") {
    try { return containsVipStudy(JSON.parse(value)); } catch { return false; }
  }
  return productRestoreWithoutVip(value,false).removed > 0;
}

/** Reattach exact hidden VIP sources on a non-rendered save. Only match the
 * same structural container and reject ambiguous panes or source id collisions.
 * Product may save/delete shared sources freely; it cannot edit the VIP ones. */
export function preserveVipStudies<T>(original: unknown, edited: T): T | null {
  if (!containsVipStudy(original)) return edited;
  const rec = (v: unknown): Record<string,unknown> | null =>
    v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : null;
  const stableContainer = (v:unknown): string => {
    const r=rec(v);
    const own=String(r?.id ?? r?.paneId ?? r?.chartId ?? "");
    if(own)return own;
    // Some vendor versions omit pane IDs but keep the main series ID.
    // These are robust anchors across shared-study edits; do not infer identity
    // from a mutable symbol or display name.
    const candidates=Array.isArray(r?.sources)?r.sources.filter(x=>rec(x)?.type==="MainSeries"):[];
    const mainId=candidates.length===1?String(rec(candidates[0])?.id ?? ""):"";
    return mainId ? "main:"+mainId : "";
  };
  const clean = productRestoreWithoutVip(edited,false).value;
  let ambiguous=false;
  const walk=(old:unknown,next:unknown,key=""):unknown=>{
    if (Array.isArray(old)) {
      if (!containsVipStudy({[key]:old})) return next;
      if (!Array.isArray(next)) { ambiguous=true; return next; }
      if (key==="sources" || key==="studies") {
        const hidden=old.filter(vipStudyRecord);
        // Native source IDs are also used by scale/link state. Never duplicate
        // an existing ID or guess a replacement.
        const existingIds=new Set(next.map(stableContainer).filter(Boolean));
        for (const vip of hidden) if (stableContainer(vip) && existingIds.has(stableContainer(vip))) ambiguous=true;
        const kept=[...next];
        // Preserve VIP relative order while allowing explicit shared deletions.
        for (const item of hidden) kept.splice(Math.min(old.indexOf(item),kept.length),0,item);
        return kept;
      }
      // Native chart/pane arrays must retain matching topology, or IDs must
      // unambiguously locate the original container in the edited snapshot.
      const result=[...next];
      for(let i=0;i<old.length;i++){
        if(!containsVipStudy(old[i]))continue;
        const id=stableContainer(old[i]);
        const matches=id?next.map((v,j)=>stableContainer(v)===id?j:-1).filter(j=>j>=0):[];
        const j=id?(matches.length===1?matches[0]!:-1):(old.length===1 && next.length===1?i:-1);
        if(j<0){ambiguous=true;continue;}
        result[j]=walk(old[i],next[j],key);
      }
      return result;
    }
    const a=rec(old),b=rec(next);
    if(!a || !containsVipStudy(a)) return next;
    if(!b){ambiguous=true;return next;}
    const out={...b};
    for(const [k,v] of Object.entries(a)){
      if (containsVipStudy({[k]:v})) out[k]=walk(v,b[k],k);
    }
    return out;
  };
  const merged=walk(original,clean) as T;
  return ambiguous ? null : merged;
}

/** Order-independent style/input comparison for native pane clones. */
export function studyValueFingerprint(value: unknown): string {
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === "object"
    ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canon(x)])) : v;
  return JSON.stringify(canon(value));
}

/** Source remains untouched unless destination creation and current-context check pass. */
export async function migrateStudySafely<T,R>(ops: {
  snapshot: () => T | null; create: (snap:T)=>Promise<R|null|false>; current: ()=>boolean; remove: ()=>void;
  rollback?: (created:R)=>void;
}): Promise<boolean> {
  let created: R | null | false = null;
  let removalAttempted=false;
  let rollbackAttempted=false;
  const rollbackCreated=()=>{
    if(!created || rollbackAttempted)return;
    rollbackAttempted=true;
    try{ops.rollback?.(created as R);}catch{/* old chart gone */}
  };
  try {
    const snap = ops.snapshot();
    if (!snap || !ops.current()) return false;
    created = await ops.create(snap);
    if (!created) return false;
    const final = ops.snapshot();
    if (!ops.current() || !final || studyValueFingerprint(final)!==studyValueFingerprint(snap)) {
      rollbackCreated();
      return false;
    }
    removalAttempted=true;
    ops.remove();
    return true;
  } catch {
    // A native activeChart()/snapshot can throw during teardown. Revert only
    // the created copy, never risk deleting the last copy after source removal
    // has already been attempted.
    if(created && !removalAttempted) rollbackCreated();
    return false;
  }
}
