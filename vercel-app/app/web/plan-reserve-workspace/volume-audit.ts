import {inkReturns} from './volume-ink-returns';
import { recyclingStations } from './volume-recycling';
import { recyclingFloor } from './volume-recycling-floor';
import { dimensionFurniture } from './volume-dimension-furniture';
import { serviceEquipment } from './volume-service-equipment';
import { outsideRuns } from './volume-exterior-stairs';
import { markedArrivals } from './volume-marked-stairs';
import { trackSlots } from './volume-track-slots';
import { dimensionSlots } from './volume-dimension-slots';
import { exteriorWalks } from './volume-exterior-walks';
import { edgeReturns } from './volume-edge-returns';
import { bentReturn } from './volume-bent-return';
import { loungeGlazing } from './volume-lounge-glazing';
import { glazingReturns } from './volume-glazing-returns';
import { adjacentGlazing } from './volume-adjacent-glazing';
import { steppedGlazing } from './volume-stepped-glazing';
import { deckPairs } from './volume-deck-pairs';
import { deckSeats } from './volume-deck-seats';
import { terraceArmchairs } from './volume-seating';
import { deskReturns } from './volume-desk-returns';
import { bayCabinets } from './volume-bay-cabinets';
import { hatchedCases } from './volume-hatched-cases';
import { bedsideFurniture } from './volume-bedside';
import { bedroomExtras } from './volume-bedroom-extras';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { fixtureVoids } from './volume-fixture-voids';
import { swingVoids } from './volume-swing-voids';
import { connectedPassages, connectionChecks, joinDoorReturns } from './volume-connecting';
import { basinWalls } from './volume-basin-walls';
import { wcLinings } from './volume-wc-lining';
import { dressingPassages } from './volume-dressing';
import { alignBasinPairs } from './volume-basin-pairs';
import { handBasins } from './volume-hand-basins';
import { pairedWardrobes } from './volume-paired-wardrobes';
import { singleWardrobes } from './volume-single-wardrobe';
import { hallWardrobes } from './volume-hall-wardrobe';
import { wcVestibule } from './volume-wc-vestibule';
import { clearVestibule } from './volume-wc-clearance';
import { wardrobeJoinChecks } from './volume-wardrobe-joins';
import { insetWardrobes } from './volume-inset-wardrobe';
import { entryGrid } from './volume-entry-grid';
import { bathTap } from './volume-bath-tap';
import { insetPiers } from './volume-inset-piers';
import { alignedBasins, insetCounter } from './volume-inset-counter';
import { insetSuite } from './volume-inset-suite';
import { galleryLanding } from './volume-gallery-landing';
import { wcBacking } from './volume-wc-backing';
import { gallerySides } from './volume-gallery-sides';
import { skewReturns } from './volume-skew-returns';
import { reconcileWalls } from './volume-wall-overlap';
import { alignShortReturns } from './volume-short-returns';
import { serviceStair } from './volume-service-stair';
import { isolatedWC } from './volume-wc-isolated';
import { endBay } from './volume-end-bay';
import { wetPartitions } from './volume-wet-partitions';
import { stairLandingJoints } from './volume-stair-landing-joints';
import { counterContact } from './volume-counter-contact';
import { headboardBacking } from './volume-headboard-backing';
import { seatPans } from './volume-pan-contacts';
import { caseworkContact } from './volume-casework-contact';
import { vanityJoints } from './volume-vanity-joints';
import { bathSurrounds } from './volume-bath-surrounds';
import { bathCorners } from './volume-bath-corners';
import { basinOverhang } from './volume-basin-overhang';
import { vanityDoors } from './volume-vanity-doors';
import { wcEntry } from './volume-wc-entry';
import { wcDoors } from './volume-wc-doors';
import { doorSpans, openDoors, parallelSpans, passageJambs } from './volume-doors';
import { bathroomReturns, fixtureWalls } from './volume-fixtures';
import { restoreCorridors } from './volume-corridors';
import { pairedThreshold } from './volume-paired-threshold';
import { landingMarks } from './volume-landing';
import { lateralAccess } from './volume-side-access';
import { suiteAccess } from './volume-suite-access';
import { insideRoom } from './volume-geometry';

export type VolumeIssue={
  kind:'glazing'|'door'|'wall'|'slab'|'furniture'|'sanitary'|'stairs'|'outline'|'evidence';
  status:'corrected'|'review'; count:number;
};
export type VolumeSite=Pick<VolumeIssue,'kind'|'status'>&{x:number;y:number};
type Coverage={stairCuts?:number;ink:number;edge:number;obstruction:number;overlap:number;width:number;height:number;walls:number;rooms:number;symbols:number;interior:number;secondPass:boolean};
export type VolumeReport={coverage?:Coverage;checked:number;repaired:number;remaining:number;issues:VolumeIssue[];sites?:VolumeSite[]};
type Kind=VolumeIssue['kind'];
const furniture=['beds','chairs','loungers','tables','coffeeTables','sofas','armchairs','lowTables','sideTables','rugs','baths','basins','toilets','bidets','serviceSinks','serviceCounters','serviceCabinets','insetCounters','bathSurrounds','caseworkLinings','headboardBackings','wardrobes','nightstands','consoles','bayCabinets','benches'] as const;
const valid=(p:Point)=>!!p && Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const mix=(a:Point,b:Point,k:number)=>({x:a.x+(b.x-a.x)*k,y:a.y+(b.y-a.y)*k});
const side=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const key=(p:Point)=>p.x+','+p.y;
function intersects(a:Point,b:Point,c:Point,d:Point){
  return Math.max(a.x,b.x)>=Math.min(c.x,d.x)&&Math.max(c.x,d.x)>=Math.min(a.x,b.x)&&
    Math.max(a.y,b.y)>=Math.min(c.y,d.y)&&Math.max(c.y,d.y)>=Math.min(a.y,b.y)&&
    side(a,b,c)*side(a,b,d)<=0&&side(c,d,a)*side(c,d,b)<=0;
}
function simple(r:Point[]){
  if(!Array.isArray(r)||r.length<3||r.length>512||!r.every(valid))return false;
  let area=0;
  for(let i=0;i<r.length;i++){
    const a=r[i],b=r[(i+1)%r.length];
    if(a.x===b.x&&a.y===b.y)return false;
    area+=a.x*b.y-b.x*a.y;
    for(let j=i+2;j<r.length;j++){
      if(!i&&j===r.length-1)continue;
      if(intersects(a,b,r[j],r[(j+1)%r.length]))return false;
    }
  }
  return Math.abs(area)>1e-8;
}

