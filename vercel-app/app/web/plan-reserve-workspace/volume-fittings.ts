import type {PlanFeature, Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {insideRoom} from './volume-geometry';

import {closetBanks} from './volume-closet-banks';
import {wetAccess} from './volume-wet-access';
import {wetStructure} from './volume-wet-structure';
import {resolveServiceConflicts} from './volume-service-conflicts';

const kinds=['closetBay','bathTub','vanitySingle','vanityDouble','vanityRight','shower','bidetBowl','wcBowl','washBasin','shirtPress','collarPress','formFinisher','trouserFinisher','frontUnit',
  'diningRound','diningRect','paddedSeat','diningSquare','diningChair','deckSeat','deckChair','roundStand','bedStand','conveyor','cart','stand','desk','press','machine','washer','drain','sink','worktop','monitor','chair','rack'] as const;
export type FittingKind=typeof kinds[number];
export type Fitting={kind:FittingKind;ring:Point[];room:string;poolCushion?:boolean;backReach?:number;basinSpan?:[number,number];showerFloor?:Point[];showerBacking?:[number,number]};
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
      const dx=(a.x-b.x)*level.width,dy=(a.y-b.y)*level.height;
      const dot=dx*(c.x-b.x)*level.width+dy*(c.y-b.y)*level.height;
      const oriented=(kind==='diningChair'||kind==='diningSquare'||kind==='diningRect'||kind==='paddedSeat'||kind==='deckChair')&&
        Math.abs(dot)<.001*Math.hypot(dx,dy)*len*100;
      return len>=1&&len<=(n===6?360:190)&&(oriented||b.x===c.x||b.y===c.y)&&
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
  const pastry=/\b(PASTELERIA|PATISSERIE|PASTRY|LIMPIEZA DE VEGETALES|VEGETABLE WASH|LAVAGE DES LEGUMES)\b/.test(s);
  const wet=pastry||/\b(CHOCOLATE|CHOCOLAT|ABASTECIMIENTO DE AGUA|WATER SUPPLY|ALIMENTATION EN EAU)\b/.test(s);
  const prep=/\b(COMIDAS FRIAS|FRUTAS (?:& |Y )?VEGE|CARNES ROJAS|CUARTO DE BASURA|COLD PREP|MEAT PREP|WASTE ROOM|LOCAL DECHETS)\b/.test(s);
  const bedroom=/\b(DORMITORIO|HABITACION|BEDROOM|CHAMBRE|SUITE)\b/.test(s)&&!cold;
  const terrace=/\b(TERRAZA|TERRASSE|TERRACE|PATIO|BALCON|BALCONY)\b/.test(s);
  const bathroom=/\b(S\.?\s*S|BANOS?|BATHROOMS?|SALLE DE BAINS?|WASHROOM)\b/.test(s);
  const toilet=/\b(INODORO|WC|TOILETS?|SERVICIOS? SANITARIOS?|SANITAIRES?|LAVABOS?|TOCADOR)\b/.test(s);
  const shower=/\b(DUCHAS?|DOUCHES?|SHOWERS?)\b/.test(s);
  switch(kind){
    case 'closetBay':return false; // Only an entire verified bank may be fitted.
    case 'shower':return !terrace&&shower&&!toilet;
    case 'bathTub':case 'vanityDouble':case 'vanitySingle':
      return !terrace&&bathroom&&!toilet&&!shower;
    case 'vanityRight':
      return !terrace&&/\bTOCADOR\b/.test(s);
    case 'bidetBowl':return !terrace&&toilet&&!shower;
    case 'wcBowl':case 'washBasin':
      return !terrace&&(toilet||bathroom)&&!shower;
    case 'diningRound':case 'diningRect':case 'diningSquare':case 'diningChair':
      return /\b(COMEDOR|RESTAURANTE?|DINING|CAFETERIA|CANTINE|SALLE A MANGER)\b/.test(s);
    case 'deckSeat':case 'deckChair':return terrace;
    case 'roundStand':return terrace||bedroom||/\b(SALA|SEJOUR|LIVING)\b/.test(s);
    case 'paddedSeat':case 'bedStand':return bedroom;
    case 'frontUnit':case 'shirtPress':case 'collarPress':case 'formFinisher':case 'trouserFinisher':
    case 'cart':case 'press':case 'machine':case 'washer':case 'conveyor':return laundry;
    case 'stand':return laundry||storage;
    case 'desk':return laundry||office||storage;
    case 'monitor':case 'chair':return office;
    case 'rack':return storage||cold||floral||pastry;
    case 'worktop':return office||floral;
    case 'sink':return floral||wet;
    case 'drain':return laundry||floral||wet||prep||/\b(LAVADO BASUREROS|BIN WASH|LAVAGE DES BACS)\b/.test(s);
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

const area=(q:Point[])=>q.reduce((total,a,i)=>{
  const b=q[(i+1)%q.length];
  return total+a.x*b.y-b.x*a.y;
},0)/2;
function wetInteriors(raw:unknown,objects:Item[]){
  const v=raw as {items?:unknown;wetInteriors?:unknown};
  const out=new Map<Point[],Point[]>();
  if(!Array.isArray(v.items)||objects.length!==v.items.length||
     !Array.isArray(v.wetInteriors)||v.wetInteriors.length>32)return out;
  for(const entry of v.wetInteriors){
    if(!Array.isArray(entry)||entry.length!==2||!Number.isSafeInteger(entry[0]))continue;
    const o=objects[entry[0]],q=entry[1];
    if(!o||!Array.isArray(q)||!(o.kind==='wcBowl'&&q.length>=50&&q.length<=56||
        o.kind==='vanitySingle'&&q.length===4))continue;
    if(!q.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))continue;
    const profile=q.map(([x,y]:number[])=>({x,y}));
    const fraction=Math.abs(area(profile)/area(o.ring));
    if(!within(profile,o.ring)||!(o.kind==='wcBowl'?fraction>.55&&fraction<.86:fraction>.13&&fraction<.26))continue;
    out.set(o.ring,profile);
  }
  return out;
}

export function fitServiceSymbols(level:VolumeLevel,raw:unknown):VolumeLevel{
  if(!raw||level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length)return level;
  const objects=decode(raw,level);
  if(!objects.length)return level;
  const rooms=level.rooms.filter((r):r is Room=>r.kind==='room'&&!r.axis&&!r.candidate&&!r.reference&&!r.learned&&!r.inferred&&
    typeof r.label==='string'&&!!r.polygon&&r.polygon.length>=3&&r.polygon.length<=256);
  const resolved=resolveServiceConflicts(level,(raw as {support?:unknown}).support,objects,rooms,allowed);
  if(resolved!==level)return fitServiceSymbols(resolved,{...raw as object,support:undefined});
  let slabs=level.footprints;
  const interior=wetInteriors(raw,objects);
  const barriers=[level.openings,level.passages,level.doors,level.sliders,
    level.posts,level.jambs,level.rails,level.thresholds,level.halls,level.suiteAccess,level.sideAccess,
    level.slidingAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.beds,level.chairs,level.tables,level.loungers,level.coffeeTables,level.sofas,
    level.armchairs,level.lowTables,level.sideTables,level.rugs,level.baths,level.basins,level.toilets,
    level.bidets,level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,
    level.bathSurrounds,level.caseworkLinings,level.headboardBackings,level.wardrobes,level.nightstands,
    level.consoles,level.bayCabinets,level.benches,level.stairs,level.decks,level.recycling,
    level.kitchens?.map(k=>k.top)].flatMap(a=>a??[]);
  const banks=objects.filter(o=>o.kind==='closetBay').map(o=>o.ring);
  const proof=raw as {closetFrames?:unknown;wetAccess?:unknown};
  const {walls:structure,fittings,pending}=banks.length?
    closetBanks(level,banks,proof.closetFrames,barriers,occupied,crosses,touches):
    {walls:level.structuralWalls,fittings:[] as Fitting[],pending:[] as {room:string;kind:FittingKind}[]};
  const fixed=[...structure,...barriers];
  const keep=(q:Point[],floor:Point[][])=>q.every(p=>floor.reduce((yes,s)=>yes!==insideRoom(p,s),false))&&
      !floor.some(s=>edges(s,(a,b)=>crosses(q,a,b)))&&!fixed.some(l=>crosses(q,l.a,l.b))&&
      !occupied.some(other=>touches(q,other));
  // A square bounding box would collide with the chair next to a round top.
  function footprint(kind:FittingKind,p:Point[]){
    if(kind!=='diningRound'&&kind!=='roundStand')return p;
    const c=mix(p[0],p[2],.5);
    return Array.from({length:32},(_,i)=>{
      const a=i*Math.PI/16;
      return {x:c.x+(p[1].x-p[0].x)*.5*Math.cos(a)+(p[3].x-p[0].x)*.5*Math.sin(a),
              y:c.y+(p[1].y-p[0].y)*.5*Math.cos(a)+(p[3].y-p[0].y)*.5*Math.sin(a)};
    });
  }
  for(const {kind,ring:src} of objects.sort((a,b)=>Number(a.kind==='monitor'||a.kind==='diningChair')-Number(b.kind==='monitor'||b.kind==='diningChair'))){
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
      // Dining room segmentation can stop at a window recess. Only a
      // chair beside an accepted table can straddle that artificial edge.
      // Keep every floor, wall, passage and neighbouring room test.
      if(!within(ring,owner.polygon)){
        const seat=kind==='diningChair'&&[0,1].every(i=>
          insideRoom(ring[i],owner.polygon)&&insideRoom(mix(ring[i],ring[3-i],.62),owner.polygon));
        if(!seat||!fittings.some(f=>f.room===owner.label&&
          ['diningSquare','diningRound','diningRect'].includes(f.kind)&&touches(ring,footprint(f.kind,f.ring))))continue;
      }
      if(rooms.some(r=>r!==owner&&touches(ring,r.polygon)))continue;
      const shape=footprint(kind,ring);
      let floor=slabs;
      if(!keep(shape,floor)){
        blocked=true;
        const profile=interior.get(src);
        if(!profile||slabs.length>64)continue;
        // A raster void must follow the actual, closed inner rim of this
        // exact fixture. Never patch a floor based on a bounding box.
        const holes=slabs.filter(s=>s.length>=4&&s.length<=24&&area(s)<0&&
          within(s,profile)&&Math.abs(area(s)/area(profile))>.72&&
          Math.abs(area(s)/area(profile))<1&&within(s,src));
        if(holes.length!==1||slabs.some(s=>s!==holes[0]&&insideRoom(s[0],holes[0])))continue;
        floor=slabs.filter(s=>s!==holes[0]);
        if(floor.filter(s=>insideRoom(sample,s)).length!==1||!keep(shape,floor))continue;
      }
      const overlap=fittings.filter(f=>touches(shape,footprint(f.kind,f.ring)));
      if(kind==='monitor'){
        if(overlap.length!==1||overlap[0].kind!=='worktop'||!within(ring,overlap[0].ring))continue;
      }else if(kind==='diningChair'&&overlap.length===1&&
        (overlap[0].kind==='diningRound'||overlap[0].kind==='diningSquare'||overlap[0].kind==='diningRect')){
        // Only the front of a seat can be tucked beneath its table.
        const top=footprint(overlap[0].kind,overlap[0].ring);
        const mid=[mix(ring[0],ring[3],.5),mix(ring[1],ring[2],.5),ring[2],ring[3]];
        if(touches(mid,top))continue;
      }else if(overlap.length)continue;
      blocked=false;
      slabs=floor;
      fittings.push({kind,ring,room:owner.label.slice(0,100)});
      break;
    }
    if(blocked)pending.push({room:owner.label.slice(0,100),kind});
  }
  if(!fittings.length)return pending.length?{...level,pendingFittings:pending}:level;
  // A geometric fragment is not a second appliance. Retain all unaffected
  // service objects, including ones in the empty corner of the conveyor.
  const retain=(p:Point[])=>!fittings.some(f=>touches(p,footprint(f.kind,f.ring)));
  const equipment=level.equipment?.filter(retain),racks=level.racks?.filter(retain);
  const aligned=wetStructure({...level,structuralWalls:structure,footprints:slabs,fittings,
    pendingFittings:pending,equipment,racks},raw,barriers,occupied,crosses,touches);
  const updated=proof.wetAccess?wetAccess(aligned,proof.wetAccess,occupied,crosses,touches):aligned;
  // AB carries the taps. Only bridge a short service gap behind a
  // validated vanity, up to a single continuous parallel wall. The
  // outline used for measurements, picking and plumbing stays intact.
  for(const f of fittings){
    if(f.kind!=='vanityDouble'&&f.kind!=='vanitySingle'&&f.kind!=='vanityRight')continue;
    const [a,b,,d]=f.ring,normal=a.x===b.x?'x':'y',run=normal==='x'?'y':'x';
    const depth=d[normal]-a[normal],unit=(normal==='x'?level.width:level.height)/100;
    const reach=(p:Point)=>(a[normal]-p[normal])/depth;
    const u=(p:Point)=>(p[run]-a[run])/(b[run]-a[run]);
    const hosts=(updated.structuralWalls??[]).filter(w=>Math.abs(w.a[normal]-w.b[normal])<1e-8&&
      reach(w.a)>0&&reach(w.a)<=1&&Math.abs(w.a[normal]-a[normal])*unit<=
        Math.min(24,.29*Math.abs(b[run]-a[run])*(run==='x'?level.width:level.height)/100)&&
      Math.min(u(w.a),u(w.b))<=0&&Math.max(u(w.a),u(w.b))>=1);
    if(hosts.length!==1)continue;
    const host=hosts[0],back=host.a[normal];
    const band=[a,b,{...b,[normal]:back},{...a,[normal]:back}];
    const owners=rooms.filter(r=>insideRoom(mix(a,b,.5),r.polygon));
    if(owners.length!==1||owners[0].label.slice(0,100)!==f.room||
       rooms.some(r=>r!==owners[0]&&touches(band,r.polygon))||
       !band.every(p=>slabs.reduce((yes,s)=>yes!==insideRoom(p,s),false))||
       slabs.some(s=>edges(s,(a,b)=>crosses(band,a,b)))||
       [...updated.structuralWalls??[],...barriers,...updated.doors??[],...updated.passages??[],...updated.slidingAccess??[]]
         .some(w=>w!==host&&crosses(band,w.a,w.b))||
       [...occupied,...equipment??[],...racks??[]].some(q=>touches(band,q))||
       fittings.some(o=>o!==f&&touches(band,o.ring)))continue;
    f.backReach=reach(host.a);
  }
  // A floor finish is possible only inside a single measured shower.
  // Never create a slab, threshold or partition from a shower symbol.
  for(const f of fittings){
    if(f.kind!=='shower')continue;
    const matches=rooms.filter(r=>r.label===f.room&&r.polygon.length===4&&
      f.ring.every(p=>insideRoom(p,r.polygon))&&!edges(r.polygon,(a,b)=>a.x!==b.x&&a.y!==b.y));
    if(matches.length!==1)continue;
    const r=matches[0],q=inset(r.polygon,level.width,level.height,.2);
    // A long wall may run just inside a segmented room edge. Trim the
    // finish to its inside face, never move the wall or the plumbing.
    for(const w of updated.structuralWalls??[]){
      if(!crosses(q,w.a,w.b))continue;
      const x=w.a.x===w.b.x;
      if(!x&&w.a.y!==w.b.y)continue;
      const dir=x?'x':'y',along=x?'y':'x',axis=w.a[dir];
      if(Math.min(w.a[along],w.b[along])>Math.min(...q.map(p=>p[along]))||
         Math.max(w.a[along],w.b[along])<Math.max(...q.map(p=>p[along])))continue;
      const min=Math.min(...q.map(p=>p[dir])),max=Math.max(...q.map(p=>p[dir]));
      const gap=.2*100/(x?level.width:level.height);
      if(axis-min<.09*(max-min)&&f.ring.every(p=>p[dir]>axis+gap)){
        for(const p of q)if(p[dir]<axis)p[dir]=axis+gap;
      }else if(max-axis<.09*(max-min)&&f.ring.every(p=>p[dir]<axis-gap)){
        for(const p of q)if(p[dir]>axis)p[dir]=axis-gap;
      }
    }
    const ratio=Math.abs(area(q)/area(f.ring));
    if(!(ratio>1.08&&ratio<6)||!q.every(p=>slabs.reduce((yes,s)=>yes!==insideRoom(p,s),false))||
       slabs.some(s=>edges(s,(a,b)=>crosses(q,a,b)))||
       [...updated.structuralWalls??[],...barriers].some(w=>crosses(q,w.a,w.b))||
       rooms.some(o=>o!==r&&touches(q,o.polygon))||occupied.some(o=>touches(q,o))||
       fittings.some(o=>o!==f&&touches(q,o.ring)))continue;
    f.showerFloor=q;
    // The lining may extend sideways only along a continuous measured
    // wall. Stop at each end of that segment, including door jambs.
    const [a,b,,d]=f.ring;
    const run=a.x===b.x?'y':'x',normal=run==='y'?'x':'y';
    const u=(p:Point)=>(p[run]-a[run])/(b[run]-a[run]);
    const v=(p:Point)=>(a[normal]-p[normal])/(d[normal]-a[normal]);
    const extent=q.map(u);
    const backs=(updated.structuralWalls??[]).filter(w=>Math.abs(w.a[normal]-w.b[normal])<1e-6&&
      v(w.a)>=0&&v(w.a)<.31&&Math.min(u(w.a),u(w.b))<.06&&Math.max(u(w.a),u(w.b))>.94).sort((a,b)=>v(a.a)-v(b.a));
    if(backs.length&&(!backs[1]||v(backs[1].a)-v(backs[0].a)>.08)){
      const run=backs[0],lo=Math.max(Math.min(...extent),Math.min(u(run.a),u(run.b))),
        hi=Math.min(Math.max(...extent),Math.max(u(run.a),u(run.b)));
      if(lo<=.02&&hi>=.98&&hi-lo<6)f.showerBacking=[lo,hi];
    }
  }
  const dividers=(raw as {dividers?:unknown}).dividers;
  if(!Array.isArray(dividers)||dividers.length>24)return updated;
  // A capped, paired black stroke is evidence of a partition only when
  // its head sits between two matching carts and its foot lands on the
  // observed host wall. Never extend across an opening or a slab void.
  const walls=[...updated.structuralWalls!],sx=100/level.width,sy=100/level.height;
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
  return walls.length===updated.structuralWalls!.length?updated:{...updated,structuralWalls:walls};
}
