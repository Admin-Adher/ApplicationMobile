import { resolveLocation, type readerCodeHint, type WorkspaceLocation } from '../workspace-location';
import type { AuthScopedLoadLease } from '../../../lib/auth-load-guard';

type List = 'chantiers' | 'site_plans';
type Row = { id:string; chantier_id?:string; chantierId?:string };
export type PlanStartup = {
  firstSnapshot<T>(snapshot:Promise<T|null>):Promise<T|null>;
  rows(table:List,fail:(name:string)=>void):Promise<Row[]>;
};

// Called only after the current profile has resolved. A destination can
// change scheduling, never the scope, filters or contents of either read.
// No list, error or promise survives its owning workspace load.
export function beginPlanStartup(
  destination:WorkspaceLocation|null, lease:AuthScopedLoadLease,
  read:(table:List,fail:()=>void)=>Promise<Row[]>,
):PlanStartup|undefined {
  const active=()=>lease.isCurrent()&&!lease.signal.aborted;
  if(destination?.tab!=='plans'||!destination.planId||!active())return;
  async function begin(table:List){
    let failed=false;
    try{
      const data=await read(table,()=>{failed=true;});
      return !failed&&active()?data:null;
    } catch { return null; }
  }
  const lists={chantiers:begin('chantiers'),site_plans:begin('site_plans')};
  return {
    // When both live lists already confirm the exact requested sheet, a
    // slower device snapshot can no longer improve the initial selection.
    // Never let its late completion overwrite live data or a user's click.
    firstSnapshot<T>(snapshot:Promise<T|null>){
      const live=Promise.all([lists.chantiers,lists.site_plans]).then(([projects,sheets])=>{
        if(!active()||!projects||!sheets)return snapshot;
        const match=resolveLocation(destination,projects,sheets);
        return match.projectId===destination.projectId&&match.planId===destination.planId ? null : snapshot;
      });
      return Promise.race([snapshot,live]).then(value=>active()?value:null);
    },
    // The usual queue still owns publication, error handling and the
    // handoff to the reader. A failed list must not become an empty success.
    async rows(table,fail){
      const rows=await lists[table];
      if(!rows||!active()){
        if(lease.isCurrent())fail(table);
        return [];
      }
      return rows;
    },
  };
}

// Fetch static reader code only, never a document, an access grant, a
// worker or neighbouring pages. Each normal import remains the fallback.
export function warmRestoredReader(mode:ReturnType<typeof readerCodeHint>,
  pdf:()=>Promise<unknown>, model:()=>Promise<unknown>) {
  if (!mode || typeof window === 'undefined' || document.hidden || !navigator.onLine || !('Worker' in window)) return;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || /^(slow-)?2g$/.test(connection?.effectiveType ?? '')) return;
  void pdf().catch(() => undefined);
  if (mode !== 'plan') void model().catch(() => undefined);
}
