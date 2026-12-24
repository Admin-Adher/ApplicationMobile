import { scanImage, scanOutlines } from './plan-scan';
import { WaterSymbols } from './plan-water-symbol';
import { visualSanitary } from './plan-bowl';
import type { Interior, PlanAnalysis, Point, PlanFeature, CodedOutline } from './plan-intelligence';
import { inside, type SheetPixels } from './plan-extract-raster';
import { planFixtures, type Fixture, type Wall } from './plan-fixtures';
import { additionalEnclosures, type Candidate } from './plan-proposals';
import { repeatedShapes } from './plan-repeat';
import { regionInputs } from './plan-region';
import { contourScore } from './plan-region-weights';
import { isTerrace } from './plan-terrace';
import { repeatedCell } from './plan-grid';
import { nonRoomSymbol } from './plan-symbols';
import { roomEnclosures } from './plan-enclosures';
import type { Operators } from './plan-extract-vector';

type View = {width:number;height:number;transform:number[]};

// Logistic reranker fitted on 199 observations of door-served enclosures.
// Uses only the translation-independent profile and neighbourhood from
// regionInputs. The logit is for ordering, never a confidence percentage.
const accessWeights=[
  -.135212,-1.198061,.978513,-.813175,-2.623558,2.495194,4.897999,-.371484,
  11.07696,.046739,1.003081,.183538,-.011281,-.096522,-.409217,
];
const accessFields=[0,3,4,11,15,19,23,33,45,51,54,55,58,60,65];
export function accessScore(values:number[],quality:number){
  // Require a vector door, no conflicting fixture, strong wall support,
  // and at least two segmentation passes agreeing on the footprint.
  if(!(values.length===68 && quality>=.65 && quality<.8 &&
      values[51]>=1 && values[52]===0 && values[54]>=.9 && values[55]>=2))return 0;
  const score=accessFields.reduce((s,n,i)=>s+values[n]*accessWeights[i],.24067128);
  return Number.isFinite(score) && score>0 ? score : 0;
}

// A door serves either side of a wall. Count it only if its threshold
// is on the boundary, in page-width units (also for rotated walls).
function onBoundary(door:Fixture,polygon:Point[],aspect:number){
  return polygon.some((a,i)=>{
    const b=polygon[(i+1)%polygon.length];
    const x=door.x-a.x,y=(door.y-a.y)*aspect;
    const dx=b.x-a.x,dy=(b.y-a.y)*aspect;
    const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy||1)));
    return Math.hypot(x-t*dx,y-t*dy)<=door.size*.3;
  });
}

