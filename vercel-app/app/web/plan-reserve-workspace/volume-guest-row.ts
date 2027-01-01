import {guestDetails} from './volume-guest-details';
import {guestLandings} from './volume-guest-landings';
import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {guestSymbols} from './volume-guest-symbols';

const {min,max,abs}=Math;
type Line={a:Point;b:Point;widthPct?:number};
const valid=(p:Point)=>p&&p.x>0&&p.x<100&&p.y>0&&p.y<100;
export function rowSpace(sheet:SheetPixels){
  const {width:w,height:h,pixels}=sheet,sy=20*h/w;
  const X=(p:Point)=>20*p.x,Y=(p:Point)=>sy*p.y,P=(x:number,y:number)=>({x:x/20,y:y/sy});
  const rect=(l:number,t:number,r:number,b:number)=>[P(l,t),P(r,t),P(r,b),P(l,b)];
  function box(q:Point[]){
    const l=min(...q.map(X)),r=max(...q.map(X)),t=min(...q.map(Y)),b=max(...q.map(Y));
    return {l,r,t,b,x:(l+r)/2,y:(t+b)/2,w:r-l,h:b-t,q};
  }
  const span=(s:Line)=>({...box([s.a,s.b]),s});
  function ink(x:number,y:number,limit=175){
    const i=Math.floor(x*w/2000),j=Math.floor(y*w/2000);
    if(i<0||i>=w||j<0||j>=h)return false;
    const c=pixels[j*w+i];
    return (c&255)+(c>>8&255)+(c>>16&255)<3*limit;
  }
  return {X,Y,P,rect,box,span,ink};
}
export type RowSpace=ReturnType<typeof rowSpace>;
type Span=ReturnType<RowSpace['span']>;
export type Bay={glass:Span;hall:Span;side:Span;walls:Span[];beds:ReturnType<RowSpace['box']>[]};

