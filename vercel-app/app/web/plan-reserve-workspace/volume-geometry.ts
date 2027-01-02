import type {SittingPiece} from './volume-sitting-room';
import {fixtureFinishes,type FixtureFinish} from './volume-fixture-finishes';
import {guestFinishes} from './volume-guest-finishes';
import {finishEdges} from './volume-finish-edges';
import {roomFinish} from './volume-room-finish';
import type {Fitting} from './volume-fittings';
import type { CeilingMark, SheetPurpose } from './volume-sheet-purpose';
import type { Kitchen } from './volume-kitchen';
import { sofaGroups } from './volume-sofa-groups';
import type {FloorElevation} from './volume-elevation';
import {defaultCeiling,heightUnits,metersAtScale,parseCeilingMeters,type VerticalMeasures} from './volume-heights';
import type { Cover } from './volume-cover';
import type { WallTrace } from './volume-walls';
import type { PlanPin } from '../../../../lib/copilot/contracts';
import type { PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';

// Input is already authorized for this exact revision, page and user. This
// renderer never looks up an adjoining storey. Supply levels bottom to top.
// Ascent is physical low-to-high in drawing order on both sheets.
// Arrival denotes a stairwell going down from this level.
export type ExteriorStair = {entry:Point[]; bridge?:Point[]; tail?:Point[]; lowerSteps?:number; visibleFraction?:number; turn?:Point[][]};
function mapExterior(e:ExteriorStair,fn:(p:Point)=>Point):ExteriorStair{
  return {...e,...(e.turn?{turn:e.turn.map(q=>q.map(fn))}:{}),entry:e.entry.map(fn),bridge:e.bridge?.map(fn),tail:e.tail?.map(fn)};
}
export type StairRun = {fold?:{lower:Point[];steps:number};landing?:Point[];exterior?:ExteriorStair;steps:number; ascent?:1|-1; arrival?:true; inferred?:true; paired?:true};
type PostTrace=WallTrace & {square?:true;flight?:number};
type RailDetail={slats?:number;lip?:true};
export type GuestMark={kind:'outline'|'round'|'block'|'shelf'|'cross'|'support';ring:Point[]};
export type VolumeLevel = VerticalMeasures & {
  envelope?:import("./volume-envelope").Envelope;
  purpose?:SheetPurpose;
  ceilingMarks?:CeilingMark[];
  elevation?:FloorElevation;
  quality?: import('./volume-learning').Quality;
  id: string;
  label: string;
  width: number;
  height: number;
  rooms: PlanFeature[];
  wetClips?:Point[][];
  footprints?: Point[][]; // observed sheet rings; holes and detached outlines use even-odd fill
  slabRepairs?:Point[][];
  structuralWalls?: {a: Point; b: Point; widthPct?:number}[]; // detected segments, never close their gaps
  cover?: Cover;
  roofPatches?: Point[][];
  roofOutlets?:Point[];
  posts?: PostTrace[];
  rails?: (WallTrace & RailDetail & {widthPct?:number})[];
  terracePools?:Point[][];
  poolShelves?:Point[][];
  plantRoomsBelow?:Point[][];
  poolFittings?:Point[][];
  ventGrilles?:Point[][];
  sliders?: (WallTrace & {panels?:number;widthPct?:number;stagger?:1|-1;frameCut?:boolean})[];
  thresholds?: WallTrace[];
  jambs?:WallTrace[]; // trim only, never a new wall or an extra opening
  suiteAccess?: WallTrace[]; // supported approach across a short return
  slidingAccess?: WallTrace[]; // inferred interior passage, mechanism unknown
  halls?: WallTrace[]; // verified clear spans leading to a vestibule
  sideAccess?: WallTrace[]; // probable lateral access, no swing asserted
  passages?: WallTrace[]; // swing over an existing gap, no wall removed
  doors?: (WallTrace & {widthPct?:number})[]; // includes side accesses with an unconfirmed handing
  stairs?: Point[][];
  stairRuns?: StairRun[];
  baths?: Point[][];
  basins?: Point[][];
  panelTracks?:(WallTrace & {panels?:number})[];
  swingPairs?:WallTrace[];
  bathSurrounds?:Point[][];
  caseworkLinings?:Point[][];
  wingFloors?:{outline:Point[];patches:FixtureFinish[]}[];
  measuredFloors?:{outline:Point[];patches:FixtureFinish[]};
  // Local facing detail affects the mesh only. The wet-room solver
  // needs the original continuous centreline behind the fixtures.
  guestWallView?:VolumeLevel['structuralWalls'];
  guestMarks?:GuestMark[];
  guestCounterAxes?:Point[][];
  guestFloors?:{id:string;ring:Point[]}[];
  bedroomInsets?:Point[][];
  kitchenInsets?:Point[][];
  livingInsets?:Point[][];
  bathInsets?:Point[][];
  laundryInsets?:Point[][];
  utilityInsets?:Point[][]; // circulation and service floor, display only
  liftCars?:Point[][];
  liftWells?:Point[][];
  serviceVoids?:Point[][];
  entrySteps?:Point[][]; // two inferred treads outside a verified opening
  wallHatches?:Point[][];
  wallPanels?:Point[][];
  liningInserts?:Point[][];
  deskLights?:Point[][];
  bedsideLights?:Point[][];
  sittingPieces?:SittingPiece[];
  headboardBackings?:Point[][];
  insetCounters?:Point[][];
  basinFaces?:(Point[]|undefined)[];
  bathTaps?:({u:number;v:number}|undefined)[];
  serviceSinks?:Point[][];
  fittings?:Fitting[];
  pendingFittings?:Pick<Fitting,'kind'|'room'>[];
  equipment?:Point[][]; racks?:Point[][]; recycling?:Point[][];
  serviceCounters?:Point[][];
  serviceCabinets?:Point[][];
  wardrobes?:Point[][];
  fittedBacks?:{panel:Point[];body:Point[]}[];
  bedroomWallsFitted?:boolean;
  bedroomOwners?:Record<"beds"|"nightstands"|"consoles",string[]>;
  bedsideShelves?:Point[][];
  nightstands?:Point[][]; consoles?:Point[][]; bayCabinets?:Point[][]; benches?:Point[][];
  toilets?: Point[][];
  bidets?: Point[][];
  beds?: Point[][];
  threePanelBacks?:Point[];
  sofas?:Point[][]; armchairs?:Point[][]; lowTables?:Point[][]; sideTables?:Point[][]; rugs?:Point[][];
  decks?: Point[][];
  walkways?: Point[][];
  squareTables?:Point[][];
  kitchens?: Kitchen[];
  chairs?: Point[][];
  slattedSeating?:boolean;
  coffeeTables?: Point[][];
  loungers?: Point[][];
  tables?: Point[][];
  openings?: {a:Point;b:Point;glassPct?:number;pairedProfile?:boolean;casement?:boolean;deepReveal?:boolean}[]; // detected on this drawing only
  texture?: string; // prevalidated inline JPEG of this sheet, clipped to observed rings
  pins: PlanPin[];
  metersPerWidth?: number;
  printScale?:number;
  offset?: Point; // registered translation, in percentages of the original sheet
  viewScale?:number; // visual registration only, never a metric calibration
};

type Box = { left: number; top: number; right: number; bottom: number };
type Footprint = { finishPoints?:Point[]; finish?:ReturnType<typeof roomFinish>; id: string; label: string; points: Point[]; box: Box; area: number; verified: boolean };
type Wall = { a: Point; b: Point; rooms: string[]; gauge?:number };
export type Marker = { pin: PlanPin & {id: string}; at: Point; room?: string };
type Floor = {
  guestMarks?:GuestMark[];
  ceilingMarks?:CeilingMark[];
  elevation?:FloorElevation;
  displayHeight?:number;
  nominalHeight?:number;
  displayPitch?:number;
  id: string; label: string; rooms: Footprint[]; footprints: Point[][]; walls: Wall[];
  terracePools?:Point[][];
  poolShelves?:Point[][];
  plantRoomsBelow?:Point[][];
  poolFittings?:Point[][];
  ventGrilles?:Point[][];
  structural: boolean;
  cover?: Cover;
  roofPatches?: Point[][];
  roofOutlets?:Point[];
  jambs:WallTrace[]; suiteAccess:WallTrace[]; slidingAccess:WallTrace[];
  halls:WallTrace[]; sideAccess:WallTrace[]; passages:(WallTrace & {gauge?:number})[];
  doors:(WallTrace & {gauge?:number})[]; posts:PostTrace[]; rails:(WallTrace & RailDetail & {gauge?:number})[]; sliders:(WallTrace & {panels?:number;gauge?:number;stagger?:1|-1;frameCut?:boolean})[]; thresholds:WallTrace[];
  stairs:Point[][];
  stairRuns:(StairRun|undefined)[];
  panelTracks:(WallTrace & {panels?:number})[]; swingPairs:WallTrace[];
  bathSurrounds?:Point[][];
  caseworkLinings?:Point[][];
  liftCars?:Point[][];
  liftWells?:Point[][];
  serviceVoids?:Point[][];
  entrySteps?:Point[][]; // two inferred treads outside a verified opening
  wallHatches?:Point[][];
  wallPanels?:Point[][];
  liningInserts?:Point[][];
  deskLights?:Point[][];
  bedsideLights?:Point[][];
  sittingPieces?:SittingPiece[];
  headboardBackings:Point[][];
  insetCounters:Point[][];
  basinFaces:(Point[]|undefined)[];
  bathTaps:({u:number;v:number}|undefined)[];
  fittings:Fitting[];
  equipment:Point[][]; racks:Point[][]; recycling:Point[][];
  serviceSinks:Point[][]; serviceCounters:Point[][]; serviceCabinets:Point[][]; wardrobes:Point[][];
  baths:Point[][]; basins:Point[][]; toilets:Point[][]; bidets:Point[][];
  fixtureZones?:FixtureFinish[]; wetZones?:Point[][]; bedsideShelves?:Point[][];
  nightstands:Point[][]; consoles:Point[][]; bayCabinets:Point[][]; benches:Point[][];
  beds:Point[][];
  threePanelBacks?:number[];
  sofas:Point[][]; armchairs:Point[][]; lowTables:Point[][]; sideTables:Point[][]; rugs:Point[][];
  decks:Point[][];
  walkways?:Point[][];
  slattedSeating?:boolean;
  squareTables:Point[][];
  kitchens:Kitchen[]; islands:Point[][];
  chairs:Point[][];
  coffeeTables:Point[][];
  loungers:Point[][];
  tables:Point[][];
  openings:{a:Point;b:Point;glassDepth?:number;pairedProfile?:boolean;casement?:boolean;deepReveal?:boolean}[];
  surface?: { source: string; origin: Point; right: Point; bottom: Point };
  markers: Marker[]; partial: boolean;
};
const EPS = 1e-8;

function onSheet(p: Point) {
  return p && p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100 &&
    Number.isFinite(p.x) && Number.isFinite(p.y);
}
function same(a: Point, b: Point) { return a.x === b.x && a.y === b.y; }
function orient(a: Point, b: Point, p: Point) {
  return (b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x);
}
function onEdge(a: Point, b: Point, p: Point) {
  return Math.abs(orient(a,b,p)) < EPS && (p.x-a.x)*(p.x-b.x) <= EPS && (p.y-a.y)*(p.y-b.y) <= EPS;
}
function cross(a: Point,b: Point,c: Point,d: Point) {
  return orient(a,b,c)*orient(a,b,d) < -EPS && orient(c,d,a)*orient(c,d,b) < -EPS;
}

// No attribution by nearest centre. A reservation exactly on a partition
// stays visible as a pin only, never silently assigned to an adjacent room.
export function insideRoom(p: Point, points: Point[]) {
  let inside = false;
  for (let i=0, j=points.length-1;i<points.length;j=i++) {
    const a=points[i], b=points[j];
    if (onEdge(a,b,p)) return false;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x-a.x)*(p.y-a.y)/(b.y-a.y)) inside=!inside;
  }
  return inside;
}

