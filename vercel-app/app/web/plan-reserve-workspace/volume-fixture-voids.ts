import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';
import { cabinetVoid } from './volume-cabinet-voids';

const area=(r:Point[])=>r.reduce((s,p,i)=>{
  const q=r[(i+1)%r.length];
  return s+p.x*q.y-q.x*p.y;
},0)/2;
type Ink=(x:number,y:number)=>number;

// A blank room-sized patch is not evidence. Look for an entrance with
// a narrow track, two dense jambs and a short direction mark. The white
// transfer space must run right up to the thin side of the bath.
function transfer(ink:Ink,w:number,h:number,limit:number){
  let rim=0;
  for(let j=2;j<Math.round(h)-1;j++){
    let weight=0;
    for(let i=-3;i<1;i++)weight+=ink(i,j);
    if(ink(-1,j)>.6&&weight<2.8)rim++;
    // Every row must be clear until the backing along the far wall.
    // Veto even a partial diagonal, not just a cross spanning the box.
    let backing=false;
    for(let i=0;i<Math.round(w);i++){
      if(ink(i,j)>.2){
        if(i<w*.75)return false;
        backing=true;
      }else if(backing)return false;
    }
  }
  if(rim<(h-4)*.68)return false;
  const density=(i:number)=>{
    let sum=0;
    for(let j=-8;j<0;j++)sum+=ink(i,j);
    return sum;
  };
  const heavy=(i:number)=>[i,i+1,i+2,i+3].every(x=>density(x)>4.65);
  if(!heavy(-4))return false;
  for(let n=16;n<=Math.min(27,w*.72);n++){
    if(Math.abs(n-limit)>3||!heavy(n)||density(n)-density(n-2)<1.2)continue;
    let tracks=0,light=0,mark=0,clear=0;
    for(let i=1;i<n;i++){
      if(ink(i,-4)>.65&&ink(i,-2)>.45)tracks++;
      if(ink(i,-6)<.59&&ink(i,-5)<.44)light++;
      if(i>n*.2&&i<n*.8&&ink(i,-7)>.34)mark++;
      if(ink(i,-7)<.18)clear++;
    }
    if(tracks>=n*.8&&light>=n*.62&&mark>=3&&clear>=n*.48)return n;
  }
  return false;
}

