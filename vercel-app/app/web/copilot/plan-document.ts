import { isPlanCatalog } from '../../../../lib/copilot/catalog';
import type { Catalog, Input } from '../../../../lib/copilot/contracts';
import { initialReviews, type InitialReviews } from '../../../../lib/copilot/plan-initial-reviews';
import { forQuestion, type PlanAnalysis } from '../../../../lib/copilot/plan-intelligence';
import type { PlanPinLayer } from '../../../../lib/copilot/planPinView';
import { preparedPart } from '../../../../lib/copilot/prepared-plan';
import { passages } from '../../../../lib/copilot/retrieval';
import { requestFile, requestPlanFile } from './plan-file-client';

export type PlanFile = Awaited<ReturnType<typeof requestFile>>;
export type PlanFrame = PlanPinLayer & {page:number;image:string};
export type FileReady = (assetId:string, layer:PlanPinLayer, reviews?:InitialReviews) => void;
export type PlanPreview = PlanFrame & {
  assetId: string;
  analysis?: PlanAnalysis;
  prepare: (request: Input) => Input;
};
export type PlanDocument = (page:number, signal:AbortSignal, onCount:(count:number)=>void,
  onFrame?:(frame:PlanFrame)=>void, networkTrial?:boolean)=>Promise<PlanPreview>;

// Only send the displayed image and bounded excerpts when the user asks.
// Pins, revisions and locally suggested outlines never enter these fields.
export function presentPlan(part:Pick<Input,'images'|'pages'|'pageCount'|'analysis'>, input:Input,
  page:number, assetId:string, {planPins,planPinsPartial}:PlanPinLayer, networkTrial=false):PlanPreview {
  const {images,pages,pageCount,analysis}=part;
  const image = images?.[0];
  if (!image || !pageCount) throw Error('INPUT');
  return { page, image, assetId, analysis, planPins, planPinsPartial, prepare(request) {
    if (networkTrial || request.task !== 'plan' || request.planId !== input.planId ||
        request.projectId !== input.projectId || request.page !== page || request.lang !== input.lang) throw Error('INPUT');
    return { ...request, assetId, pageCount, analysis:forQuestion(analysis), images:[image],
      pages:passages(pages || [], request.question || '', page) };
  }};
}

async function decodes(src:string) {
  if (typeof Image === 'undefined' || !Image.prototype.decode) return true;
  try {
    const image=new Image();
    image.src=src;
    await image.decode();
    return image.naturalWidth>0 && image.naturalHeight>0;
  } catch { return false; }
}

// The precomputed page belongs only to this mounted, freshly authorized
// document. Do not warm the PDF renderer or fetch the original on this path.
export async function openPlan(input:Input,headers:Record<string,string>,signal:AbortSignal,
  onCatalog?:(data?:Catalog)=>void,owner?:string,onFile?:FileReady,currentPdf?:()=>Promise<Blob|undefined>,
  refreshHeaders?:()=>Promise<Record<string,string>>,mode?:'comparison'):Promise<PlanDocument> {
  const initialPage=input.page ?? 1;
  signal.throwIfAborted();
  const selected=await requestPlanFile(input,headers,signal,!!onCatalog,mode);
  signal.throwIfAborted();
  const {url,assetId,planPins,planPinsPartial,catalog,renderVersion}=selected;
  if (!assetId || !url.startsWith('https://')) throw Error('INPUT');
  if (onCatalog && input.planId) {
    if (catalog === undefined) onCatalog();
    else if (isPlanCatalog(catalog,input.planId)) onCatalog(catalog);
    else throw Error('UNAVAILABLE');
  }
  signal.throwIfAborted();
  const reviews=owner && input.planId ? initialReviews(owner,{
    projectId:input.projectId,planId:input.planId,assetId,lang:input.lang,page:initialPage,
  }, selected.reviews) : undefined;
  onFile?.(assetId,{planPins,planPinsPartial},reviews);
  signal.throwIfAborted();
  const part=owner && input.planId && input.task==='plan' && initialPage===1
    ? preparedPart(selected.prepared,input.planId,assetId,initialPage) : undefined;
  if (!part || !part.images?.[0] || !part.pageCount || !await decodes(part.images[0])) {
    signal.throwIfAborted();
    const {originalPlan}=await import('./read-file');
    signal.throwIfAborted();
    return originalPlan(input,selected,signal,owner,currentPdf);
  }
  signal.throwIfAborted();
  const count=part.pageCount;
  let original:PlanDocument|undefined;
  return async (page,control,onCount,onFrame,trial=false)=>{
    control.throwIfAborted();
    if (page===1 && !trial) {
      onCount(count);
      control.throwIfAborted();
      return presentPlan(part,input,page,assetId,{planPins,planPinsPartial});
    }
    // A user can stay on page one longer than the signed link lifetime.
    // Obtain a fresh link before a later raw read and reject replacements.
    if (!original) {
      const current=refreshHeaders ? await refreshHeaders() : headers;
      control.throwIfAborted();
      const [next,{originalPlan}]=await Promise.all([
        requestFile(input,current,control),import('./read-file'),
      ]);
      control.throwIfAborted();
      if (next.assetId!==assetId || next.renderVersion!==renderVersion) throw Error('FORBIDDEN');
      if (!next.url.startsWith('https://')) throw Error('INPUT');
      original=originalPlan(input,next,control,owner);
    }
    return original(page,control,onCount,onFrame,trial);
  };
}