function boxOf(points: Point[], transform?: (point:Point)=>Point): Box {
  const box = {left:Infinity, top:Infinity, right:-Infinity, bottom:-Infinity};
  for (const point of points) {
    const p=transform?transform(point):point;
    box.left=Math.min(box.left,p.x); box.right=Math.max(box.right,p.x);
    box.top=Math.min(box.top,p.y); box.bottom=Math.max(box.bottom,p.y);
  }
  return box;
}

function checkedRing(ring: Point[]) {
  if (!Array.isArray(ring) || ring.length<3 || ring.length>512 || !ring.every(onSheet)) return;
  const points=ring.filter((p,i)=>!i || !same(p,ring[i-1]));
  if (same(points[0],points[points.length-1])) points.pop();
  if (points.length<3) return;
  // Remove redundant collinear vertices before the intersection check.
  for (let i=points.length-1; i>=0 && points.length>=3; --i) {
    const a=points[(i+points.length-1)%points.length], b=points[i], c=points[(i+1)%points.length];
    if (Math.abs(orient(a,b,c))<EPS) {
      if (!onEdge(a,c,b)) return;
      points.splice(i,1);
    }
  }
  if (points.length<3) return;
  let area=0;
  for (let i=0;i<points.length;i++) {
    const a=points[i], b=points[(i+1)%points.length];
    area += a.x*b.y - b.x*a.y;
    for (let j=i+2;j<points.length;j++) {
      if (!i && j===points.length-1) continue;
      const c=points[j], d=points[(j+1)%points.length];
      if (cross(a,b,c,d)||onEdge(a,b,c)||onEdge(a,b,d)||onEdge(c,d,a)||onEdge(c,d,b)) return;
    }
  }
  if (Math.abs(area)<EPS) return;
  if (area<0) points.reverse();
  return {points, area:Math.abs(area)/2};
}

// Footprint extraction validates relationships between the rings. Recheck
// sizes and individual geometry here, rejecting the entire set if any ring
// is lost. Dropping just a bad courtyard could silently close a real void.
function slabRings(rings: Point[][] = []) {
  if (!Array.isArray(rings) || rings.length>1365) return [];
  let budget=4096;
  for (const ring of rings) {
    if (!Array.isArray(ring) || (budget-=ring.length)<0 || !checkedRing(ring)) return [];
  }
  return rings;
}

function footprint(room: PlanFeature): Footprint | undefined {
  const shape=room.id && room.polygon && checkedRing(room.polygon);
  if (!shape) return;
  return { id:room.id, label:room.label, ...shape, box:boxOf(shape.points), verified:!!room.confirmed };
}

function overlaps(a: Footprint,b: Footprint) {
  if (a.box.left+EPS>=b.box.right || b.box.left+EPS>=a.box.right || a.box.top+EPS>=b.box.bottom || b.box.top+EPS>=a.box.bottom) return false;
  for (let i=0;i<a.points.length;i++) {
    const p=a.points[i], q=a.points[(i+1)%a.points.length];
    if (insideRoom(p,b.points)) return true;
    for (let j=0;j<b.points.length;j++) {
      const r=b.points[j], s=b.points[(j+1)%b.points.length];
      if (cross(p,q,r,s)) return true;
      // Coincident edges in the same winding enclose intersecting interiors.
      if (Math.abs(orient(p,q,r))<EPS && Math.abs(orient(p,q,s))<EPS &&
        (s.x-r.x)*(q.x-p.x)+(s.y-r.y)*(q.y-p.y)>0) {
        const axis = Math.abs(q.x-p.x)>Math.abs(q.y-p.y)?'x':'y';
        if (Math.max(Math.min(p[axis],q[axis]),Math.min(r[axis],s[axis]))+EPS <
            Math.min(Math.max(p[axis],q[axis]),Math.max(r[axis],s[axis]))) return true;
      }
    }
  }
  return b.points.some(p=>insideRoom(p,a.points));
}

