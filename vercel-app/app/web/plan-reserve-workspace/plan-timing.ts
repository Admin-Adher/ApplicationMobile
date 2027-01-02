import {supabaseUrl} from '../../../lib/supabase-public-config';
import { planPdfTransport } from '../../../lib/plan-pdf-transport';

export function planTimingEnabled(environment: string | undefined, flag?: string | null) {
  return environment === 'preview' && flag === '1';
}

// Bound both the advertised size and the decoded stream. This diagnostic
// has no dependency on a separate media resolver or its pilot configuration.
async function boundedBlob(response: Response, limit: number, signal: AbortSignal, type: string) {
  const declared = response.headers.get('content-length');
  if (!response.body || (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit))) throw Error('INPUT');
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw Error('INPUT');
      chunks.push(value);
    }
    return new Blob(chunks, { type });
  } finally { void reader.cancel().catch(() => {}); }
}

type Span = { start: number; end: number };
const pdfTransfers = new Set<(range: Span) => void>();

// Match the exact in-flight PDF, never another R2 object (e.g. a photo).
// Fall back to the full fetch and body read when Resource Timing is limited.
function reportPdfTransfer(uri: string, start: number, end: number) {
  if (!pdfTransfers.size) return;
  let span = { start, end };
  try {
    const entry = performance.getEntriesByName(uri, 'resource').find(item =>
      item.startTime >= start && item.duration > 0 && item.startTime + item.duration <= end);
    if (entry) span = { start: entry.startTime, end: entry.startTime + entry.duration };
  } catch { /* Optional timing APIs must never block the document. */ }
  pdfTransfers.forEach(report => report(span));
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
  const started = performance.now();
  const transport = planPdfTransport(uri);
  const file = await fetch(transport?.url ?? uri, {
    ...(transport ? {headers:transport.httpHeaders} : {}),
    signal, priority: 'high', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors',
  });
  try {
    if (file.status !== 200 || file.redirected) throw Error('UNAVAILABLE');
    const blob = await boundedBlob(file, 100 * 1024 * 1024, signal, 'application/pdf');
    const received = performance.now();
    if (blob.size <= 5 || await blob.slice(0, 5).text() !== '%PDF-') throw Error('INPUT');
    const data = new Uint8Array(await blob.arrayBuffer());
    signal.throwIfAborted();
    reportPdfTransfer(uri, started, received);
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

const fields = ['auth', 'plan', 'resolver', 'visibility', 'sign', 'cfprojection'] as const;
type Server = Partial<Record<typeof fields[number], number>>;
type RequestSpan = Span & { server: Server; joint:boolean };
type Breakdown = { api?: number; server?: Server; r2?: number; pdfAfterR2?: number; volumeAfterApi?: number };
type Sample = Readonly<Breakdown & { overlap?:boolean; syncAtClick: boolean; pdf?: number; volume?: number; total?: number }>;

// Resource Timing exposes the initiator and endpoint, not HTTP verbs.
// The reader uses a same-origin fetch POST. Copy only whitelisted numbers.
function fileRequest(row: PerformanceEntry, start: number): RequestSpan | undefined {
  const entry = row as PerformanceResourceTiming;
  if (entry.startTime < start || !(entry.duration > 0) || entry.initiatorType !== 'fetch' ||
      entry.name !== window.location.origin + '/api/copilot/file' || (entry.responseStatus && entry.responseStatus !== 200)) return;
  const server: Server = {};
  for (const key of fields) {
    const metric = entry.serverTiming?.find(item => item.name === key);
    if (metric && Number.isFinite(metric.duration) && metric.duration >= 0) server[key] = Math.round(metric.duration);
  }
  return { start: entry.startTime, end: entry.startTime + entry.duration, server,
    joint:!!entry.serverTiming?.some(item=>item.name==='joint') };
}

function breakdown(requests: RequestSpan[], transfer: Span | undefined, pdfEnd: number, volumeEnd: number): Breakdown {
  const times: Breakdown = {};
  if (transfer && transfer.end <= pdfEnd) {
    times.r2 = Math.round(transfer.end - transfer.start);
    times.pdfAfterR2 = Math.round(pdfEnd - transfer.end);
  }
  // A streamed grant starts R2 while the 3D response is still in flight.
  // Keep the two spans independent, never add their overlapping durations.
  const candidates = requests.filter(row => row.end <= Math.min(pdfEnd, volumeEnd) &&
    (!transfer || (row.joint ? row.start <= transfer.start : row.end <= transfer.start)));
  if (candidates.length === 1) {
    const [request] = candidates;
    times.api = Math.round(request.end - request.start);
    times.server = request.server;
    times.volumeAfterApi = Math.round(volumeEnd - request.end);
  }
  return times;
}

// One monotonic clock per explicit split action. Keep only the durations
// in this closure. A late render cannot update another selection.
export function startPlanTiming(syncAtClick: boolean, now = () => performance.now()) {
  const start = now();
  let sample: Sample = { syncAtClick };
  const listeners = new Set<() => void>();
  const requests: RequestSpan[] = [];
  let transfer: Span | undefined;
  let observer: PerformanceObserver | undefined;
  let overlap = false;
  let finished: number | undefined;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const report = (span: Span) => {
    if (span.start >= start && sample.pdf === undefined) transfer = span;
  };
  const stop = () => {
    pdfTransfers.delete(report);
    observer?.disconnect();
    observer = undefined;
    timers.splice(0).forEach(clearTimeout);
  };
  const collect = (entries: PerformanceEntry[]) => {
    if (sample.total === undefined) {
      for (const row of entries) {
        const request = fileRequest(row, start);
        if (request && !requests.some(r => r.start === request.start && r.end === request.end)) requests.push(request);
      }
    }
    if (syncAtClick && !overlap && overlapsSync(entries, start, finished ?? now())) {
      overlap = true;
      if (sample.total !== undefined) {
        sample = { ...sample, overlap: true };
        stop();
        listeners.forEach(listener => listener());
      }
    }
  };
  const readBuffer = () => {
    try { collect(performance.getEntriesByType('resource')); } catch { /* Timing may be restricted. */ }
  };
  const record = (key: 'pdf' | 'volume') => {
    if (sample[key] !== undefined) return;
    const painted = now();
    sample = { ...sample, [key]: Math.ceil(painted - start) };
    if (sample.pdf !== undefined && sample.volume !== undefined) {
      finished = painted;
      if (typeof window !== 'undefined') {
        if (observer?.takeRecords) collect(observer.takeRecords());
        readBuffer();
      }
      const { pdf, volume } = sample;
      sample = { ...sample, ...(overlap ? { overlap } : {}), total: Math.max(pdf, volume),
        ...breakdown(requests, transfer, start + pdf, start + volume) };
      pdfTransfers.delete(report);
      if (syncAtClick && !sample.overlap && listeners.size && typeof window !== 'undefined') {
        for (const ms of [1000, 4000, 9500]) timers.push(setTimeout(() => {
          readBuffer();
          if (ms === 9500) stop();
        }, ms));
      } else stop();
    }
    listeners.forEach(listener => listener());
  };
  return {
    pdf: () => record('pdf'),
    volume: () => record('volume'),
    snapshot: () => sample,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1 && sample.total === undefined && typeof window !== 'undefined') {
        pdfTransfers.add(report);
        // The global resource buffer can fill up during a busy sync.
        if (typeof PerformanceObserver !== 'undefined') {
          try {
            observer = new PerformanceObserver((list, source) => {
              if (observer === source) collect(list.getEntries());
            });
            observer.observe({ type: 'resource', buffered: true });
          } catch { observer?.disconnect(); observer = undefined; }
        }
      }
      return () => { listeners.delete(listener); if (!listeners.size) stop(); };
    },
  };
}
export type PlanTiming = ReturnType<typeof startPlanTiming>;

// A completed drawing task can still be waiting for the browser to paint.
// Wait one full visible frame and discard draws superseded in the meantime.
export function afterVisiblePaint(canvas: HTMLCanvasElement | SVGSVGElement, done: () => void) {
  const visible = () => !document.hidden && canvas.isConnected &&
    (canvas.tagName==='svg' || (Number(canvas.width) > 0 && Number(canvas.height) > 0)) && canvas.clientWidth > 0 && canvas.clientHeight > 0;
  let frame = requestAnimationFrame(() => {
    if (visible()) frame = requestAnimationFrame(() => { if (visible()) done(); });
  });
  return () => cancelAnimationFrame(frame);
}