// Restrict every change to generated rendering primitives. Check the same
// sheet twice. A new defect, even in a different category, vetoes the batch.
type Options={
  conservative?:boolean;
  watch?:readonly VolumeIssue['kind'][];
  automatic?:readonly VolumeIssue['kind'][];
  lines?:PlanAnalysis['lines'];
  accessRooms?:VolumeLevel['rooms'];
};
export function auditVolume(sheet:SheetPixels,level:VolumeLevel,options?:Options){
  const first=inspect(sheet,level,options);
  const {report}=first;
  const sites=report.sites??[];
  if(!report.remaining||options?.conservative||options?.watch?.length||
     !level.footprints||first.level.footprints!==level.footprints||
     sites.length!==report.remaining+report.repaired||sites.length>=32)return first;
  const gaps=sites.filter(s=>s.kind==='wall'&&s.status==='review');
  const traced={...first.level,rooms:options?.accessRooms??first.level.rooms};
  const filled=trackSlots(sheet,traced,gaps);
  const dimensions=options?.lines?dimensionSlots(sheet,traced,options.lines,gaps):new Map<Point[],Point[]>();
  for(const [ring,marks] of dimensions)filled.set(ring,marks);
  if(!filled.size)return first;
  // Rebuild every occupancy and access check from the source with the
  // corrected slab. No new or missing issue outside the repaired slots.
  const next=inspect(sheet,{...level,footprints:level.footprints.filter(r=>!filled.has(r))},options);
  const restored=new Set([...filled.values()].flat());
  // A corrected room can extend past a dimension line on the original
  // drawing. Only accept a concurrent outline repair when one of the
  // original failing samples actually falls in the restored cell and the
  // independent second audit no longer reports that room.
  const outlines=dimensions.size&&options?.automatic?.includes('outline')?sites.filter(site=>{
    if(site.kind!=='outline'||site.status!=='review'||
       next.report.sites?.some(q=>q.x===site.x&&q.y===site.y&&q.kind==='outline'))return false;
    const matches=level.rooms.filter(r=>!r.axis&&!r.reference&&r.kind==='room'&&r.x===site.x&&r.y===site.y);
    const polygon=matches.length===1&&matches[0].polygon;
    if(!polygon||!simple(polygon))return false;
    for(let j=0;j<8;j++){
      const point=mix(polygon[Math.floor(j*polygon.length/8)],site,.12);
      if(insideRoom(point,polygon)&&[...dimensions.keys()].some(r=>insideRoom(point,r)))return true;
    }
    return false;
  }):[];
  const kept=sites.filter(s=>!restored.has(s)&&!outlines.includes(s));
  if(next.report.remaining+restored.size+outlines.length!==report.remaining||next.report.repaired!==report.repaired||
     next.report.sites?.length!==kept.length||!kept.every(s=>next.report.sites?.some(q=>
       q.x===s.x&&q.y===s.y&&q.kind===s.kind&&q.status===s.status)))return first;
  const group=next.report.issues.find(i=>i.kind==='wall'&&i.status==='corrected');
  if(group)group.count+=restored.size;
  else next.report.issues.push({kind:'wall',status:'corrected',count:restored.size});
  for(const p of restored)next.report.sites.push({kind:'wall',status:'corrected',x:p.x,y:p.y});
  if(outlines.length){
    next.report.issues.push({kind:'outline',status:'corrected',count:outlines.length});
    for(const point of outlines)next.report.sites.push({...point,status:'corrected'});
    next.report.repaired+=outlines.length;
  }
  next.report.checked+=restored.size;
  next.report.repaired+=restored.size;
  return next;
}
function inspect(sheet:SheetPixels,level:VolumeLevel,options:Options|undefined,pockets?:WallTrace[]):
  {level:VolumeLevel;report:VolumeReport}{
  // A watch list is local to this pass. It freezes only the affected
  // visual repair and increases sampling for the requested categories.
  // Exact duplicates remain removable regardless of the watch list.
  const watch=new Set(options?.watch?.slice(0,8));
  // An observation from a different drawing requests extra measurements.
  // Only an explicit assessment, import or shared check can freeze a whole
  // category. New findings here still veto a repair in the usual second pass.
  const checks=new Set([...watch,...options?.automatic?.slice(0,8)??[]]);
  const stop=(kind:Kind)=>({level,report:{checked:1,repaired:0,remaining:1,
    issues:[{kind,status:'review' as const,count:1}]}});
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||extent>2400||
    w*h>4_000_000||pixels?.length!==w*h||!(level.width>0&&level.height>0)||
    !(Math.abs(w*level.height/(h*level.width)-1)<.003))return stop('evidence');
  const rings=level.footprints??[];
  if(!rings.length||rings.length>1365||rings.reduce((n,r)=>n+(r?.length??0),0)>4096||
     !rings.every(simple))return stop('slab');
  if(level.rooms.length>512||level.rooms.some(r=>r.polygon&&
    (r.polygon.length>512||!r.polygon.every(valid))))return stop('outline');
  const walls=level.structuralWalls??[],glass=level.sliders??[],stairs=level.stairs??[];
  const secondary=(v:VolumeLevel)=>[v.halls,v.sideAccess,v.suiteAccess,v.slidingAccess,
    v.passages,v.openings,v.doors,v.posts,v.rails,v.thresholds,v.panelTracks,v.swingPairs];
  const other=secondary(level);
  if(walls.length>512||glass.length>100||stairs.length>100||other.some(x=>x&&x.length>200)||
    [...walls,...glass,...other.flatMap(a=>a??[])].some(s=>!s||!valid(s.a)||!valid(s.b))||
    furniture.some(k=>(level[k]?.length??0)>(k==='chairs'?160:100))||(level.decks?.length??0)>100)return stop('evidence');
  const quads=[...furniture.flatMap(k=>level[k]??[]),...stairs,...level.decks??[]];
  if(quads.some(r=>r?.length!==4||!simple(r)))return stop('outline');
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const tone=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 255;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  // Eliminate disjoint rings before repeated point tests. Still check
  // every relevant outline, including nested holes and edge contacts.
  const bounds=rings.map(ring=>{
    let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
    for(const p of ring){l=Math.min(l,p.x);r=Math.max(r,p.x);t=Math.min(t,p.y);b=Math.max(b,p.y);}
    return {ring,l,r,t,b};
  });
  const supported=(p:Point)=>{
    let hit=false;
    for(const {ring,l,r,t,b} of bounds){
      if(p.x>=l&&p.x<=r&&p.y>=t&&p.y<=b&&insideRoom(p,ring))hit=!hit;
    }
    return hit;
  };
  function frame(line:WallTrace){
    const a=px(line.a),b=px(line.b),length=dist(a,b);
    const u=(b.x-a.x)/(length||1),v=(b.y-a.y)/(length||1);
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const ink=(t:number,d:number)=>tone(a.x+t*u-d*v,a.y+t*v+d*u);
    return {length,along,across,ink};
  }
  // An inferred pane alone is not evidence that a wall is wrong. Look
  // for two continuous tracks enclosing a changing, partly open channel.
  function proof(line:WallTrace & {panels?:number}){
    if(![2,3,4,5,6].includes(line.panels??0)||![.2,.5,.8].every(t=>supported(mix(line.a,line.b,t))))return false;
    const {length,ink}=frame(line);
    if(length<40)return false;
    const rows=Array.from({length:17},(_,j)=>{
      let dark=0,light=0;
      for(let i=0;i<31;i++){
        const value=ink(length*(.08+.84*i/30),j-8);
        if(value<105)dark++;
        if(value>190)light++;
      }
      return {dark,light};
    });
    for(let i=0;i<rows.length;i++)for(let j=i+3;j<=i+8&&j<rows.length;j++){
      if(rows[i].dark<28||rows[j].dark<28||i>9||j<7)continue;
      if(rows.slice(i+1,j).some(r=>r.dark>=6&&r.light>=6))return true;
    }
    return false;
  }
  const banks=glass.map(line=>({...frame(line),verified:proof(line)}));
  const edges=rings.flatMap(r=>r.map((a,i)=>({a,b:r[(i+1)%r.length]})));
  const decks=level.decks??[];
  // The viewer retains only these decks and extrudes exactly three
  // parapets. The closing edge meets the facade and still needs a check.
  // Never suppress an alert for an adjacent or merely parallel stroke.
  const parapets=new Set<string>();
  const spanId=(a:Point,b:Point)=>[key(a),key(b)].sort().join('/');
  if(level.structuralWalls!==undefined)for(const deck of decks){
    const c=deck.reduce((sum,p)=>({x:sum.x+p.x/4,y:sum.y+p.y/4}),{x:0,y:0});
    if(![c,...deck.map(p=>({x:p.x*.85+c.x*.15,y:p.y*.85+c.y*.15}))].every(supported))continue;
    for(let i=0;i<3;i++)parapets.add(spanId(deck[i],deck[i+1]));
  }
  const boundaries=edges.concat(decks.flatMap(r=>r.map((a,i)=>({a,b:r[(i+1)%r.length]}))));
  // A bounding box or a centre test can be wrong near a courtyard. Only
  // discard a fully disjoint symbol with neither a crossing nor a floor
  // island inside it. Decks are protected even if their outline is partial.
  function disjoint(q:Point[]){
    if(q.some(p=>supported(p)||decks.some(d=>insideRoom(p,d))))return false;
    for(const {a,b} of boundaries){
      if(insideRoom(a,q))return false;
      for(let i=0;i<4;i++)if(intersects(a,b,q[i],q[(i+1)%4]))return false;
    }
    return true;
  }
  const center=(q:Point[])=>mix(mix(q[0],q[2],.5),mix(q[1],q[3],.5),.5);
  // Check raster support for each substantial outline, including holes.
  // Never infer a new surface merely because one edge is unsubstantiated.
  function rimEvidence(ring:Point[]){
    let samples=0,ink=0;
    for(let i=0;i<ring.length;i++){
      const a=px(ring[i]),b=px(ring[(i+1)%ring.length]);
      const n=Math.min(32,Math.ceil(dist(a,b)/4));
      for(let j=0;j<n;j++){
        const point=mix(a,b,(j+.5)/n);
        samples++;
        for(let d=-3;d<=3;d++)if(Math.min(tone(point.x+d,point.y),tone(point.x,point.y+d))<185){
          ink++;
          break;
        }
      }
    }
    return samples<24||ink>=samples*.2;
  }
  // The symbol must be inside one slab with clear floor on both sides.
  // Never apply an interior inference to a facade, a courtyard or a stair.
  function internalDoor(gap:WallTrace,count=false){
    const reject=(why:'edge'|'obstruction'|'overlap')=>{
      if(count)coverage[why]++;
      return false;
    };
    const a=px(gap.a),b=px(gap.b),len=dist(a,b);
    if(!(len>0))return false;
    const crossSection=(t:number,d:number)=>{
      const p=mix(a,b,t);
      return {x:(p.x-d*(b.y-a.y))*100/w,y:(p.y+d*(b.x-a.x))*100/h};
    };
    const corridor=[crossSection(.1,-.38),crossSection(.9,-.38),crossSection(.9,.38),crossSection(.1,.38)];
    if(!corridor.every(supported))return reject('edge');
    if(edges.some(e=>insideRoom(e.a,corridor)||corridor.some((p,i)=>intersects(p,corridor[(i+1)%4],e.a,e.b))))return reject('edge');
    if([...decks,...stairs].some(r=>corridor.some(p=>insideRoom(p,r))||r.some((p,i)=>
      insideRoom(p,corridor)||corridor.some((q,j)=>intersects(p,r[(i+1)%4],q,corridor[(j+1)%4])))))return reject('obstruction');
    if(protectedLines.some(e=>intersects(e.a,e.b,corridor[0],corridor[2])||
      intersects(e.a,e.b,corridor[1],corridor[3])))return reject('overlap');
    return true;
  }
  // The same swing can be visible on both faces of a thick partition.
  // Cut both traces but count the actual doorway once, in sheet pixels.
  function sameDoor(a:WallTrace,b:WallTrace){
    const {across,along,length}=frame(a);
    const p=px(b.a),q=px(b.b);
    return Math.abs(across(p)-across(q))<length*.15 &&
      Math.hypot(across(p)+across(q),along(p)+along(q)-length)<length*.67;
  }
  // Retry exactly once on a copy. Both sides must survive the normal
  // floor, stair, wall and fixture checks. Roll back the entire tentative
  // change if any opening is unconfirmed or the second pass reports an issue.
  if(!pockets&&!options?.conservative&&rings.length>1&&
     !['slab','wall','door','stairs','glazing','outline','evidence'].some(k=>watch.has(k as Kind))){
    const swings=swingVoids(sheet,rings,walls);
    const wet=watch.has('sanitary')?undefined:fixtureVoids(sheet,level);
    const holes=new Set([...swings.keys(),...wet?.holes??[]]);
    if(holes.size){
      const footprints=rings.filter(r=>!holes.has(r));
      const next=inspect(sheet,{...level,footprints},options,wet?.sliding??[]);
      const openings=[...next.level.doors??[],...next.level.passages??[]];
      const confirmed=[...swings.values()].every(pair=>pair.every(g=>openings.some(d=>sameDoor(g,d))));
      if(confirmed&&!next.report.remaining){
        const {report}=next;
        report.checked+=holes.size;
        report.repaired+=holes.size;
        report.issues.push({kind:'slab',status:'corrected',count:holes.size});
        for(const ring of holes)if((report.sites?.length??0)<32)
          report.sites?.push({kind:'slab',status:'corrected',x:ring[0].x,y:ring[0].y});
        return next;
      }
    }
  }
  function connectingGate(gap:WallTrace){
    if(!valid(gap.a)||!valid(gap.b)||!internalDoor(gap))return false;
    const p=mix(gap.a,gap.b,.06),q=mix(gap.a,gap.b,.94);
    return !quads.some(r=>insideRoom(p,r)||insideRoom(q,r)||r.some((v,i)=>intersects(p,q,v,r[(i+1)%4])));
  }
  const unique:WallTrace[]=[];
  // The line detector works on dark pixels. Show its support so two
  // clients can distinguish an image discrepancy from a geometry veto.
  let ink=0;
  for(let i=0;i<pixels.length;i++){
    const c=pixels[i];
    if((c&255)+(c>>>8&255)+(c>>>16&255)<414)ink++;
  }
  const coverage:Coverage={ink,edge:0,obstruction:0,overlap:0,width:w,height:h,walls:walls.length,rooms:level.rooms.length,
    symbols:0,interior:0,secondPass:false};
  const fixtures={baths:level.baths??[],basins:level.basins??[],toilets:level.toilets??[]};
  const fixedItems=[...stairs,...decks];
  const protectedLines=[...glass,...other.flatMap(a=>a??[])];
  const spans=new Map<WallTrace,ReturnType<typeof doorSpans>>();
  const checkConnections=connectionChecks(sheet);
  // An unchanged quad has identical inset points throughout one review.
  // Cache support only within this inspection, separately for both insets.
  const ordinary=new Map<Point[],boolean>(),detailedSupport=new Map<Point[],boolean>();
  // A repeated review must independently recover every displayed edge.
  const priorWalks=level.walkways;
  let existingWalks:Point[][]|undefined;
  if(priorWalks?.length&&priorWalks.length<=16&&priorWalks.every(r=>r?.length===4&&simple(r))&&
     options?.lines&&!watch.size&&!options.conservative){
    const same=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y;
    const gaps=edges.filter(e=>priorWalks.some(q=>same(q[0],e.a)&&same(q[1],e.b)));
    const verified=exteriorWalks(sheet,level,options.lines,gaps)?.walkways;
    if(verified?.length===priorWalks.length&&verified.every((q,i)=>q.every((p,j)=>same(p,priorWalks[i][j]))))
      existingWalks=priorWalks;
  }
  const measure=(source:VolumeLevel,propose:boolean,duplicatesOnly=false,verifiedWalks=existingWalks)=>{
    const flags=new Map<string,Kind>();
    const positions=new Map<string,Point>();
    function note(kind:Kind,id:string,at?:Point){
      const token=kind+'/'+id;
      flags.set(token,kind);
      if(at&&valid(at))positions.set(token,{x:at.x,y:at.y});
    }
    const candidate={...source};
    let checked=rings.length,changes=0,sensitive=0;
    const canAdjust=propose&&!duplicatesOnly;
    if(checks.has('slab')||watch.has('evidence')){
      for(const [index,ring] of rings.entries()){
        checked++;
        if(!rimEvidence(ring))note('slab',String(index),mix(ring[0],ring[1],.5));
      }
    }
    for(const [i,r] of source.rooms.entries()){
      if(r.kind!=='room'||r.axis||r.reference)continue;
      checked++;
      const polygon=r.polygon;
      if(!polygon?.length||!valid(r)||!supported(r)){note('outline',String(i),valid(r)?r:polygon?.[0]);continue;}
      if(checks.has('outline')){
        // Corners inset from the printed boundary avoid judging the shared
        // line between rooms. Only inspect samples inside a concave room.
        checked++;
        let misses=0;
        for(let j=0;j<8;j++){
          const point=mix(polygon[Math.floor(j*polygon.length/8)],r,.12);
          if(insideRoom(point,polygon)&&!supported(point))misses++;
        }
        if(misses>=2||!simple(polygon))note('outline',String(i),valid(r)?r:polygon?.[0]);
      }
    }
    for(const k of furniture){
      const kind=k==='baths'||k==='toilets'||k==='basins'||k==='serviceSinks'||k==='bidets'?'sanitary':'furniture';
      const items=source[k];
      if(!items?.length)continue;
      const keep=items.filter(q=>{
        checked++;
        const middle=center(q),inset=watch.has(kind) ? .03 : .1;
        const checkedSupport=watch.has(kind)?detailedSupport:ordinary;
        let inside=checkedSupport.get(q);
        if(inside===undefined){
          inside=supported(middle)&&q.every(p=>supported(mix(p,middle,inset)));
          checkedSupport.set(q,inside);
        }
        if(inside)return true;
        note(kind,k+q.map(key).join('/'),middle);
        if(!canAdjust||options?.conservative||watch.has(kind)||!disjoint(q))return true;
        sensitive++;changes++;
        return false;
      });
      if(keep.length!==items.length)candidate[k]=keep;
    }
    for(const [index,q] of (source.stairs??[]).entries()){
      checked++;
      const run=source.stairRuns?.[index];
      const pts=q.map(px);
      // In detailed mode count separate transverse strokes rather than
      // accepting a broad dark patch as a sequence of treads.
      const detailed=checks.has('stairs');
      const n=detailed?Math.min(512,Math.max(32,Math.round(dist(pts[0],pts[3])))):25;
      let rows=0,bands=0,active=false;
      for(let k=1;k<=n;k++){
        const a=mix(pts[0],pts[3],k/(n+1)),b=mix(pts[1],pts[2],k/(n+1));
        let ink=0;
        for(let i=1;i<=9;i++){
          const p=mix(a,b,i/10);
          if(tone(p.x,p.y)<205)ink++;
        }
        if(ink>=5){rows++;if(!active)bands++;}
        active=ink>=5;
      }
      if(detailed)checked++;
      if(!supported(center(q))||rows<2||(detailed&&bands<Math.max(2,(run?.steps??4)*.5))||(run&&(!Number.isInteger(run.steps)||run.steps<2||run.steps>48)))
        note('stairs',String(index),center(q));
    }
    const seen=new Set<string>(),result:WallTrace[]=[],prior:WallTrace[]=[];
    const current=source.structuralWalls??[];
    const doors=[...source.doors??[]];
    const linked=checkConnections(current,connectingGate);
    const returns:WallTrace[]=[];
    const keep=new Set(fixtureWalls(sheet,current,fixtures,rings));
    let probeBudget=50000;
    for(const line of current){
      checked++;
      const id=spanId(line.a,line.b);
      if(seen.has(id)||dist(line.a,line.b)===0){
        note('wall','duplicate/'+id,mix(line.a,line.b,.5));
        if(propose){changes++;continue;}
      }
      seen.add(id);
      const a=px(line.a),b=px(line.b);
      if(checks.has('wall')&&dist(a,b)>=12){
        // Near duplicates may be the two faces of a real partition.
        // Compare both end points, including opposite drawing direction.
        checked++;
        if(prior.some(other=>{
          const p=px(other.a),q=px(other.b);
          return Math.max(dist(p,a),dist(q,b))<=1||Math.max(dist(q,a),dist(p,b))<=1;
        }))note('wall','near/'+id,mix(line.a,line.b,.5));
        prior.push(line);
      }
      const cuts:{lo:number;hi:number}[]=[];
      for(const bank of banks){
        const start=bank.along(a),end=bank.along(b),span=Math.abs(end-start);
        if(span<12||Math.abs(bank.across(a)-bank.across(b))>span*.045)continue;
        const lo=Math.max(0,Math.min(start,end)),hi=Math.min(bank.length,Math.max(start,end));
        if(hi-lo<Math.max(12,Math.min(span,bank.length)*.65))continue;
        const t=(lo-start)/(end-start),z=(hi-start)/(end-start);
        const separation=Math.max(Math.abs(bank.across(mix(a,b,t))),Math.abs(bank.across(mix(a,b,z))));
        if(separation>(watch.has('glazing')?4:3))continue;
        note('glazing',id,mix(line.a,line.b,(t+z)/2));
        if(canAdjust&&!watch.has('glazing')&&bank.verified&&separation<=(options?.conservative ? .35 : 1.75))
          cuts.push({lo:Math.min(t,z),hi:Math.max(t,z)});
      }
      // A printed door leaf can be as dark as the adjacent wall. Only a
      // separately substantiated swing and two returns can open the span.
      if(!flags.has('glazing/'+id)&&dist(a,b)>=22){
        probeBudget-=Math.ceil(dist(a,b));
        if(probeBudget<0)note('evidence','door-budget');
        else{
          if(!spans.has(line)){
            const first=doorSpans(sheet,line);
            spans.set(line,first.length||!coverage.secondPass?first:parallelSpans(sheet,line));
          }
          const ordinary=spans.get(line)!;
          const additional=linked.get(line)?.filter(g=>!ordinary.some(o=>o.lo<g.hi&&o.hi>g.lo));
          const gaps=additional?.length?[...ordinary,...additional]:ordinary;
          if(propose&&!duplicatesOnly)coverage.symbols+=gaps.length;
          for(const {lo,hi,threshold} of gaps){
            if(!(lo>=0&&hi>lo&&hi<=1))continue;
            const door={a:mix(line.a,line.b,threshold?.lo??lo),b:mix(line.a,line.b,threshold?.hi??hi)};
            if(threshold){
              const p=mix(door.a,door.b,.1),q=mix(door.a,door.b,.9);
              if(!valid(door.a)||!valid(door.b)||current.some(e=>e!==line&&intersects(p,q,e.a,e.b))||
                 quads.some(r=>insideRoom(p,r)||r.some((v,i)=>intersects(p,q,v,r[(i+1)%4]))))continue;
            }
            if(!internalDoor(door,propose&&!duplicatesOnly))continue;
            const middle=mix(door.a,door.b,.5);
            const ref=unique.find(d=>sameDoor(d,door))??door;
            if(ref===door)unique.push(door);
            note('door',spanId(ref.a,ref.b),middle);
            if(!canAdjust||options?.conservative||watch.has('door')||watch.has('wall')||doors.length>=64)continue;
            cuts.push({lo,hi});
            if(!doors.some(d=>sameDoor(d,door)))doors.push(door);
          }
        }
      }
      // Only a short isolated fixture outline can be retired. Keep real
      // openings, stair and deck crossings, and any line with a door arc.
      // Compare the entire resulting sheet again before committing it.
      if(!cuts.length&&!keep.has(line)&&!linked.has(line)&&!spans.get(line)?.length&&
         ![...protectedLines,...doors].some(e=>intersects(line.a,line.b,e.a,e.b))&&
         !fixedItems.some(q=>insideRoom(line.a,q)||q.some((p,i)=>intersects(line.a,line.b,p,q[(i+1)%4])))){
        note('sanitary',id,mix(line.a,line.b,.5));
        if(canAdjust&&!options?.conservative&&!watch.has('sanitary')&&!watch.has('wall')){
          sensitive++;changes++;continue;
        }
      }
      if(!cuts.length){result.push(line);continue;}
      let cursor=0;
      for(const {lo,hi} of cuts.sort((x,y)=>x.lo-y.lo)){
        if(lo-cursor>1e-8)result.push({a:mix(line.a,line.b,cursor),b:mix(line.a,line.b,lo)});
        cursor=Math.max(cursor,hi);
      }
      if(cursor<1-1e-8)result.push({a:mix(line.a,line.b,cursor),b:line.b});
      sensitive++;changes++;
    }
    // A cap at the printed end of a short double line can support a
    // missing partition. Recheck all apertures and fixtures before adding it.
    for(const line of bathroomReturns(sheet,current,fixtures,rings).slice(current.length)){
      const {a,b}=line;
      checked++;
      // The starting point is on an existing wall. Its centre may be
      // fractionally outside the slab edge. The rest must lie inside it.
      const inset=mix(a,b,1.5/dist(px(a),px(b)));
      if(!supported(inset)||edges.some(e=>intersects(inset,b,e.a,e.b))||
         [...protectedLines,...doors].some(e=>intersects(a,b,e.a,e.b))||
         quads.some(q=>insideRoom(a,q)||q.some((p,i)=>intersects(a,b,p,q[(i+1)%4]))))continue;
      note('wall','return/'+spanId(a,b),mix(a,b,.5));
      if(canAdjust&&!options?.conservative&&!watch.has('sanitary')&&!watch.has('wall')&&!watch.has('door')){
        returns.push(line);result.push(line);sensitive++;changes++;
      }
    }
    if(canAdjust&&!options?.conservative&&!watch.has('wall')&&!watch.has('door')&&
       !source.doors?.length&&doors.length){
      // A crossing can be two traces of one independently detected swing.
      // Split only the measured sill, before the usual full-sheet verification.
      for(const door of doors){
        const split=pairedThreshold(sheet,current,result,door,spans,connectingGate,intersects);
        if(!split)continue;
        result.splice(split.index,1,...split.parts);
        sensitive++;changes++;
      }
      for(const line of landingMarks(sheet,result,doors)){
        checked++;
        if(!internalDoor(line)||quads.some(q=>insideRoom(line.a,q)||q.some((v,i)=>
          intersects(line.a,line.b,v,q[(i+1)%4]))))continue;
        note('wall','landing/'+spanId(line.a,line.b),mix(line.a,line.b,.5));
        result.splice(result.indexOf(line),1);
        sensitive++;changes++;
      }
    }
    if(source.structuralWalls&&changes)candidate.structuralWalls=result;
    if(doors.length!==(source.doors?.length??0))candidate.doors=doors;
    // A continuous heavy stroke at the rear edge can be a missed return
    // or a low parapet. Flag it, never close an opening on that basis.
    // Check coverage against the candidate, including newly classified
    // gallery rails, without accepting edges that were removed from it.
    const all=[...current,...source.sliders??[],...secondary(source).flatMap(a=>a??[])];
    let probes=0;
    for(const edge of edges){
      const {length,along,across,ink}=frame(edge);
      if(length<Math.max(32,extent*.028))continue;
      if(++probes>160){note('evidence','budget');break;}
      checked++;
      if(parapets.has(spanId(edge.a,edge.b)))continue;
      // Only a freshly measured, rendered walk can support its own edge.
      // Demand the whole span, including the ends, within a single stroke.
      if(verifiedWalks&&source.walkways===verifiedWalks&&verifiedWalks.some(q=>{
        const a=px(q[0]),b=px(q[1]);
        return Math.max(Math.abs(across(a)),Math.abs(across(b)))<=2&&
          along(a)<=2&&along(b)>=length-2;
      }))continue;
      if(all.some(line=>{
        const a=px(line.a),b=px(line.b);
        return Math.max(Math.abs(across(a)),Math.abs(across(b)))<Math.max(6,extent*.006)&&
          Math.min(length,Math.max(along(a),along(b)))-Math.max(0,Math.min(along(a),along(b)))>length*.18;
      }))continue;
      let dense=0;
      for(let i=1;i<=31;i++){
        let marks=0;
        for(let j=-3;j<=3;j++)if(ink(i*length/32,j)<155)marks++;
        if(marks>=2)dense++;
      }
      if(dense>=30)note('wall','edge/'+key(edge.a),mix(edge.a,edge.b,.5));
    }
    return {candidate,checked,flags,changes,sensitive,positions,returns};
  };
  let before=measure(level,true);
  // A large multi-room drawing with no apparent access warrants a second
  // reading. Keep the same vetoes, budget the work, and do not infer a
  // door from room count or from a neighbouring apartment.
  if(!unique.length&&!level.doors?.length&&walls.length>=12&&walls.length<=320&&
     level.rooms.length>=3&&!before.flags.has('evidence/door-budget')&&
     walls.reduce((n,r)=>n+dist(px(r.a),px(r.b)),0)<=24000){
    coverage.secondPass=true;
    coverage.symbols=coverage.edge=coverage.obstruction=coverage.overlap=0;
    spans.clear();
    before=measure(level,true);
  }
  coverage.interior=unique.length;
  function verify(plan:ReturnType<typeof measure>){
    if(!plan.changes||plan.sensitive>64||(plan.candidate.structuralWalls?.length??0)>512)return;
    const after=measure(plan.candidate,false);
    if(after.flags.size<before.flags.size&&[...after.flags.keys()].every(id=>before.flags.has(id)))
      return {level:plan.candidate,flags:after.flags};
  }
  // An unsafe visual adjustment must not prevent a separately validated
  // duplicate-only pass. No iterative retries or unbounded recursion.
  const accepted=verify(before)??(before.changes>before.sensitive&&before.sensitive
    ?verify(measure(level,true,true)):undefined);
  const final=accepted??{flags:new Map(before.flags),level};
  // Inspect the uncut drawing so a new cut cannot validate itself.
  // Existing openings are annotations, never counted as repairs.
  if(!level.passages&&walls.length&&!(options?.conservative||watch.has('door'))){
    // A verified terminal can serve as one jamb. Never feed an inferred
    // door cut back to the detector, even when it passed the audit.
    const added=before.returns.filter(r=>final.level.structuralWalls?.includes(r));
    const existing=openDoors(sheet,added.length?[...walls,...added]:walls);
    coverage.symbols+=existing.length;
    const passages=existing.filter(g=>internalDoor(g,true)&&!unique.some(d=>sameDoor(d,g)));
    const extra=connectedPassages(sheet,walls,final.level.structuralWalls??walls,
      [...final.level.doors??[],...passages],connectingGate);
    passages.push(...extra);
    coverage.symbols+=extra.length;
    coverage.interior+=passages.length;
    if(passages.length){
      final.level={...final.level,passages};
      before.checked+=passages.length;
    }
  }
  // Check access only after the independently supported door repairs.
  // An inferred threshold cannot justify a new swing. Verify both the
  // unchanged neighbouring geometry and the absence of new flags.
  if(!options?.conservative&&!watch.has('wall')&&!watch.has('door')&&!watch.has('sanitary')&&
     !level.halls&&!level.sideAccess&&final.level.structuralWalls&&!final.flags.size){
    const hall=restoreCorridors(sheet,options?.accessRooms
      ?{...final.level,rooms:options.accessRooms}:final.level);
    if(hall.gaps.length){
      const side=lateralAccess(sheet,{...final.level,structuralWalls:hall.walls},hall.gaps);
      const openings=hall.gaps.concat(side.gaps);
      const updated={...final.level,structuralWalls:side.walls,halls:hall.gaps,sideAccess:side.gaps};
      if(openings.every(g=>internalDoor(g))&&!measure(updated,false).flags.size){
        final.level=updated;
        before.checked+=openings.length;
      }
    }
  }
  // A bounded approach with printed steps is not an interior door.
  // Its paired interior opening must still pass the normal slab checks.
  if(!options?.conservative&&!['door','wall','glazing','stairs','slab'].some(k=>watch.has(k as Kind))&&
     !level.suiteAccess&&!level.slidingAccess&&final.level.structuralWalls&&!final.flags.size){
    const {walls:rest,gaps,sliding}=suiteAccess(sheet,final.level);
    if(gaps.length&&sliding.every(g=>internalDoor(g))){
      const updated={...final.level,structuralWalls:rest,suiteAccess:gaps,slidingAccess:sliding};
      if(!measure(updated,false).flags.size){
        final.level=updated;
        before.checked+=gaps.length+sliding.length;
      }
    }
  }
  // A floor repair is not by itself a reason to interrupt a partition.
  // Align each measured pocket with one remaining wall, exclude crossings
  // and test the resulting rendering again with all other openings in place.
  if(pockets?.length&&pockets.length<=16&&!final.flags.size&&final.level.structuralWalls){
    const cuts=new Map<WallTrace,WallTrace[]>();
    const sliding=[...final.level.slidingAccess??[]];
    const current=final.level.structuralWalls;
    for(const gap of pockets){
      if(!connectingGate(gap))continue;
      const a=px(gap.a),b=px(gap.b);
      const {along,across,length}=frame(gap);
      const matches=current.filter(e=>{
        const p=px(e.a),q=px(e.b);
        return Math.max(Math.abs(across(p)),Math.abs(across(q)))<1&&
          Math.min(along(p),along(q))<0&&Math.max(along(p),along(q))>length;
      });
      if(matches.length!==1||cuts.has(matches[0]))continue;
      const wall=matches[0],base=frame(wall);
      const u=base.along(a)/base.length,v=base.along(b)/base.length;
      const start=mix(wall.a,wall.b,Math.min(u,v)),end=mix(wall.a,wall.b,Math.max(u,v));
      const passage={a:start,b:end};
      if(!connectingGate(passage)||[...current,...sliding,...final.level.doors??[],...final.level.sideAccess??[],
          ...final.level.halls??[],...final.level.passages??[],...final.level.suiteAccess??[]]
          .some(line=>line!==wall&&(sameDoor(passage,line)||intersects(start,end,line.a,line.b))))continue;
      cuts.set(wall,[{a:wall.a,b:start},{a:end,b:wall.b}]);
      sliding.push(passage);
    }
    if(cuts.size&&current.length+cuts.size<=512){
      const updated={...final.level,structuralWalls:current.flatMap(e=>cuts.get(e)??[e]),slidingAccess:sliding};
      if(!measure(updated,false).flags.size){
        final.level=updated;
        before.checked+=cuts.size;
      }
    }
  }
  // Check small sanitary enclosures only after the general repair. A
  // short partial arc is insufficient without the opposite fixtures.
  if(!options?.conservative&&!['door','wall','slab','sanitary','stairs','glazing','evidence'].some(k=>watch.has(k as Kind))&&
     !final.flags.size&&final.level.structuralWalls){
    const corrected=basinWalls(sheet,final.level);
    const original=final.level.structuralWalls;
    if(corrected!==original){
      const adjusted={...final.level,structuralWalls:corrected};
      if(corrected.length<=512&&corrected.every(s=>valid(s.a)&&valid(s.b)&&dist(s.a,s.b)>0)&&
          !measure(adjusted,false).flags.size){
        final.level=adjusted;
        for(const wall of original)if(!corrected.includes(wall)){
          const id='sanitary/return/'+spanId(wall.a,wall.b);
          before.flags.set(id,'sanitary');
          before.positions.set(id,mix(wall.a,wall.b,.5));
          before.checked++;
        }
      }
    }
    const existing=final.level.doors??[];
    const wc=wcDoors(sheet,final.level,connectingGate);
    if(wc.gaps.length&&wc.gaps.length+existing.length<=64){
      const updated={...final.level,structuralWalls:wc.walls,doors:[...existing,...wc.gaps]};
      if(!measure(updated,false).flags.size){
        final.level=updated;
        const closet=dressingPassages(sheet,updated,wc.gaps,connectingGate);
        if(closet.gaps.length){
          const through={...updated,structuralWalls:closet.walls,slidingAccess:[...updated.slidingAccess??[],...closet.gaps]};
          if(!measure(through,false).flags.size){
            final.level=through;
            before.checked+=closet.gaps.length;
          }
        }
      }
    }
    // Check an adjoining entry separately. A verified swing can still
    // be blocked by a second trace. Never count the same leaf twice.
    const entry=wcEntry(sheet,final.level,connectingGate);
    const previous=final.level.doors??[];
    if(entry.walls!==final.level.structuralWalls&&entry.walls.length<=512&&previous.length+entry.gaps.length<=64&&
       entry.walls.every(s=>valid(s.a)&&valid(s.b)&&dist(s.a,s.b)>0)){
      const through={...final.level,structuralWalls:entry.walls,doors:[...previous,...entry.gaps]};
      if(!measure(through,false).flags.size)final.level=through;
    }
    // Check both ends of a double vanity independently. Access through
    // an adjacent dressing is not evidence that the next doorway is clear.
    const previousDoors=final.level.doors??[];
    const generated=previousDoors.filter(d=>!level.doors?.includes(d));
    const vanity=vanityDoors(sheet,final.level,connectingGate,generated);
    const join=joinDoorReturns(sheet,vanity.walls,vanity.doors,[...protectedLines,
      ...final.level.passages??[],...final.level.halls??[],...final.level.sideAccess??[],
      ...final.level.suiteAccess??[],...final.level.slidingAccess??[],...vanity.gaps],connectingGate);
    if(join.walls!==final.level.structuralWalls&&join.walls.every(s=>valid(s.a)&&valid(s.b)&&dist(s.a,s.b)>0)){
      const through={...final.level,structuralWalls:join.walls,doors:[...join.doors,...vanity.gaps]};
      if(!measure(through,false).flags.size){
        final.level=through;
        // The review marker must follow the actual cut without recording
        // another correction or moving a door supplied by the caller.
        join.doors.forEach((door,i)=>{
          const old=previousDoors[i];
          if(old===door)return;
          const id='door/'+spanId(old.a,old.b);
          if(before.flags.has(id))before.positions.set(id,mix(door.a,door.b,.5));
        });
      }
    }
    const partition=wetPartitions(sheet,final.level,connectingGate);
    if(partition.doors.length&&partition.walls.length<=512&&
       (final.level.doors?.length??0)+partition.doors.length<=64){
      const updated={...final.level,structuralWalls:partition.walls,
        doors:[...final.level.doors??[],...partition.doors],
        slidingAccess:[...final.level.slidingAccess??[],...partition.sliding]};
      if(!measure(updated,false).flags.size){
        final.level=updated;
        for(const wall of partition.repairs){
          const id='wall/partition/'+spanId(wall.a,wall.b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(wall.a,wall.b,.5));
          before.checked++;
        }
        before.checked+=partition.sliding.length;
      }
    }
    const priorWalls=final.level.structuralWalls;
    const clean=entryGrid(sheet,final.level,connectingGate);
    if(priorWalls&&clean!==priorWalls&&clean.length<=512){
      const adjusted={...final.level,structuralWalls:clean};
      if(!measure(adjusted,false).flags.size){
        final.level=adjusted;
        for(const wall of priorWalls)if(!clean.includes(wall)){
          const id='wall/axis/'+spanId(wall.a,wall.b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(wall.a,wall.b,.5));
          before.checked++;
        }
      }
    }
    const suite=insetSuite(sheet,final.level,connectingGate);
    if(suite&&suite.updated.structuralWalls.length<=512&&!measure(suite.updated,false).flags.size){
      final.level=suite.updated;
      for(const wall of suite.add){
        const id='wall/inset/'+spanId(wall.a,wall.b);
        before.flags.set(id,'wall');
        before.positions.set(id,mix(wall.a,wall.b,.5));
        before.checked++;
      }
      before.checked+=Number(!!suite.access)+Number(!!suite.sliding);
    }
    const linings=wcLinings(sheet,final.level,connectingGate);
    if(linings.length&&final.level.structuralWalls&&final.level.structuralWalls.length+linings.length<=512){
      const updated={...final.level,structuralWalls:[...final.level.structuralWalls,...linings]};
      if(!measure(updated,false).flags.size){
        final.level=updated;
        for(const wall of linings){
          const id='wall/lining/'+spanId(wall.a,wall.b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(wall.a,wall.b,.5));
          before.checked++;
        }
      }
    }
    const restored=(final.level.doors??[]).slice(existing.length);
    coverage.interior+=restored.length;
    coverage.symbols+=restored.length;
    before.checked+=restored.length;
    for(const gap of restored){
      const id='door/'+spanId(gap.a,gap.b);
      before.flags.set(id,'door');
      before.positions.set(id,mix(gap.a,gap.b,.5));
    }
  }
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','glazing','sanitary','furniture','slab'].some(k=>watch.has(k as Kind))){
    const bay=endBay(sheet,final.level,connectingGate);
    if(bay&&!measure(bay.updated,false).flags.size){
      final.level=bay.updated;
      const corrected=(kind:Kind,line:WallTrace)=>{
        const id=kind+'/bay/'+spanId(line.a,line.b);
        before.flags.set(id,kind);
        before.positions.set(id,mix(line.a,line.b,.5));
        before.checked++;
      };
      for(const wall of bay.repairs)corrected('wall',wall);
      for(const door of bay.gaps)corrected('door',door);
      if(bay.bare)corrected('glazing',bay.bare);
      coverage.interior+=bay.gaps.length;
      coverage.symbols+=bay.gaps.length;
    }
  }
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','evidence'].some(k=>watch.has(k as Kind))){
    const gallery=galleryLanding(sheet,final.level,connectingGate);
    if(gallery&&!measure(gallery.updated,false).flags.size){
      final.level=gallery.updated;
      for(const line of gallery.repairs){
        const id='wall/gallery/'+spanId(line.a,line.b);
        before.flags.set(id,'wall');
        before.positions.set(id,mix(line.a,line.b,.5));
        before.checked++;
      }
      before.checked+=gallery.gaps.length;
      coverage.interior+=gallery.gaps.length;
      coverage.symbols+=gallery.gaps.length;
    }
  }
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','evidence'].some(k=>watch.has(k as Kind))){
    const backing=wcBacking(sheet,final.level,connectingGate);
    if(backing&&!measure(backing.updated,false).flags.size){
      final.level=backing.updated;
      for(const line of backing.add){
        const id='wall/backing/'+spanId(line.a,line.b);
        before.flags.set(id,'wall');
        before.positions.set(id,mix(line.a,line.b,.5));
        before.checked++;
      }
    }
    const isolated=isolatedWC(sheet,final.level,connectingGate);
    if(isolated&&!measure(isolated.updated,false).flags.size){
      final.level=isolated.updated;
      for(const line of isolated.repairs){
        const id='wall/isolated/'+spanId(line.a,line.b);
        before.flags.set(id,'wall');
        before.positions.set(id,mix(line.a,line.b,.5));
        before.checked++;
      }
    }
  }
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','evidence'].some(k=>watch.has(k as Kind))){
    const service=serviceStair(sheet,final.level,connectingGate);
    if(service&&!measure(service.updated,false).flags.size){
      final.level=service.updated;
      const mark=(kind:Kind,{a,b}:WallTrace)=>{
        const id=kind+'/service/'+spanId(a,b);
        before.flags.set(id,kind);
        before.positions.set(id,mix(a,b,.5));
        before.checked++;
      };
      for(const line of service.repairs)mark('wall',line);
      for(const q of service.sinks)mark('sanitary',{a:q[0],b:q[2]});
      if(service.opening)mark('glazing',service.opening);
    }
  }
  // Check again after all late repairs. Only the display copy changes,
  // never the lines used to register two storeys or the source evidence.
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','evidence'].some(k=>watch.has(k as Kind))){
    const sides=gallerySides(sheet,final.level);
    if(sides&&!measure(sides.updated,false).flags.size){
      final.level=sides.updated;
      for(const {a,b} of sides.repairs){
        const id='wall/galleryEnd/'+spanId(a,b);
        before.flags.set(id,'wall');
        before.positions.set(id,mix(a,b,.5));
        before.checked++;
      }
    }
    const source=final.level.structuralWalls??[];
    const aligned=skewReturns(sheet,final.level);
    const merged=reconcileWalls(sheet,{...final.level,structuralWalls:aligned});
    const cleaned=alignShortReturns(sheet,{...final.level,structuralWalls:merged});
    if(cleaned.length&&cleaned!==source){
      const adjusted={...final.level,structuralWalls:cleaned};
      if(!measure(adjusted,false).flags.size){
        final.level=adjusted;
        const kept=new Set(cleaned);
        for(const {a,b} of source.filter(l=>!kept.has(l))){
          const id='wall/joint/'+spanId(a,b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(a,b,.5));
          before.checked++;
        }
      }
    }
  }
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','evidence'].some(k=>watch.has(k as Kind))){
    const extra=insetPiers(sheet,final.level);
    const tops=final.level.insetCounters?.length?[]:insetCounter(sheet,final.level);
    const basins=final.level.basins??[];
    const aligned=tops.length?alignedBasins(basins,tops,sheet):basins;
    if((tops.length||extra.length)&&(final.level.posts?.length??0)+extra.length<=200&&
        aligned.every(r=>r.every(valid)&&simple(r))){
      const adjusted={...final.level,...(tops.length?{insetCounters:tops,basins:aligned}:{}),
        ...(extra.length?{posts:[...final.level.posts??[],...extra]}:{})};
      if(!measure(adjusted,false).flags.size){
        final.level=adjusted;
        for(const [kind,lines] of [['wall',extra],['sanitary',tops.map(q=>({a:q[0],b:q[2]}))]] as const){
          for(const {a,b} of lines){
            const id=kind+'/recess/'+spanId(a,b);
            before.flags.set(id,kind);
            before.positions.set(id,mix(a,b,.5));
            before.checked++;
          }
        }
      }
    }
  }
  // Classify casework only after the stair, sanitary fixtures and all
  // existing door spans are stable. Keep the edits to fronts and openings
  // atomic with the cabinet geometry that justifies them.
  if(!options?.conservative&&!final.flags.size&&!final.level.wardrobes?.length&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','evidence'].some(k=>watch.has(k as Kind))){
    const accept=(result:{walls:WallTrace[];wardrobes:Point[][];gaps?:WallTrace[];posts?:VolumeLevel['posts']}|undefined)=>{
      if(!result?.wardrobes.length||result.walls.length>512||!result.walls.length)return;
      const {walls,wardrobes,gaps=[],posts=[]}=result,source=final.level;
      if((source.posts?.length??0)+posts.length>200||posts.some(p=>
        !p.square||!valid(p.a)||!valid(p.b)||dist(p.a,p.b)<=0||
        !supported(mix(p.a,p.b,.5))))return;
      const items=[...source.wardrobes??[],...wardrobes],access=[...source.slidingAccess??[],...gaps];
      if(items.length>100||access.length>100||walls.some(l=>!valid(l.a)||!valid(l.b)||dist(l.a,l.b)<=0))return;
      const occupied=[...furniture.flatMap(k=>source[k]??[]),...source.stairs??[],...source.decks??[]];
      const fixed=[...secondary(source).flatMap(g=>g??[]),...source.sliders??[],...gaps,...posts];
      for(const q of wardrobes){
        if(q.length!==4||!simple(q)||!q.every(valid))return;
        const c=center(q),inset=q.map(p=>mix(p,c,.12));
        const through=({a,b}:WallTrace)=>insideRoom(a,inset)||insideRoom(b,inset)||
          inset.some((v,i)=>intersects(v,inset[(i+1)%4],a,b));
        if(!inset.every(supported)||fixed.some(through)||occupied.some(r=>insideRoom(c,r)||insideRoom(center(r),inset)||
          r.some((a,i)=>through({a,b:r[(i+1)%4]}))))return;
        occupied.push(q);
      }
      const adjusted={...source,structuralWalls:walls,wardrobes:items,
        ...(posts.length?{posts:[...source.posts??[],...posts]}:{}),...(gaps.length?{slidingAccess:access}:{})};
      if(measure(adjusted,false).flags.size)return;
      final.level=adjusted;
      const mark=(kind:Kind,a:Point,b:Point)=>{
        const id=kind+'/wardrobe/'+spanId(a,b);
        before.flags.set(id,kind);
        before.positions.set(id,mix(a,b,.5));
        before.checked++;
      };
      for(const [a,,b] of wardrobes)mark('furniture',a,b);
      for(const {a,b} of gaps)mark('door',a,b);
      for(const {a,b} of posts)mark('wall',a,b);
      const kept=new Set(walls);
      for(const l of source.structuralWalls??[])if(!kept.has(l))mark('wall',l.a,l.b);
    };
    accept(pairedWardrobes(sheet,final.level,connectingGate));
    accept(singleWardrobes(sheet,final.level));
    accept(hallWardrobes(sheet,final.level));
    accept(insetWardrobes(sheet,final.level));
  }
  // Resolve the wall behind the washbasin before deriving its inside face.
  // Keep the entire repair atomic, including the adjoining sliding opening.
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','evidence'].some(k=>watch.has(k as Kind))){
    const source=final.level;
    const fit=wcVestibule(sheet,source);
    if(fit&&clearVestibule(source,fit)){
      const adjusted={...source,structuralWalls:fit.walls,doors:fit.doors,slidingAccess:fit.slidingAccess,
        ...(fit.posts?{posts:fit.posts}:{})};
      if(!measure(adjusted,false).flags.size){
        const mark=(kind:Kind,{a,b}:WallTrace)=>{
          const id=kind+'/vestibule/'+spanId(a,b);
          before.flags.set(id,kind);
          before.positions.set(id,mix(a,b,.5));
          before.checked++;
        };
        const kept=new Set(fit.walls);
        for(const l of source.structuralWalls??[])if(!kept.has(l))mark('wall',l);
        for(const l of fit.doors)if(!source.doors?.includes(l))mark('door',l);
        for(const l of fit.slidingAccess)if(!source.slidingAccess?.includes(l))mark('door',l);
        for(const l of fit.posts??[])if(!source.posts?.includes(l))mark('wall',l);
        const added=fit.doors.length-(source.doors?.length??0);
        coverage.interior+=added;
        coverage.symbols+=added;
        final.level=adjusted;
      }
    }
  }
  if(!options?.conservative&&!watch.has('door')&&!watch.has('wall')&&!final.flags.size&&
     final.level.passages?.length&&final.level.structuralWalls&&!level.jambs){
    const jambs=passageJambs(sheet,final.level.passages,final.level.structuralWalls);
    if(jambs.length&&jambs.every(l=>supported(mix(l.a,l.b,.5))&&
      !quads.some(q=>insideRoom(l.a,q)||q.some((v,i)=>intersects(l.a,l.b,v,q[(i+1)%4])))))
      final.level={...final.level,jambs};
  }
  if(!options?.conservative&&!final.flags.size&&!watch.has('sanitary')&&!watch.has('evidence')&&
     final.level.baths?.length&&!final.level.bathTaps){
    const bathTaps=final.level.baths.map(q=>bathTap(sheet,q));
    if(bathTaps.some(Boolean))final.level={...final.level,bathTaps};
  }
  if(!options?.conservative&&!final.flags.size&&final.level.basins?.length&&!final.level.basinFaces&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','evidence'].some(k=>watch.has(k as Kind))){
    const source=final.level,original=source.basins!;
    const {basins,basinFaces}=handBasins(sheet,{...source,basins:alignBasinPairs(sheet,source)});
    const changed=basins.filter((q,i)=>q!==original[i]);
    if(changed.length&&changed.every(q=>simple(q)&&q.every(p=>valid(p)&&supported(p)))){
      const adjusted={...source,basins,...(basinFaces.some(Boolean)?{basinFaces}:{})};
      if(!measure(adjusted,false).flags.size){
        final.level=adjusted;
        for(const q of changed){
          const id='sanitary/basin/'+spanId(q[0],q[2]);
          before.flags.set(id,'sanitary');
          before.positions.set(id,center(q));
          before.checked++;
        }
      }
    }
  }
  // Fit loose furniture last, after all walls, doors and fixtures have
  // settled. Never close a doorway or cut a wall to fit a guessed symbol.
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&final.level.beds?.length&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','evidence'].some(k=>watch.has(k as Kind))){
    type Item='wardrobes'|'nightstands'|'consoles'|'bayCabinets'|'benches'|'tables'|'armchairs'|'chairs'|'loungers';
    const accept=(groups:Partial<Record<Item,Point[][]>>,walls=final.level.structuralWalls!)=>{
      const source=final.level;
      if(!walls.length||walls.length>512||walls.some(l=>!valid(l.a)||!valid(l.b)||dist(l.a,l.b)===0))return;
      const adjusted={...source,structuralWalls:walls};
      if(groups.chairs?.length&&!source.chairs?.length)adjusted.slattedSeating=true;
      const fixed=[...walls,...secondary(source).flatMap(g=>g??[]),...source.sliders??[],...source.jambs??[]];
      const occupied=[...furniture.flatMap(k=>k==='rugs'?[]:source[k]??[]),...source.stairs??[]];
      const added:Point[][]=[];
      for(const field of Object.keys(groups) as Item[]){
        const items=groups[field]??[];
        if(!items.length)continue;
        if(items.length+(source[field]?.length??0)>100)return;
        for(const q of items){
          if(q.length!==4||!simple(q))return;
          const c=center(q),inset=q.map(p=>mix(p,c,.16));
          if(![c,...inset].every(supported)||fixed.some(({a,b})=>
            insideRoom(a,inset)||insideRoom(b,inset)||
            inset.some((v,i)=>intersects(v,inset[(i+1)%4],a,b))))return;
          // Adjacent chairs may tuck under a tabletop. Their centres
          // must stay distinct from other pieces and the stair flights.
          if(occupied.some(r=>insideRoom(c,r)||insideRoom(center(r),inset)))return;
          occupied.push(q);added.push(q);
        }
        adjusted[field]=[...source[field]??[],...items];
      }
      if(!added.length||measure(adjusted,false).flags.size)return;
      final.level=adjusted;
      const mark=(kind:Kind,a:Point,b:Point)=>{
        const id=kind+'/casework/'+spanId(a,b);
        before.flags.set(id,kind);
        before.positions.set(id,mix(a,b,.5));
        before.checked++;
      };
      for(const [a,,b] of added)mark('furniture',a,b);
      const kept=new Set(walls);
      for(const l of source.structuralWalls??[])if(!kept.has(l))mark('wall',l.a,l.b);
    };
    const pairs=deckPairs(sheet,final.level);
    if(pairs.loungers.length&&pairs.loungers.length===pairs.tables.length)accept(pairs);
    const patio=deckSeats(sheet,final.level);
    if(patio.chairs.length&&patio.chairs.length===patio.tables.length)accept(patio);
    const armchairs=terraceArmchairs(sheet,final.level.coffeeTables??[],final.level.loungers??[],final.level.decks??[]);
    if(armchairs.length)accept({armchairs});
    if(!final.level.bayCabinets?.length){
      const pair=bayCabinets(sheet,final.level);
      if(pair)accept({bayCabinets:pair.cabinets},pair.walls);
    }
    const {nightstands,consoles}=bedsideFurniture(sheet,final.level);
    if(!final.level.nightstands?.length)accept({nightstands});

    const {benches,roundTables,seats}=bedroomExtras(sheet,final.level);
    if(!final.level.benches?.length)accept({benches});
    if(roundTables.length&&seats.length===2*roundTables.length)accept({tables:roundTables,armchairs:seats});
    if(!final.level.consoles?.length){
      const confirmed=roundTables.filter(q=>final.level.tables?.includes(q));
      accept({consoles:[...consoles,...deskReturns(sheet,confirmed)]});
    }
    for(const match of hatchedCases(sheet,final.level)){
      const walls=final.level.structuralWalls!.flatMap(l=>l===match.replace?match.with:[l]);
      accept({[match.kind]:[match.piece]},walls);
    }
  }
  // Check late joins on the final furniture layout. Nothing here edits
  // a room polygon, an annotation or the original drawing.
  if(!options?.conservative&&!final.flags.size&&final.level.structuralWalls&&
     !['wall','door','stairs','glazing','slab','sanitary','furniture','outline','evidence'].some(k=>watch.has(k as Kind))){
    const source=final.level;
    const joints=vanityJoints(sheet,source);
    let adjusted=joints?{...source,structuralWalls:joints.walls,
      ...(joints.added.length?{posts:[...source.posts??[],...joints.added]}:{})}:source;
    const corners=bathCorners(sheet,adjusted);
    if(corners!==adjusted.structuralWalls)adjusted={...adjusted,structuralWalls:corners};
    const trimmed=basinOverhang(sheet,adjusted);
    if(trimmed!==adjusted.structuralWalls)adjusted={...adjusted,structuralWalls:trimmed};
    const counters=counterContact(sheet,adjusted);
    if(counters.tops.length)adjusted={...adjusted,structuralWalls:counters.walls,
      insetCounters:[...adjusted.insetCounters??[],...counters.tops]};
    const fitted=bathSurrounds(sheet,adjusted);
    if(fitted.surrounds.length)adjusted={...adjusted,structuralWalls:fitted.walls,bathSurrounds:fitted.surrounds};
    const pans=seatPans(sheet,adjusted);
    if(pans)adjusted={...adjusted,toilets:pans.toilets,bidets:pans.bidets};
    adjusted=caseworkContact(sheet,adjusted);
    const panels=adjusted.headboardBackings?.length?[]:headboardBacking(sheet,adjusted);
    if(panels.length)adjusted={...adjusted,headboardBackings:panels};
    const landing=stairLandingJoints(sheet,adjusted);
    const openings=landing?[landing.gap,...landing.entry?[landing.entry]:[]]:[];
    // Only the interior door can go through the ordinary interior gate.
    // The entrance has its own swing and coincident slab-edge checks.
    let verified=false;
    if(landing&&landing.walls.length<=512&&(adjusted.doors?.length??0)+openings.length<=64&&
       connectingGate(landing.gap)&&openings.every(l=>valid(l.a)&&valid(l.b))){
      const withLanding={...adjusted,structuralWalls:landing.walls,doors:[...adjusted.doors??[],...openings]};
      if(!measure(withLanding,false).flags.size){
        adjusted=withLanding;
        verified=true;
      }
    }
    if(verified||adjusted!==source&&!measure(adjusted,false).flags.size){
      if(verified)for(const opening of openings){
        const {a,b}=opening,id='door/landing/'+spanId(a,b);
        before.flags.set(id,'door');
        before.positions.set(id,mix(a,b,.5));
        before.checked++;
        if(opening===landing?.gap)coverage.interior++;
        coverage.symbols++;
      }
      const cabinets=(['wardrobes','consoles','bayCabinets'] as const)
        .flatMap(k=>adjusted[k]?.filter(q=>!source[k]?.includes(q))??[]);
      for(const q of [...panels,...fitted.surrounds,...adjusted.caseworkLinings??[],...counters.tops,...cabinets,...pans?.changed??[]]){
        const kind=pans?.changed.includes(q)?'sanitary':'furniture';
        const id=kind+'/contact/'+spanId(q[0],q[2]);
        before.flags.set(id,kind);
        before.positions.set(id,center(q));
        before.checked++;
      }
      const kept=new Set(adjusted.structuralWalls);
      for(const {a,b} of [...source.structuralWalls!.filter(l=>!kept.has(l)),...joints?.added??[]]){
        const id='wall/joint/'+spanId(a,b);
        before.flags.set(id,'wall');
        before.positions.set(id,mix(a,b,.5));
        before.checked++;
      }
      final.level=adjusted;
    }
  }
  if(!options?.conservative&&!['wall','glazing','slab','outline','evidence'].some(k=>watch.has(k as Kind)))
  for(const detect of [loungeGlazing,adjacentGlazing,steppedGlazing]){
    const source=final.level;
    const tracks=detect(sheet,source,supported);
    if(tracks&&tracks.sliders.length+(source.sliders?.length??0)<=100){
      const adjusted={...source,structuralWalls:tracks.walls,sliders:[...source.sliders??[],...tracks.sliders]};
      const clear=tracks.sliders.every(({a,b})=>{
        const p=mix(a,b,.02),q=mix(a,b,.98);
        return !edges.some(e=>intersects(p,q,e.a,e.b))&&
          ![...stairs,...furniture.flatMap(k=>source[k]??[])].some(r=>insideRoom(p,r)||insideRoom(q,r)||
            r.some((v,i)=>intersects(p,q,v,r[(i+1)%4])));
      });
      const next=clear?measure(adjusted,false):undefined;
      if(next&&next.flags.size===final.flags.size&&[...next.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        for(const {a,b} of tracks.sliders){
          const id='glazing/track/'+spanId(a,b);
          before.flags.set(id,'glazing');
          before.positions.set(id,mix(a,b,.5));
          before.checked++;
        }
      }
    }
  }
  if(!options?.conservative&&final.level.sliders?.length&&final.level.structuralWalls&&
     !['wall','door','glazing','slab','evidence'].some(k=>watch.has(k as Kind))){
    const source=final.level;
    const added=glazingReturns(sheet,source,band=>{
      const crosses=({a,b}:WallTrace)=>insideRoom(a,band)||insideRoom(b,band)||
        band.some((p,i)=>intersects(p,band[(i+1)%4],a,b));
      const fixed=[...edges,...source.structuralWalls!,...secondary(source).flatMap(a=>a??[]),
        ...source.sliders??[],...source.jambs??[]];
      return band.every(supported)&&!fixed.some(crosses)&&
        ![...source.stairs??[],...source.decks??[],...furniture.flatMap(k=>source[k]??[])].some(r=>
          insideRoom(band[0],r)||r.some((a,i)=>crosses({a,b:r[(i+1)%r.length]})));
    });
    if(added.length&&source.structuralWalls!.length+added.length<=512){
      const adjusted={...source,structuralWalls:[...source.structuralWalls!,...added]};
      const next=measure(adjusted,false);
      if(next.flags.size===final.flags.size&&[...next.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        for(const {a,b} of added){
          const id='wall/glazing-return/'+spanId(a,b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(a,b,.5));
          before.checked++;
        }
      }
    }
  }
  if(!options?.conservative&&final.flags.size&&final.level.structuralWalls&&
     !['wall','door','glazing','slab','evidence'].some(k=>watch.has(k as Kind))){
    const source=final.level;
    const gaps=edges.filter(e=>final.flags.has('wall/edge/'+key(e.a)));
    const access=[...source.sliders??[],...secondary(source).flatMap(a=>a??[])];
    const occupied=[...stairs,...decks,...furniture.flatMap(k=>source[k]??[])];
    const added=edgeReturns(sheet,{...source,rooms:options?.accessRooms??source.rooms},gaps,access,occupied);
    if(added.length&&source.structuralWalls!.length+added.length<=512){
      const adjusted={...source,structuralWalls:[...source.structuralWalls!,...added]};
      const after=measure(adjusted,false);
      if(after.flags.size<final.flags.size&&[...after.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        final.flags=after.flags;
      }
    }
    if(!watch.size&&!pockets){
      const open=gaps.filter(e=>final.flags.has('wall/edge/'+key(e.a)));
      const extra=inkReturns(sheet,final.level,open,access,occupied);
      if(extra.length&&final.level.structuralWalls!.length+extra.length<=480){
        const adjusted={...final.level,structuralWalls:[...final.level.structuralWalls!,...extra]};
        const after=measure(adjusted,false);
        const cleared=open.filter(e=>!after.flags.has('wall/edge/'+key(e.a)));
        if(cleared.length===extra.length&&after.flags.size+cleared.length===final.flags.size&&
          [...after.flags.keys()].every(id=>final.flags.has(id))){
          final.level=adjusted;
          final.flags=after.flags;
        }
      }
    }
    const bend=bentReturn(sheet,final.level,gaps.filter(g=>final.flags.has('wall/edge/'+key(g.a))));
    if(bend){
      const {changed,corner,bar,post}=bend;
      const clear=[...changed,{a:corner,b:changed[0].a}].every(({a,b})=>
        supported(a)&&supported(b)&&!edges.some(l=>intersects(a,b,l.a,l.b))&&
        ![...access,...source.jambs??[]].some(l=>intersects(a,b,l.a,l.b))&&
        !occupied.some(r=>insideRoom(a,r)||r.some((p,i)=>intersects(a,b,p,r[(i+1)%r.length])))&&
        !bend.adjusted.some(l=>l!==post&&!changed.includes(l)&&l!==bar&&
          intersects(a,b,l.a,l.b)));
      const adjusted={...final.level,structuralWalls:bend.adjusted};
      const after=clear?measure(adjusted,false):undefined;
      if(after&&after.flags.size===final.flags.size-1&&!after.flags.has('wall/edge/'+key(bend.gap.a))&&
         [...after.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        final.flags=after.flags;
      }
    }
  }
  // Independent, local evidence remains usable when a different corner of
  // a dimension sheet is unresolved. Preserve all earlier review flags.
  if(options?.lines&&!options.conservative&&!watch.size&&final.level.structuralWalls?.length){
    const source=final.level;
    const items=dimensionFurniture(sheet,source,options.lines);
    if(items.length){
      const adjusted={...source};
      const fixed=[...edges,...source.structuralWalls!,...secondary(source).flatMap(a=>a??[]),
        ...source.sliders??[],...source.jambs??[],...source.posts??[],...source.rails??[]];
      const occupied=[...stairs,...decks,...furniture.flatMap(k=>k==='rugs'?[]:source[k]??[])];
      const added=items.filter(({kind,quad})=>{
        if(!simple(quad)||(adjusted[kind]?.length??0)>=100)return false;
        const c=center(quad),band=quad.map(p=>mix(p,c,.03));
        const crosses=({a,b}:WallTrace)=>insideRoom(a,band)||insideRoom(b,band)||
          band.some((p,i)=>intersects(p,band[(i+1)%4],a,b));
        if(![c,...band].every(supported)||fixed.some(crosses)||
          occupied.some(r=>insideRoom(c,r)||r.some((a,i)=>crosses({a,b:r[(i+1)%r.length]}))))return false;
        adjusted[kind]=[...adjusted[kind]??[],quad];
        occupied.push(quad);
        return true;
      });
      const next=added.length?measure(adjusted,false):undefined;
      if(next&&next.flags.size===final.flags.size&&[...next.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        for(const {kind,quad} of added){
          const group=kind==='toilets'?'sanitary':'furniture';
          const id=group+'/dimension/'+spanId(quad[0],quad[2]);
          before.flags.set(id,group);
          before.positions.set(id,center(quad));
          before.checked++;
        }
      }
    }
  }
  // Read only original text positions. The landing and the whole run
  // must be on the existing slab, without bridging a void or an object.
  if(options?.lines&&!options.conservative&&!watch.size&&!stairs.length&&
     !final.level.stairs?.length&&!final.level.stairRuns?.length&&final.level.structuralWalls){
    const source=final.level;
    const pair=markedArrivals(sheet,options.lines,final.level.structuralWalls);
    if(pair){
      const occupied=[...source.decks??[],...furniture.flatMap(k=>source[k]??[])];
      const lines=[...source.sliders??[],...secondary(source).flatMap(a=>a??[])];
      const clear=pair.pads.every(q=>{
        const crossed=(a:Point,b:Point)=>insideRoom(a,q)||insideRoom(b,q)||
          q.some((v,i)=>intersects(a,b,v,q[(i+1)%4]));
        return simple(q)&&q.every(supported)&&!edges.some(e=>crossed(e.a,e.b))&&
          !lines.some(e=>crossed(e.a,e.b))&&!occupied.some(r=>insideRoom(q[0],r)||
            r.some((v,i)=>crossed(v,r[(i+1)%4])));
      });
      const adjusted={...source,structuralWalls:pair.walls,stairs:pair.runs.map(r=>r.poly),
        stairRuns:pair.runs.map(({poly:_poly,...run})=>run)};
      const next=clear?measure(adjusted,false):undefined;
      if(next&&next.flags.size===final.flags.size&&[...next.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        for(const q of adjusted.stairs){
          const id='stairs/marked/'+key(q[0]);
          before.flags.set(id,'stairs');
          before.positions.set(id,center(q));
          before.checked++;
        }
      }
    }
  }
  if(!options?.conservative&&options?.lines&&!watch.size&&final.flags.size>=3&&
     final.level.structuralWalls&&!final.level.walkways){
    const source=final.level;
    const gaps=edges.filter(e=>final.flags.has('wall/edge/'+key(e.a)));
    const paving=exteriorWalks(sheet,source,options.lines,gaps);
    if(paving){
      const adjusted={...source,structuralWalls:paving.walls,walkways:paving.walkways};
      const next=measure(adjusted,false,false,paving.walkways);
      if(next.flags.size<final.flags.size&&[...next.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        final.flags=next.flags;
        for(const {a,b} of paving.removed){
          const id='wall/walkway/'+spanId(a,b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(a,b,.5));
          before.checked++;
        }
      }
    }
  }
  // Exterior stairs have no interior slab beneath them. A verified
  // walkway connects the two banks. It is never a new room or footprint.
  if(options?.lines&&!options.conservative&&!watch.size&&!final.level.stairs?.length&&
     !final.level.stairRuns?.length&&!final.level.cover){
    const outside=outsideRuns(sheet,options.lines,rings);
    if(outside){
      const source=final.level;
      const occupied=[...source.decks??[],...source.walkways??[],...furniture.flatMap(k=>source[k]??[])];
      const lines=[...source.structuralWalls??[],...source.sliders??[],...secondary(source).flatMap(a=>a??[])];
      const clear=outside.every(({whole,partial,bridge})=>{
        const turn=[whole.poly[3],whole.poly[2],whole.tail[1],whole.tail[0]];
        const pieces=[whole.poly,turn,whole.tail,partial.poly,whole.entry,partial.entry,bridge];
        return pieces.every(q=>{
          if(!simple(q)||supported(center(q)))return false;
          const crossed=(a:Point,b:Point)=>insideRoom(a,q)||insideRoom(b,q)||
            q.some((v,i)=>intersects(a,b,v,q[(i+1)%4]));
          if(q!==bridge&&edges.some(e=>crossed(e.a,e.b)))return false;
          const span=q===bridge?q.map((v,i)=>mix(v,q[i<2?1-i:5-i],.10)):q;
          return !lines.some(e=>insideRoom(e.a,span)||insideRoom(e.b,span)||
              span.some((p,i)=>intersects(p,span[(i+1)%4],e.a,e.b)))&&
            !occupied.some(r=>insideRoom(q[0],r)||r.some((v,i)=>crossed(v,r[(i+1)%4])));
        });
      });
      if(clear){
        const stairs=outside.flatMap(({whole,partial})=>[whole.poly,partial.poly]);
        const stairRuns:NonNullable<VolumeLevel['stairRuns']>=outside.flatMap(({whole,partial,bridge})=>[
          {steps:whole.steps,arrival:true,ascent:-1,inferred:true,
            exterior:{entry:whole.entry,bridge,tail:whole.tail,lowerSteps:whole.lowerSteps}},
          {steps:partial.steps,ascent:1,inferred:true,
            exterior:{entry:partial.entry,visibleFraction:partial.steps/whole.steps}},
        ]);
        final.level={...source,stairs,stairRuns};
        stairs.forEach((q,i)=>{
          const id='stairs/exterior/'+key(q[0]);
          before.flags.set(id,'stairs');
          if(i%2){
            const partial=outside[Math.floor(i/2)].partial;
            if(partial.cut)coverage.stairCuts=(coverage.stairCuts??0)+1;
            else final.flags.set(id,'stairs');
          }
          before.positions.set(id,center(q));
          before.checked++;
        });
      }
    }
  }
  // Fit only inside existing slab rings and do not move a single wall.
  // Local contour warnings elsewhere on the sheet do not veto a clear bay.
  if(options?.lines&&!options.conservative&&!watch.size&&!final.level.equipment?.length&&
     !final.level.racks?.length&&final.level.structuralWalls?.length){
    const source=final.level;
    const fixed=[...edges,...source.structuralWalls!,...secondary(source).flatMap(a=>a??[]),
      ...source.sliders??[],...source.jambs??[]];
    const occupied=[...furniture.flatMap(k=>source[k]??[]),...source.stairs??[],
      ...source.decks??[],...source.kitchens?.map(k=>k.top)??[]];
    const fit=serviceEquipment(sheet,options.lines,q=>{
      const crosses=(a:Point,b:Point)=>insideRoom(a,q)||insideRoom(b,q)||
        q.some((p,i)=>intersects(p,q[(i+1)%4],a,b));
      return q.every(supported)&&supported(center(q))&&!fixed.some(l=>crosses(l.a,l.b))&&
        !occupied.some(r=>insideRoom(q[0],r)||r.some((a,i)=>crosses(a,r[(i+1)%r.length])));
    });
    if(fit.equipment.length||fit.racks.length){
      final.level={...source,...fit};
      before.checked+=fit.equipment.length+fit.racks.length;
    }
  }
  // The six apertures, their dividers and the backing must agree before
  // replacing any mistaken traces. Reject the whole bank on a collision.
  if(options?.lines&&!options.conservative&&!watch.size&&!final.level.recycling?.length&&
     final.level.structuralWalls?.length&&final.level.footprints?.length){
    const source=final.level;
    const bank=recyclingStations(sheet,source,options.lines);
    if(bank){
      const {recycling,walls}=bank;
      const footprints=recyclingFloor(sheet,source,recycling);
      const adjusted={...source,structuralWalls:walls,recycling,footprints};
      const fixed=[...walls,...secondary(source).flatMap(a=>a??[]),...source.sliders??[],...source.jambs??[]];
      const occupied=[...furniture.flatMap(k=>source[k]??[]),...source.stairs??[],...source.decks??[],
        ...source.walkways??[],...source.equipment??[],...source.racks??[],...source.kitchens?.map(k=>k.top)??[]];
      const clear=footprints.length&&footprints.every(simple)&&recycling.every(q=>{
        const crossed=(a:Point,b:Point)=>insideRoom(a,q)||insideRoom(b,q)||
          q.some((p,i)=>intersects(p,q[(i+1)%4],a,b));
        const touches=(r:Point[])=>r.some((a,i)=>crossed(a,r[(i+1)%r.length]));
        return simple(q)&&footprints.filter(r=>insideRoom(center(q),r)).length%2===1&&
          !footprints.some(touches)&&!fixed.some(l=>crossed(l.a,l.b))&&
          !occupied.some(r=>insideRoom(q[0],r)||touches(r));
      });
      const next=clear?measure(adjusted,false,false,source.walkways):undefined;
      if(next&&next.flags.size===final.flags.size&&[...next.flags.keys()].every(id=>final.flags.has(id))){
        final.level=adjusted;
        for(const q of recycling){
          const id='furniture/recycling/'+spanId(q[0],q[2]);
          before.flags.set(id,'furniture');
          before.positions.set(id,center(q));
          before.checked++;
        }
        for(const {a,b} of source.structuralWalls!.filter(l=>!walls.includes(l))){
          const id='wall/recycling/'+spanId(a,b);
          before.flags.set(id,'wall');
          before.positions.set(id,mix(a,b,.5));
          before.checked++;
        }
      }
    }
  }
  const joins=wardrobeJoinChecks(sheet,final.level);
  before.checked+=joins.checked;
  for(const p of joins.gaps){
    const id='wall/cabinet-end/'+key(p);
    before.flags.set(id,'wall');
    final.flags.set(id,'wall');
    before.positions.set(id,p);
  }
  const issues:VolumeIssue[]=[];
  for(const [id,kind] of before.flags){
    const status=final.flags.has(id)?'review':'corrected';
    const group=issues.find(x=>x.kind===kind&&x.status===status);
    if(group)group.count++;
    else issues.push({kind,status,count:1});
  }
  const missingAccess=coverage.secondPass&&!coverage.interior&&!level.passages?.length&&
    (level.beds?.length??0)>=2&&level.rooms.length>=4;
  if(missingAccess)issues.push({kind:'door',status:'review',count:1});
  // Anchors stay in original PDF percentages. Never include a room, a
  // reservation, or arbitrary source fields when copying coordinates.
  const sites:VolumeSite[]=[];
  for(const status of ['review','corrected'] as const){
    for(const [id,kind] of before.flags){
      if(sites.length===32)break;
      if(final.flags.has(id)!==(status==='review'))continue;
      const at=before.positions.get(id);
      if(at)sites.push({kind,status,x:at.x,y:at.y});
    }
  }
  return {level:final.level,report:{checked:before.checked,sites,coverage,
    repaired:before.flags.size-final.flags.size,remaining:final.flags.size+Number(missingAccess),issues}};
}