// A segmentation can isolate just the bedroom label in a rectangle
// entirely remote from the walls. Never display this as a parquet island.
// Only use a larger paint clip if all four sides have measured support,
// three are substantially closed and no other room or wall lies inside.
// The room used for navigation, inventory and quantities is unchanged.
function bedroomFinish(r:Footprint,rooms:Footprint[],level:VolumeLevel){
  const guest=!r.verified&&level.guestFloors?.find(t=>t.id===r.id);
  if(guest&&guest.ring.length===4&&guest.ring.every(onSheet))return guest.ring;
  const walls=level.structuralWalls;
  if(r.verified||!walls?.length||r.points.length!==4||r.points.some((a,i)=>{
    const b=r.points[(i+1)%4];return a.x!==b.x&&a.y!==b.y;
  }))return r.points;
  const {left,right,top,bottom}=r.box,w=right-left,h=bottom-top;
  const pad=.22;
  const near=(a:Point,b:Point)=>Math.min(a.x,b.x)<right+pad*w&&Math.max(a.x,b.x)>left-pad*w&&
    Math.min(a.y,b.y)<bottom+pad*h&&Math.max(a.y,b.y)>top-pad*h;
  if(walls.some(l=>near(l.a,l.b)))return r.points;
  // Search no further than two label spans beyond the seed. Retain
  // short returns beside a doorway, then verify the entire enclosure.
  const sides=[left,right,top,bottom];
  const edges=sides.map((at,i)=>{
    const axis=i<2?'x':'y',run=i<2?'y':'x',span=i<2?w:h;
    const sign=i%2?1:-1,start=i<2?top:left,end=i<2?bottom:right;
    let gap=2*span,edge:NonNullable<VolumeLevel['structuralWalls']>[number]|undefined;
    for(const l of walls){
      const d=(l.a[axis]-at)*sign;
      if(d<pad*span||d>gap||Math.abs(l.a[axis]-l.b[axis])>EPS||
         Math.abs(l.a[run]-l.b[run])<end-start||
         Math.min(l.a[run],l.b[run])>end+.5*(end-start)||
         Math.max(l.a[run],l.b[run])<start-.5*(end-start))continue;
      gap=d;edge=l;
    }
    return edge;
  });
  const [west,east,north,south]=edges;
  if(!west||!east||!north||!south)return;
  const x=west.a.x,y=north.a.y,u=east.a.x,v=south.a.y;
  const points=[{x,y},{x:u,y},{x:u,y:v},{x,y:v}];
  if(!points.every(onSheet)||(u-x)*(v-y)>12*r.area)return;
  const coverage=edges.map((line,i)=>{
    const run=i<2?'y':'x',a=line!.a[run],b=line!.b[run],lo=i<2?y:x,hi=i<2?v:u;
    return (Math.min(hi,Math.max(a,b))-Math.max(lo,Math.min(a,b)))/(hi-lo);
  });
  if(Math.min(...coverage)<1/3||coverage.filter(k=>k>=.7).length<3)return;
  const short=coverage.findIndex(k=>k<.4);
  if(short>=0){
    const l=edges[short]!;
    if(!points.some(p=>onEdge(l.a,l.b,p)&&walls.some(t=>
      onEdge(t.a,t.b,p)&&Math.abs((t.b.x-t.a.x)*(l.b.x-l.a.x)+(t.b.y-t.a.y)*(l.b.y-l.a.y))<EPS)))return;
  }
  const box={left:x,top:y,right:u,bottom:v};
  const ring={...r,points,box};
  if(rooms.some(o=>o!==r&&overlaps(ring,o)))return;
  const inside=(a:Point)=>insideRoom(a,points);
  const cuts=({a,b}:{a:Point;b:Point})=>inside(a)||inside(b)||inside({x:(a.x+b.x)/2,y:(a.y+b.y)/2})||
    points.some((p,i)=>cross(p,points[(i+1)%4],a,b));
  if([...walls,...level.openings??[],...level.doors??[],...level.sliders??[],...level.passages??[]]
    .some(l=>!edges.includes(l)&&cuts(l)))return;
  if(level.footprints?.some(q=>q.some((a,i)=>cuts({a,b:q[(i+1)%q.length]}))))return;
  if(!level.footprints?.reduce((inFloor,q)=>inFloor!==insideRoom(points[0],q),false))return;
  return points;
}

