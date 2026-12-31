import type {PlanFeature,Point} from '../../../../lib/copilot/plan-intelligence';
import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Fitting} from './volume-fittings';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Room=PlanFeature&{polygon:Point[]};
type Box=Point&{w:number;h:number;fill:number};
type Axis={x:number;y:number};
type Match=Point&{radius:number;axis:Axis;ring:Point[];score:number};
const axes:Axis[]=[{x:0,y:-1},{x:1,y:0},{x:0,y:1},{x:-1,y:0}];
const office=(label:string)=>{
  const s=label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
  return /\b(BUREAUX?|OFFICES?|OFICINAS?|GERENTES?|DIRECTORS?|DIRECTORES|DIRECTEURS?|DIRECTRICES?|DIRECTION|MANAGERS?|SUPERVISOR(?:ES|S)?|SECRETARIAT|ADMINISTRATION|COMPRAS|PURCHASING|ACHATS)\b/.test(s)&&
    !/\b(CIRCULATION|CIRCULACION|CORRIDOR|PASILLO|HALLWAY|PASSAGE|DEGAGEMENT|STORAGE|RESERVE|ALMACEN)\b/.test(s);
};

function dark(s:SheetPixels,x:number,y:number){
  if(x<0||x>=s.width||y<0||y>=s.height)return false;
  const p=s.pixels[x+y*s.width];
  return (p&255)+(p>>>8&255)+(p>>>16&255)<450;
}

// Trace *enclosed* white patches only. Components touching the scan boundary
// may be cropped walls or annotations. The input raster is never modified.
function boxes(s:SheetPixels,x:number,y:number,w:number,h:number){
  const mask=new Uint8Array(w*h),queue=new Int32Array(w*h),out:Box[]=[];
  for(let j=0;j<h;j++)for(let i=0;i<w;i++)if(dark(s,x+i,y+j))mask[i+j*w]=1;
  for(let k=0;k<mask.length;k++){
    if(mask[k])continue;
    let n=1,l=w,r=0,t=h,b=0;
    mask[k]=1;
    queue[0]=k;
    for(let i=0;i<n;i++){
      const p=queue[i],u=p%w,v=Math.floor(p/w);
      l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
      if(u>0&&!mask[p-1]){mask[p-1]=1;queue[n++]=p-1;}
      if(u+1<w&&!mask[p+1]){mask[p+1]=1;queue[n++]=p+1;}
      if(v>0&&!mask[p-w]){mask[p-w]=1;queue[n++]=p-w;}
      if(v+1<h&&!mask[p+w]){mask[p+w]=1;queue[n++]=p+w;}
    }
    const a=r-l+1,d=b-t+1;
    if(l&&t&&r<w-1&&b<h-1&&Math.min(a,d)>=3&&Math.max(a,d)>=8&&Math.max(a,d)<=48&&n>=.7*a*d){
      if(out.length>=384)return [];
      out.push({x:x+(l+r)/2,y:y+(t+b)/2,w:a,h:d,fill:n/(a*d)});
    }
  }
  return out;
}

// Local v points from the seat to the work surface. Keep AB on the far
// edge, even after rotation and conversion to non-square sheet percentages.
function frame(s:SheetPixels,x:number,y:number,axis:Axis){
  const {x:a,y:b}=axis;
  const at=(u:number,v:number)=>dark(s,Math.round(x-b*u+a*v),Math.round(y+a*u+b*v));
  const point=(u:number,v:number)=>({x:100*(x-b*u+a*v+.5)/s.width,y:100*(y+a*u+b*v+.5)/s.height});
  const rect=(half:number,front:number,back:number)=>[point(-half,front),point(half,front),point(half,back),point(-half,back)];
  return {at,rect};
}

