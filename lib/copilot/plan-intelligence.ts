import { matchesTechnicalLabel } from './plan-technical-labels';
import { analogy } from './plan-analogy';
import { roomCategory, learnedName, recognizeRoom, type RoomExample, type LocalTexture } from './plan-learning';
import type { PlanPin, Lang } from './contracts';

export type Point = { x:number; y:number }; // 0..100, rotated page, top left
export type FeatureKind = 'room'|'equipment'|'network'|'symbol'|'note'|'label';
export type PlanFeature = Point & {
  id:string; label:string; kind:FeatureKind;
  polygon?:Point[]; // room contour or network polyline
  originalPoint?:Point; // guards re-centred labels, including those without a contour
  inferred?:true; // function hypothesized from the drawing, never a printed name
  originalPolygon?:Point[]; // verified same-sheet adjustment, server only
  axis?:true; // aligned grid bubble
  axisTip?:Point; // observed end of a short printed stroke
  axisEnds?:Point[]; // presentation only, never persisted or submitted as a contour
  reference?:string; // server-only overlay, never a printed label
  candidate?:true; // tentative local outline awaiting a name
  learned?:true; // personal suggestion, never a confirmation
  teach?:true; // local editing state for a personally approved example
  confirmed?:boolean; // reserved for human feedback
};
export type Interior = Point & {
  fragment?:true; // retain the original shape for registration, never suggest a room
  sharedFor?:[string,string]; // local review of a frame around two printed desk leaders
  outlineFor?:string; // optional local proposal around one unconfirmed, unnumbered text anchor
  polygon?:Point[];
  supplement?:true;
  terrace?:true;
  wet?:true;
  sanitary?:true;
  clue:'bed'|'beds'|'bath'|'wc'|'wash'|'annex'|'lobby'|'door'|'closed';
};
export type SlabSector = Point & {polygon:Point[];kind:'slope'|'level'};
export type CodedOutline = {source:string;polygon:Point[]};
export type PlanAnalysis = {
  ink?:import('./plan-ink-types').InkMark[]; // Local registration of printed codes
  connections?:import('./plan-connectivity').Connection[]; // local geometric hypotheses only
  codedOutlines?:CodedOutline[]; // review only, never a printed boundary
  slab?:SlabSector[]; // non-assignable, local technical review layer
  openBays?:{source:string;polygon:Point[]}[]; // an open recess, not the footprint of the entire room
  underlay?:Point[][]; // screened linework, kept apart from registration evidence
  texture?:LocalTexture; // strictly local, never forwarded to the model
  interiors?:Interior[]; // local, never part of a printed feature or a question
  width:number; height:number; // dimensions of displayed page in PDF points
  lines:[number,number,string][]; // centre x %, y %, text
  features:PlanFeature[];
  partial?:boolean;
  zones?:Point[][]; // preview-only; stripped before asking the model
};
export type ReviewAction = 'confirm'|'correct'|'reject'|'add'|'undo'|'link'|'unlink';
export type PinIdentity = Point & {id:string;number:number};
export type PlanReview = { action:ReviewAction; feature:PlanFeature; example?:RoomExample; pin?:PinIdentity };
export type PlanScope = {projectId:string;planId:string;page:number;assetId:string;lang:Lang;pinLinks?:true;roomExamples?:true};
export type PlanMemory = { examples?:RoomExample[][]; references?:PlanFeature[]; revisions:PlanReview[]; version:number; metersPerWidth?:number };
export type MemoryRequest = (scope:PlanScope,signal:AbortSignal,change?:{version:number;review:PlanReview})=>Promise<PlanMemory>;
export type LocatedFeature = PlanFeature & { pins:number[]; area?:number; length?:number; room?:string };
export type PinRoom = {
  pin:PlanPin; room?:LocatedFeature; manual:boolean; candidates:LocatedFeature[];
  suggested?:LocatedFeature; sector?:LocatedFeature; sectors?:LocatedFeature[];
};
export type PlanTools = {
  pinRooms?:PinRoom[]; bindPin?:(pin:PlanPin,room?:LocatedFeature)=>Promise<boolean>;
  features:LocatedFeature[]; suggestions?:LocatedFeature[]; ready:boolean; busy:boolean; error?:string;
  exampleName?:(feature:PlanFeature)=>string|undefined;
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
  for(const {feature,action,example} of revisions){
    if(action==='link'||action==='unlink')continue;
    if(action==='reject')map.delete(feature.id);
    else if(action!=='undo') {
      // The review schema stores symbols, not the derived grid flag. A
      // confirmation or label edit must not turn a grid marker into a callout.
      const previous=map.get(feature.id);
      const axis=feature.kind==='symbol' && previous?.axis;
      const tip=axis && previous?.x===feature.x && previous.y===feature.y && previous.axisTip;
      map.set(feature.id,{...feature,confirmed:true,...(axis?{axis:true as const}:{}),...(tip?{axisTip:tip}:{}),...(example?{teach:true as const}:{})});
    }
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

// A broad-phase rejection only. Keep the precise tests for touching edges,
// concave outlines and rounded pin positions. Never retain geometry between reads.
function bounds(points:Point[]){
  let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
  for(const p of points){
    l=Math.min(l,p.x); r=Math.max(r,p.x);
    t=Math.min(t,p.y); b=Math.max(b,p.y);
  }
  return {l,r,t,b};
}
function outside(p:Point,box:ReturnType<typeof bounds>,margin=0){
  const gap=margin+1e-8;
  return p.x<box.l-gap||p.x>box.r+gap||p.y<box.t-gap||p.y>box.b+gap;
}

// Legacy integer percentages describe a cell one percent wide. New
// placements store thousandths. When both happen to be integers keep
// the larger envelope, since existing positions have no precision tag.
export function pinRange(pin:Point){
  return Number.isInteger(pin.x)&&Number.isInteger(pin.y) ? .5 : .0005;
}

// Registered areas can touch at partitions. A personal change always
// takes precedence, including dismissal of an unnamed area.
function pendingAreas(memory:PlanMemory,features:LocatedFeature[]) {
  const changed=new Set(memory.revisions.filter(r=>!r.pin).map(r=>r.feature.id));
  const edits=features.filter(f=>f.confirmed && f.kind==='room' && f.polygon?.length);
  return (memory.references??[]).filter(f=>f.candidate && f.polygon && f.polygon.length>=3 &&
    !changed.has(f.id) && !edits.some(other=>overlaps(other.polygon!,f.polygon!)));
}

export function sectorSummary(item:PinRoom,lang:Lang){
  const areas=item.sectors??(item.sector?[item.sector]:[]);
  if(!areas.length)return '';
  const variants=areas.length>1 ? ['Zones possibles','Possible areas','Zonas posibles']
    :areas[0].inferred ? ['Usage supposé','Inferred use','Uso supuesto']
    :['Zone à vérifier','Area to check','Zona por verificar'];
  return variants[lang==='fr'?0:lang==='en'?1:2]+' · '+areas.map(f=>f.label).join(' / ');
}

// Pin decisions are separate from room corrections. Never transfer one
// to a reused number, a moved pin or a room subsequently redrawn.
export function roomMembership(features:LocatedFeature[],memory:PlanMemory,pins:PlanPin[],aspect=1):PinRoom[]{
  if(!pins.length)return [];
  const rooms=features.filter(f=>f.kind==='room' && !f.candidate && (f.polygon?.length||0)>=3)
    .map(room=>({room,box:bounds(room.polygon!)}));
  const links=new Map<string,{room:string;pin:PinIdentity;index:number}>();
  const edited=new Map<string,number>();
  const prior=new Map<string,PlanReview>();
  memory.revisions.forEach((review,index)=>{
    const {action,pin,feature}=review;
    if(action==='link' && pin)links.set(pin.id,{room:feature.id,pin,index});
    else if(action==='unlink' && pin)links.delete(pin.id);
    else {
      const previous=prior.get(feature.id);
      // Opting in or out alone must not undo a manual pin assignment.
      const unchanged=action==='correct' && previous && previous.action!=='reject' &&
        (previous.example||review.example) && feature.kind==='room' && previous.feature.kind==='room' &&
        previous.feature.label===feature.label && previous.feature.x===feature.x && previous.feature.y===feature.y &&
        feature.polygon && previous.feature.polygon && sameRing(feature.polygon,previous.feature.polygon);
      if(!unchanged&&(action==='correct'||action==='add'||action==='reject'))edited.set(feature.id,index);
      prior.set(feature.id,review);
    }
  });
  const distance=(p:Point,poly:Point[])=>{
    let d=Infinity;
    for(let i=0;i<poly.length;i++){
      const a=poly[i],b=poly[(i+1)%poly.length];
      const dx=b.x-a.x,dy=(b.y-a.y)*aspect,x=p.x-a.x,y=(p.y-a.y)*aspect;
      const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy||1)));
      d=Math.min(d,Math.hypot(x-dx*t,y-dy*t));
    }
    return d;
  };
  const areas=pendingAreas(memory,features);
  return pins.map(pin=>{
    const candidates:LocatedFeature[]=[],centers:LocatedFeature[]=[];
    const near=new Map<LocatedFeature,number>();
    const range=pinRange(pin);
    // A detail overlay retains its own registration tolerance even when
    // the pin itself was saved with sub-percent precision.
    const margin=(f:LocatedFeature)=>f.reference&&!f.confirmed ? .5 : range;
    for(const {room:f,box} of rooms){
      if(outside(pin,box,margin(f)+.2))continue;
      const polygon=f.polygon!;
      if(contains(pin,polygon)){
        centers.push(f);candidates.push(f);near.set(f,-1);
      }else if(!clearOfWall(pin,polygon,margin(f)+.2)){
        // A small gap can represent the thickness of a partition.
        // Nearby geometry is for the review list only.
        candidates.push(f);near.set(f,distance(pin,polygon));
      }
    }
    candidates.sort((a,b)=>near.get(a)!-near.get(b)!);
    const link=pin.id?links.get(pin.id):undefined;
    if(link && link.pin.number===pin.number && link.pin.x===pin.x && link.pin.y===pin.y &&
       (edited.get(link.room)??-1)<link.index){
      const room=candidates.find(f=>f.id===link.room);
      if(room)return {pin,room,manual:true,candidates};
    }
    const reviewed=centers.filter(f=>f.confirmed);
    const possible=reviewed.length?reviewed:centers;
    const one=possible.length===1?possible[0]:undefined;
    const clear=one && clearOfWall(pin,one.polygon!,margin(one)) &&
      !candidates.some(f=>f!==one && (!one.confirmed||f.confirmed) &&
        (centers.includes(f)||!clearOfWall(pin,f.polygon!,margin(f))));
    // A rounded position may straddle more than one area even if its
    // displayed centre lies squarely in one of them. Do not select a winner.
    const sectors=clear?[]:areas.filter(f=>contains(pin,f.polygon!)||!clearOfWall(pin,f.polygon!,range))
      .map(f=>({...f,pins:[pin.number]}));
    const sector=sectors.length===1?sectors[0]:undefined;
    return {pin,sector,sectors,room:clear?one:undefined,suggested:clear?undefined:one,manual:false,candidates};
  });
}

