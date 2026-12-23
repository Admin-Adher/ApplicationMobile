import type { PlanPin, Lang } from './contracts';

export type Point = { x:number; y:number }; // 0..100, rotated page, top left
export type FeatureKind = 'room'|'equipment'|'network'|'symbol'|'note'|'label';
export type PlanFeature = Point & {
  id:string; label:string; kind:FeatureKind;
  polygon?:Point[]; // room contour or network polyline
  confirmed?:boolean; // reserved for human feedback
};
export type PlanAnalysis = {
  width:number; height:number; // dimensions of displayed page in PDF points
  lines:[number,number,string][]; // centre x %, y %, text
  features:PlanFeature[];
  partial?:boolean;
};
export type ReviewAction = 'confirm'|'correct'|'reject'|'add'|'undo';
export type PlanReview = { action:ReviewAction; feature:PlanFeature };
export type PlanScope = {projectId:string;planId:string;page:number;assetId:string;lang:Lang};
export type PlanMemory = { revisions:PlanReview[]; version:number; metersPerWidth?:number };
export type MemoryRequest = (scope:PlanScope,signal:AbortSignal,change?:{version:number;review:PlanReview})=>Promise<PlanMemory>;
export type LocatedFeature = PlanFeature & { pins:number[]; area?:number; length?:number; room?:string };
export type PlanTools = {
  features:LocatedFeature[]; ready:boolean; busy:boolean; error?:string;
  canUndo:boolean; calibrated:boolean; save:(review:PlanReview)=>Promise<boolean>; reload:()=>void;
};

import { fold } from './retrieval';

export function featureName(kind:FeatureKind,lang:Lang):string {
  const names={
    room:['Pièce','Room','Estancia'],equipment:['Équipement','Equipment','Equipo'],
    network:['Réseau','Network','Red'],symbol:['Bulle','Callout','Burbuja'],
    note:['Note','Note','Nota'],label:['Libellé','Label','Etiqueta'],
  };
  return names[kind][lang==='fr'?0:lang==='en'?1:2];
}

export function mergeFeatures(features:PlanFeature[], revisions:PlanReview[]) {
  const map=new Map(features.map(f=>[f.id,f]));
  for(const {feature,action} of revisions){
    if(action==='reject')map.delete(feature.id);
    else if(action!=='undo')map.set(feature.id,{...feature,confirmed:true});
  }
  return [...map.values()];
}

// A boundary shared by two rooms is ambiguous. Never attribute a pin twice.
function contains(p:Point,points:Point[]){
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    const cross=(p.x-a.x)*(b.y-a.y)-(p.y-a.y)*(b.x-a.x);
    if(Math.abs(cross)<1e-8 && (p.x-a.x)*(p.x-b.x)<=0 && (p.y-a.y)*(p.y-b.y)<=0)return true;
    if((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
  }
  return inside;
}

export function locate(analysis:PlanAnalysis,memory:PlanMemory,pins:PlanPin[]):LocatedFeature[]{
  const features:LocatedFeature[]=mergeFeatures(analysis.features,memory.revisions).map(f=>({...f,pins:[]}));
  const rooms=features.filter(f=>f.kind==='room' && f.polygon && f.polygon.length>=3);
  const owner=(p:Point)=>{
    const matches=rooms.filter(room=>contains(p,room.polygon!));
    const reviewed=matches.filter(room=>room.confirmed);
    if(reviewed.length)return reviewed.length===1?reviewed[0]:undefined;
    return matches.length===1?matches[0]:undefined;
  };
  for (const p of pins)owner(p)?.pins.push(p.number);
  for (const f of features){
    if(f.kind!=='room') f.room=owner(f)?.label;
    const points=f.polygon;
    if(!points || points.length<2 || !memory.metersPerWidth || !(memory.metersPerWidth>0))continue;
    const sx=memory.metersPerWidth/100,sy=sx*analysis.height/analysis.width;
    let doubleArea=0,length=0;
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length];
      doubleArea+=(a.x*b.y-b.x*a.y);
      if(f.kind==='room' || i+1<points.length)length+=Math.hypot((a.x-b.x)*sx,(a.y-b.y)*sy);
    }
    if(f.kind==='room' && points.length>=3 && doubleArea) f.area=Math.abs(doubleArea)*sx*sy/2;
    if(length && (f.kind==='room'||f.kind==='network'))f.length=length;
  }
  return features;
}

export function comparePlans(left:PlanFeature[],right:PlanFeature[]){
  const key=(f:PlanFeature)=>f.kind+'|'+fold(f.label);
  const unmatched=new Set(right), removed:PlanFeature[]=[],moved:{from:PlanFeature;to:PlanFeature}[]=[];
  const groups=new Map<string,PlanFeature[]>();
  for (const f of right){
    const group=groups.get(key(f))||[];
    group.push(f);
    groups.set(key(f),group);
  }
  let common=0;
  // Match exact positions before pairing repeated references by proximity.
  const sorted=left.slice().sort((a,b)=>Number(exact(b))-Number(exact(a)));
  function exact(f:PlanFeature){return groups.get(key(f))?.some(r=>r.x===f.x&&r.y===f.y)??false;}
  for (const from of sorted){
    let best=Infinity,to:PlanFeature|undefined;
    for(const r of groups.get(key(from))||[]){
      if(!unmatched.has(r))continue;
      const d=Math.hypot(from.x-r.x,from.y-r.y);
      if(d<best){best=d;to=r;}
    }
    if(!to){removed.push(from);continue;}
    unmatched.delete(to);
    if(best>0.5)moved.push({from,to});
    else common++;
  }
  return {added:[...unmatched],removed,common,moved};
}
