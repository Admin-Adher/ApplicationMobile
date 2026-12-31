import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';
import { traceBeds } from './volume-furniture';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import { traceKitchens, type Kitchen } from './volume-kitchen';
import { contours } from './volume-seat-dining';
import { traceSanitary } from './volume-sanitary';

const kinds=['beds','baths','toilets','basins','bidets'] as const;
type Kind=typeof kinds[number];
type Addition={kind:Kind;quad:Point[]}|{kind:'islands';quad:Point[];kitchen:Kitchen};
const parts=(item:Addition)=>item.kind==='islands'?[item.quad,...item.kitchen.seats]:[item.quad];
const fixed=['structuralWalls','posts','rails','sliders','jambs','thresholds','openings','doors',
  'suiteAccess','slidingAccess','halls','sideAccess','passages','panelTracks','swingPairs'] as const;
const occupied=[...kinds,'stairs','decks','chairs','loungers','tables','squareTables','coffeeTables','sofas','armchairs',
  'lowTables','sideTables','rugs','serviceSinks','serviceCounters','serviceCabinets','bathSurrounds',
  'caseworkLinings','headboardBackings','wardrobes','nightstands','consoles','bayCabinets','benches'] as const;
const valid=(p:Point)=>!!p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const side=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
function cuts(q:Point[],a:Point,b:Point){
  return insideRoom(a,q)||insideRoom(b,q)||q.some((c,i)=>{
    const d=q[(i+1)%q.length];
    return Math.max(a.x,b.x)>=Math.min(c.x,d.x)&&Math.max(c.x,d.x)>=Math.min(a.x,b.x)&&
      Math.max(a.y,b.y)>=Math.min(c.y,d.y)&&Math.max(c.y,d.y)>=Math.min(a.y,b.y)&&
      side(a,b,c)*side(a,b,d)<=0&&side(c,d,a)*side(c,d,b)<=0;
  });
}
const crosses=(q:Point[],r:Point[])=>r.some((a,i)=>cuts(q,a,r[(i+1)%r.length]));
const center=([a,,c]:Point[])=>({x:(a.x+c.x)/2,y:(a.y+c.y)/2});
// Nearly identical quads can be nested by less than the on-edge tolerance.
const overlaps=(q:Point[],r:Point[])=>insideRoom(center(q),r)||insideRoom(center(r),q)||insideRoom(q[0],r)||crosses(q,r);

// One monotone contrast pass on the current sheet. Restore slightly grey
// paper, or strengthen faint strokes on white. No dilation, hole filling,
// borrowed pixels or second attempt with looser geometric tests.
function secondReading({width,height,pixels}:SheetPixels):SheetPixels|undefined{
  const histogram=new Uint32Array(256);
  const tone=(c:number)=>Math.round(((c&255)+(c>>>8&255)+(c>>>16&255))/3);
  for(const c of pixels){
    if((c>>>24)!==255)return;
    histogram[tone(c)]++;
  }
  let paper=255,n=0;
  while(paper>=232&&(n+=histogram[paper])<pixels.length*.1)paper--;
  if(paper<232)return;
  const gain=paper<252?255/paper:1.25;
  const palette=Uint32Array.from(histogram,(_,i)=>{
    const value=Math.max(0,Math.min(255,Math.round(255+(i-paper)*gain)));
    return 0xff000000|value*65793;
  });
  return {width,height,pixels:pixels.map(c=>palette[tone(c)])};
}