// Work only from the visible drawing. A symbol without supporting walls
// can locate a fixture but cannot provide a room footprint or area.
export function classifyInteriors(shapes:Point[][],fixtures:Fixture[],aspect:number){
  const found:Interior[]=[];
  const doors=fixtures.filter(f=>f.kind==='door');
  const equipment=fixtures.filter(f=>f.kind==='bed'||f.kind==='wc'||f.kind==='bath'||f.kind==='basin');
  const covered=new Set<Fixture>();
  const entries=new Map<Interior,Fixture[]>();
  for(const polygon of shapes){
    if(polygon.length<3||polygon.length>32)continue;
    const center=polygon.reduce((p,v)=>({x:p.x+v.x/polygon.length,y:p.y+v.y/polygon.length}),{x:0,y:0});
    const area=Math.abs(polygon.reduce((s,p,i)=>{
      const q=polygon[(i+1)%polygon.length];
      return s+p.x*q.y-q.x*p.y;
    },0))*aspect/2;
    const within=equipment.filter(f=>inside(f,polygon));
    const point=inside(center,polygon)?center:within[0];
    if(!point)continue;
    const beds=within.filter(f=>f.kind==='bed');
    const bath=within.filter(f=>f.kind==='bath');
    const wc=within.filter(f=>f.kind==='wc');
    const basins=within.filter(f=>f.kind==='basin');
    const accesses=doors.filter(d=>onBoundary(d,polygon,aspect));
    // Incompatible symbols suggest a missing partition. In that case
    // retain only the individual cues, never the merged outline.
    if(beds.length&&(bath.length||wc.length||basins.length>1))continue;
    let clue:Interior['clue']=accesses.length?'door':'closed';
    // Compare the floor area with the fixture's characteristic length.
    // Avoid naming a furniture outline or an entire floor after one bed.
    const plausible=(f:Fixture,min:number,max:number)=>area>min*f.size*f.size && area<max*f.size*f.size;
    if(beds.length) {
      if(!beds.every(f=>plausible(f,1.3,18)))continue;
      clue=beds.length>1?'beds':'bed';
    } else if(bath.length) {
      if(!bath.every(f=>plausible(f,.6,15)))continue;
      clue='bath';
    } else if(wc.length) {
      if(!wc.every(f=>plausible(f,1.5,50)))continue;
      clue='wc';
    } else if(basins.length===2){
      if(!basins.every(f=>plausible(f,7,90)))continue;
      clue='wash';
    } else if(accesses.length>=3){
      const size=accesses.map(f=>f.size).sort((a,b)=>a-b)[Math.floor(accesses.length/2)];
      if(area>=size*size*2 && area<=size*size*10)clue='lobby';
    }
    within.forEach(f=>covered.add(f));
    const interior={x:point.x,y:point.y,polygon,clue};
    found.push(interior);
    entries.set(interior,accesses);
  }

  // A shared door is evidence of a connection, not proof of a shower.
  // Reserve this description for a small dead end next to a sanitary room.
  const sanitaryDoors=new Set(found.filter(r=>r.clue==='wc').flatMap(r=>entries.get(r)??[]));
  for(const space of found){
    const accesses=entries.get(space)!;
    if(space.clue!=='door'||accesses.length!==1||!sanitaryDoors.has(accesses[0]))continue;
    const door=accesses[0];
    if(space.polygon!.every(p=>Math.hypot(p.x-door.x,(p.y-door.y)*aspect)<door.size*3.2))
      space.clue='annex';
  }
  // With no safe enclosure, keep the midpoint of the paired basins only.
  for(const f of equipment){
    if(f.kind!=='basin'||covered.has(f))continue;
    const pair=equipment.find(g=>g.kind==='basin'&&g!==f&&!covered.has(g)&&
      Math.abs(f.size-g.size)<.04*f.size&&Math.hypot(g.x-f.x,(g.y-f.y)*aspect)<2.8*f.size);
    if(pair){
      found.push({x:(f.x+pair.x)/2,y:(f.y+pair.y)/2,clue:'wash'});
      covered.add(f);
      covered.add(pair);
    }
  }
  for(const f of equipment){
    if(covered.has(f))continue;
    if(f.kind==='bed'||f.kind==='bath'||f.kind==='wc')
      found.push({x:f.x,y:f.y,clue:f.kind});
  }
  const rank=(a:Interior)=>a.clue==='closed'?4:a.clue==='door'?3:a.clue==='lobby'?2:a.polygon?0:1;
  return found.sort((a,b)=>rank(a)-rank(b)||a.y-b.y||a.x-b.x).slice(0,100);
}

// Logistic ranker fitted on 366 enclosure / coded-room observations.
// Inputs describe the wall profile, agreement across segmentations and
// the anchor's setback within the box. Never identify a room by its code.
export function codedOutlineScore(t:Candidate,x:number[],quality:number,anchor:Point){
  const inset=Math.min((anchor.x-t.x)/(t.u-t.x),(t.u-anchor.x)/(t.u-t.x),
    (anchor.y-t.y)/(t.v-t.y),(t.v-anchor.y)/(t.v-t.y));
  if(!(x.length===68&&t.score>=.8&&t.votes>=1&&inset>=.07&&x[4]>=.74&&quality>=.05))return 0;
  const rank=-14.571827+.252523*Math.min(4,t.votes)+9.154832*t.score+.538135*inset+
    3.937832*x[4]+2.568821*quality+.478023*x[33]+3.170777*x[11]-.259414*x[50];
  return Number.isFinite(rank)&&rank>=1?rank:0;
}