export function locate(analysis:PlanAnalysis,memory:PlanMemory,pins:PlanPin[]):LocatedFeature[]{
  return locateWithPins(analysis,memory,pins).features;
}

// A closed path can be emitted from any vertex and in either winding.
// Never accept a shifted wall, removed corner or changed vertex count.
function sameRing(points:Point[],original:Point[]){
  if(points.length!==original.length)return false;
  if(!points.length)return true;
  const n=points.length;
  const same=(a:Point,b:Point)=>Math.abs(a.x-b.x)<.00001 && Math.abs(a.y-b.y)<.00001;
  return original.some((start,k)=>same(points[0],start) &&
    (points.every((p,i)=>same(p,original[(k+i)%n])) ||
     points.every((p,i)=>same(p,original[(k+n-i)%n]))));
}

// A geometric correction on the same asset must match the original label,
// identifier and contour. Never resurrect a missing feature or silently
// overwrite a more recent extraction or a user's own edits.
function sheetFeatures(analysis:PlanAnalysis,memory:PlanMemory){
  const overlays=memory.references??[];
  const corrections=new Map(overlays.filter(f=>f.originalPolygon).map(f=>[f.id,f]));
  const features=analysis.features.map(f=>{
    const fix=corrections.get(f.id);
    const original=fix?.originalPolygon;
    const points=f.polygon??[];
    if(!fix||!original||fix.candidate||f.kind!=='room'||fix.kind!==f.kind||f.label!==fix.label||
       points.length!==original.length)return f;
    const source=fix.originalPoint;
    if(!source&&(!original.length||!fix.polygon))return f;
    if(source&&(source.x!==f.x||source.y!==f.y))return f;
    if(!sameRing(points,original))return f;
    if(!source)return {...f,polygon:fix.polygon};
    if(fix.polygon && (fix.polygon.length<3||!contains(fix,fix.polygon)))return f;
    return {...f,x:fix.x,y:fix.y,polygon:fix.polygon};
  });
  return [...features,...overlays.filter(f=>!f.candidate&&!f.originalPolygon)];
}