const spokes=Array.from({length:5},(_,i)=>({x:Math.sin(2*i*Math.PI/5),y:Math.cos(2*i*Math.PI/5)}));
function desk(s:SheetPixels,keyboard:Box,axis:Axis):Match|undefined{
  const {x:a,y:b}=axis;
  const size=Math.max(keyboard.w,keyboard.h),radius=1.25*size;
  let best:Match|undefined;
  const half=Math.floor(radius*1.65),span=Math.ceil(radius*1.15),mid=Math.round(radius*.5);
  for(let d=Math.floor(1.16*radius);d<radius*2.35;d++)for(let u=-span;u<=span;u++){
    const x=Math.round(keyboard.x-b*u-a*d),y=Math.round(keyboard.y+a*u-b*d);
    if(!dark(s,x,y)||!dark(s,x+a*mid,y+b*mid))continue;
    const {at,rect}=frame(s,x,y,axis);
    // Closed keyboard, five distinct dark spokes and negative space between
    // them. Solid dots, crosses, text and completely filled seats fail here.
    let score=0;
    for(const ray of spokes){
      let hits=0;
      for(const k of [.33,.5,.68,.86,.92])if(at(ray.x*k*radius,ray.y*k*radius))hits++;
      if(hits<4){score=0;break;}
      score+=hits;
    }
    if(score<23)continue;
    let air=0;
    for(const side of [-1,1]){
      for(const i of [.33,.42])for(const j of [.32,.42,.5])if(!at(side*i*radius,j*radius))air++;
      if(!at(side*.45*radius,0))air++;
    }
    for(const k of [.45,.52])if(!at(0,-k*radius))air++;
    score+=air;
    if(air<13||score<38||(best&&best.score>=score))continue;
    const line=(from:number,to:number)=>{
      for(let v=Math.round(from);v<=to;v++){
        let hits=0;
        for(let i=-half;i<=half;i++)if(at(i,v))hits++;
        if(hits>=(2*half+1)*.8)return v;
      }
    };
    const near=line(.55*radius,Math.min(1.1*radius,d-radius*.3));
    const far=line(Math.max(radius*2.4,d+radius*.42),radius*3.5);
    if(!near||!far)continue;
    best={x,y,axis,radius,score,ring:rect(half,far-1,-radius)};
  }
  return best;
}

// Visitor seats have a second, separated stroke behind the cushion. Reject
// ambiguous backs, isolated cups/squares and candidates on a different scale.
function visitor(s:SheetPixels,box:Box,stations:Match[]):Match|undefined{
  const {x,y,w,h,fill}=box,radius=(w+h)/4;
  if(fill<.83||fill>.99||Math.abs(w-h)>.22*radius||!stations.some(q=>
    radius>.55*q.radius&&radius<.82*q.radius&&Math.hypot(q.x-x,q.y-y)<8*q.radius))return;
  let result:Match|undefined;
  for(const axis of axes){
    const {at,rect}=frame(s,x,y,axis);
    let score=0;
    for(let i=-4;i<=4;i++){
      const u=i*.12*radius;
      let stroke=false,gap=false;
      for(let j=Math.floor(radius*.7);j<=radius*1.55;j++){
        if(at(u,-j)){
          if(gap){
            // Reject an adjacent tabletop or wall continuing beyond the armrests.
            if(!at(-1.4*radius,-j)||!at(1.4*radius,-j))score++;
            break;
          }
          stroke=true;
        }else if(stroke)gap=true;
      }
    }
    if(score<7)continue;
    if(result)return;
    result={x,y,axis,radius,score,ring:rect(radius*1.05,radius,radius*-1.45)};
  }
  return result;
}

const edges=(p:Point[],test:(a:Point,b:Point)=>boolean)=>p.some((a,i)=>test(a,p[(i+1)%p.length]));
const turn=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
function hit(p:Point[],c:Point,d:Point){
  return insideRoom(c,p)||insideRoom(d,p)||edges(p,(a,b)=>
    Math.max(a.x,b.x)>=Math.min(c.x,d.x)&&Math.max(c.x,d.x)>=Math.min(a.x,b.x)&&
    Math.max(a.y,b.y)>=Math.min(c.y,d.y)&&Math.max(c.y,d.y)>=Math.min(a.y,b.y)&&
    turn(a,b,c)*turn(a,b,d)<=0&&turn(c,d,a)*turn(c,d,b)<=0);
}
const touches=(p:Point[],q:Point[])=>q.length>0&&(insideRoom(p[0],q)||edges(q,(a,b)=>hit(p,a,b)));