// A coded point may be the end of a leader. Require several independently
// traced rooms and one unambiguous point inside a supported enclosure.
function codedProposals(features:PlanFeature[],sheet:SheetPixels,lines:PlanAnalysis['lines'],
  fixtures:Fixture[],pool:Candidate[],scored:(Candidate&{q:number;profile?:number[]})[]){
  const rooms=features.filter(f=>f.kind==='room'&&!f.confirmed&&!f.candidate&&!f.reference);
  const code=(f:PlanFeature)=>/\s([A-Z]{1,3}[-.]?\d{1,4})$/i.exec(f.label.trim())?.[1].toUpperCase();
  const coded=rooms.filter(code);
  if(rooms.length>200||new Set(coded.map(code)).size<8||coded.filter(f=>f.polygon?.length).length<3)return [];
  const best=new Map<string,{rank:number;polygon:Point[];source:string}>();
  for(const t of scored){
    if(!t.profile||t.score<.8||t.q<.05)continue;
    const anchors=rooms.filter(f=>inside(f,t.poly));
    const a=anchors[0];
    if(anchors.length!==1||a.polygon?.length||a.originalPoint||!code(a))continue;
    const rank=codedOutlineScore(t,t.profile,t.q,a);
    if(!rank||rank<=(best.get(a.id)?.rank??0)||repeatedCell(t.poly,pool)||nonRoomSymbol(sheet,t.poly,lines))continue;
    if(!classifyInteriors([t.poly],fixtures,sheet.height/sheet.width).some(r=>r.polygon))continue;
    best.set(a.id,{rank,polygon:t.poly,source:a.id});
  }
  return [...best.values()].sort((a,b)=>b.rank-a.rank).slice(0,20).map(({source,polygon})=>({source,polygon}));
}

