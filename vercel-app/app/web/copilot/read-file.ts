'use client';
import { foregroundRead } from '../../../lib/plan-read-priority';
import { captureVectors } from './render-vectors';
import type { Operators } from '../../../../lib/copilot/plan-extract-vector';
import { beginLocalPlanRead } from './local-plan-read';
import { prepareReaderWorker } from './reader-worker';
import { recentPages, pageKey, type RasterNotice } from '../../../../lib/copilot/plan-page-cache';
import { isPlanCatalog } from '../../../../lib/copilot/catalog';
import type { Catalog, Input } from '../../../../lib/copilot/contracts';
import { extractPlan,isPlanCallout } from '../../../../lib/copilot/plan-extract';
import { networkView } from '../../../../lib/copilot/plan-trial-view';
import { forQuestion, type PlanAnalysis } from '../../../../lib/copilot/plan-intelligence';
import type { PlanPinLayer } from '../../../../lib/copilot/planPinView';
import { passages, type PageText } from '../../../../lib/copilot/retrieval';
import { createDedicatedPdfLoadingTask } from '../plan-reserve-workspace/pdfjs-client';

// The legacy bundle also supports Android WebViews without Map.getOrInsertComputed.
const workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
// PDF.js uses its JBIG2 decoder for CCITT fax layers too (e.g. scanned
// schedules embedded in CAD sheets). Each asset has a hashed build URL,
// so the worker cannot derive it from a single wasmUrl directory.
class LocalPdfData {
  async fetch({kind,filename}:{kind:string;filename:string}) {
    const url = kind !== 'wasmUrl' ? undefined :
      filename === 'jbig2.wasm' ? new URL('pdfjs-dist/wasm/jbig2.wasm', import.meta.url) :
      filename === 'openjpeg.wasm' ? new URL('pdfjs-dist/wasm/openjpeg.wasm', import.meta.url) : undefined;
    if (!url) throw Error('Unsupported PDF asset');
    const response = await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
    if (!response.ok) throw Error('UNAVAILABLE');
    return new Uint8Array(await response.arrayBuffer());
  }
}
const MAX_FILE = 48 * 1024 * 1024;
type FilePart = Pick<Input, 'images' | 'pages' | 'pageCount' | 'analysis'>;

export async function requestFile(input: Input, headers: Record<string, string>, signal?: AbortSignal) {
  const { projectId, task, documentId, planId, lang } = input;
  const res = await foregroundRead(() => fetch('/api/copilot/file', { method:'POST', cache:'no-store', signal,
    headers: {...headers, 'Content-Type':'application/json'},
    body: JSON.stringify({ projectId, task, documentId, planId, lang }) }));
  if (res.status === 401) throw Error('SESSION');
  if (res.status === 403) throw Error('FORBIDDEN');
  if (res.status === 408 || res.status === 504) throw Error('TIMEOUT');
  const result = await res.json().catch(() => null);
  if (!res.ok) throw Error(result?.code || 'UNAVAILABLE');
  if (typeof result?.url !== 'string' || typeof result.assetId !== 'string' || !result.assetId) throw Error('UNAVAILABLE');
  return result as { url: string; assetId: string; catalog?:unknown; renderVersion?:unknown } & PlanPinLayer;
}

async function download(url: string, signal?: AbortSignal) {
  // URL comes from the authenticated registry. Never attach auth headers.
  if (!url.startsWith('https://')) throw Error('INPUT');
  const res = await fetch(url, { signal, credentials: 'omit', cache:'no-store', referrerPolicy:'no-referrer', redirect:'error' });
  if (!res.ok || !res.body) throw Error('UNAVAILABLE');
  const reader = res.body.getReader();
  if (Number(res.headers.get('content-length')) > MAX_FILE) { await reader.cancel(); throw Error('TOO_LARGE'); }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.length;
    if (size > MAX_FILE) { await reader.cancel(); throw Error('TOO_LARGE'); }
    chunks.push(next.value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(chunks);
}

function canvasFor(width: number, height: number, readOften=false) {
  if (!Number.isFinite(width + height) || Math.min(width, height) <= 0) throw Error('INPUT');
  const canvas = document.createElement('canvas');
  const scale = 2000 / Math.max(width, height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', readOften ? {alpha:false,willReadFrequently:true} : {alpha:false});
  if (!ctx) throw Error('UNAVAILABLE');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx, scale };
}

function jpeg(canvas: HTMLCanvasElement) {
  try {
    for (const quality of [0.87, 0.74, 0.58, 0.4]) {
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.startsWith('data:image/jpeg;base64,') && data.length <= 1_400_000) return data;
    }
    throw Error('TOO_LARGE');
  } finally { canvas.width = canvas.height = 0; }
}

