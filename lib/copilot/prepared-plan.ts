import { usableRaster } from './plan-page-cache';
import type { PlanAnalysis } from './plan-intelligence';
import type { PageText } from './retrieval';

export type PreparedPart = { images:[string]; pages:PageText[]; pageCount:number; analysis:PlanAnalysis };
export type PreparedPlan = { version:1; planId:string; assetId:string; page:1; part:PreparedPart };

const object = (v:unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const coordinate = (v:unknown) => typeof v==='number' && v>=0 && v<=100;
const point = (p:unknown) => object(p) && coordinate(p.x) && coordinate(p.y);
const kinds = new Set(['room','equipment','network','symbol','note','label']);

// Only for the base drawing returned with the current authorized file.
// Do not carry corrections, pins or permission data across openings.
export function preparedPart(data:unknown, planId:string, assetId:string, page:number): PreparedPart | undefined {
  if (!planId || !assetId || page!==1 || !object(data) || data.page!==1 || data.version!==1 ||
      data.planId!==planId || data.assetId!==assetId || !object(data.part)) return;
  const {images,pages,pageCount,analysis:a}=data.part;
  if (!Array.isArray(images) || images.length!==1 || typeof pageCount!=='number' ||
      !usableRaster(images[0],page,pageCount) || !Array.isArray(pages) || pages.length>1 ||
      !pages.every(p=>p?.page===page && typeof p.text==='string' && p.text.length<=120000) ||
      !object(a) || typeof a.width!=='number' || typeof a.height!=='number' ||
      !(a.width>0 && a.height>0 && a.width<1e7 && a.height<1e7) ||
      !Array.isArray(a.lines) || a.lines.length>3500 || !a.lines.every(l=>Array.isArray(l) &&
        coordinate(l[0]) && coordinate(l[1]) && typeof l[2]==='string') ||
      !Array.isArray(a.features) || a.features.length>600 ||
      !a.features.every(f=>point(f) && typeof f.id==='string' && typeof f.label==='string' &&
        kinds.has(f.kind) && !f.confirmed && !f.learned && !f.reference &&
        (f.polygon===undefined || (Array.isArray(f.polygon) && f.polygon.length<=256 && f.polygon.every(point))))) return;
  return {images:[images[0]],pages,pageCount,analysis:a as PlanAnalysis};
}