// Work in aspect-correct sheet space. Match each room independently using
// its exterior glass, vestibule, bathroom opening and two flanking walls.
export function guestRow(sheet:SheetPixels,n:VolumeLevel,sanitary:boolean):VolumeLevel{
  const {width,height,pixels}=sheet;
  if((n.posts?.length??0)>160||n.posts?.some(t=>!valid(t.a)||!valid(t.b))||n.cover||n.purpose!=='furniture'||!n.bedroomWallsFitted||n.guestFloors||!n.footprints?.length||
    !n.structuralWalls?.length||!n.sliders?.length||!n.beds?.length||!n.halls?.length||
    !n.sideAccess?.length||!n.wardrobes?.length||!n.insetCounters?.length||n.rooms.length>300||
    min(width,height)<400||max(width,height)>4200||pixels.length!==width*height)return n;
  const bars=[...n.structuralWalls,...n.sliders,...n.halls,...n.sideAccess,...n.doors??[],...n.passages??[],
    ...n.thresholds??[],...n.slidingAccess??[],...n.openings??[]];
  if(bars.length>1100||bars.some(q=>!valid(q.a)||!valid(q.b)))return n;
  for(const g of [n.beds,n.wardrobes,n.consoles,n.insetCounters,n.nightstands,n.headboardBackings,
    n.toilets,n.basins,n.baths,n.stairs,n.caseworkLinings,n.serviceCabinets,n.serviceSinks]){
    if(g&&(g.length>120||g.some(q=>q.length!==4||!q.every(valid))))return n;
  }
  const space=rowSpace(sheet),{span,box,X,Y,P,rect,ink}=space;
  const traces=n.structuralWalls.map(span),v=traces.filter(s=>s.w<.4),h=traces.filter(s=>s.h<.4);
  const accesses=[...n.doors??[],...n.passages??[]].map(span);
  const halls=n.halls.map(span),sides=n.sideAccess.map(span);
  const beds=n.beds.map(box),bays:Bay[]=[];
  for(const glass of n.sliders.map(span)){
    const {w,l,r,y}=glass;
    if(glass.h>.5||w<65||w>155)continue;
    const candidates=halls.filter(a=>a.h<.5&&a.l>l-2&&a.r<r+2&&y-a.y>w&&y-a.y<1.8*w);
    if(candidates.length!==1)continue;
    const hall=candidates[0];
    const side=sides.find(a=>a.w<.5&&min(abs(a.x-hall.l),abs(a.x-hall.r))<2&&hall.y-a.y>.35*w&&hall.y-a.y<.85*w);
    const walls=v.filter(a=>(a.t<=hall.y+1||a.t<hall.y+w*.27&&n.wardrobes?.some(q=>{const c=box(q);return abs(c.b-a.t)<3&&min(abs(a.x-c.l),abs(a.x-c.r))<4;}))&&a.b>=y-1&&min(abs(a.x-l),abs(a.x-r))<7);
    const inside=beds.filter(a=>a.l>=l-2&&a.r<=r+2&&a.t>hall.y&&a.b<y);
    if(!side||!inside.length||inside.length>2||!walls.some(a=>a.x<=l)||!walls.some(a=>a.x>=r))continue;
    if(!accesses.some(a=>a.h<.5&&abs(a.x-hall.x)<6&&a.y<side.t&&a.y>hall.y-1.6*w))continue;
    bays.push({glass,hall,side,walls,beds:inside});
  }
  if(bays.length<2||bays.length>60)return n;
  const changes=new Map<Line,Line>(),floors:NonNullable<VolumeLevel['guestFloors']>=[];
  const resize=(s:Span,t:number,b:number)=>{
    const prior=changes.get(s.s)??s.s;
    const forward=Y(prior.a)<Y(prior.b);
    changes.set(s.s,{...prior,a:P(X(prior.a),forward?t:b),b:P(X(prior.b),forward?b:t)});
  };
  const pads=new Map<Point[],Point[][]>(),tops=new Map<Point[],Point[]>();
  const desks=new Map<Point[],Point[]>();
  const wardrobes=n.wardrobes.map(box);
  const posts=[...n.posts??[]];
  const replaced=new Set<Point[]>();
  // A lining beside an end wardrobe can be the top half of a continuous
  // masonry leaf. Require sustained ink on that leaf, a separate outer
  // skin and a repeated row of solid square piers. Keep the cavity.
  for(const lining of n.caseworkLinings??[]){
    const q=box(lining);
    if(q.h<70||q.w<4||q.w>10||!wardrobes.some(t=>abs(t.b-q.b)<2&&abs(t.r-q.l)<1))continue;
    const inner=v.find(t=>abs(t.t-q.b)<2&&abs(t.x-q.x)<2&&t.h>q.h*.8);
    const outer=v.find(t=>t.x>q.x+q.w&&t.x<q.x+2*q.w&&t.t<=q.t&&inner&&t.b>=inner.b);
    if(!inner||!outer||outer.h>550||!bays.some(b=>b.walls.includes(inner))||
      bars.slice(n.structuralWalls.length).some(t=>{
        const z=span(t);return z.w<.5&&z.x>=q.l-1&&z.x<=outer.x+1&&z.t<inner.b&&z.b>q.t;
      }))continue;
    let solid=0;
    for(let i=0;i<80;i++)if([-.26,0,.26].every(f=>ink(q.x+q.w*f,q.t+(inner.b-q.t)*i/80,195)))solid++;
    if(solid<70)continue;
    const piers:typeof posts=[];
    let start=0;
    for(let y=Math.floor(outer.t)-4;y<=outer.b+9;y++){
      const filled=y<outer.b+9&&[-4.5,-3,-1.5,0,1.5,3,4.5].filter(dx=>ink(outer.x+dx,y+.5,179)).length>=6;
      if(filled&&!start)start=y;
      if(filled||!start)continue;
      const d=y-start;
      if(d>=9&&d<=16&&outer.x+d/2<2000&&
        !ink(outer.x-3,start-2)&&!ink(outer.x-3,y+1))
        piers.push({a:P(outer.x-d/2,start+d/2),b:P(outer.x+d/2,start+d/2),square:true});
      start=0;
    }
    if(piers.length<2||posts.length+piers.length>100)continue;
    for(const pier of piers)if(!posts.some(t=>abs(span(t).x-outer.x)<6&&abs(Y(t.a)-Y(pier.a))<7))posts.push(pier);
    changes.set(inner.s,{a:P(q.x,q.t),b:P(q.x,inner.b),widthPct:q.w/20});
    replaced.add(lining);
  }
  const voids=[...n.serviceVoids??[]];
  const openings=bars.slice(n.structuralWalls.length).map(span);
  for(const {glass,hall,side,walls,beds:group} of bays){
    const {l,r,y,w}=glass;
    const left=max(...walls.filter(a=>a.x<=l).map(a=>a.x)),right=min(...walls.filter(a=>a.x>=r).map(a=>a.x));
    // At a paired wet core the hall detector may select either
    // parallel face of the service duct. Follow the bathroom return
    // to the bedroom-side face. Do not shift the actual doorway.
    const wetToRight=side.x>hall.x;
    const far=wetToRight?right:left;
    const returns=v.filter(s=>abs(s.x-side.x)<2&&abs(s.t-side.b)<3&&abs(s.b-hall.y)<19);
    const faces=h.filter(s=>abs(s.y-hall.y)<19&&s.l<=min(side.x,far)+5&&s.r>=max(side.x,far)-5);
    const pair=faces.filter(s=>returns.some(a=>abs(a.b-s.y)<2)&&
      faces.some(b=>s.y-b.y>6&&s.y-b.y<18&&min(abs(hall.y-b.y),abs(hall.y-s.y))<3));
    // A trace can stop at the nearer edge. Extend it only if the
    // short return is printed through the gap, clear of all openings.
    const short=returns.find(s=>hall.y-s.b>6&&hall.y-s.b<18&&
      faces.some(t=>abs(t.y-s.b)<2));
    const bridge=short&&faces.find(s=>abs(s.y-hall.y)<1&&
      !openings.some(a=>a.r>=side.x-1&&a.l<=side.x+1&&a.b>short.b+1&&a.t<s.y-1)&&
      [-2,-1,0,1,2].some(dx=>[.15,.32,.5,.68,.85].every(f=>ink(side.x+dx,short.b+(s.y-short.b)*f))));
    const end=pair.length===1?pair[0]:bridge;
    const start=end?end.y:hall.y;
    const limit=end?min(...faces.filter(s=>s.y<=start&&s.y>start-18).map(s=>s.y)):start;
    // A room label or a surveyed polygon can include the back of a WC.
    // Keep this closed strip independent of room paint and quantities.
    // All four sides must be traced, and no opening may enter it.
    if(end&&start-limit>6&&voids.length<100){
      const l=min(side.x,far),r=max(side.x,far);
      const closed=v.some(s=>abs(s.x-far)<2&&s.t<=limit+1&&s.b>=start-1);
      const enters=(s:ReturnType<typeof box>)=>s.r>l+1&&s.l<r-1&&s.b>limit-1&&s.t<start+1;
      if(closed&&r-l>25&&r-l<w*.82&&!openings.some(enters)&&
        !voids.some(q=>q.length===4&&enters(box(q)))&&
        ![...n.beds,...n.wardrobes,...n.baths??[],...n.toilets??[]].some(q=>enters(box(q)))){
        if(short&&end===bridge)resize(short,short.t,start);
        voids.push(rect(l,limit,r,start));
        // A solid square across the strip is a pier, unlike a dashed
        // centre line. Bound its width by the depth between both faces.
        const depth=start-limit;
        let begin:number|undefined;
        for(let x=Math.floor(l)-4;x<=Math.ceil(r)+4;x++){
          if(x<r+4&&[.27,.36,.48,.6].every(f=>ink(x+.5,limit+depth*f,179))){
            begin??=x;continue;
          }
          if(begin===undefined)continue;
          const leftEdge=begin<l&&x-begin>depth+2?l:begin;
          const rightEdge=x>r&&x-begin>depth+2?r:x;
          const width=rightEdge-leftEdge,c=(leftEdge+rightEdge)/2,cy=(limit+start)/2;
          if(c>l&&c<r&&width>=9&&abs(width-depth)<3&&posts.length<100&&
            !posts.some(p=>abs(span(p).x-c)<depth&&abs(span(p).y-cy)<depth))
            posts.push({a:P(c-depth/2,cy),b:P(c+depth/2,cy),square:true});
          begin=undefined;
        }
      }
    }
    // Keep room boundaries, markers and verified geometry untouched.
    const room=n.rooms.find(a=>a.kind==='room'&&a.polygon?.length&&!a.confirmed&&!a.candidate&&!a.reference&&!a.inferred&&!a.learned&&
      X(a)>l&&X(a)<r&&Y(a)>hall.y-3&&Y(a)<y);
    if(room?.polygon&&room.polygon.length<=256){
      const shape=box(room.polygon);
      const blocked=traces.some(a=>a.x>l+5&&a.x<r-5&&a.y>start+5&&a.y<y-5&&max(a.w,a.h)>9);
      const nearCloset=(p:Point)=>wardrobes.some(a=>a.l>=l-7&&a.r<=r+7&&X(p)>=a.l-3&&X(p)<=a.r+3&&Y(p)>=a.t-28&&Y(p)<=a.b+5);
      if(!blocked&&abs(shape.b-y)<7&&abs(shape.l-l)<9&&abs(shape.r-r)<9&&shape.t<start+6&&
        shape.q.every(p=>Y(p)>=limit-7||nearCloset(p))&&
        shape.q.every(p=>Y(p)<start+7||Y(p)>y-10||X(p)<l+7||X(p)>r-7||nearCloset(p))){
        floors.push({id:room.id,ring:rect(left,start,right,y)});
      }
    }
    const front=accesses.find(a=>a.h<.5&&abs(a.x-hall.x)<6&&a.y<hall.y-.75*w);
    if(front)for(const edge of h.filter(a=>a.w>12&&a.r>=l-4&&a.l<=r+4&&a.y<front.y&&front.y-a.y<7)){
      for(const s of v){
        if(s.x<max(edge.l-1,l-6)||s.x>min(edge.r+1,r+6)||s.b<edge.y+14||edge.y-s.t<6||edge.y-s.t>16)continue;
        // A heavy continued wall is not the thin outline over an entry.
        let solid=0;
        for(let j=s.t+1;j<edge.y-1;j++)if([-1.5,0,1.5].every(dx=>ink(s.x+dx,j)))solid++;
        if(solid<(edge.y-s.t)*.55)resize(s,edge.y,s.b);
      }
    }
    for(const s of walls){
      if(s.b-y>3&&s.b-y<10&&n.stairs?.some(q=>{
        const a=box(q);return a.b<y&&a.b>hall.y&&min(abs(a.l-s.x),abs(a.r-s.x))<11;
      })&&!h.some(a=>abs(a.y-s.b)<1&&a.l<s.x+1&&a.r>s.x-1)&&
        ![-2,0,2].every(dx=>ink(s.x+dx,s.b+2)&&ink(s.x+dx,s.b+4)))resize(s,s.t,y);
      const sign=s.x<glass.x?1:-1;
      const half=s.s.widthPct?s.s.widthPct*10:min(2.7,w*.026);
      const face=s.x+sign*half;
      for(const q of n.headboardBackings??[]){
        const a=box(q);
        if(sign*(a.x-s.x)<=0||min(abs(a.l-s.x),abs(a.r-s.x))>1||a.w>12||a.t<hall.y||a.b>y)continue;
        const matching=group.filter(b=>abs(X(b.q[0])-X(b.q[1]))<1&&abs(X(b.q[0])-s.x)<12&&b.t>=a.t-2&&b.b<=a.b+2);
        if(matching.length!==group.length)continue;
        // Individual headboards end at the bed corners, never behind
        // another stand, sofa, or the opposite face of a common wall.
        pads.set(q,matching.flatMap(({q:[p,d]})=>sign*(X(p)-face)>.45&&sign*(X(d)-face)>.45?
          [[p,d,P(face,Y(d)),P(face,Y(p))]]:[]));
      }
      if(sanitary)for(const q of n.insetCounters??[]){
        const a=box(q);
        if(a.t<s.t||a.b>hall.y||a.b<hall.y-w||a.w<half+8||sign*(a.x-s.x)<=0||
          abs(X(q[0])-s.x)>1||abs(X(q[1])-s.x)>1)continue;
        const sinks=n.basins?.map(box).filter(u=>u.y>a.t&&u.y<a.b&&u.x>a.l&&u.x<a.r);
        if(sinks?.length===2&&sinks.every(u=>sign*(u.x-face)>u.w/2))
          tops.set(q,[P(face,Y(q[0])),P(face,Y(q[1])),q[2],q[3]]);
      }
      // Preserve the front and its table cut-out. Only trim a rear edge
      // which enters a wall face, not a deep cabinet set clear of it.
      for(const q of n.consoles??[]){
        const a=box(q);
        if(a.t<hall.y||a.b>y||sign*(a.x-s.x)<0||abs(X(q[0])-s.x)>half||
          abs(X(q[1])-s.x)>half||sign*(X(q[2])-face)<7)continue;
        desks.set(q,[P(face,Y(q[0])),P(face,Y(q[1])),q[2],q[3]]);
      }
    }
  }
  // Opposed doors in a short communicating lobby. Trim only the
  // centre spur to the cross rail, never the jambs beside a leaf.
  for(const a of accesses.filter(a=>a.w<.4&&a.h>14)){
    const b=accesses.find(b=>b.w<.4&&b.x-a.x>28&&b.x-a.x<48&&abs(b.y-a.y)<4&&abs(b.h-a.h)<5);
    if(!b||!bays.some(u=>abs(u.hall.r-a.x)<3)||!bays.some(u=>abs(u.hall.l-b.x)<3))continue;
    const rails=h.filter(s=>abs(s.l-a.x)<2&&abs(s.r-b.x)<2&&abs(s.y-a.y)<18);
    if(rails.length!==2)continue;
    for(const s of v.filter(s=>s.x>a.x+8&&s.x<b.x-8&&s.h>18)){
      for(const e of rails){
        if(e.y<a.y&&s.t<e.y&&s.b-e.y>1&&s.b-e.y<8)resize(s,s.t,e.y);
        if(e.y>a.y&&s.b>e.y&&e.y-s.t>1&&e.y-s.t<8)resize(s,e.y,s.b);
      }
    }
  }
  return guestDetails(space,guestLandings(space,guestSymbols(space,n,bays,sanitary,{
    ...n,...(voids.length>(n.serviceVoids?.length??0)?{serviceVoids:voids}:{}),
    ...(posts.length!==(n.posts?.length??0)?{posts}:{}),
    ...(replaced.size?{caseworkLinings:n.caseworkLinings?.filter(q=>!replaced.has(q))}:{}),guestFloors:floors,structuralWalls:n.structuralWalls.map(s=>changes.get(s)??s),
    headboardBackings:n.headboardBackings?.flatMap(q=>pads.get(q)??[q]),
    ...(tops.size?{guestCounterAxes:n.insetCounters}:{}),
    insetCounters:n.insetCounters.map(q=>tops.get(q)??q),consoles:n.consoles?.map(q=>desks.get(q)??q)
  }),bays),bays);
}
