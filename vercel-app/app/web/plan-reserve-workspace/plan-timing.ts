import {supabaseUrl} from '../../../lib/supabase-public-config';
import { boundedBlob } from '../../../lib/web-plan-media-v3';

export function planTimingEnabled(environment: string | undefined, flag?: string | null) {
  return environment === 'preview' && flag === '1';
}

// Only called with the authenticated reader's selected grant. Supply bytes,
// never a URL, to PDF.js so its own range requests cannot reuse HTTP cache.
export async function readTimingPdf(uri: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!/^https:\/\/[a-z\d]+(?:\.eu)?\.r2\.cloudflarestorage\.com\/[^?#\\\s]+\?[^#\\\s]+$/i.test(uri)) {
    throw Error('INPUT');
  }
  const signatures = new URL(uri).searchParams.getAll('X-Amz-Signature');
  if (signatures.length !== 1 || !/^[a-f\d]{64}$/i.test(signatures[0])) throw Error('INPUT');
  const file = await fetch(uri, {
    signal, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors',
  });
  try {
    if (file.status !== 200 || file.redirected) throw Error('UNAVAILABLE');
    const blob = await boundedBlob(file, 100 * 1024 * 1024, signal, 'application/pdf');
    if (blob.size <= 5 || await blob.slice(0, 5).text() !== '%PDF-') throw Error('INPUT');
    const data = new Uint8Array(await blob.arrayBuffer());
    signal.throwIfAborted();
    return { data };
  } finally {
    if (file.body && !file.body.locked) void file.body.cancel().catch(() => {});
  }
}

// Keep only a yes/no overlap result, never a request URL or response.
export function overlapsSync(entries:PerformanceEntry[],start:number,end:number){
  const origin=new URL(supabaseUrl).origin;
  return entries.some(row=>{
    if(row.startTime>=end || row.startTime+row.duration<=start || row.duration<=0)return false;
    try{
      const url=new URL(row.name);
      return url.origin===origin && /^\/rest\/v1\/(rpc\/mobile_sync_visible_v2|chantiers|companies|reserves|site_plans|visites|lots|tasks|messages|channels|incidents|oprs|time_entries|journal_entries|checklists|inventory_products|inventory_movements)$/.test(url.pathname);
    }catch{return false;}
  });
}

type Sample = Readonly<{ overlap?:boolean; syncAtClick: boolean; pdf?: number; volume?: number; total?: number }>;

// One monotonic clock per explicit split action. Keep only the durations
// in this closure. A late render cannot update another selection.
export function startPlanTiming(syncAtClick: boolean, now = () => performance.now()) {
  const start = now();
  let sample: Sample = { syncAtClick };
  const listeners = new Set<() => void>();
  const overlap=()=>{
    if(!sample.total || !syncAtClick || sample.overlap || typeof window==='undefined')return;
    if(overlapsSync(performance.getEntriesByType('resource'),start,start+sample.total)){
      sample={...sample,overlap:true};
      listeners.forEach(listener=>listener());
    }
  };
  const record = (key: 'pdf' | 'volume') => {
    if (sample[key] !== undefined) return;
    sample = { ...sample, [key]: Math.ceil(now() - start) };
    if (sample.pdf !== undefined && sample.volume !== undefined) {
      sample = { ...sample, total: Math.max(sample.pdf, sample.volume) };
    }
    listeners.forEach(listener => listener());
    if(sample.total && syncAtClick && typeof window!=='undefined'){
      overlap();
      if(!sample.overlap)for(const ms of [1000,4000,9500])setTimeout(overlap,ms);
    }
  };
  return {
    pdf: () => record('pdf'),
    volume: () => record('volume'),
    snapshot: () => sample,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type PlanTiming = ReturnType<typeof startPlanTiming>;

// A completed drawing task can still be waiting for the browser to paint.
// Wait one full visible frame and discard draws superseded in the meantime.
export function afterVisiblePaint(canvas: HTMLCanvasElement, done: () => void) {
  const visible = () => !document.hidden && canvas.isConnected &&
    canvas.width > 0 && canvas.height > 0 && canvas.clientWidth > 0 && canvas.clientHeight > 0;
  let frame = requestAnimationFrame(() => {
    if (visible()) frame = requestAnimationFrame(() => { if (visible()) done(); });
  });
  return () => cancelAnimationFrame(frame);
}