// The comparison sheet needs the same approved overlays, edits and geometry
// as the primary drawing, but has no room, pin or measurement panel.
export function comparisonFeatures(analysis:PlanAnalysis,memory:PlanMemory):LocatedFeature[]{
  return mergeFeatures(sheetFeatures(analysis,memory),memory.revisions).map(f=>({...f,pins:[]}));
}

export function locateWithPins(analysis:PlanAnalysis,memory:PlanMemory,pins:PlanPin[]){
  const features=comparisonFeatures(analysis,memory);
  const rooms=features.filter(f=>f.kind==='room' && f.polygon && f.polygon.length>=3)
    .map(room=>({room,box:bounds(room.polygon!)}));
  const owner=(p:Point)=>{
    const matches=rooms.filter(({room,box})=>!outside(p,box)&&contains(p,room.polygon!));
    const reviewed=matches.filter(({room})=>room.confirmed);
    if(reviewed.length)return reviewed.length===1?reviewed[0].room:undefined;
    return matches.length===1?matches[0].room:undefined;
  };
  const pinRooms=roomMembership(features,memory,pins,analysis.height/analysis.width);
  for(const entry of pinRooms)
    entry.room?.pins.push(entry.pin.number);
  for (const f of features){
    if(f.kind!=='room' && !f.axis) f.room=owner(f)?.label;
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
  return {features,pinRooms};
}

export function comparePlans(left:PlanFeature[],right:PlanFeature[]){
  const key=(f:PlanFeature)=>f.kind+'|'+fold(f.label);
  // Grid markers repeat on opposite margins and move with the crop. They
  // are alignment references, never construction changes.
  const comparableRight=right.filter(f=>!f.axis);
  const unmatched=new Set(comparableRight), removed:PlanFeature[]=[],moved:{from:PlanFeature;to:PlanFeature}[]=[];
  const groups=new Map<string,PlanFeature[]>();
  for (const f of comparableRight){
    const id=key(f);
    const group=groups.get(id)||[];
    group.push(f);
    groups.set(id,group);
  }
  let common=0;
  // Match exact positions before pairing repeated references by proximity.
  // A stable partition preserves tie order and folds each label only once.
  type Pair={from:PlanFeature;group:PlanFeature[]};
  const aligned:Pair[]=[],other:Pair[]=[];
  for(const from of left){
    if(from.axis)continue;
    const group=groups.get(key(from))??[];
    const exact=group.some(r=>r.x===from.x&&r.y===from.y);
    (exact?aligned:other).push({from,group});
  }
  for(const {from,group} of [...aligned,...other]){
    let best=Infinity,to:PlanFeature|undefined;
    for(const r of group){
      if(!unmatched.has(r))continue;
      const d=Math.hypot(from.x-r.x,from.y-r.y);
      if(d<best){best=d;to=r;if(!d)break;}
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
  if(!analysis)return;
  const guides=analysis.features.some(f=>f.axisTip||f.axisEnds);
  if(!analysis.ink&&!analysis.connections&&!guides&&!analysis.zones&&!analysis.interiors&&!analysis.texture&&!analysis.underlay&&!analysis.openBays&&!analysis.slab&&!analysis.codedOutlines)return analysis;
  const {width,height,features,lines,partial}=analysis;
  const printed=guides ? features.map(f=>{
    if(!f.axisTip && !f.axisEnds)return f;
    const copy={...f};
    delete copy.axisEnds;
    delete copy.axisTip;
    return copy;
  }) : features;
  return {width,height,features:printed,lines,partial};
}

// A pin with integer coordinates denotes a cell, not a survey point.
// Segment vs. cell clipping works for diagonal walls and concave corners.
function clearOfWall(p:Point, polygon:Point[],half:number) {
  for(let i=0;i<polygon.length;i++){
    const a=polygon[i], b=polygon[(i+1)%polygon.length];
    let start=0, end=1;
    for(const axis of ['x','y'] as const){
      const offset=p[axis]-a[axis], delta=b[axis]-a[axis];
      if(!delta){ if(Math.abs(offset)<=half)continue; start=2;break; }
      const t=offset/delta, radius=half/Math.abs(delta);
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

const interiorTerms = {
  bed:['Chambre · Lit','Bedroom · Bed','Habitación · Cama'],
  beds:['Chambre · Plusieurs lits','Bedroom · Multiple beds','Habitación · Varias camas'],
  wash:['Espace d’eau · Double vasque','Wash area · Twin basins','Zona de aseo · Lavabo doble'],
  bath:['Salle de bains · Baignoire','Bathroom · Bathtub','Baño · Bañera'],
  wc:['Sanitaires · Cuvette','Restroom · Sanitary fixture','Sanitario · Aparato sanitario'],
  annex:['Annexe des sanitaires','Adjoining sanitary space','Anexo de los sanitarios'],
  lobby:['Dégagement · Plusieurs portes','Passage · Multiple doors','Distribuidor · Varias puertas'],
  door:['Espace avec porte','Area with door','Espacio con puerta'],
  sanitary:['Sanitaires · Cuvette probable','Restroom · Possible toilet','Sanitario · Posible inodoro'],
  wet:['Espace d’eau · Évacuation probable','Wet area · Possible drain','Zona húmeda · Posible desagüe'],
  terrace:['Terrasse ou balcon','Terrace or balcony','Terraza o balcón'],
  closed:['Espace à nommer','Unnamed space','Espacio sin nombre'],
};

// A stable geometry ID lets the same review survive language changes and
// reordering of the vector display list. Keep legacy zone IDs compatible.
function zoneId(polygon:Point[]){
  let key=5381;
  for(const p of polygon)for(const v of [p.x,p.y])key=(Math.imul(key,33)^Math.round(1000*v))>>>0;
  return 'zone-'+key.toString(36);
}

// A partition through a fixture can leave a small, plausible fragment
// first in the list. Prefer a single, independently observed enclosure
// of the same kind if it contains nearly all of that fragment and would
// not subsume any neighbouring observation. Keep raw registration intact.
function reviewOrder(areas:Interior[]){
  if(areas.length>200 || areas.some(a=>(a.polygon?.length??0)>32))return areas;
  const valid=areas.filter(a=>!a.fragment&&!a.sharedFor&&!a.outlineFor&&a.polygon?.length);
  const size=(p:Point[])=>Math.abs(p.reduce((s,t,i)=>{
    const u=p[(i+1)%p.length];
    return s+t.x*u.y-u.x*t.y;
  },0));
  const ordered=areas.slice();
  for(const a of valid){
    if(a.supplement || !['wc','lobby','beds'].includes(a.clue))continue;
    const p=a.polygon!,small=size(p);
    if(!(small>0))continue;
    const alternatives=valid.filter(b=>b.supplement&&b.clue===a.clue&&contains(a,b.polygon!));
    if(alternatives.length!==1)continue;
    const b=alternatives[0],q=b.polygon!,ratio=size(q)/small;
    if(!(ratio>=1.35&&ratio<=2.5))continue;
    if(areas.some(c=>c!==a&&c!==b&&!c.fragment&&
       (c.polygon?.length?overlaps(c.polygon,q):contains(c,q))))continue;
    const xs=p.map(v=>v.x),ys=p.map(v=>v.y);
    const x=Math.min(...xs),y=Math.min(...ys);
    const stepX=(Math.max(...xs)-x)/16,stepY=(Math.max(...ys)-y)/16;
    let total=0,common=0;
    for(let i=0;i<16;i++)for(let j=0;j<16;j++){
      const sample={x:x+(i+.5)*stepX,y:y+(j+.5)*stepY};
      if(!contains(sample,p))continue;
      total++;
      if(contains(sample,q))common++;
    }
    if(total<64||common<.94*total)continue;
    const from=ordered.indexOf(a),to=ordered.indexOf(b);
    if(from<to){ordered[from]=b;ordered[to]=a;}
  }
  return ordered;
}

// Never count a guessed outline as a detected room. The proposed contour
// is local to this sheet until the user supplies a name and saves it.
export function suggestZones(analysis:PlanAnalysis,memory:PlanMemory,features:LocatedFeature[],pins:PlanPin[],lang:Lang){
  const seen=new Set(memory.revisions.filter(r=>!r.pin).map(r=>r.feature.id));
  const rooms=features.filter(f=>f.kind==='room');
  const suggestions:LocatedFeature[]=[];
  const prefix=lang==='fr'?'Zone à nommer':lang==='en'?'Unnamed area':'Zona sin nombre';
  // The footprint of a rejected suggestion also blocks alternative
  // passes from immediately offering the same space with a different ID.
  const excluded=memory.revisions.filter(r=>r.action==='reject' && r.feature.kind==='room').map(r=>r.feature);
  const known=[...rooms,...excluded,...(memory.references??[]).filter(f=>f.candidate)];
  // Interior proposals are checked against every accepted contour. Most
  // pairs are far apart, so avoid walking every pair of their edges.
  const boxes=new Map<Point[],ReturnType<typeof bounds>>();
  function box(points:Point[]){
    let value=boxes.get(points);
    if(!value){value=bounds(points);boxes.set(points,value);}
    return value;
  }
  function intersects(a:Point[],b:Point[]){
    const u=box(a),v=box(b);
    if(u.r<v.l-1e-8||v.r<u.l-1e-8||u.b<v.t-1e-8||v.b<u.t-1e-8)return false;
    return overlaps(a,b);
  }
  for(const f of pendingAreas(memory,features)){
    if(seen.has(f.id))continue;
    const inside=pins.filter(p=>contains(p,f.polygon!)||!clearOfWall(p,f.polygon!,pinRange(p)));
    if(f.reference||inside.length)suggestions.push({...f,candidate:true,pins:inside.map(p=>p.number)});
  }
  function blocked(point:Point,poly?:Point[],except?:LocatedFeature){
    return known.some(f=>f!==except && (f.polygon?.length ? (poly?intersects(poly,f.polygon):contains(point,f.polygon))
      : poly?contains(f,poly):Math.hypot(f.x-point.x,f.y-point.y)<.2));
  }
  const locale=lang==='fr'?0:lang==='en'?1:2;
  // Only upgrade a point we ourselves suggested during this pass.
  // Never replace a printed feature, a rejection, or a reference.
  const markers=new Map<LocatedFeature,Interior['clue']>();
  for(const area of reviewOrder(analysis.interiors??[])){
    if(area.fragment||area.sharedFor)continue;
    const {x,y,polygon,clue}=area;
    const marker=area.supplement&&polygon
      ? suggestions.find(f=>markers.get(f)===clue&&contains(f,polygon)) : undefined;
    // A dense sheet may already have the unnumbered workstation label as
    // a point. Only exempt that one original point, never a user edit,
    // a reviewed source or an area that already has a boundary.
    const anchor=area.outlineFor && polygon && area.supplement && clue==='closed'
      ? rooms.find(f=>f.id===area.outlineFor && !seen.has(f.id) &&
          !f.confirmed && !f.reference && !f.candidate && !f.polygon?.length &&
          !/\d/.test(f.label) && contains(f,polygon) &&
          analysis.features.some(old=>old.id===f.id && old.kind==='room' &&
            !old.polygon?.length && old.x===f.x && old.y===f.y && old.label===f.label))
      : undefined;
    if(area.outlineFor && !anchor)continue;
    if(!interiorTerms[clue]||blocked(area,polygon,anchor??marker))continue;
    const id=zoneId(polygon??[area]);
    if(seen.has(id))continue;
    const learned=!anchor&&polygon&&recognizeRoom(analysis,polygon,memory.examples,clue);
    const term=area.terrace&&clue==='closed'&&polygon?'terrace'
      :area.wet&&clue==='door'&&polygon?'wet'
      :area.sanitary&&polygon&&(clue==='closed'||clue==='door')?'sanitary':clue;
    const inferred=!!learned || (term!=='door' && term!=='closed');
    const label=anchor
      ? ['Contour à vérifier','Check outline','Contorno por verificar'][locale]+' · '+anchor.label
      : learned?learnedName(learned,lang):interiorTerms[term][locale];
    const f:LocatedFeature={id,x,y,label,polygon,kind:'room',candidate:true,
      ...(inferred?{inferred:true}:{}),...(learned?{learned:true}:{}),
      pins:polygon?pins.filter(p=>contains(p,polygon)||!clearOfWall(p,polygon,pinRange(p))).map(p=>p.number):[]};
    if(marker&&!anchor){
      suggestions.splice(suggestions.indexOf(marker),1);
      known.splice(known.indexOf(marker),1);
      markers.delete(marker);
    }
    if(!polygon)markers.set(f,clue);
    suggestions.push(f);
    known.push(f);
    seen.add(id);
  }
  for(const polygon of analysis.zones??[]){
    if(polygon.length<3)continue;
    const pin=pins.find(p=>contains(p,polygon));
    if(!pin&&!memory.examples?.length)continue;
    const center=polygon.reduce((acc,p)=>({x:acc.x+p.x/polygon.length,y:acc.y+p.y/polygon.length}),{x:0,y:0});
    const point=contains(center,polygon)?center:pin;
    if(!point||blocked(point,polygon))continue;
    const {x,y}=point;
    const learned=recognizeRoom(analysis,polygon,memory.examples);
    if(!pin&&!learned)continue;
    const id=zoneId(polygon);
    if(seen.has(id))continue;
    const f:LocatedFeature={id,kind:'room',label:learned?learnedName(learned,lang):prefix+' · #'+pin?.number,x,y,polygon,candidate:true,
      ...(learned?{learned:true,inferred:true}:{}),
      pins:pins.filter(p=>contains(p,polygon)).map(p=>p.number)};
    suggestions.push(f);
    known.push(f);
  }
  // The detail sources have already been filtered by the server for this
  // reader. Never reuse a correction, another candidate or a hidden source.
  if(analysis.texture && analysis.interiors && memory.references?.length){
    const registered=new Set(memory.references.filter(r=>!r.candidate&&!r.originalPolygon&&r.reference).map(r=>r.id));
    const sources=rooms.filter(r=>registered.has(r.id)&&!seen.has(r.id)&&!r.confirmed)
      .map(r=>({...r,category:roomCategory(r.label.replace(/\s+\d+(?:[-.]\d+)?$/,''))}));
    const note=['Par analogie, à vérifier','By analogy, check outline','Por analogía, verificar'][locale];
    for(const guess of analogy(analysis.texture,analysis.interiors.filter(a=>!a.sharedFor),sources)){
      const {x,y,polygon,category}=guess;
      const id=zoneId(polygon);
      if(seen.has(id)||blocked(guess,polygon))continue;
      // This is a geometric hypothesis, not a local fixture observation.
      // Keep it out of automatic pin and sector assignment.
      const candidate:LocatedFeature={id,x,y,kind:'room',candidate:true,polygon,pins:[],
        label:learnedName({category},lang)+' · '+note};
      known.push(candidate);
      suggestions.push(candidate);
      seen.add(id);
    }
  }
  // Check shared offices last. They cannot compete with registered
  // detail, an accepted area, a rejection or another ordinary proposal.
  for(const area of analysis.interiors??[]){
    const {x,y,polygon,sharedFor}=area;
    if(!Array.isArray(sharedFor)||sharedFor.length!==2||sharedFor[0]===sharedFor[1]||
       area.fragment||!area.supplement||area.clue!=='closed'||area.outlineFor||
       polygon?.length!==4||!contains(area,polygon))continue;
    const anchors=rooms.filter(f=>sharedFor.includes(f.id)&&!seen.has(f.id)&&
      !f.confirmed&&!f.candidate&&!f.reference&&!f.polygon?.length&&!f.originalPoint&&
      contains(f,polygon)&&analysis.features.some(old=>old.id===f.id&&old.kind==='room'&&
        old.x===f.x&&old.y===f.y&&old.label===f.label&&!old.polygon?.length&&
        !old.confirmed&&!old.candidate&&!old.reference&&!old.originalPoint));
    if(anchors.length!==2||anchors[0].id===anchors[1].id)continue;
    const codes=anchors.map(f=>/(?:^|\s)([A-Z]{1,3}[-.]?\d{1,4})$/i.exec(f.label.trim())?.[1]?.toUpperCase());
    if(!codes[0]||!codes[1]||codes[0]===codes[1])continue;
    const id=zoneId(polygon);
    if(seen.has(id)||known.some(f=>!anchors.some(a=>a===f)&&
      (f.polygon?.length?intersects(polygon,f.polygon):contains(f,polygon))))continue;
    const label=['Espace partagé à vérifier','Check shared space','Espacio compartido por verificar'][locale];
    const candidate:LocatedFeature={id,x,y,kind:'room',candidate:true,polygon,pins:[],
      label:label+' · '+codes.join(' + ')};
    suggestions.push(candidate);
    known.push(candidate);
    seen.add(id);
  }
  // Screened areas are not closed rooms. Offer a local review only
  // after all stronger evidence, user decisions and registration.
  for(const polygon of analysis.underlay??[]){
    if(polygon.length!==4||!polygon.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&
       p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
    const x=(polygon[0].x+polygon[2].x)/2,y=(polygon[0].y+polygon[2].y)/2;
    const id=zoneId(polygon);
    if(seen.has(id)||!contains({x,y},polygon)||blocked({x,y},polygon))continue;
    const label=['Fond de plan · secteur à vérifier','Underlay · verify area','Plano de fondo · verificar zona'][locale];
    const candidate:LocatedFeature={id,x,y,kind:'room',candidate:true,polygon,pins:[],label};
    known.push(candidate);
    suggestions.push(candidate);
    seen.add(id);
  }
  // The loading apron may extend well past the visible recess. Keep the
  // printed leader and its area untouched, even if the sector is accepted.
  for(const {source,polygon} of analysis.openBays??[]){
    if(seen.has(source)||polygon.length!==4||!polygon.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&
       p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
    const anchor=rooms.find(f=>f.id===source&&!f.polygon?.length&&!f.reference&&!f.confirmed&&
      !f.candidate&&!f.originalPoint&&analysis.features.some(old=>old.id===source&&
        old.kind==='room'&&old.label===f.label&&old.x===f.x&&old.y===f.y&&
        !old.polygon?.length&&!old.confirmed&&!old.candidate&&!old.originalPoint&&!old.reference));
    const code=anchor&&/\s([A-Z]{1,3}[-.]?\d{1,4})$/i.exec(anchor.label.trim())?.[1];
    if(!code)continue;
    const x=(polygon[0].x+polygon[2].x)/2,y=(polygon[0].y+polygon[2].y)/2;
    const id=zoneId(polygon);
    if(seen.has(id)||!contains({x,y},polygon)||blocked({x,y},polygon))continue;
    const label=['Quai · secteur ouvert à vérifier','Loading bay · verify open area','Muelle · verificar zona abierta'][locale];
    const candidate:LocatedFeature={id,x,y,kind:'room',candidate:true,polygon,pins:[],label:label+' · '+code};
    known.push(candidate);
    suggestions.push(candidate);
    seen.add(id);
  }
  // Keep the technical layer last. Adjacent drainage basins may
  // legitimately share a border, but cannot override existing features.
  for(const sector of analysis.slab??[]){
    const {x,y,polygon,kind}=sector;
    if(!polygon || polygon.length<4 || polygon.length>28 || !contains(sector,polygon) ||
       (kind!=='slope'&&kind!=='level') || blocked(sector,polygon))continue;
    const id=zoneId(polygon);
    if(seen.has(id))continue;
    const slope=kind==='slope';
    const label=(slope
      ? ['Pente de dalle · Évacuation à vérifier','Slab slope · Check drain','Pendiente de losa · Verificar desagüe']
      : ['Secteur de dalle · Niveau à vérifier','Slab area · Check level','Zona de losa · Verificar nivel'])[locale];
    suggestions.push({id,x,y,kind:slope?'network':'room',label,
      polygon:slope?[...polygon,polygon[0]]:polygon,candidate:true,pins:[]});
    seen.add(id);
  }
  // Keep the original numbered point. An alternative is review-only and
  // cannot displace an accepted, dismissed, registered or earlier outline.
  for(const {source,polygon} of analysis.codedOutlines??[]){
    if(seen.has(source)||polygon.length<4||polygon.length>32||
       !polygon.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
    const anchor=rooms.find(f=>f.id===source&&!f.polygon?.length&&!f.confirmed&&!f.reference&&
      !f.candidate&&!f.originalPoint&&/\s[A-Z]{1,3}[-.]?\d{1,4}$/i.test(f.label.trim())&&contains(f,polygon)&&
      analysis.features.some(old=>old.id===source&&old.kind==='room'&&old.label===f.label&&
        old.x===f.x&&old.y===f.y&&!old.polygon?.length&&!old.confirmed&&!old.candidate&&!old.reference&&!old.originalPoint));
    if(!anchor||blocked(anchor,polygon,anchor)||suggestions.some(f=>f.polygon?.length&&intersects(polygon,f.polygon)))continue;
    const id=zoneId(polygon);
    if(seen.has(id))continue;
    const label=['Contour à vérifier','Check outline','Contorno por verificar'][locale];
    suggestions.push({id,x:anchor.x,y:anchor.y,kind:'room',candidate:true,pins:[],polygon,label:label+' · '+anchor.label});
    seen.add(id);
    seen.add(source);
  }
  return suggestions;
}

// Enrich the review view only. Never change the set of assignable rooms,
// a manual choice, a registered detail, or the answers sent over the wire.
export function withLocalAreas(rows:PinRoom[],areas:LocatedFeature[]){
  const local=areas.filter(a=>a.candidate&&!a.reference&&a.inferred&&a.polygon?.length);
  if(!local.length)return rows;
  return rows.map(row=>{
    if(row.room||row.manual||row.sectors?.length||row.sector)return row;
    const sectors=local.filter(f=>contains(row.pin,f.polygon!)||!clearOfWall(row.pin,f.polygon!,pinRange(row.pin)));
    return sectors.length?{...row,sectors,sector:sectors.length===1?sectors[0]:undefined}:row;
  });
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
  return words.every(w=>key.includes(w))||matchesTechnicalLabel(f,query);
}