export function extraInteriors(s:SheetPixels,level:VolumeLevel):Fitting[]{
  const slabs=level.footprints;
  if(level.purpose==='ceiling'||!slabs?.length||!level.structuralWalls?.length||
    !Number.isSafeInteger(s.width)||!Number.isSafeInteger(s.height)||s.width<=0||s.height<=0||
    s.width*s.height!==s.pixels.length||!(Math.abs(s.width*level.height/(s.height*level.width)-1)<.01))return [];
  const rooms=level.rooms.filter((r):r is Room=>r.kind==='room'&&!r.axis&&!r.candidate&&!r.reference&&!r.learned&&!r.inferred&&
    typeof r.label==='string'&&!!r.polygon&&r.polygon.length>=3&&r.polygon.length<=256);
  const offices=rooms.filter(r=>office(r.label));
  if(!offices.length)return [];
  const fixed=[level.structuralWalls,level.openings,level.passages,level.doors,level.sliders,level.posts,
    level.jambs,level.rails,level.thresholds,level.halls,level.suiteAccess,level.sideAccess,
    level.slidingAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.beds,level.chairs,level.tables,level.loungers,level.coffeeTables,level.sofas,
    level.armchairs,level.lowTables,level.sideTables,level.rugs,level.baths,level.basins,level.toilets,
    level.bidets,level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,
    level.bathSurrounds,level.caseworkLinings,level.headboardBackings,level.wardrobes,level.nightstands,
    level.consoles,level.bayCabinets,level.benches,level.stairs,level.decks,level.recycling,
    level.equipment,level.racks,level.kitchens?.map(k=>k.top),level.fittings?.map(f=>f.ring)].flatMap(a=>a??[]);
  const out:Fitting[]=[];
  // Bound both the flood fill and the symbol search on heavily annotated sheets.
  let budget=1_200_000,search=250_000;
  for(const room of offices){
    const xs=room.polygon.map(p=>p.x*s.width/100),ys=room.polygon.map(p=>p.y*s.height/100);
    const x=Math.floor(Math.min(...xs)),y=Math.floor(Math.min(...ys));
    const w=Math.ceil(Math.max(...xs))-x,h=Math.ceil(Math.max(...ys))-y;
    if(!(w>0&&h>0&&x>=0&&y>=0&&x+w<=s.width&&y+h<=s.height&&w*h<=budget))continue;
    budget-=w*h;
    const keep=(q:Point[])=>q.every(p=>insideRoom(p,room.polygon)&&slabs.reduce((yes,s)=>yes!==insideRoom(p,s),false))&&
      !edges(room.polygon,(a,b)=>hit(q,a,b))&&!rooms.some(r=>r!==room&&touches(q,r.polygon))&&
      !slabs.some(s=>edges(s,(a,b)=>hit(q,a,b)))&&!fixed.some(l=>hit(q,l.a,l.b))&&
      !occupied.some(p=>touches(q,p))&&!out.some(f=>touches(q,f.ring));
    const parts=boxes(s,x,y,w,h),candidates:Match[]=[],stations:Match[]=[];
    for(const part of parts){
      const size=Math.max(part.w,part.h),ratio=size/Math.min(part.w,part.h);
      if(size>24||ratio<2.4||ratio>3.9)continue;
      search-=10*size*size;
      if(search<0)return [];
      for(const axis of axes){
        if((part.w>part.h)!==(axis.x===0))continue;
        const match=desk(s,part,axis);
        if(match)candidates.push(match);
      }
    }
    const add=(kind:'desk'|'chair',q:Match)=>out.push({kind,room:room.label.slice(0,100),ring:q.ring});
    for(const q of candidates.sort((a,b)=>b.score-a.score))if(keep(q.ring)){
      stations.push(q);
      add('desk',q);
    }
    if(!stations.length)continue;
    const seats:Match[]=[];
    for(const part of parts){
      const seat=visitor(s,part,stations);
      if(seat&&keep(seat.ring))seats.push(seat);
    }
    for(const q of seats){
      const {x:a,y:b}=q.axis;
      if(seats.some(p=>{
        const dx=p.x-q.x,dy=p.y-q.y,d=Math.abs(a*dy-b*dx);
        return p.axis===q.axis&&Math.abs(q.radius-p.radius)<.13*q.radius&&
          Math.abs(a*dx+b*dy)<.26*q.radius&&d>2.3*q.radius&&d<3.7*q.radius;
      })&&keep(q.ring))add('chair',q);
    }
  }
  return out;
}