function prepareFloor(level: VolumeLevel, calibrated: boolean): Floor | undefined {
  // Retain every original ring for the survey and export checks. Only
  // discard exact, independently identified internal marks for viewing.
  if(level.slabRepairs?.length&&level.slabRepairs.length<=16&&level.footprints?.length&&level.envelope?.kind==='garden'){
    const [outer,...holes]=level.footprints;
    const keep=holes.filter(r=>r.length>24||!r.every(t=>insideRoom(t,outer))||
      !level.slabRepairs!.some(q=>q.length===r.length&&r.every((p,i)=>p.x===q[i].x&&p.y===q[i].y)));
    level={...level,footprints:[outer,...keep]};
  }
  const {width,height,offset={x:0,y:0}}=level;
  const scale=level.viewScale??1;
  if(!(scale>=.35&&scale<=1.05)||(level.viewScale!==undefined&&calibrated))return;
  const span=calibrated ? level.metersPerWidth! : 100*scale;
  const sy=span*height/width;
  if (!(width>0 && height>0 && sy>0) || ![width,height,sy,offset.x,offset.y].every(Number.isFinite)) return;
  const world=(p:Point)=>({x:(p.x+offset.x)*span/100, y:(p.y+offset.y)*sy/100});
  const candidates:Footprint[]=[];
  let budget=6000, partial=false;
  for (const feature of level.rooms) {
    if (feature.kind!=='room' || feature.axis) continue;
    if (candidates.length>=400 || budget<=0) { partial=true; break; }
    budget-=Math.min(512,feature.polygon?.length??0);
    const shape=footprint(feature);
    if (shape) {
      // Only a labelled, source-backed room can guide illustrative finishes.
      // Confirmation affects contour precedence, never material specifications.
      if(level.purpose!=='ceiling'&&!feature.reference&&!feature.candidate&&!feature.learned&&!feature.inferred)
        shape.finish=roomFinish(feature.label);
      candidates.push(shape);
    }
    else partial=true;
  }
  // Prefer confirmed contours, then the most local outline. Never fill gaps
  // with a rectangular slab, inferred doors, or an enclosing convex hull.
  candidates.sort((a,b)=>Number(b.verified)-Number(a.verified) || a.area-b.area);
  const accepted:Footprint[]=[];
  for (const room of candidates) {
    if (accepted.some(other=>other.id===room.id || overlaps(room,other))) partial=true;
    else accepted.push(room);
  }
  const footprints=slabRings(level.footprints).map(ring=>ring.map(world));
  const structural=level.structuralWalls!==undefined;
  // Exterior roof fragments have no room semantics. Keep them out of the
  // floor rings, finish clips, furniture filters and pin attribution.
  const roofPatches=structural && footprints.length && !level.cover && level.purpose!=='ceiling' &&
    level.roofPatches?.length && level.roofPatches.length<=24
    ?slabRings(level.roofPatches).map(q=>q.map(world)):[];
  if (!accepted.length || (level.footprints?.length && !footprints.length)) partial=true;
  const markers:Marker[]=[];
  const ids=new Set<string>();
  for (const pin of level.pins) {
    if (!pin.id || ids.has(pin.id) || !onSheet(pin) || !Number.isSafeInteger(pin.number) || pin.number<1) continue;
    ids.add(pin.id);
    const matches=candidates.filter(r=>pin.x>r.box.left && pin.x<r.box.right && pin.y>r.box.top &&
      pin.y<r.box.bottom && insideRoom(pin,r.points));
    const room=matches.length===1 && accepted.includes(matches[0]) ? matches[0] : undefined;
    markers.push({pin:{...pin,id:pin.id},at:world(pin),room:room?.id});
  }
  // A hotel unit can include the bath and terrace within one broad
  // room polygon. Do not spread bedroom parquet across its wet fixtures.
  const wet=[...level.basins??[],...level.baths??[],...level.toilets??[],...level.bidets??[],
    ...(level.fittings??[]).filter(f=>['vanitySingle','vanityRight','vanityDouble','wcBowl','shower','washBasin','bathTub','bidetBowl'].includes(f.kind)).map(f=>f.ring)];
  const outline=finishEdges(level);
  const fixtureZones=footprints.length?fixtureFinishes(level).map(f=>({...f,points:f.points.map(world)})):[];
  const wetZones=footprints.length?[...guestFinishes(level.guestCounterAxes?{...level,insetCounters:level.guestCounterAxes}:level),...(level.wetClips??[]).map(outline)].flatMap(q=>{
    const shape=checkedRing(q);
    return shape?[shape.points.map(world)]:[];
  }):[];
  const rooms=accepted.map(r=>{
    if(!footprints.length)r.finish=undefined;
    if(r.finish==='bedroom'){
      const paint=bedroomFinish(r,accepted,level);
      if(!paint||wet.some(q=>q.length===4&&q.every(onSheet)&&
        insideRoom({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},paint)))r.finish=undefined;
      else if(paint!==r.points)r.finishPoints=paint.map(world);
    }
    if(r.finish&&!r.finishPoints){
      const outlinePoints=outline(r.points);
      const shape=outlinePoints!==r.points&&checkedRing(outlinePoints);
      if(shape&&shape.area>=r.area*.85&&shape.area<=r.area*2){
        const test={...r,...shape,box:boxOf(shape.points)};
        if(!accepted.some(o=>o!==r&&overlaps(test,o)))r.finishPoints=shape.points.map(world);
      }
    }
    return {...r,points:r.points.map(world)};
  });
  const edges=new Map<string,Wall>();
  function addWall(a:Point,b:Point,roomId?:string,gauge?:number) {
    if (a.x>b.x || (a.x===b.x && a.y>b.y)) [a,b]=[b,a];
    const key=[a.x,a.y,b.x,b.y].map(n=>n.toFixed(8)).join(',');
    const edge=edges.get(key);
    if (!edge) edges.set(key,{a,b,rooms:roomId?[roomId]:[],...(gauge?{gauge}:{})});
    else if (roomId) edge.rooms.push(roomId);
  }
  if (structural) {
    // An empty extraction is evidence to draw zero walls. Never substitute
    // inferred room boundaries, close an opening or bridge a corridor.
    for (const wall of level.guestWallView ?? level.structuralWalls ?? []) {
      if (!wall || !onSheet(wall.a) || !onSheet(wall.b) || same(wall.a,wall.b)) { partial=true; continue; }
      const g=wall.widthPct;
      addWall(world(wall.a),world(wall.b),undefined,g&&g>0&&g<1?g*span/100:undefined);
    }
  } else {
    for (const room of rooms) room.points.forEach((p,i)=>
      addWall(p,room.points[(i+1)%room.points.length],room.id));
  }
  if (!rooms.length && !footprints.length && !edges.size) return;
  const symbols=(items?:Point[][],limit=100)=>structural && footprints.length ? (items??[]).slice(0,limit)
    .filter(r=>r.length===4 && r.every(onSheet)).map(r=>r.map(world)) : [];
  // Overlay symbols are not reserve pins and never change the camera fit.
  // Keep the drawn centres strictly inside the same validated even-odd slab.
  const ceilingMarks:CeilingMark[]=[];
  if(level.purpose==='ceiling'&&structural&&footprints.length&&level.ceilingMarks&&level.ceilingMarks.length<=256){
    for(const mark of level.ceilingMarks){
      if(!onSheet(mark))continue;
      const p=world(mark);
      if(!footprints.reduce((hit,ring)=>hit!==insideRoom(p,ring),false)||
        footprints.some(ring=>ring.some((a,i)=>onEdge(a,ring[(i+1)%ring.length],p))))continue;
      ceilingMarks.push({...p,kind:mark.kind});
    }
  }
  const beds=symbols(level.beds);
  // A symbol detected within a terrace outline must also sit on a
  // retained slab. Reject detached objects and courtyard furniture.
  const outdoor=(items?:Point[][],limit=100)=>symbols(items,limit).filter(quad=>{
    const center=quad.reduce((c,p)=>({x:c.x+p.x/4,y:c.y+p.y/4}),{x:0,y:0});
    return [center,...quad.map(p=>({x:p.x*.85+center.x*.15,y:p.y*.85+center.y*.15}))].every(p=>
      footprints.reduce((hit,ring)=>hit!==insideRoom(p,ring),false));
  });
  const fittings=structural&&footprints.length?(level.fittings??[]).slice(0,320)
    .filter(f=>f.ring.length===(f.kind==='conveyor'?6:4)&&f.ring.every(onSheet))
    .map(f=>({...f,ring:f.ring.map(world),...(f.kind==='shower'&&f.showerFloor?.length===4&&
      f.showerFloor.every(onSheet)?{showerFloor:f.showerFloor.map(world)}:{})}))
    .filter(f=>f.ring.every(p=>footprints.reduce((hit,r)=>hit!==insideRoom(p,r),false))):[];
  const guestMarks=level.guestMarks?.slice(0,120).flatMap(m=>outdoor([m.ring]).map(ring=>({...m,ring})));
  const equipment=outdoor(level.equipment),racks=outdoor(level.racks),recycling=outdoor(level.recycling,12);
  const serviceCounters=outdoor(level.serviceCounters),serviceSinks=outdoor(level.serviceSinks),serviceCabinets=outdoor(level.serviceCabinets);
  const bedsideShelves=outdoor(level.bedsideShelves);
  const nightstands=outdoor(level.nightstands),consoles=outdoor(level.consoles),bayCabinets=outdoor(level.bayCabinets),benches=outdoor(level.benches);
  const bathSurrounds=outdoor(level.bathSurrounds);
  const caseworkLinings=outdoor(level.caseworkLinings);
  const terracePools=symbols(level.terracePools,16);
  const poolShelves=symbols(level.poolShelves,16);
  const plantRoomsBelow=symbols(level.plantRoomsBelow,16);
  const poolFittings=symbols(level.poolFittings,16);
  const ventGrilles=symbols(level.ventGrilles,16);
  const liftCars=symbols(level.liftCars,16);
  const liftWells=symbols(level.liftWells,16);
  const entrySteps=symbols(level.entrySteps,12).filter(q=>{
    const [a,b,c,d]=q;
    const w=Math.hypot(a.x-b.x,a.y-b.y),depth=Math.hypot(a.x-d.x,a.y-d.y);
    if(!(depth>w*.16&&depth<w*.75)||!level.suiteAccess?.length)return false;
    const centre={x:(a.x+b.x+c.x+d.x)/4,y:(a.y+b.y+c.y+d.y)/4};
    if(footprints.some(r=>[c,d,centre].some(p=>insideRoom(p,r))))return false;
    const close=(p:Point,t:Point)=>Math.hypot(p.x-t.x,p.y-t.y)<w*.08;
    return level.suiteAccess.some(s=>onSheet(s.a)&&onSheet(s.b)&&
      ((close(a,world(s.a))&&close(b,world(s.b)))||(close(b,world(s.a))&&close(a,world(s.b)))));
  });
  const serviceVoids=symbols(level.serviceVoids);
  const liningInserts=outdoor(level.liningInserts,32);
  const wallHatches=outdoor(level.wallHatches,32),wallPanels=outdoor(level.wallPanels,32);
  const deskLights=symbols(level.deskLights);
  const sittingPieces=(level.sittingPieces??[]).slice(0,128).flatMap(({kind,ring:q})=>{
    const [ring]=symbols([q]);return ring?[{kind,ring}]:[];
  });
  const bedsideLights=symbols(level.bedsideLights);
  // A measured wall face may lie just beyond the raster floor edge.
  // Validate the furniture footprint before drawing its attached backing.
  const headboardBackings=outdoor(level.headboardBackings);
  for(const item of (level.fittedBacks??[]).slice(0,100)){
    if(outdoor([item.body]).length)headboardBackings.push(...symbols([item.panel]));
  }
  const insetCounters=outdoor(level.insetCounters),wardrobes=outdoor(level.wardrobes);
  const toilets=outdoor(level.toilets),bidets=outdoor(level.bidets);
  const basins:Point[][]=[],basinFaces:Floor['basinFaces']=[];
  for(const [i,sink] of (level.basins??[]).slice(0,100).entries()){
    const [quad]=outdoor([sink]);
    if(!quad)continue;
    basins.push(quad);
    const face=level.basinFaces?.[i];
    basinFaces.push(face?.length===4&&face.every(onSheet)?face.map(world):undefined);
  }
  const baths:Point[][]=[],bathTaps:Floor['bathTaps']=[];
  for(const [i,tub] of (level.baths??[]).slice(0,100).entries()){
    const [quad]=outdoor([tub]);
    if(!quad)continue;
    const tap=level.bathTaps?.[i];
    baths.push(quad);
    bathTaps.push(tap&&tap.u>=-.25&&tap.u<=1.25&&tap.v>=-.25&&tap.v<=1.25?tap:undefined);
  }
  const sofas=outdoor(level.sofas),armchairs=outdoor(level.armchairs),lowTables=outdoor(level.lowTables),sideTables=outdoor(level.sideTables),rugs=outdoor(level.rugs);
  const backs=level.threePanelBacks?.slice(0,100).filter(onSheet).map(world);
  const threePanelBacks=backs?.length?sofas.flatMap(([p],i)=>backs.some(t=>t.x===p.x&&t.y===p.y)?[i]:[]):undefined;
  const kitchens:Kitchen[]=[];
  for(const item of (level.kitchens??[]).slice(0,24)){
    const [top]=outdoor([item.top]),[sink]=outdoor([item.sink]);
    if(!top||!sink||!sink.every(p=>insideRoom(p,top)))continue;
    const hob=outdoor(item.hob?[item.hob]:[]).find(q=>q.every(p=>insideRoom(p,top)));
    kitchens.push({top,sink,hob,hobStyle:hob?item.hobStyle:undefined,single:item.single,seats:outdoor(item.seats,4)});
  }
  const chairs=outdoor(level.chairs,160),coffeeTables=outdoor(level.coffeeTables);
  const walkways=outdoor(level.walkways,16);
  const decks=outdoor(level.decks),loungers=outdoor(level.loungers),tables=outdoor(level.tables);
  // Validate footprints and their annotations together so a rejected
  // symbol never moves a direction arrow to the following flight.
  const stairs:Point[][]=[],stairRuns:(StairRun|undefined)[]=[];
  if(structural && footprints.length) (level.stairs??[]).slice(0,100).forEach((r,i)=>{
    if(r.length!==4 || !r.every(onSheet))return;
    const run=level.stairRuns?.[i];
    let outside=run?.exterior;
    if(run&&outside){
      const quad=(r?:Point[])=>r?.length===4&&r.every(onSheet);
      if(outside.turn&&(run.arrival||outside.turn.length!==3||!outside.turn.every(quad)))outside={...outside,turn:undefined};
      if(!quad(outside.entry)||!run.ascent||!run.inferred||!Number.isInteger(run.steps)||run.steps<2||run.steps>48)return;
      if(run.arrival?(!quad(outside.tail)||!quad(outside.bridge)||!Number.isInteger(outside.lowerSteps)||
        !(outside.lowerSteps!>=2&&outside.lowerSteps!<=run.steps-2)||run.ascent!==-1):
        (!(outside.visibleFraction!>0&&outside.visibleFraction!<1)||outside.tail||outside.bridge||run.ascent!==1))return;
    }
    stairs.push(r.map(world));
    stairRuns.push(run && Number.isInteger(run.steps) && run.steps>=2 && run.steps<=48
      ? {...(run.fold&&run.landing?.length===4&&run.fold.lower.length===4&&run.fold.lower.every(onSheet)&&
        Number.isInteger(run.fold.steps)&&run.fold.steps>=2&&run.steps-run.fold.steps>=2
        ?{fold:{lower:run.fold.lower.map(world),steps:run.fold.steps}}:{}),...(outside?{exterior:mapExterior(outside,world)}:{}),...(run.landing?.length===4&&run.landing.every(onSheet)?{landing:run.landing.map(world)}:{}),steps:run.steps,ascent:run.ascent===1 || run.ascent===-1 ? run.ascent : undefined,
        ...(run.arrival===true?{arrival:true as const}:{}),
        ...(run.arrival===true && run.paired===true?{paired:true as const}:{}),
        ...(run.inferred===true?{inferred:true as const}:{})} : undefined);
  });
  const mapLines=(lines?: (PostTrace & RailDetail & {stagger?:1|-1;frameCut?:boolean;panels?:number;widthPct?:number})[])=>structural && footprints.length ? (lines??[]).slice(0,200)
    .filter(w=>w && onSheet(w.a) && onSheet(w.b) && !same(w.a,w.b)).map(w=>({a:world(w.a),b:world(w.b),panels:w.panels,...(w.stagger===1||w.stagger===-1?{stagger:w.stagger}:{}),...(w.frameCut?{frameCut:true}:{}),
      ...((lines===level.sliders||lines===level.doors||lines===level.rails)&&w.widthPct&&w.widthPct>0&&w.widthPct<1?{gauge:w.widthPct*span/100}:{}),
      ...(lines===level.rails&&w.lip===true?{lip:true as const}:{}),
      ...(lines===level.rails&&w.slats&&Number.isInteger(w.slats)&&w.slats>=3&&w.slats<=64?{slats:w.slats}:{}),
      ...(lines===level.posts&&w.square===true?{square:true as const,
        ...(w.flight!==undefined && Number.isInteger(w.flight) && stairRuns[w.flight]?.arrival && stairRuns[w.flight]?.fold ?{flight:w.flight}:{})}:{})})) : [];
  const panelTracks=mapLines(level.panelTracks),swingPairs=mapLines(level.swingPairs);
  const thresholds=mapLines(level.thresholds),doors=mapLines(level.doors),passages=mapLines(level.passages);
  const jambs=mapLines(level.jambs),suiteAccess=mapLines(level.suiteAccess),slidingAccess=mapLines(level.slidingAccess);
  const halls=mapLines(level.halls),sideAccess=mapLines(level.sideAccess);
  const posts=mapLines(level.posts),rails=mapLines(level.rails),sliders=mapLines(level.sliders);
  const c=level.cover;
  const cover=c && c.inner.length===4 && c.outer.length===4 && [...c.inner,...c.outer].every(onSheet)
    ? {outer:c.outer.map(world),inner:c.inner.map(world)} : undefined;
  const openings=structural && footprints.length ? (level.openings ?? []).slice(0,100)
    .filter(w=>w && onSheet(w.a) && onSheet(w.b) && !same(w.a,w.b)).map(w=>({a:world(w.a),b:world(w.b),...(w.pairedProfile?{pairedProfile:true}:{}),...(w.glassPct&&w.glassPct>0&&w.glassPct<1?{glassDepth:w.glassPct*span/100}:{}),...(w.casement?{casement:true,deepReveal:!!w.deepReveal}:{})})) : [];
  const jpeg=level.texture;
  // Never send an asset request from the renderer, even for an invalid
  // caller. The image is the full sheet, not a crop of the building.
  const surface=footprints.length && jpeg?.startsWith('data:image/jpeg;base64,/9j/') &&
    !/[^a-zA-Z0-9+/=]/.test(jpeg.slice(23))
    ? {source:jpeg,origin:world({x:0,y:0}),right:world({x:100,y:0}),bottom:world({x:0,y:100})}
    : undefined;
  // Printed scale is for display only. It never replaces a measured
  // calibration for XY registration, annotations, exports or quantities.
  const breadth=level.metersPerWidth&&level.metersPerWidth>0&&Number.isFinite(level.metersPerWidth)
    ?level.metersPerWidth:metersAtScale(level.width,level.printScale);
  const roofOutlets=(level.roofOutlets??[]).slice(0,32).filter(onSheet).map(world)
    .filter(q=>roofPatches.some(r=>insideRoom(q,r)));
  const displayHeight=heightUnits(parseCeilingMeters(level.ceilingMeters)??defaultCeiling,breadth,calibrated);
  const nominalHeight=heightUnits(defaultCeiling,breadth,calibrated);
  const pitch=heightUnits(level.floorToFloorMeters,breadth,calibrated);
  const displayPitch=displayHeight&&pitch&&pitch>=displayHeight?pitch:undefined;
  return {id:level.id,...(threePanelBacks?.length?{threePanelBacks}:{}),...(roofOutlets.length?{roofOutlets}:{}),...(ceilingMarks.length?{ceilingMarks}:{}),...(level.elevation&&displayHeight?{elevation:level.elevation}:{}),displayHeight,nominalHeight,displayPitch,label:level.label,rooms,...(fixtureZones.length?{fixtureZones}:{}),...(wetZones.length?{wetZones}:{}),...(bedsideShelves.length?{bedsideShelves}:{}),footprints,walls:[...edges.values()],openings,beds,sofas,armchairs,lowTables,sideTables,rugs,decks,walkways,squareTables:outdoor(level.squareTables),kitchens,islands:kitchens.map(k=>k.top),chairs,slattedSeating:level.slattedSeating,coffeeTables,loungers,tables,stairs,stairRuns,posts,rails,sliders,thresholds,doors,passages,halls,sideAccess,jambs,suiteAccess,slidingAccess,baths,basins,toilets,bidets,panelTracks,swingPairs,bathSurrounds,caseworkLinings,headboardBackings,...(terracePools.length?{terracePools}:{}),...(poolShelves.length?{poolShelves}:{}),...(plantRoomsBelow.length?{plantRoomsBelow}:{}),...(poolFittings.length?{poolFittings}:{}),...(ventGrilles.length?{ventGrilles}:{}),...(liftCars.length?{liftCars}:{}),...(liftWells.length?{liftWells}:{}),...(entrySteps.length?{entrySteps}:{}),...(serviceVoids.length?{serviceVoids}:{}),...(wallHatches.length?{wallHatches}:{}),...(wallPanels.length?{wallPanels}:{}),...(liningInserts.length?{liningInserts}:{}),...(deskLights.length?{deskLights}:{}),...(sittingPieces.length?{sittingPieces}:{}),...(bedsideLights.length?{bedsideLights}:{}),insetCounters,basinFaces,bathTaps,...(guestMarks?.length?{guestMarks}:{}),fittings,equipment,racks,recycling,serviceSinks,serviceCounters,serviceCabinets,wardrobes,nightstands,consoles,bayCabinets,benches,cover,...(roofPatches.length?{roofPatches}:{}),structural,surface,markers,partial};
}

