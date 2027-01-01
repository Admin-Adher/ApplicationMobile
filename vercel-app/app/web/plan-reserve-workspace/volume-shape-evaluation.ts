import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { variantsFor } from '../../../lib/volume-shape-kinds';
import type { ShapeSample } from './volume-shape-store';
import { shapeExamples,shapeMatcher,shapeSignature } from './volume-shape-signatures';
import { longBedsides } from './volume-long-bedsides';
import { recoverShapes } from './volume-shape-recovery';

type Examples=ReturnType<typeof shapeExamples>;
export type Work={sheet:SheetPixels;level:VolumeLevel;rooms:PlanFeature[];training:ShapeSample[];locked:boolean;examples?:Examples};
export function evaluateShapes({sheet,level,rooms,training,locked,examples=shapeExamples(sheet,level)}:Work){
  const {matches,enabled}=shapeMatcher(training);
  const known:number[]=[];
  const variants=examples.map(({sample},index)=>{
    const detail=enabled.size?variantsFor(sample.kind).find(k=>matches(k,sample.values)):undefined;
    if(detail||matches(sample.kind,sample.values))known.push(index);
    return detail;
  });
  type Extension={kind:'nightstands';quad:Point[];top:Point[];index:number};
  const added:(ReturnType<typeof recoverShapes>['added'][number]|Extension)[]=enabled.size&&!locked
    ?recoverShapes(sheet,level,rooms,(kind,q)=>matches(kind,shapeSignature(sheet,q)),enabled).added:[];
  if(!locked&&!added.length&&enabled.has('nightstands')){
    const next=longBedsides(sheet,level,q=>matches('nightstands',shapeSignature(sheet,q)));
    if(next!==level){
      let slot=level.bedsideShelves?.length??0;
      for(const [index,quad] of next.nightstands!.entries())if(quad!==level.nightstands![index]){
        added.push({kind:'nightstands',quad,index,top:next.bedsideShelves![slot++]});
      }
    }
  }
  return {examples,matched:known.length,known,variants,added};
}
export type Evaluation=ReturnType<typeof evaluateShapes>;

// Only measured geometry goes to the same-origin background thread.
// Strip all callbacks, labels, URLs, review histories and plan pins.
export function workFor(sheet:SheetPixels,source:VolumeLevel,rooms:PlanFeature[],training:ShapeSample[]):Work{
  const local=rooms.map(({kind,polygon,axis,reference})=>({id:'',x:0,y:0,kind,polygon,axis,reference:reference?"ref":undefined,label:''}));
  const level:VolumeLevel={...source,id:'',label:'',rooms:[],pins:[],texture:undefined,quality:undefined};
  return {sheet,level,rooms:local,training,locked:!!source.quality?.review?.vote||!!source.quality?.report.remaining};
}

// Apply to a fresh display copy only. Extending an existing cabinet
// must preserve selection indices and must not add another nightstand.
export function applyShapeAdditions(copy:VolumeLevel,added:Evaluation['added']){
  for(const item of added){
    if(item.kind==='islands')copy.kitchens=[...copy.kitchens??[],item.kitchen];
    else if(item.kind==='nightstands'){
      copy.nightstands=copy.nightstands!.map((q,i)=>i===item.index?item.quad:q);
      copy.bedsideShelves=[...copy.bedsideShelves??[],item.top];
    }else copy[item.kind]=[...copy[item.kind]??[],item.quad];
  }
}