// Only the identity of a fully nested component can be returned. Keep the
// rest of the slab including all adjacent rings and every wall untouched.
export function fixtureVoids(sheet:SheetPixels,level:VolumeLevel){
  const result={holes:new Set<Point[]>(),sliding:[] as WallTrace[]},rings=level.footprints??[];
  const {pixels,width,height}=sheet,scale=Math.max(width,height)/2000;
  const walls=level.structuralWalls??[],baths=level.baths??[],basins=level.basins??[];
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||Math.min(width,height)<32||
     scale<.75||scale>1.2||width*height>4e6||pixels?.length!==width*height||
     rings.length<2||rings.length>64||rings.reduce((s,r)=>s+r.length,0)>4096||
     !walls.length||walls.length>512||baths.length>100||basins.length>100)return result;
  const valid=(p:Point)=>p?.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const objects=[...level.stairs??[],...level.decks??[],...level.beds??[],...level.sofas??[],
    ...baths,...basins,...level.toilets??[],...level.bidets??[]];
  const barriers=[...walls,...level.sliders??[],...level.rails??[],...level.openings??[],
    ...level.posts??[],...level.thresholds??[],...level.doors??[],...level.passages??[]];
  if(objects.length>800||barriers.length>1200||objects.some(r=>r.length!==4||!r.every(valid))||
     barriers.some(l=>!valid(l.a)||!valid(l.b))||rings.some(r=>r.length<3||!r.every(valid)))return result;
  const px=(p:Point)=>({x:p.x*width/(100*scale),y:p.y*height/(100*scale)});
  for(const ring of rings){
    if(ring.length<6||ring.length>24||area(ring)>=0)continue;
    const points=ring.map(px);
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
    const x=Math.min(...xs),y=Math.min(...ys),dx=Math.max(...xs)-x,dy=Math.max(...ys)-y;
    const cabinet=ring.length===8&&Math.min(dx,dy)>=9&&Math.min(dx,dy)<=18&&
      Math.max(dx,dy)>=21&&Math.max(dx,dy)<=36;
    if(!cabinet&&(Math.min(dx,dy)<28||Math.max(dx,dy)>52||Math.abs(dx-dy)>8))continue;
    if(-area(points)<dx*dy*.8||points.some((p,i)=>{
         const q=points[(i+1)%points.length];
         return Math.min(Math.abs(p.x-q.x),Math.abs(p.y-q.y))>.2;
       }))continue;
    // Reject even narrow stair/shaft edges crossing the box. Requiring a
    // margin between this component and every other outline also protects
    // courtyards, perimeter notches and floor islands within a void.
    const overlaps=(p:Point,q:Point,pad:number)=>{
      const a=px(p),b=px(q);
      return Math.max(a.x,b.x)>x-pad&&Math.min(a.x,b.x)<x+dx+pad&&
        Math.max(a.y,b.y)>y-pad&&Math.min(a.y,b.y)<y+dy+pad;
    };
    if(rings.filter(r=>r!==ring&&area(r)>0&&insideRoom(ring[0],r)).length!==1||
       rings.some(r=>r!==ring&&(area(r)<0&&insideRoom(ring[0],r)||
         r.some((p,i)=>overlaps(p,r[(i+1)%r.length],6))))||
       objects.some(r=>insideRoom(ring[0],r)||r.some((p,i)=>overlaps(p,r[(i+1)%4],0)))||
       barriers.some(l=>overlaps(l.a,l.b,.15)))continue;
    if(cabinet){
      const protectedLines=[...barriers.slice(walls.length),...level.jambs??[],...level.halls??[],
        ...level.sideAccess??[],...level.slidingAccess??[],...level.suiteAccess??[]];
      if(protectedLines.length>1200||protectedLines.some(l=>!valid(l.a)||!valid(l.b)||overlaps(l.a,l.b,8))||
         objects.some(r=>r.some((p,i)=>overlaps(p,r[(i+1)%4],8))))continue;
    }
    for(const swap of [false,true])for(const sx of [-1,1])for(const sy of [-1,1]){
      const w=swap?dy:dx,h=swap?dx:dy;
      const frame=(p:Point)=>{
        const a=px(p),i=a.x-x,j=a.y-y;
        return {u:sx>0?(swap?j:i):w-(swap?j:i),v:sy>0?(swap?i:j):h-(swap?i:j)};
      };
      const ink=(u:number,v:number)=>{
        const i=sx>0?u+.5:w-u-.5,j=sy>0?v+.5:h-v-.5;
        const a=Math.floor((x+(swap?j:i))*scale),b=Math.floor((y+(swap?i:j))*scale);
        if(a<0||b<0||a>=width||b>=height)return 1;
        const c=pixels[b*width+a];return 1-((c&255)+(c>>>8&255)+(c>>>16&255))/765;
      };
      if(cabinet){
        if(cabinetVoid(ink,frame,ring,walls,w,h))result.holes.add(ring);
        continue;
      }
      // The long tub edge must coincide with the complete side of the
      // inferred gap. Require two washbasins beyond the perpendicular wall.
      if(!baths.some(r=>{
        const q=r.map(frame),a=q.map(p=>p.u),b=q.map(p=>p.v);
        return Math.max(...a)<0&&Math.max(...a)>-6&&Math.min(...a)<-12&&Math.min(...a)>-26&&
          Math.abs(Math.min(...b))<4&&Math.abs(Math.max(...b)-h)<4;
      }))continue;
      const pair=basins.map(r=>r.map(frame).reduce((c,p)=>({u:c.u+p.u/4,v:c.v+p.v/4}),{u:0,v:0}))
        .filter(p=>p.u>w*.5&&p.u<w*.9&&p.v< -8&&p.v> -h*1.6);
      if(pair.length!==2||Math.abs(pair[0].u-pair[1].u)>3||
         Math.abs(pair[0].v-pair[1].v)<13||Math.abs(pair[0].v-pair[1].v)>28)continue;
      const limit=Math.min(pair[0].u,pair[1].u)-5;
      const candidates=walls.filter(l=>{
        const a=frame(l.a),b=frame(l.b);
        return Math.abs(a.v-b.v)<1&&a.v< -1&&a.v> -7&&Math.min(a.u,b.u)<0&&Math.max(a.u,b.u)>limit+4;
      });
      if(candidates.length!==1)continue;
      const span=transfer(ink,w,h,limit);
      if(!span||result.holes.has(ring))continue;
      const {a,b}=candidates[0],start=frame(a).u,end=frame(b).u;
      const project=(u:number)=>{
        const f=(u-start)/(end-start);
        return {x:a.x+f*(b.x-a.x),y:a.y+f*(b.y-a.y)};
      };
      result.holes.add(ring);
      result.sliding.push({a:project(0),b:project(span)});
    }
  }
  return result;
}