export function prepareVolumes(levels: VolumeLevel[],activeId: string) {
  const active=levels.find(l=>l.id===activeId);
  if (!active) return [];
  const calibrated=levels.every(l=>Number.isFinite(l.metersPerWidth) && l.metersPerWidth!>0);
  const floors:Floor[]=[];
  for (const level of levels) {
    if (floors.some(f=>f.id===level.id)) continue;
    const floor=prepareFloor(level,calibrated);
    if (floor) floors.push(floor);
  }
  if (!floors.some(f=>f.id===activeId)) return [];
  return floors;
}

export type Camera = {yaw:number; elevation:number; zoom:number; dx:number; dy:number};
export const initialCamera:Camera={yaw:-18,elevation:37,zoom:1,dx:0,dy:0};

export type Inspection={id:string; kind:'doors'|'passages'|'halls'|'sideAccess'|'suiteAccess'|'slidingAccess'|'baths'|'basins'|'toilets'|'bidets'|'sofas'|'armchairs'|'serviceSinks'|'stairs'|'wardrobes'|'nightstands'|'consoles'|'bayCabinets'|'benches'|'beds'|'sideTables'|'lowTables'|'tables'|'chairs'|'loungers'|'coffeeTables'|'islands'|'equipment'|'racks'|'recycling'|'serviceCabinets'|'serviceCounters'|'rugs'|'fittings'; index:number};
// The bedside pedestal and its projecting top are one selectable item.
// Match by containment in the same coordinate system, including after
// projection. A filtered or missing top must not shift indices.
export function bedsideOutline(pedestal:Point[],tops?:Point[][]){
  if(pedestal.length!==4||!tops?.length)return pedestal;
  const center=pedestal.reduce((s,p)=>({x:s.x+p.x/4,y:s.y+p.y/4}),{x:0,y:0});
  const candidates=tops.filter(q=>q.length===4&&pedestal.every(p=>
    insideRoom({x:.9*p.x+.1*center.x,y:.9*p.y+.1*center.y},q)));
  return candidates.length===1?candidates[0]:pedestal;
}
function targetOf(floor:Floor,inspect:Inspection){
  if(inspect.kind==='fittings'){
    const ring=floor.fittings[inspect.index]?.ring;
    if(!ring)return;
    const b=boxOf(ring);
    return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2};
  }
  if(inspect.kind==="sofas"){
    const points=sofaGroups(floor.sofas)[inspect.index]?.outline;
    return points?.reduce((s,p)=>({x:s.x+p.x/points.length,y:s.y+p.y/points.length}),{x:0,y:0});
  }
  const {kind,index}=inspect;
  if(kind==='stairs'&&floor.stairRuns[index]?.exterior?.tail){
    const joints=[...floor.stairs[index],...floor.stairRuns[index]!.exterior!.tail!];
    const box=boxOf(joints);
    return {x:(box.left+box.right)/2,y:(box.top+box.bottom)/2};
  }
  if(kind==='doors'||kind==='passages'||kind==='halls'||kind==='sideAccess'||kind==='suiteAccess'||kind==='slidingAccess'){
    const line=floor[kind][index];
    if(line)return {x:(line.a.x+line.b.x)/2,y:(line.a.y+line.b.y)/2};
  }else{
    const base=floor[kind][index];
    const shape=base&&kind==='nightstands'?bedsideOutline(base,floor.bedsideShelves):base;
    return shape?.reduce((s,p)=>({x:s.x+p.x/4,y:s.y+p.y/4}),{x:0,y:0});
  }
}