// Read the audited level as immutable. A match can confirm a new symbol
// measured here, but can never supply its location, scale or orientation.
export function recoverShapes(sheet:SheetPixels,level:VolumeLevel,rooms:PlanFeature[],
  matches:(kind:Kind|'islands',quad:Point[])=>boolean,enabled:ReadonlySet<string>):{level:VolumeLevel;added:Addition[]}{
  const unchanged={level,added:[]};
  const {width:w,height:h,pixels}=sheet,rings=level.footprints??[],tops=level.insetCounters??[];
  const kitchens=level.kitchens??[];
  const islands=enabled.has('islands')&&kitchens.length<24;
  const eligible=(kind:Kind)=>enabled.has(kind)&&(level[kind]?.length??0)<96&&(kind!=='basins'||tops.length>0);
  if((!islands&&!kinds.some(eligible))||level.quality?.report.remaining||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||
     Math.min(w,h)<32||Math.max(w,h)>2400||w*h>4_000_000||pixels?.length!==w*h||
     !(level.width>0&&level.height>0&&Math.abs(w*level.height/(h*level.width)-1)<.003)||
     !rings.length||rings.length>64||rings.reduce((n,r)=>n+r.length,0)>4096||
     rings.some(r=>r.length<3||r.length>512||!r.every(valid))||!rooms.length||rooms.length>512||
     !level.structuralWalls?.length||fixed.some(k=>(level[k]?.length??0)>512)||
     occupied.some(k=>(level[k]?.length??0)>(k==='chairs'?160:100))||tops.length>100||
     kitchens.length>24||kitchens.some(k=>!k||!Array.isArray(k.seats)||k.seats.length>4)||
     (level.basinFaces?.length??0)>(level.basins?.length??0)||(level.bathTaps?.length??0)>(level.baths?.length??0))return unchanged;
  const local=rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.reference&&r.polygon?.length);
  const polygons=local.map(r=>r.polygon!);
  if(!polygons.length||polygons.reduce((n,r)=>n+r.length,0)>8192||
     polygons.some(r=>r.length<3||r.length>512||!r.every(valid)))return unchanged;
  const barriers=fixed.flatMap(k=>level[k]??[]);
  const obstacles=[...occupied.flatMap(k=>level[k]??[]),...kitchens.flatMap(k=>[k.top,...k.seats]),
    ...level.basinFaces?.filter((q):q is Point[]=>!!q)??[]];
  if(barriers.length>1024||barriers.some(l=>!l||!valid(l.a)||!valid(l.b))||obstacles.length>640||
     [...obstacles,...tops].some(q=>q?.length!==4||!q.every(valid)))return unchanged;
  const raster=secondReading(sheet);
  if(!raster)return unchanged;
  const detected:Partial<Record<Kind,Point[][]>>=kinds.some(k=>k!=='beds'&&eligible(k))?traceSanitary(raster,rings):{};
  if(eligible('beds'))detected.beds=traceBeds(raster,local,rings);
  const free=(quad:Point[])=>{
    if(quad.length!==4||!quad.every(valid)||obstacles.some(r=>overlaps(quad,r)))return false;
    const mid=center(quad);
    if(!rings.reduce((yes,r)=>yes!==insideRoom(mid,r),false)||rings.some(r=>crosses(quad,r)))return false;
    // Protect both the stroke and its immediate clearance. Test whole
    // segments, including a short jamb wholly enclosed in the symbol.
    const distance=(p:Point)=>Math.hypot((p.x-mid.x)*w/100,(p.y-mid.y)*h/100);
    const buffer=quad.map(p=>({x:p.x+(p.x-mid.x)/distance(p),y:p.y+(p.y-mid.y)/distance(p)}));
    if(barriers.some(l=>cuts(buffer,l.a,l.b)))return false;
    return true;
  };
  const candidates:Addition[]=[];
  for(const kind of kinds){
    if(!eligible(kind))continue;
    for(const quad of detected[kind]??[]){
      if(!free(quad))continue;
      const mid=center(quad);
      const hosts=tops.filter(t=>overlaps(quad,t));
      if(kind==='basins'){
        // Never create a freestanding fallback vanity in an audited room.
        if(hosts.length!==1||!quad.every(p=>insideRoom(p,hosts[0]))||crosses(quad,hosts[0]))continue;
        if((level.basins??[]).filter(q=>insideRoom(center(q),hosts[0])).length>=2)continue;
      }else if(hosts.length)continue;
      // Room polygons often stop at the edge of a fitted counter. Only
      // that measured support can stand in for a missing room interior.
      const here=polygons.filter(r=>insideRoom(mid,r));
      if(here.length>1||(!here.length&&kind!=='basins'))continue;
      const inset=kind==='beds'?.1:.33;
      const body=quad.map(p=>({x:p.x+(mid.x-p.x)*inset,y:p.y+(mid.y-p.y)*inset}));
      if(here.length&&(!body.every(p=>insideRoom(p,here[0]))||crosses(body,here[0])))continue;
      if(candidates.length>=32)return unchanged;
      candidates.push({kind,quad});
    }
  }
  if(islands){
    const bounds={left:0,top:0,right:w,bottom:h};
    const shapes=contours(bounds,(x,y)=>{
      const c=raster.pixels[y*w+x];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<=3*226;
    });
    // Read every printed stool before applying slab checks. Filtering out
    // individual seats in the detector could otherwise disguise a collision.
    for(const kitchen of traceKitchens(raster,bounds,shapes,()=>true)){
      const {top,sink,hob,seats}=kitchen;
      const group=[top,...seats];
      if(group.some((q,i)=>!free(q)||tops.some(t=>overlaps(q,t))||group.slice(i+1).some(r=>overlaps(q,r))))continue;
      const fixtures=hob?[sink,hob]:[sink];
      if(fixtures.some(q=>!free(q)||!insideRoom(center(q),top)||tops.some(t=>overlaps(q,t)))||
        (hob&&overlaps(hob,sink)))continue;
      // The room must contain the entire group. Any other room touching
      // any part of it makes ownership ambiguous, even for one stool.
      const here=polygons.filter(r=>insideRoom(center(top),r));
      if(here.length!==1||[...group,...fixtures].some(q=>!q.every(p=>insideRoom(p,here[0]))||
        polygons.some(r=>crosses(q,r)||(r!==here[0]&&insideRoom(q[0],r)))))continue;
      if(candidates.length>=32)return unchanged;
      candidates.push({kind:'islands',quad:top,kitchen});
    }
  }
  // No first-wins tie breaking where two readings claim the same area.
  const added=candidates.filter(item=>!candidates.some(other=>other!==item&&
    parts(item).some(q=>parts(other).some(r=>overlaps(q,r))))&&
    matches(item.kind,item.quad));
  if(!added.length||added.length>12)return unchanged;
  for(const top of tops){
    const extra=added.filter(i=>i.kind==='basins'&&insideRoom(center(i.quad),top));
    if(extra.length&&extra.length+(level.basins??[]).filter(q=>insideRoom(center(q),top)).length>2)return unchanged;
  }
  const next={...level};
  for(const kind of kinds){
    const extra=added.filter(item=>item.kind===kind).map(item=>item.quad);
    if(!extra.length)continue;
    if((level[kind]?.length??0)+extra.length>96)return unchanged;
    next[kind]=[...level[kind]??[],...extra];
  }
  const extra=added.flatMap(item=>item.kind==='islands'?[item.kitchen]:[]);
  if(kitchens.length+extra.length>24)return unchanged;
  if(extra.length)next.kitchens=[...kitchens,...extra];
  return {level:next,added};
}
