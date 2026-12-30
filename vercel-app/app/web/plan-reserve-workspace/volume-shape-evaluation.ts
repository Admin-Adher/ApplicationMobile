import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanFeature } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { ShapeSample } from './volume-shape-store';
import { shapeExamples,shapeMatcher,shapeSignature } from './volume-shape-signatures';
import { recoverShapes } from './volume-shape-recovery';

export type Work={sheet:SheetPixels;level:VolumeLevel;rooms:PlanFeature[];training:ShapeSample[];locked:boolean};
export function evaluateShapes({sheet,level,rooms,training,locked}:Work){
  const examples=shapeExamples(sheet,level);
  const {matches,enabled}=shapeMatcher(training);
  const matched=examples.filter(x=>matches(x.sample.kind,x.sample.values)).length;
  const added=enabled.size&&!locked
    ?recoverShapes(sheet,level,rooms,(kind,q)=>matches(kind,shapeSignature(sheet,q)),enabled).added:[];
  return {examples,matched,added};
}
export type Evaluation=ReturnType<typeof evaluateShapes>;

// Only measured geometry goes to the same-origin background thread.
// Strip all callbacks, labels, URLs, review histories and plan pins.
export function workFor(sheet:SheetPixels,source:VolumeLevel,rooms:PlanFeature[],training:ShapeSample[]):Work{
  const local=rooms.map(({kind,polygon,axis,reference})=>({id:'',x:0,y:0,kind,polygon,axis,reference:reference?"ref":undefined,label:''}));
  const level:VolumeLevel={...source,id:'',label:'',rooms:[],pins:[],texture:undefined,quality:undefined};
  return {sheet,level,rooms:local,training,locked:!!source.quality?.review?.vote||!!source.quality?.report.remaining};
}