// Prepared levels are immutable for the lifetime of a viewer scene. Retain
// just the input to the fit calculation, never a second projected scene.
const fitInputs=new WeakMap<Floor[],ReturnType<typeof collectFit>>();
function collectFit(floors:Floor[],activeId:string,calibrated:boolean) {
  const source=floors.flatMap(f=>[...f.rooms.flatMap(r=>r.points), ...f.footprints.flat(),...(f.roofPatches?.flat()??[]),...(f.cover?.outer??[]),
    ...f.walls.flatMap(wall=>[wall.a,wall.b])]);
  const frame=boxOf(source);
  const extent=Math.max(frame.right-frame.left,frame.bottom-frame.top);
  // 2.7 m is a drawing convention only. An uncalibrated model uses a purely
  // relative height; cut walls low on small crops to preserve visibility.
  // Neither participates in dimensions or exports.
  // A very long building is not taller just because the sheet contains
  // more rooms. Use the typical room span to keep the interiors readable.
  const spans=floors.flatMap(f=>f.rooms.map(room=>{
    const b=boxOf(room.points);
    return Math.sqrt((b.right-b.left)*(b.bottom-b.top));
  })).sort((a,b)=>a-b);
  const typical=spans[Math.floor(spans.length*.6)] ?? extent;
  const cut=Math.min(calibrated?2.7:extent*.148,extent*.2,typical*.81);
  const activeIndex=floors.findIndex(f=>f.id===activeId);
  const active=floors[activeIndex];
  if(active)for(const marker of active.markers)source.push(marker.at);
  return {source,frame,cut,activeIndex,activeId,calibrated};
}

function projection(floors:Floor[],camera:Camera,width:number,height:number,activeId:string,calibrated:boolean,assembled:boolean,inspect?:Inspection) {
  if (!floors.length || !(height>0 && width>0)) return;
  let fit=fitInputs.get(floors);
  if(!fit || fit.activeId!==activeId || fit.calibrated!==calibrated) {
    fit=collectFit(floors,activeId,calibrated);
    fitInputs.set(floors,fit);
  }
  const {source,frame,cut,activeIndex}=fit;
  const active=floors[activeIndex];
  const yaw=camera.yaw*Math.PI/180, tilt=camera.elevation*Math.PI/180;
  const cos=Math.cos(yaw), sin=Math.sin(yaw), foreshortening=Math.sin(tilt);
  const rotate=(p:Point)=>({x:p.x*cos-p.y*sin,y:(p.x*sin+p.y*cos)*foreshortening});
  const rises=floors.map(f=>(f.displayHeight??cut)*Math.cos(tilt));
  const ceiling=Math.max(...rises);
  const box=boxOf(source,rotate);
  const w=box.right-box.left, h=box.bottom-box.top+ceiling;
  if (!Number.isFinite(w+h) || w<=0 || h<=0) return;
  // Storey spacing is a separate measurement from visible wall height.
  // Never infer slab thickness or a common datum from a spot elevation.
  let stack=0;
  const bases=floors.map((floor,i)=>{
    const y=stack;
    const pitch=floor.displayPitch;
    stack+=assembled?(pitch?pitch*Math.cos(tilt):rises[i]):h*1.14;
    return y;
  });
  const total=bases[bases.length-1]+rises[rises.length-1];
  const scale=Math.min(width/w,height/(box.bottom-box.top+total))*camera.zoom;
  // Anchor the entire registered scene on the selected object. Retain
  // its pivot when the user orbits, zooms, or resizes the split view.
  const target=active&&inspect?.id===activeId?targetOf(active,inspect):undefined;
  const center=target?rotate(target):{x:(box.left+box.right)/2,y:(box.bottom+box.top-total)/2};
  const flight=target && inspect?.kind==='stairs'?active.stairRuns[inspect.index]:undefined;
  const middle=flight?.ascent ? (flight.arrival?-1:1)*(flight.exterior?.visibleFraction??1)*rises[activeIndex]/2 : 0;
  const origin=target?bases[activeIndex]+middle:0;
  return {frame,tilt,rotate,cos,sin,foreshortening,rises,cut,box,bases,scale,center,origin,activeIndex,target};
}

