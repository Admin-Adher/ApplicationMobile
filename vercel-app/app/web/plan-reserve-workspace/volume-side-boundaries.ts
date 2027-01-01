import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// In a rotated wing the facade can fall outside the rasterized slab by
// half a wall thickness. Use two long, already identified opposite sliders
// only to find its local axes. Both printed faces and independent slab
// support are required. A break in either stroke interrupts the new run.
export function sideBoundaries(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {width:w,height:h,pixels}=sheet,{structuralWalls:walls,sliders,footprints:rings,rails=[]}=level;
  if(level.purpose||!walls?.length||walls.length>480||!sliders||sliders.length<2||sliders.length>48||
     !rings?.length||rings.length>48||rings.reduce((n,r)=>n+r.length,0)>4096||rails.length>180||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||
     w*h>4e6||pixels.length!==w*h||rings.some(r=>r.length<3||!r.every(valid)))return level;
  const protectedLines=[...level.doors??[],...level.openings??[],...level.passages??[],...level.thresholds??[],
    ...level.sideAccess??[],...level.suiteAccess??[],...level.slidingAccess??[],...level.halls??[],
    ...level.jambs??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  const objects=[...level.stairs??[],...level.beds??[],...level.baths??[],...level.basins??[],
    ...level.toilets??[],...level.bidets??[],...level.sofas??[],...level.wardrobes??[],
    ...level.nightstands??[],...level.chairs??[],...level.tables??[],...level.armchairs??[],
    ...level.consoles??[],...level.fittings?.map(f=>f.ring)??[]];
  if(protectedLines.length>400||[...protectedLines,...walls,...sliders,...rails].some(l=>!valid(l.a)||!valid(l.b))||
     objects.length>600||objects.some(r=>r.length!==4||!r.every(valid)))return level;
  const add:WallTrace[]=[],low:WallTrace[]=[];
  let budget=8_000_000;
  for(const first of sliders){
    const ox=first.a.x*w/100,oy=first.a.y*h/100;
    const dx=first.b.x*w/100-ox,dy=first.b.y*h/100-oy,L=Math.hypot(dx,dy);
    if(L<96||L>Math.max(w,h)*.3)continue;
    const c=dx/L,s=dy/L;
    const local=(p:Point)=>{
      const x=p.x*w/100-ox,y=p.y*h/100-oy;
      return {x:x*c+y*s,y:y*c-x*s};
    };
    const point=(x:number,y:number)=>({x:(ox+c*x-s*y)*100/w,y:(oy+s*x+c*y)*100/h});
    const mates=sliders.filter(l=>{
      const a=local(l.a),b=local(l.b);
      return Math.abs(a.y-b.y)<1.5&&a.y>L*.9&&a.y<L*2.7&&
        Math.abs(Math.min(a.x,b.x))<L*.09&&Math.abs(Math.max(a.x,b.x)-L)<L*.09;
    });
    if(mates.length!==1)continue;
    const second=mates[0],D=Math.round(local(second.a).y);
    const paths=rings.map(r=>r.map(local));
    const hosts=paths.filter(r=>{
      const xs=r.map(p=>p.x),ys=r.map(p=>p.y);
      const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),end=Math.max(...ys);
      return left<L*.07&&right>L*.93&&right-left>L*1.65&&right-left<L*4&&
        Math.min(Math.abs(left),Math.abs(right-L))<L*.24&&top>=-D*.22&&top<=D*.03&&
        end>D*1.10&&end<D*1.85;
    });
    if(hosts.length!==1)continue;
    const host=hosts[0],end=Math.floor(Math.max(...host.map(q=>q.y)));
    if((budget-=end*(host.length+256))<0)return level;
    // Scan the host ring once. Only the two exterior intervals are
    // relevant here, and all other rings remain explicit obstacles.
    const cuts=Array.from({length:end},()=>[Infinity,-Infinity]);
    let previous=host[host.length-1];
    for(const next of host){
      const high=Math.min(end,Math.ceil(Math.max(previous.y,next.y)-.5));
      for(let i=Math.max(0,Math.ceil(Math.min(previous.y,next.y)-.5));i<high;i++){
        const x=previous.x+(next.x-previous.x)*(i+.5-previous.y)/(next.y-previous.y);
        cuts[i][0]=Math.min(cuts[i][0],x);
        cuts[i][1]=Math.max(cuts[i][1],x);
      }
      previous=next;
    }
    const ink=(x:number,y:number)=>{
      const u=Math.floor(ox+c*x-s*y),v=Math.floor(oy+s*x+c*y);
      if(u<0||u>=w||v<0||v>=h)return 255;
      const k=pixels[v*w+u];
      return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
    };
    const bounds=(r:Point[])=>{
      const p=r.map(local),x=p.map(q=>q.x),y=p.map(q=>q.y);
      return {l:Math.min(...x),r:Math.max(...x),t:Math.min(...y),b:Math.max(...y)};
    };
    const span=(l:WallTrace)=>bounds([l.a,l.b]);
    const barriers=[...protectedLines,...sliders.filter(l=>l!==first&&l!==second)].map(span)
      .concat(objects.map(bounds),paths.flatMap((r,i)=>r===host?[]:[bounds(rings[i])]));
    const lines=[...walls,...rails,...add,...low].map(span);
    for(const dir of [-1,1]){
      const near=dir===1?1:0;
      const values=cuts.slice(0,D).map(r=>r[near]).sort((a,b)=>(a-b)*dir);
      const edge=values[Math.floor(D/2)];
      const jamb=dir===1?L:0,adjacent=Math.abs(edge-jamb)<L*.12;
      if(!Number.isFinite(edge)||!adjacent&&Math.abs(edge-jamb)<L*.65)continue;
      // The thick revision boundary and isolated grid marks cannot qualify
      // as masonry. Seek an unbroken outer stroke plus a separate return
      // and substantial inner-face evidence along this same elevation.
      const tone=(x:number,y:number)=>Math.min(ink(x-1,y),ink(x,y),ink(x+1,y));
      let outer:number|undefined,best=0;
      for(let d=-3;d<=Math.min(23,L*.125);d++){
        const x=Math.round(edge)+dir*d;
        let solid=0,mate=0,dark=0,inner=0,clear=0;
        for(let y=.5;y<D;y++){
          if(tone(x,y)<155)solid++;
          else if(y+.5-solid>D*.02)break;
          if(ink(x+3*dir,y)>195&&Math.max(ink(x-5*dir,y),ink(x-8*dir,y),ink(x-12*dir,y))>190)clear++;
          if(ink(x,y)<120)dark++;
          if(tone(x-3*dir,y)<150)mate++;
          if(Math.min(tone(x-7*dir,y),tone(x-10*dir,y),tone(x-15*dir,y))<145)inner++;
        }
        const score=solid+dark+mate*.4+inner*.2;
        if(clear>=D*.55&&solid>=D*.98&&dark>=D*.69&&mate>=D*.88&&inner>=D*.63&&score>best){best=score;outer=x;}
      }
      if(outer===undefined)continue;
      const face=outer;
      const paired=(y:number)=>tone(face,y)<160&&tone(face-3*dir,y)<160;
      const trace=(from:number,to:number,x:number,rail:boolean)=>{
        const support=values[Math.floor((adjacent?.05:.24)*D)],tolerance=adjacent?1.5:3;
        if(dir*(x-support)>tolerance&&!rail)x=support+tolerance*dir;
        const outside=Math.max(x,face)+2.25,inside=Math.min(x,face)-2.25;
        const protectedAt=barriers.filter(r=>r.l<=outside&&r.r>=inside);
        const parallel=lines.filter(r=>r.l<Math.max(x+8,outside)&&r.r>Math.min(x-8,inside)&&r.r-r.l<(r.b-r.t)*.18);
        let start=from;
        for(let i=from;i<=to;i++){
          if(i<to&&paired(i+.5)&&(x-cuts[i][near])*dir<=3.5&&(x-cuts[i][near])*dir>=-18&&
            !protectedAt.some(r=>i>=r.t-2&&i<=r.b+2)&&!parallel.some(r=>i+.5>=r.t&&i+.5<=r.b))continue;
          if(i-start>=Math.max(28,L*.22)){
            const anchored=(y:number)=>adjacent&&(Math.abs(y-D)<=2||y<=2)||
              lines.some(r=>r.l<=x+5&&r.r>=x-5&&(Math.abs(r.t-y)<4||Math.abs(r.b-y)<4));
            if(anchored(start)||anchored(i)){
              const a=point(x,start),b=point(x,i);
              if(valid(a)&&valid(b))(rail?low:add).push({a,b});
            }
          }
          start=i+1;
        }
      };
      if(adjacent)trace(0,D,jamb,false);
      else {
        const joins=lines.filter(r=>r.b-r.t<7&&r.r-r.l>L*.2&&Math.min(Math.abs(edge-r.l),Math.abs(edge-r.r))<10);
        if(joins.length<2)continue;
        const stop=Math.round(Math.max(...joins.map(q=>q.t)));
        trace(0,Math.min(end,stop),edge,false);
      }
      if(adjacent){
        const x=dir>0?Math.max(local(second.a).x,local(second.b).x):Math.min(local(second.a).x,local(second.b).x);
        // Beyond the glazing, a continued printed strip on a terrace
        // is only its low edge. Do not assign a wall or parapet height.
        const inward=cuts.slice(D,end).map(r=>r[near]).sort((p,q)=>(p-q)*dir)[Math.floor(.1*(end-D))];
        if(Math.abs(inward-x)<7&&lines.some(r=>r.r-r.l>L*.35&&r.t>D+L*.2&&r.b>=end-12&&
          r.l<x+L*.1&&r.r>x-L*.1))trace(D,end,dir*(x-inward)>1?inward+dir:x,true);
      }
    }
  }
  if(!add.length&&!low.length||add.length>24||low.length>12)return level;
  return {...level,structuralWalls:[...walls,...add],rails:[...rails,...low]};
}
