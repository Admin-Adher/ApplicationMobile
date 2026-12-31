import type {PlanFeature, Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {insideRoom} from './volume-geometry';

const kinds=['conveyor','cart','stand','desk','press','machine','drain','sink','worktop','monitor','chair','rack'] as const;
export type FittingKind=typeof kinds[number];
export type Fitting={kind:FittingKind;ring:Point[];room:string};
type Room=PlanFeature&{polygon:Point[]};
type Item=Omit<Fitting,'room'>;
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const mix=(a:Point,b:Point,k:number)=>({x:a.x+(b.x-a.x)*k,y:a.y+(b.y-a.y)*k});
const turn=(p:Point,q:Point,r:Point)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
const edges=(p:Point[],test:(a:Point,b:Point)=>boolean)=>p.some((a,i)=>test(a,p[(i+1)%p.length]));
function crosses(p:Point[],c:Point,d:Point){
  return insideRoom(c,p)||insideRoom(d,p)||edges(p,(a,b)=>
    Math.max(a.x,b.x)>=Math.min(c.x,d.x)&&Math.max(c.x,d.x)>=Math.min(a.x,b.x)&&
    Math.max(a.y,b.y)>=Math.min(c.y,d.y)&&Math.max(c.y,d.y)>=Math.min(a.y,b.y)&&
    turn(a,b,c)*turn(a,b,d)<=0&&turn(c,d,a)*turn(c,d,b)<=0);
}
function touches(p:Point[],q:Point[]){
  return p.length>0&&q.length>0&&(insideRoom(p[0],q)||edges(q,(a,b)=>crosses(p,a,b)));
}
function within(p:Point[],q:Point[]){
  return p.every(a=>insideRoom(a,q))&&!edges(q,(a,b)=>crosses(p,a,b));
}

// Only the first page of a matched prepared revision carries this optional
// layer. Never infer a symbol, height or identity from a room name alone.
function decode(raw:unknown,level:VolumeLevel):Item[]{
  const v=raw as {version?:unknown;width?:unknown;height?:unknown;items?:unknown};
  if(v?.version!==1||v.width!==level.width||v.height!==level.height||
    !Array.isArray(v.items)||v.items.length>320)return [];
  const out:Item[]=[];
  for(const entry of v.items){
    if(!Array.isArray(entry)||entry.length!==2||!kinds.includes(entry[0])||!Array.isArray(entry[1]))return [];
    const [kind,points]=entry;
    if(points.length!==(kind==='conveyor'?6:4))return [];
    const ring:Point[]=[];
    for(const a of points){
      if(!Array.isArray(a)||a.length!==2||!a.every(x=>Number.isFinite(x)&&x>0&&x<100))return [];
      ring.push({x:a[0],y:a[1]});
    }
    const n=ring.length;
    if(!ring.every((b,i)=>{
      const a=ring[(i+n-1)%n],c=ring[(i+1)%n];
      const len=Math.hypot((c.x-b.x)*level.width,(c.y-b.y)*level.height)/100;
      return len>=1&&len<=(n===6?360:190)&&(b.x===c.x||b.y===c.y)&&
        turn(a,b,c)*(n===6&&i===3?-1:1)>0;
    }))continue;
    if(n===6){
      const [a,b,c,d,e,f]=ring;
      const arm=dist(b,c)/dist(a,f),other=dist(e,f)/dist(a,b);
      if(Math.min(arm,other)<.06||Math.max(arm,other)>.49||
         Math.abs(dist(a,b)-dist(c,d)-dist(e,f))>.001||
         Math.abs(dist(f,a)-dist(b,c)-dist(d,e))>.001)continue;
    }
    out.push({kind,ring});
  }
  return out;
}

function allowed(kind:FittingKind,label:string){
  const s=label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
  if(/\b(CIRCULACION|CIRCULATION|CORRIDOR|PASILLO|HALLWAY|DEGAGEMENT|PASSAGE)\b/.test(s))return false;
  const uniform=/\b(UNIFORMES?|UNIFORMS?|VALET|LINGERIE)\b/.test(s);
  const laundry=uniform||/\b(LAVANDERIA|BLANCHISSERIE|LAUNDRY)\b/.test(s);
  const storage=/\b(BODEGAS?|ALMACEN|MISCELANEOS|STORAGE|RESERVE|STOREROOM)\b/.test(s);
  const floral=/\b(FLORES|FLEURS|FLOWERS?|FLORIST)\b/.test(s);
  const office=/\b(COMPRAS|PURCHASING|ACHATS|OFFICE|BUREAU|OFICINA)\b/.test(s);
  const cold=/\b(ENFRIADO|ENFRIADOR|CONGELADOR|CHILLER|FREEZER|COLD ROOM|CHAMBRE FROIDE)\b/.test(s);
  switch(kind){
    case 'cart':case 'press':case 'machine':case 'conveyor':return laundry;
    case 'stand':return laundry||storage;
    case 'desk':return laundry||office||storage;
    case 'monitor':case 'chair':return office;
    case 'rack':return storage||cold||floral;
    case 'worktop':return office||floral;
    case 'sink':return floral;
    case 'drain':return laundry||floral||/\b(LAVADO BASUREROS|BIN WASH|LAVAGE DES BACS)\b/.test(s);
  }
}

// Shrink only within a narrow pen-width tolerance. Never slide an item
// through a wall, fill an L-shaped void, or extend the supporting floor.
function inset(q:Point[],width:number,height:number,pen:number){
  const xs=q.map(p=>p.x),ys=q.map(p=>p.y);
  const l=Math.min(...xs),t=Math.min(...ys),w=Math.max(...xs)-l,h=Math.max(...ys)-t;
  const u=Math.min(.09,100*pen/(w*width)),v=Math.min(.09,100*pen/(h*height));
  return q.map(p=>({x:p.x+(2*l+w-2*p.x)*u,y:p.y+(2*t+h-2*p.y)*v}));
}

export function fitServiceSymbols(level:VolumeLevel,raw:unknown):VolumeLevel{
  if(!raw||level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length)return level;
  const objects=decode(raw,level);
  if(!objects.length)return level;
  const rooms=level.rooms.filter((r):r is Room=>r.kind==='room'&&!r.axis&&!r.candidate&&!r.reference&&!r.learned&&!r.inferred&&
    typeof r.label==='string'&&!!r.polygon&&r.polygon.length>=3&&r.polygon.length<=256);
  const slabs=level.footprints;
  const fixed=[level.structuralWalls,level.openings,level.passages,level.doors,level.sliders,
    level.posts,level.jambs,level.rails,level.thresholds,level.halls,level.suiteAccess,level.sideAccess,
    level.slidingAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.beds,level.chairs,level.tables,level.loungers,level.coffeeTables,level.sofas,
    level.armchairs,level.lowTables,level.sideTables,level.rugs,level.baths,level.basins,level.toilets,
    level.bidets,level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,
    level.bathSurrounds,level.caseworkLinings,level.headboardBackings,level.wardrobes,level.nightstands,
    level.consoles,level.bayCabinets,level.benches,level.stairs,level.decks,level.recycling,
    level.kitchens?.map(k=>k.top)].flatMap(a=>a??[]);
  const fittings:Fitting[]=[],pending:{room:string;kind:FittingKind}[]=[];
  const keep=(q:Point[])=>q.every(p=>slabs.reduce((yes,s)=>yes!==insideRoom(p,s),false))&&
      !slabs.some(s=>edges(s,(a,b)=>crosses(q,a,b)))&&!fixed.some(l=>crosses(q,l.a,l.b))&&
      !occupied.some(other=>touches(q,other));
  for(const {kind,ring:src} of objects.sort((a,b)=>Number(a.kind==='monitor')-Number(b.kind==='monitor'))){
    const sample=src.length===4?mix(src[0],src[2],.5):mix(src[0],src[3],.5);
    const owners=rooms.filter(r=>insideRoom(sample,r.polygon));
    if(owners.length!==1||!allowed(kind,owners[0].label))continue;
    const owner=owners[0];
    // Adjacent work surfaces share a printed seam. Keep that edge at
    // drawing precision even when the opposite edge needs a deeper inset.
    const joins=kind==='worktop'?src.filter((p,i)=>{
      const b=src[(i+1)%src.length];
      return objects.some(o=>o.kind==='worktop'&&o.ring!==src&&edges(o.ring,(c,d)=>
        (p.x===b.x&&p.x===c.x&&p.x===d.x&&Math.max(Math.min(p.y,b.y),Math.min(c.y,d.y))<Math.min(Math.max(p.y,b.y),Math.max(c.y,d.y)))||
        (p.y===b.y&&p.y===c.y&&p.y===d.y&&Math.max(Math.min(p.x,b.x),Math.min(c.x,d.x))<Math.min(Math.max(p.x,b.x),Math.max(c.x,d.x)))));
    }):[];
    let blocked=false;
    for(const pen of [.04,.45,.95,1.5,2]){
      const ring=inset(src,level.width,level.height,pen);
      for(const p of joins){
        const i=src.indexOf(p),j=(i+1)%src.length;
        const axis=p.x===src[j].x?'x':'y';
        ring[i][axis]=ring[j][axis]=p[axis]+Math.sign(ring[i][axis]-p[axis])*1e-6;
      }
      if(!within(ring,owner.polygon)||rooms.some(r=>r!==owner&&touches(ring,r.polygon)))continue;
      if(!keep(ring)){blocked=true;continue;}
      const overlap=fittings.filter(f=>touches(ring,f.ring));
      if(kind==='monitor'){
        if(overlap.length!==1||overlap[0].kind!=='worktop'||!within(ring,overlap[0].ring))continue;
      }else if(overlap.length)continue;
      blocked=false;
      fittings.push({kind,ring,room:owner.label.slice(0,100)});
      break;
    }
    if(blocked)pending.push({room:owner.label.slice(0,100),kind});
  }
  if(!fittings.length)return pending.length?{...level,pendingFittings:pending}:level;
  // A geometric fragment is not a second appliance. Retain all unaffected
  // service objects, including ones in the empty corner of the conveyor.
  const retain=(p:Point[])=>!fittings.some(f=>touches(p,f.ring));
  const equipment=level.equipment?.filter(retain),racks=level.racks?.filter(retain);
  const updated={...level,fittings,pendingFittings:pending,equipment,racks};
  const dividers=(raw as {dividers?:unknown}).dividers;
  if(!Array.isArray(dividers)||dividers.length>24)return updated;
  // A capped, paired black stroke is evidence of a partition only when
  // its head sits between two matching carts and its foot lands on the
  // observed host wall. Never extend across an opening or a slab void.
  const walls=[...level.structuralWalls],sx=100/level.width,sy=100/level.height;
  for(const entry of dividers){
    if(!Array.isArray(entry)||entry.length!==4||!entry.every(Number.isFinite))continue;
    const [center,head,end,thickness]=entry;
    if(thickness<2||thickness>6||end-head<45||end-head>320||head<=0||
       center<=thickness||center+thickness>=level.width||end>=level.height)continue;
    const x=center*sx,y=head*sy,foot=end*sy,half=thickness*sx/2;
    const owners=rooms.filter(r=>insideRoom({x,y},r.polygon));
    if(owners.length!==1||!allowed('cart',owners[0].label))continue;
    const owner=owners[0];
    const sides=new Set<number>();
    for(const f of fittings){
      if(f.room!==owner.label||f.kind!=='cart')continue;
      const top=Math.min(...f.ring.map(p=>p.y));
      if(Math.abs(top-y)>4*sy)continue;
      const left=Math.min(...f.ring.map(p=>p.x)),right=Math.max(...f.ring.map(p=>p.x));
      if(right<=x-half&&x-half-right<3*sx)sides.add(-1);
      if(left>=x+half&&left-x-half<3*sx)sides.add(1);
    }
    if(sides.size!==2)continue;
    const hosts=walls.filter(w=>Math.abs(w.a.y-w.b.y)<.2*sy&&Math.min(w.a.x,w.b.x)<x-half&&
      Math.max(w.a.x,w.b.x)>x+half&&w.a.y>=foot&&w.a.y-foot<=7*sy);
    if(hosts.length!==1)continue;
    const host=hosts[0],bottom=host.a.y+(host.b.y-host.a.y)*(x-host.a.x)/(host.b.x-host.a.x);
    const rect=(stop:number)=>[{x:x-half,y},{x:x+half,y},{x:x+half,y:stop},{x:x-half,y:stop}];
    const q=rect(bottom);
    if(!within(rect(foot-2*sy),owner.polygon)||rooms.some(r=>r!==owner&&touches(q,r.polygon))||
        !q.every(p=>slabs.reduce((yes,s)=>yes!==insideRoom(p,s),false))||
        slabs.some(s=>edges(s,(a,b)=>crosses(q,a,b)))||
        [...walls,...fixed].some(w=>w!==host&&crosses(q,w.a,w.b))||
        [...occupied,...equipment??[],...racks??[],...fittings.map(f=>f.ring)].some(other=>touches(q,other)))continue;
    walls.push({a:{x,y},b:{x,y:bottom},widthPct:half*2});
  }
  return walls.length===level.structuralWalls.length?updated:{...updated,structuralWalls:walls};
}