// Angles include the viewer's orientation offsets. Intersect the old centre
// ray with a floor plane, then project just that point at the new angles.
// The fit scale and the vertical spacing can both change during an orbit.
export function orbitCamera(floors:Floor[],from:Camera,to:Camera,width:number,height:number,activeId:string,calibrated:boolean,assembled=false,inspect?:Inspection):Camera {
  const centered=from.dx===0 && from.dy===0;
  if ((centered && from.zoom<=1) ||
      (from.yaw===to.yaw && from.elevation===to.elevation && from.zoom===to.zoom)) return to;
  const before=projection(floors,from,width,height,activeId,calibrated,assembled,inspect);
  if (!before || before.activeIndex<0 || !(before.scale>0) || Math.abs(before.foreshortening)<EPS ||
      (centered && before.target)) return to;
  const x=before.center.x-from.dx/before.scale;
  const y=before.center.y-before.origin-from.dy/before.scale;
  let index=before.activeIndex;
  if(!assembled && floors.length>1 && !before.target) {
    // Exploded levels occupy separate vertical bands. A pan may have
    // brought a different storey to the centre without selecting it.
    const visible=before.bases.findIndex(base=>y+base>=before.box.top && y+base<=before.box.bottom);
    if(visible>=0)index=visible;
    else if(centered)return to;
  }
  const depth=(y+before.bases[index])/before.foreshortening;
  const pivot={x:before.cos*x+before.sin*depth,y:-before.sin*x+before.cos*depth};
  const after=projection(floors,to,width,height,activeId,calibrated,assembled,inspect);
  if (!after || !(after.scale>0)) return to;
  const p=after.rotate(pivot);
  const dx=(after.center.x-p.x)*after.scale;
  const dy=(after.center.y+after.bases[index]-after.origin-p.y)*after.scale;
  return Number.isFinite(dx) && Number.isFinite(dy)?{...to,dx,dy}:to;
}

// Room extents on a very large, unscaled sheet can dwarf the furniture.
// Restrict the illustration to a consistent family of bed lengths, or to
// a fitted island with a long axis and a sink. Do not calibrate the floor,
// modify structural heights, or derive dimensions for measurement tools.
function furnitureCut(f:Floor,cut:number){
  if(f.nominalHeight||!cut)return;
  const span=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const sizes=f.beds.filter(([a,b,,d])=>{
    const ratio=span(a,b)/span(a,d);
    return ratio>=.46&&ratio<=1.18;
  }).map(([a,,,d])=>span(a,d)/2);
  if(sizes.length<2){
    sizes.length=0;
    for(const {top:[a,b,,d],sink} of f.kitchens){
      const ratio=span(a,b)/span(a,d);
      if(ratio>2.65&&ratio<5&&sink.length===4)sizes.push(span(a,d)/1.2);
    }
  }
  if(!sizes.length)return;
  sizes.sort((a,b)=>a-b);
  const typical=sizes[Math.floor(sizes.length/2)];
  if(sizes.filter(x=>Math.abs(x-typical)<typical*.21).length<sizes.length*.66)return;
  const estimate=typical*defaultCeiling;
  if(estimate>0&&estimate<cut*.62)return Math.max(.25*cut,estimate);
}