// Older media paths can be replaced in place. Compare the actual bytes
// locally, after authorization. If unavailable, fall back to a normal read.
export async function contentRevision(file:Blob):Promise<string|undefined> {
  try {
    if (!globalThis.crypto?.subtle || file.size>MAX_FILE || !file.size) return;
    const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
    return 'sha256:'+Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
  } catch { return; }
}

export function warmPlanReader() {
  return prepareReaderWorker(async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerPort = null;
    pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
    return new pdfjs.PDFWorker();
  });
}
type WarmReader = ReturnType<typeof warmPlanReader>;

// The original document stays in the client. Only bounded passages and, for
// scans or plans, one rasterised page are included in the later analysis.
export async function readSource(url: string, options: { page: number; plan: boolean; question: string; networkTrial?: boolean }, signal?: AbortSignal, onImage?: RasterNotice, onRevision?:(value:string)=>void, warm?:WarmReader, onCount?:(count:number)=>void): Promise<FilePart> {
  signal?.throwIfAborted();
  const file=await download(url,signal);
  if (onRevision && options.plan) {
    const id=await contentRevision(file);
    signal?.throwIfAborted();
    if (id) onRevision(id);
  }
  return readBlob(file, {...options,onImage,onCount}, signal, warm);
}

// One unannotated raster per open document. Never store trial outputs or
// add pixels to the shared page cache. The operator list is read afresh.
type PlanRaster = {page:number; image:string; sheet:{pixels:Uint32Array; width:number; height:number}};
async function readBlob(file: Blob, options: {
  raster?: PlanRaster; onRaster?: (raster: PlanRaster) => void;
  page: number; plan: boolean; question: string; networkTrial?: boolean; selectedPageText?: boolean; onImage?: RasterNotice; onCount?: (count: number) => void;
}, signal?: AbortSignal, warm?:WarmReader): Promise<FilePart> {
  const { page, plan, question } = options;
  const bytes = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const head = new TextDecoder().decode(bytes,{stream:file.size>bytes.length});
  if (!head.includes('%PDF-')) {
    options.onCount?.(1);
    if (page !== 1) throw Error('INPUT');
    if ((bytes[0] === 255 && bytes[1] === 216) || head.startsWith('RIFF') || (bytes[0] === 137 && head.includes('PNG'))) {
      const img = await createImageBitmap(file);
      try {
        signal?.throwIfAborted();
        const {canvas, ctx} = canvasFor(img.width, img.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const analysis: PlanAnalysis | undefined = plan
          ? {width:img.width,height:img.height,lines:[],features:[],partial:true}
          : undefined;
        return {images:[jpeg(canvas)], pageCount:1, analysis};
      } finally { img.close(); }
    }
    if (!plan && file.size <= 2_000_000 && head && !/[\x00-\x08\x0E-\x1F\uFFFD]/.test(head)) {
      const text = (await file.text()).slice(0, 120000);
      signal?.throwIfAborted();
      return {pages: passages([{page:1,text}], question, 1), pageCount:1};
    }
    throw Error('INPUT');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerPort = null;
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  signal?.throwIfAborted();
  const data = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  const prepared = await warm?.take();
  if (signal?.aborted) { prepared?.destroy(); signal.throwIfAborted(); }
  const session = createDedicatedPdfLoadingTask(pdfjs, { data,
    BinaryDataFactory:LocalPdfData, useWorkerFetch:false,
    isEvalSupported:false, enableXfa:false, maxImageSize: 64_000_000, canvasMaxAreaInBytes: 16_000_000 }, prepared);
  const close = () => { void session.destroy().catch(() => {}); };
  signal?.addEventListener('abort', close, {once:true});
  try {
    const pdf = await session.loadingTask.promise;
    if (options.selectedPageText && pdf.numPages > 9999) throw Error('TOO_LARGE');
    options.onCount?.(pdf.numPages);
    if (page > pdf.numPages) throw Error('INPUT');
    const pages: PageText[] = [];
    let image: string | undefined;
    let analysis: PlanAnalysis | undefined;
    const indexes = new Set([page]);
    if (!plan) for (let n = 1; n <= Math.min(80, pdf.numPages); n++) indexes.add(n);
    for (const index of indexes) {
      signal?.throwIfAborted();
      const p = await pdf.getPage(index);
      try {
        const items = (await p.getTextContent()).items;
        const text = items.map((item:{str?:string}) => item.str || '').join(' ').replace(/\s+/g,' ').trim();
        if (text) pages.push({page:index, text:text.slice(0,120000)});
        if (index === page && (plan || text.length < 50)) {
          const base = p.getViewport({scale:1});
          // Let the PDF worker collect paths while we read pixels and encode
          // the preview. Keep large files serial to bound peak memory.
          let drawn: Operators | undefined;
          const readVectors = () => {
            return Promise.all([
              drawn ?? p.getOperatorList({annotationMode:0}).catch(()=>undefined),
              (async()=>{
                try {
                  const config=await pdf.getOptionalContentConfig();
                  const names:Record<string,string>=Object.create(null);
                  let count=0;
                  for(const [id,group] of config){
                    if(++count>8192)return;
                    if(group?.visible && typeof group.name==='string' && group.name.length<=512)names[id]=group.name;
                  }
                  return count?names:undefined;
                } catch { return undefined; }
              })(),
            ]);
          };
          let vectors: ReturnType<typeof readVectors> | undefined;
          let sheet: PlanRaster['sheet'];
          if (plan && options.networkTrial && options.raster?.page === page) {
            sheet = options.raster.sheet;
            image = options.raster.image;
          } else {
            // Preserve the existing antialiasing for room geometry and pin placement.
            const symbols=plan ? extractPlan(base,items) : undefined;
            const cpu=!!symbols && !symbols.features.some(f=>f.kind==='room') &&
              (!symbols.lines.length || symbols.lines.filter(row=>isPlanCallout(row[2])).length>=100);
            const {canvas, ctx, scale} = canvasFor(base.width, base.height, cpu);
            const capture = plan && !options.networkTrial && pdfjs.version==='6.2.108' && file.size<=2*1024*1024
              ? captureVectors() : undefined;
            const render = p.render({ canvas, canvasContext:ctx, viewport:p.getViewport({scale}),
              operationsFilter:capture?.collect });
            capture?.attach(render);
            await render.promise;
            drawn=capture?.finish();
            if (plan) {
              p.cleanup();
              signal?.throwIfAborted();
              if (file.size <= 2 * 1024 * 1024) vectors = readVectors();
            }
            // PDF.js can skip an oversized embedded scan without failing the render.
            const pixels = new Uint32Array(ctx.getImageData(0,0,canvas.width,canvas.height).data.buffer);
            if (!pixels.some(pixel => pixel !== 0xffffffff)) {
              canvas.width = canvas.height = 0;
              throw Error('INPUT');
            }
            signal?.throwIfAborted();
            sheet={pixels,width:canvas.width,height:canvas.height};
            image = jpeg(canvas);
            if (plan && !options.networkTrial) options.onRaster?.({page, image, sheet});
          }
          if (plan && options.onImage) {
            options.onImage(image,pdf.numPages);
          }
          if (plan) {
            signal?.throwIfAborted();
            const [ops,layerNames]=await (vectors ?? readVectors());
            signal?.throwIfAborted();
            try {
              const analyze = options.networkTrial === true
                ? (await import('../../../../lib/copilot/trial/plan-extract')).extractPlan
                : extractPlan;
              signal?.throwIfAborted();
              analysis = analyze(base, items, ops, sheet, layerNames);
            } catch (error) {
              if (options.networkTrial === true || signal?.aborted) throw error;
              analysis = extractPlan(base, items);
            }
          }
        }
      } finally { p.cleanup(); }
    }
    if (plan && options.networkTrial === true) {
      if (!analysis || !image) throw Error('INPUT');
      return {images:[image],pageCount:pdf.numPages,analysis:networkView(analysis)};
    }
    return { pages: options.selectedPageText ? pages : passages(pages,question,page), images: image ? [image] : [], pageCount:pdf.numPages, analysis };
  } finally {
    signal?.removeEventListener('abort', close);
    await session.destroy().catch(() => {});
  }
}

export async function prepareCopilotFile(input: Input, headers: Record<string, string>, signal?: AbortSignal): Promise<Input> {
  const {url, assetId} = await requestFile(input, headers, signal);
  const part = await readSource(url, {page: input.page || 1, plan: input.task === 'plan', question: input.question || ''}, signal);
  return {...input, ...part, assetId};
}


export type PlanFrame = PlanPinLayer & {page:number;image:string};
export type FileReady = (assetId:string, layer:PlanPinLayer) => void;

export type PlanPreview = PlanPinLayer & {
  page: number; image: string; assetId: string;
  analysis?: PlanAnalysis;
  prepare: (request: Input) => Input;
};

// Hold the raw file only while this reader is mounted. A submitted question uses
// the exact raster shown in the preview and excerpts from that page alone.
export async function openPlan(input: Input, headers: Record<string,string>, signal: AbortSignal,
  onCatalog?: (data?: Catalog) => void, owner?:string, onFile?:FileReady, currentPdf?:()=>Promise<Blob|undefined>) {
  void import('pdfjs-dist/legacy/build/pdf.mjs').catch(() => undefined);
  const initialPage = input.page ?? 1;
  let local = currentPdf && input.task==='plan' && input.planId && owner && globalThis.crypto?.subtle &&
    !recentPages.hasSelection(owner,input,initialPage)
    ? beginLocalPlanRead<{part:FilePart;raster?:PlanRaster},{image:string;count:number}>(
      currentPdf,contentRevision,async (blob,localSignal,frame) => {
        let raster:PlanRaster|undefined;
        const part = await readBlob(blob,{plan:true,question:'',page:initialPage,selectedPageText:true,
          onImage:(image,count)=>frame({image,count}),onRaster:value=>{raster=value;}},localSignal);
        return {part,raster};
      },signal) : undefined;
  const selected = await requestFile(input,
    onCatalog ? {...headers,'X-BuildTrack-Plan-Catalog':'1'} : headers, signal).catch(error=>{local?.close();throw error;});
  const {url, assetId, planPins, planPinsPartial, catalog, renderVersion} = selected;
  signal.throwIfAborted();
  if (onCatalog && input.planId) {
    if (catalog === undefined) onCatalog();
    else if (isPlanCatalog(catalog,input.planId)) onCatalog(catalog);
    else { local?.close(); throw Error('UNAVAILABLE'); }
  }
  if (!assetId || !url.startsWith('https://')) { local?.close(); throw Error('INPUT'); }
  onFile?.(assetId,{planPins,planPinsPartial});
  let file:Blob|undefined;
  let version=renderVersion;
  let raster: PlanRaster | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let rasterSignal: AbortSignal | undefined;
  const clearRaster = () => {
    rasterSignal?.removeEventListener('abort', clearRaster);
    rasterSignal = undefined;
    clearTimeout(expiry);
    raster = undefined;
  };
  const retainRaster = (value:PlanRaster, pageSignal:AbortSignal) => {
    clearRaster();
    if (pageSignal.aborted || value.sheet.pixels.byteLength > 16_000_000) return;
    rasterSignal = pageSignal;
    pageSignal.addEventListener('abort', clearRaster, {once:true});
    raster = value;
    expiry = setTimeout(clearRaster, 45_000);
  };
  return async (page: number, signal: AbortSignal, onCount: (count: number) => void,
    onFrame?: (frame:PlanFrame)=>void, networkTrial=false): Promise<PlanPreview> => {
    signal.throwIfAborted();
    const candidate=local;
    local=undefined;
    let part: FilePart | undefined;
    try {
      if (!version && owner && input.task==='plan') {
        file ??= await download(url,signal);
        version=await contentRevision(file);
        signal.throwIfAborted();
      }
      const key=pageKey(owner,input,assetId,version,page);
      // Trial results are ephemeral and never share the ordinary page cache.
      part=networkTrial ? undefined : recentPages.get(key);
      if (part) {
        if (part.pageCount) onCount(part.pageCount);
      } else {
        const useLocal = candidate && page===initialPage && !networkTrial;
        if (useLocal) {
          file ??= await download(url,signal);
          signal.throwIfAborted();
          const verified = await candidate.use(file,renderVersion ? undefined : version as string|undefined,
            ({image,count})=>{
              if (!signal.aborted) {
                onCount(count);
                onFrame?.({page,image,planPins,planPinsPartial});
              }
            });
          signal.throwIfAborted();
          if (verified) {
            part=verified.part;
            if (verified.raster) retainRaster(verified.raster,signal);
          }
        }
        candidate?.close();
        if (!part) {
          const warm = file ? undefined : warmPlanReader();
          try {
            file ??= await download(url,signal);
            signal.throwIfAborted();
            part=await readBlob(file,{networkTrial,raster:networkTrial ? raster : undefined,
              onRaster:networkTrial ? undefined : value => retainRaster(value,signal),page,question:'',plan:true,selectedPageText:true,onCount,
              onImage:onFrame ? image=>onFrame({page,image,planPins,planPinsPartial}) : undefined},signal,warm);
          } finally { warm?.close(); }
        }
        signal.throwIfAborted();
        if (!networkTrial) recentPages.put(key,page,part);
      }
    } finally { candidate?.close(); }
    const {images,pages,pageCount,analysis}=part;
    const image = images?.[0];
    if (!image || !pageCount) throw Error('INPUT');
    return { page, image, assetId, analysis, planPins, planPinsPartial, prepare(request) {
      if (networkTrial) throw Error('INPUT');
      if (request.task !== 'plan' || request.planId !== input.planId || request.projectId !== input.projectId ||
          request.page !== page || request.lang !== input.lang) throw Error('INPUT');
      return { ...request, assetId, pageCount, analysis:forQuestion(analysis), images:[image], pages:passages(pages || [], request.question || '', page) };
    }};
  };
}

export type PlanDocument = Awaited<ReturnType<typeof openPlan>>;
