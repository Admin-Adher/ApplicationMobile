import type { PlanPin, Lang } from './contracts';

export type Point = { x:number; y:number }; // 0..100, rotated page, top left
export type FeatureKind = 'room'|'equipment'|'network'|'symbol'|'note'|'label';
export type PlanFeature = Point & {
  id:string; label:string; kind:FeatureKind;
  polygon?:Point[]; // room contour or network polyline
  axis?:true; // aligned grid bubble
  reference?:string; // server-only overlay, never a printed label
  candidate?:true; // tentative local outline awaiting a name
  confirmed?:boolean; // reserved for human feedback
};
export type PlanAnalysis = {
  width:number; height:number; // dimensions of displayed page in PDF points
  lines:[number,number,string][]; // centre x %, y %, text
  features:PlanFeature[];
  partial?:boolean;
  zones?:Point[][]; // preview-only; stripped before asking the model
};
export type ReviewAction = 'confirm'|'correct'|'reject'|'add'|'undo';
export type PlanReview = { action:ReviewAction; feature:PlanFeature };
export type PlanScope = {projectId:string;planId:string;page:number;assetId:string;lang:Lang};
export type PlanMemory = { references?:PlanFeature[]; revisions:PlanReview[]; version:number; metersPerWidth?:number };
export type MemoryRequest = (scope:PlanScope,signal:AbortSignal,change?:{version:number;review:PlanReview})=>Promise<PlanMemory>;
export type LocatedFeature = PlanFeature & { pins:number[]; area?:number; length?:number; room?:string };
export type PlanTools = {
  features:LocatedFeature[]; suggestions?:LocatedFeature[]; ready:boolean; busy:boolean; error?:string;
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
export function contains(p:Point,points:Point[]){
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
  const features:LocatedFeature[]=mergeFeatures([...analysis.features,...(memory.references||[]).filter(f=>!f.candidate)],memory.revisions).map(f=>({...f,pins:[]}));
  const rooms=features.filter(f=>f.kind==='room' && f.polygon && f.polygon.length>=3);
  const owner=(p:Point)=>{
    const matches=rooms.filter(room=>contains(p,room.polygon!));
    const reviewed=matches.filter(room=>room.confirmed);
    if(reviewed.length)return reviewed.length===1?reviewed[0]:undefined;
    if(matches.length!==1)return;
    const match=matches[0];
    // Integer pin coordinates can be rounded by half a percentage point on
    // either axis. Do not assign a projected room if that box hits a wall.
    if(match.reference && !clearOfWall(p,match.polygon!))return;
    return match;
  };
  for (const p of pins)owner(p)?.pins.push(p.number);
  for (const f of features){
    if(f.kind!=='room') f.room=owner(f)?.label;
    const points=f.polygon;
    if(f.reference || !points || points.length<2 || !memory.metersPerWidth || !(memory.metersPerWidth>0))continue;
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

// The WebView can return local suggestions to its native host. Neither
// platform forwards those contours to the question endpoint.
export function forQuestion(analysis?:PlanAnalysis) {
  if(!analysis?.zones)return analysis;
  const {width,height,features,lines,partial}=analysis;
  return {width,height,features,lines,partial};
}

// A pin with integer coordinates denotes a cell, not a survey point.
// Segment vs. cell clipping works for diagonal walls and concave corners.
function clearOfWall(p:Point, polygon:Point[]) {
  for(let i=0;i<polygon.length;i++){
    const a=polygon[i], b=polygon[(i+1)%polygon.length];
    let start=0, end=1;
    for(const axis of ['x','y'] as const){
      const offset=p[axis]-a[axis], delta=b[axis]-a[axis];
      if(!delta){ if(Math.abs(offset)<=.5)continue; start=2;break; }
      const t=offset/delta, radius=.5/Math.abs(delta);
      start=Math.max(start,t-radius);
      end=Math.min(end,t+radius);
    }
    if(start<=end)return false;
  }
  return true;
}

function overlaps(a:Point[],b:Point[]) {
  if(contains(a[0],b)||contains(b[0],a))return true;
  const side=(u:Point,v:Point,w:Point)=>(v.x-u.x)*(w.y-u.y)-(v.y-u.y)*(w.x-u.x);
  return a.some((p,i)=>{
    const q=a[(i+1)%a.length];
    return b.some((u,j)=>{
      const v=b[(j+1)%b.length];
      return Math.max(p.x,q.x)>=Math.min(u.x,v.x) && Math.max(u.x,v.x)>=Math.min(p.x,q.x)
        && Math.max(p.y,q.y)>=Math.min(u.y,v.y) && Math.max(u.y,v.y)>=Math.min(p.y,q.y)
        && side(p,q,u)*side(p,q,v)<=0 && side(u,v,p)*side(u,v,q)<=0;
    });
  });
}

// Never count a guessed outline as a detected room. The proposed contour
// is local to this sheet until the user supplies a name and saves it.
export function suggestZones(analysis:PlanAnalysis,memory:PlanMemory,features:LocatedFeature[],pins:PlanPin[],lang:Lang){
  const seen=new Set(memory.revisions.map(r=>r.feature.id));
  const rooms=features.filter(f=>f.kind==='room');
  const suggestions:LocatedFeature[]=[];
  const prefix=lang==='fr'?'Zone à nommer':lang==='en'?'Unnamed area':'Zona sin nombre';
  function add(feature:PlanFeature) {
    const poly=feature.polygon!;
    if(seen.has(feature.id)||rooms.some(f=>f.polygon?overlaps(poly,f.polygon):contains(f,poly))||
       suggestions.some(f=>overlaps(poly,f.polygon!)))return;
    const inside=pins.filter(p=>contains(p,poly));
    if(!feature.reference&&!inside.length)return;
    suggestions.push({...feature,candidate:true,pins:inside.map(p=>p.number)});
  }
  for(const f of memory.references||[])if(f.candidate&&f.polygon)add(f);
  for(const polygon of analysis.zones||[]){
    if(polygon.length<3)continue;
    const pin=pins.find(p=>contains(p,polygon));
    if(!pin)continue;
    const center=polygon.reduce((acc,p)=>({x:acc.x+p.x/polygon.length,y:acc.y+p.y/polygon.length}),{x:0,y:0});
    const {x,y}=contains(center,polygon)?center:pin;
    let key=5381;
    for(const p of polygon)for(const v of [p.x,p.y])key=(Math.imul(key,33)^Math.round(1000*v))>>>0;
    add({id:'zone-'+key.toString(36),kind:'room',label:prefix+' · #'+pin.number,x,y,polygon});
  }
  return suggestions;
}

// Keep the printed code and wording. Provide a local keyword on both
// clients so a French query also finds an English or Spanish plan tag.
const roomTerms=[
  ['Chambre','Bedroom','Habitación'],['Salle de bains','Bathroom','Baño'],
  ['Douche','Shower','Ducha'],['WC','Toilet','Inodoro'],
  ['Couloir','Corridor','Pasillo'],['Terrasse','Terrace','Terraza'],
  ['Passage','Connector','Conector'],['Cuisine','Kitchen','Cocina'],
  ['Vestiaire','Dressing room','Vestidor'],['Entrée','Entrance','Entrada'],
  ['Bureau','Office','Oficina'],['Réserve','Storage','Bodega'],
  ['Séjour','Living room','Sala'],['Escalier','Stairs','Escalera'],
  ['Jardin','Garden','Jardín'],['Salle à manger','Dining room','Comedor'],
];
const aliases=roomTerms.map(group=>group.map(fold));
export function roomTranslation(f:PlanFeature,lang:Lang){
  if(f.kind!=='room'||f.candidate)return '';
  const text=fold(f.label);
  const index=aliases.findIndex(group=>group.some(term=>text===term||text.startsWith(term+' ')));
  if(index<0)return '';
  const name=roomTerms[index][lang==='fr'?0:lang==='en'?1:2];
  return text.startsWith(fold(name))?'':name;
}

export function matchesPlanFeature(f:PlanFeature,lang:Lang,query:string){
  const words=fold(query).replace(/\bdormitorios?\b/g,'habitacion').replace(/\bchambres\b/g,'chambre').split(' ');
  const key=fold(f.label+' '+roomTranslation(f,lang));
  return words.every(w=>key.includes(w));
}