export function projectVolumes(floors:Floor[],camera:Camera,width:number,height:number,activeId:string,calibrated:boolean,assembled=false,inspect?:Inspection) {
  const view=projection(floors,camera,width,height,activeId,calibrated,assembled,inspect);
  if (!view) return [];
  const {frame,tilt,rotate,rises,bases,scale,center,origin}=view;
  return floors.map((floor,index)=>{
    const rise=rises[index]*scale;
    // A height correction changes the vertical extrusion alone. Retain
    // the same wall footprint and fitted furniture on scaled drawings.
    const relative=furnitureCut(floor,view.cut);
    const furnitureRise=relative?relative*scale*Math.cos(tilt):undefined;
    const nominalRise=floor.nominalHeight?floor.nominalHeight*scale*Math.cos(tilt):rise;
    const stairFactor=assembled&&index+1<floors.length&&floor.displayPitch&&floor.displayHeight
      ?floor.displayPitch/floor.displayHeight:1;
    const x=width/2-center.x*scale+camera.dx;
    const y=height/2+(origin-bases[index]-center.y)*scale+camera.dy;
    function project(point:Point) {
      const p=rotate(point);
      return {x:x+p.x*scale,y:y+p.y*scale};
    }
    const finishUnit=(floor.nominalHeight??view.cut)*scale/defaultCeiling;
    const rooms=floor.rooms.map(r=>({id:r.id,label:r.label,points:r.points.map(project),
      ...(r.finish?{finish:r.finish}:{}),...(r.finishPoints?{finishPoints:r.finishPoints.map(project)}:{})}));
    const walls=floor.walls.map(wall=>{
      const a=project(wall.a), b=project(wall.b);
      return {a,b,rooms:wall.rooms,depth:(a.y+b.y)/2,...(wall.gauge?{gauge:wall.gauge*scale}:{})};
    }).sort((a,b)=>a.depth-b.depth);
    const markers=floor.id===activeId?floor.markers.map(m=>({...m,at:project(m.at)})):[];
    const ceilingMarks=floor.id===activeId?floor.ceilingMarks?.map(p=>({...project(p),kind:p.kind})):undefined;
    const roofOutlets=floor.roofOutlets?.map(project)??[];
    const roofPatches=floor.roofPatches?.map(q=>q.map(project));
    const footprints=floor.footprints.map(ring=>ring.map(project));
    const mapLines=(lines:(PostTrace & RailDetail & {stagger?:1|-1;frameCut?:boolean;panels?:number;gauge?:number})[])=>lines.map(l=>({a:project(l.a),b:project(l.b),panels:l.panels,...(l.stagger?{stagger:l.stagger}:{}),...(l.frameCut?{frameCut:true}:{}),
      ...(l.lip?{lip:true as const}:{}),...(l.slats?{slats:l.slats}:{}),
      ...(l.gauge?{gauge:l.gauge*scale}:{}),
      ...(l.square===true?{square:true as const,...(l.flight!==undefined?{flight:l.flight}:{})}:{})}));
    const panelTracks=mapLines(floor.panelTracks),swingPairs=mapLines(floor.swingPairs);
    const basinFaces=floor.basinFaces.map(r=>r?.map(project));
    const bathSurrounds=(floor.bathSurrounds??[]).map(q=>q.map(project));
    const caseworkLinings=(floor.caseworkLinings??[]).map(q=>q.map(project));
    const liftWells=(floor.liftWells??[]).map(q=>q.map(project));
    const terracePools=(floor.terracePools??[]).map(q=>q.map(project));
    const poolShelves=(floor.poolShelves??[]).map(q=>q.map(project));
    const plantRoomsBelow=(floor.plantRoomsBelow??[]).map(q=>q.map(project));
    const poolFittings=(floor.poolFittings??[]).map(q=>q.map(project));
    const ventGrilles=(floor.ventGrilles??[]).map(q=>q.map(project));
    const liftCars=(floor.liftCars??[]).map(q=>q.map(project));
    const entrySteps=(floor.entrySteps??[]).map(q=>q.map(project));
    const serviceVoids=(floor.serviceVoids??[]).map(q=>q.map(project));
    const liningInserts=(floor.liningInserts??[]).map(q=>q.map(project));
    const wallHatches=(floor.wallHatches??[]).map(q=>q.map(project));
    const wallPanels=(floor.wallPanels??[]).map(q=>q.map(project));
    const deskLights=(floor.deskLights??[]).map(q=>q.map(project));
    const sittingPieces=(floor.sittingPieces??[]).map(t=>({...t,ring:t.ring.map(project)}));
    const bedsideLights=(floor.bedsideLights??[]).map(q=>q.map(project));
    const headboardBackings=(floor.headboardBackings??[]).map(q=>q.map(project));
    const insetCounters=floor.insetCounters.map(q=>q.map(project)),bathTaps=floor.bathTaps;
    const thresholds=mapLines(floor.thresholds),doors=mapLines(floor.doors),passages=mapLines(floor.passages);
    const jambs=mapLines(floor.jambs),suiteAccess=mapLines(floor.suiteAccess),slidingAccess=mapLines(floor.slidingAccess);
    const halls=mapLines(floor.halls),sideAccess=mapLines(floor.sideAccess);
    const posts=mapLines(floor.posts),rails=mapLines(floor.rails),sliders=mapLines(floor.sliders);
    const cover=floor.cover?{outer:floor.cover.outer.map(project),inner:floor.cover.inner.map(project)}:undefined;
    const stairs=floor.stairs.map(r=>r.map(project));
    const stairRuns=floor.stairRuns.map(run=>run?.landing?{...run,...(run.fold?{fold:{...run.fold,lower:run.fold.lower.map(project)}}:{}),landing:run.landing.map(project)}:run?.exterior?{...run,exterior:mapExterior(run.exterior,project)}:run);
    const fixtureZones=floor.fixtureZones?.map(f=>({...f,points:f.points.map(project)}));
    const wetZones=floor.wetZones?.map(q=>q.map(project));
    const bedsideShelves=floor.bedsideShelves?.map(q=>q.map(project));
    const nightstands=(floor.nightstands??[]).map(r=>r.map(project)),consoles=(floor.consoles??[]).map(r=>r.map(project)),
      bayCabinets=(floor.bayCabinets??[]).map(r=>r.map(project)),benches=(floor.benches??[]).map(r=>r.map(project));
    const beds=floor.beds.map(r=>r.map(project));
    const sofas=floor.sofas.map(q=>q.map(project)),armchairs=floor.armchairs.map(q=>q.map(project)),lowTables=floor.lowTables.map(q=>q.map(project)),sideTables=floor.sideTables.map(q=>q.map(project)),rugs=floor.rugs.map(q=>q.map(project));
    const recycling=(floor.recycling??[]).map(q=>q.map(project));
    const guestMarks=floor.guestMarks?.map(m=>({...m,ring:m.ring.map(project)}));
    const fittings=(floor.fittings??[]).map(f=>({...f,ring:f.ring.map(project),...(f.showerFloor?{showerFloor:f.showerFloor.map(project)}:{})}));
    const equipment=(floor.equipment??[]).map(q=>q.map(project)),racks=(floor.racks??[]).map(q=>q.map(project));
    const serviceCounters=floor.serviceCounters.map(q=>q.map(project)),serviceSinks=floor.serviceSinks.map(q=>q.map(project)),
      serviceCabinets=floor.serviceCabinets.map(q=>q.map(project)),wardrobes=(floor.wardrobes??[]).map(q=>q.map(project));
    const baths=floor.baths.map(q=>q.map(project)),basins=floor.basins.map(q=>q.map(project)),toilets=floor.toilets.map(q=>q.map(project)),bidets=floor.bidets.map(q=>q.map(project));
    const kitchens=floor.kitchens.map(k=>({single:k.single,hobStyle:k.hobStyle,top:k.top.map(project),sink:k.sink.map(project),
      hob:k.hob?.map(project),seats:k.seats.map(q=>q.map(project))}));
    const chairs=floor.chairs.map(r=>r.map(project)),coffeeTables=floor.coffeeTables.map(r=>r.map(project));
    const walkways=floor.walkways?.map(r=>r.map(project));
    const decks=floor.decks.map(r=>r.map(project));
    const loungers=floor.loungers.map(r=>r.map(project)),tables=floor.tables.map(r=>r.map(project));
    const openings=floor.openings.map(w=>({a:project(w.a),b:project(w.b),...(w.pairedProfile?{pairedProfile:true}:{}),...(w.glassDepth?{glassDepth:w.glassDepth*scale}:{}),...(w.casement?{casement:true,deepReveal:!!w.deepReveal}:{})}));
    const edge=boxOf([...rooms.flatMap(r=>r.points),...footprints.flat(),...(roofPatches?.flat()??[]),...(cover?.outer??[]),...walls.flatMap(wall=>[wall.a,wall.b])]);
    // Image coordinates are 0..100 along each axis. Project three basis
    // points with the same registration, rotation and zoom as the walls.
    let texture;
    if (floor.surface) {
      const o=project(floor.surface.origin), r=project(floor.surface.right), b=project(floor.surface.bottom);
      texture={source:floor.surface.source,matrix:[(r.x-o.x)/100,(r.y-o.y)/100,
        (b.x-o.x)/100,(b.y-o.y)/100,o.x,o.y]};
    }
    // A flat view of each sheet within the registered common drawing
    // extent makes exterior links and setbacks visible. This is only
    // sheet ink, never an additional slab, room, measurement or wall.
    const guides=floors.length>1 && !assembled ? [
      {x:frame.left,y:frame.top},{x:frame.right,y:frame.top},
      {x:frame.right,y:frame.bottom},{x:frame.left,y:frame.bottom},
    ].map(project) : undefined;
    const reference=texture ? guides : undefined;
    return {id:floor.id,...(floor.threePanelBacks?{threePanelBacks:floor.threePanelBacks}:{}),...(roofOutlets.length?{roofOutlets}:{}),...(furnitureRise?{furnitureRise}:{}),...(ceilingMarks?{ceilingMarks}:{}),...(floor.elevation?{elevation:floor.elevation}:{}),label:floor.label,guides,rooms,...(fixtureZones?{fixtureZones}:{}),...(wetZones?{wetZones}:{}),...(bedsideShelves?{bedsideShelves}:{}),finishUnit,finishAxis:{origin:project({x:0,y:0}),cos:view.cos,sin:view.sin},footprints,walls,openings,beds,sofas,armchairs,lowTables,sideTables,rugs,decks,walkways,squareTables:floor.squareTables.map(q=>q.map(project)),kitchens,islands:kitchens.map(k=>k.top),chairs,slattedSeating:floor.slattedSeating,coffeeTables,loungers,tables,stairs,stairRuns,posts,rails,sliders,thresholds,doors,passages,halls,sideAccess,jambs,suiteAccess,slidingAccess,baths,basins,toilets,bidets,panelTracks,swingPairs,bathSurrounds,caseworkLinings,headboardBackings,...(terracePools.length?{terracePools}:{}),...(poolShelves.length?{poolShelves}:{}),...(plantRoomsBelow.length?{plantRoomsBelow}:{}),...(poolFittings.length?{poolFittings}:{}),...(ventGrilles.length?{ventGrilles}:{}),...(liftCars.length?{liftCars}:{}),...(liftWells.length?{liftWells}:{}),...(entrySteps.length?{entrySteps}:{}),...(serviceVoids.length?{serviceVoids}:{}),...(wallHatches.length?{wallHatches}:{}),...(wallPanels.length?{wallPanels}:{}),...(liningInserts.length?{liningInserts}:{}),...(deskLights.length?{deskLights}:{}),...(sittingPieces.length?{sittingPieces}:{}),...(bedsideLights.length?{bedsideLights}:{}),insetCounters,basinFaces,bathTaps,...(guestMarks?.length?{guestMarks}:{}),fittings,equipment,racks,recycling,serviceSinks,serviceCounters,serviceCabinets,wardrobes,nightstands,consoles,bayCabinets,benches,cover,...(roofPatches?{roofPatches}:{}),markers,rise,nominalRise,stairFactor,edge,texture,reference,tilt,
      structural:floor.structural,active:floor.id===activeId};
  });
}
export type ProjectedFloor=ReturnType<typeof projectVolumes>[number];