export function detectInteriors(view:View,ops:Operators|undefined,sheet:SheetPixels,lines:PlanAnalysis['lines'],
  coded?:{features:PlanFeature[];out:CodedOutline[]}){
  if(!Number.isFinite(view.width+view.height)||Math.min(view.width,view.height)<=0 ||
     sheet.width*sheet.height>4_000_000||sheet.pixels.length!==sheet.width*sheet.height)return [];
  const walls:Wall[]=[];
  // The operator stream may contain clipped forms and hidden layers.
  // Never place isolated hints over an empty patch of the rendered page.
  const water=new WaterSymbols();
  const fixtures=ops?planFixtures(view,ops,walls,water).filter(f=>{
    const {width,height,pixels}=sheet;
    const cx=Math.round(f.x*width/100),cy=Math.round(f.y*height/100);
    const r=Math.max(2,Math.ceil(f.size*.65*width/100));
    let ink=0;
    for(let y=Math.max(0,cy-r);y<=Math.min(height-1,cy+r);y++){
      for(let x=Math.max(0,cx-r);x<=Math.min(width-1,cx+r);x++){
        const p=pixels[y*width+x];
        if((p>>>24)>0 && (p&255)+((p>>>8)&255)+((p>>>16)&255)<690 && ++ink>=4)return true;
      }
    }
    return false;
  }):[];
  const regions=roomEnclosures(sheet,view,walls,lines,fixtures);
  const primary=classifyInteriors(regions,fixtures,view.height/view.width);
  const aspect=view.height/view.width;
  const previous=()=>{
    if(walls.length<12 || walls.length>=20000)return primary;
    // A second pass on ink helps when CAD fills and fragmented paths
    // hide a partition. Drop thin strips along windows and terrace edges.
    const extra=roomEnclosures(sheet,view,[],lines).filter(poly=>{
      const xs=poly.map(p=>p.x),ys=poly.map(p=>p.y);
      const w=Math.max(...xs)-Math.min(...xs);
      const h=(Math.max(...ys)-Math.min(...ys))*view.height/view.width;
      return Math.max(w,h)<=Math.min(w,h)*3.5;
    });
    const more=classifyInteriors(extra,fixtures,view.height/view.width).filter(t=>t.polygon);
    return [...primary,...more].slice(0,100);
  };
  const existing=previous();
  // A symbol suggests a use for an already bounded space. Never use it to
  // create a footprint or override a vector fixture or a manual example.
  const checked=new Map<Point[],boolean>();
  function enrich(r:Interior){
    const poly=r.polygon;
    if(!poly||r.terrace||(r.clue!=='door'&&r.clue!=='closed'))return;
    if(r.clue==='door'){
      const entries=fixtures.filter(f=>f.kind==='door'&&onBoundary(f,poly,aspect));
      if(entries.length===1&&water.wetCompartment(poly,entries[0],fixtures,aspect,sheet)){
        r.wet=true;
        return;
      }
    }
    if(!checked.has(poly)&&checked.size<120){
      checked.set(poly,!fixtures.some(f=>f.kind!=='door'&&inside(f,poly))&&visualSanitary(sheet,poly));
    }
    if(checked.get(poly))r.sanitary=true;
  }
  // Preserve the usual ordering, including point-only hints. No inference
  // is a detected room. The review layer resolves overlap and rejections.
  try {
    for(const r of existing){
      if(r.clue==='closed'&&r.polygon&&isTerrace(r.polygon,fixtures,aspect))r.terrace=true;
    }
    const pool=additionalEnclosures(sheet);
    const dense=fixtures.filter(f=>f.kind==='door').length>=8;
    const scored=pool.map(t=>{
      const x=regionInputs(sheet,t,pool,fixtures);
      const q=x?contourScore(x):0;
      return {...t,q,profile:x,access:dense&&x?accessScore(x,q):0};
    });
    if(coded&&lines.length){
      try {
        coded.out.push(...codedProposals(coded.features,sheet,lines,fixtures,pool,scored));
      } catch {
        // This review layer cannot invalidate primary detections.
      }
    }
    const ranked=scored.filter(t=>t.q>=.8).sort((a,b)=>b.q-a.q);
    const result=existing.slice();
    for(const {poly} of ranked){
      const r=classifyInteriors([poly],fixtures,aspect).find(r=>r.polygon);
      if(!r)continue;
      if(r.clue==='closed'){
        if(repeatedCell(poly,pool)||nonRoomSymbol(sheet,poly,lines))continue;
        if(isTerrace(poly,fixtures,aspect))r.terrace=true;
      }
      result.push({...r,supplement:true});
      if(result.length>=existing.length+48)break;
    }
    // A mirrored or translated unit may rescue a partition that failed
    // segmentation. Keep the first pass and all earlier suggestions first.
    try {
      for(const {poly} of repeatedShapes(sheet,scored,lines)){
        const r=classifyInteriors([poly],fixtures,aspect).find(r=>r.polygon);
        if(!r)continue;
        if(r.clue==='closed'&&isTerrace(poly,fixtures,aspect))r.terrace=true;
        result.push({...r,supplement:true});
      }
    } catch {
      // The repeat pass is optional. Preserve successful base analysis.
    }
    // Keep these proposals behind existing observations, including
    // repeated units. A doorway alone cannot name the space or bind pins.
    let remaining=12;
    for(const {poly} of scored.filter(t=>t.access>0).sort((a,b)=>b.access-a.access)){
      if(repeatedCell(poly,pool)||nonRoomSymbol(sheet,poly,lines))continue;
      const r=classifyInteriors([poly],fixtures,aspect).find(a=>a.polygon&&a.clue==='door');
      if(!r||result.some(a=>inside(a,poly)||(a.polygon&&inside(r,a.polygon))))continue;
      result.push({...r,supplement:true});
      if(!--remaining)break;
    }
    try {
      for(const r of result)enrich(r);
    } catch {
      // Keep geometry and all vector observations if the optional pass fails.
    }
    // Only attempt image restoration on pages without native text or
    // drawing evidence. Keep the source raster and all prior suggestions.
    if(!lines.length&&!fixtures.length&&!walls.length&&(!ops||ops.fnArray.length<256)){
      try {
        const restored=scanImage(sheet);
        if(restored){
          const extra:Point[][]=[];
          const polygons=scanOutlines(sheet,restored,scored,extra);
          for(const r of classifyInteriors(polygons,[],aspect)){
            if(r.polygon)result.push({...r,supplement:true});
          }
          for(const r of result.slice(0,120)){
            if(r.clue==='closed'&&r.polygon&&!r.terrace&&!r.sanitary &&
               visualSanitary(restored,r.polygon,.94))r.sanitary=true;
          }
          // Keep this independent pass after primary proposals and
          // sanitary evidence. It offers geometry, never a room type.
          for(const poly of extra){
            const r=classifyInteriors([poly],[],aspect)[0];
            if(r?.polygon)result.push({...r,supplement:true});
          }
        }
      } catch {
        // A failed restoration cannot invalidate the native pass.
      }
    }
    return result;
  } catch {
    // A damaged or unsupported image must not remove existing hints.
    return existing;
  }
}
