import type { FeatureKind, PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';

export const categories: FeatureKind[] = ['room', 'equipment', 'network', 'symbol', 'note', 'label'];
export type DraftFeature = { action:'add'|'correct'; feature:PlanFeature; placed:boolean; tracing?:boolean };

export function onPage(point:Point) {
  return [point.x,point.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100);
}

export function pagePosition(frame:Pick<DOMRect,'width'|'height'|'left'|'top'>, x:number, y:number) {
  const point = {x:(x - frame.left) * 100 / frame.width, y:(y - frame.top) * 100 / frame.height};
  return onPage(point) ? point : undefined;
}

// Never send derived issue links, calibration estimates or a client-side approval flag.
export function reviewFeature({id,label,kind,x,y,polygon}:PlanFeature):PlanFeature {
  return {id,label:label.trim(),kind,x,y,...(polygon?.length ? {polygon} : {})};
}

export function moveDraft(draft:DraftFeature, position:Point) {
  const {feature, tracing} = draft;
  if (!onPage(position)) return draft;
  if (tracing && (feature.polygon?.length ?? 0) >= 128) return draft;
  if (!tracing) {
    // Relocating a label cannot authenticate a contour at the old location.
    return {...draft, placed:true, feature:{...feature,...position,polygon:undefined}};
  }
  const polygon = [...(feature.polygon || []),position];
  const center = polygon.reduce((p,v) => ({x:p.x + v.x/polygon.length, y:p.y + v.y/polygon.length}),{x:0,y:0});
  return {...draft, placed:polygon.length >= (feature.kind === 'room' ? 3 : 2), feature:{...feature,...center,polygon}};
}

export function searchText(text:string) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
}
