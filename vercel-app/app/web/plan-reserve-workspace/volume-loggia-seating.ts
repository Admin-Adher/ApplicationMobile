import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Edge={a:Point;b:Point};
const {abs,hypot,sin,cos,PI}=Math;
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

// Look only in a gap between collinear bays or directly between an
// opening and its guard. The ink, not the gap, must supply the furniture.
export function loggiaSeating(sheet:SheetPixels,level:VolumeLevel,poolOnly=false):VolumeLevel {
  const {pixels,width:w,height:h}=sheet;
  const {sliders=[],rails=[],openings=[],footprints=[],structuralWalls=[]}=level;
  if(level.cover||level.purpose||!footprints.length||footprints.length>64||sliders.length>80||
    openings.length>128||rails.length>128||structuralWalls.length>1400||
    w*h!==pixels.length||w*h>4e6||Math.min(w,h)<100)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const axis=({a,b}:Edge)=>{
    const l=px(a),r=px(b),x=r.x-l.x,y=r.y-l.y,d=hypot(x,y);
    return {l,r,x:x/d,y:y/d,d,m:mid(l,r)};
  };
  const walls=[...structuralWalls,...sliders,...(level.doors??[])];
  const occupied=[level.tables,level.chairs,level.armchairs,level.loungers,level.sideTables,
    level.lowTables,level.sofas,level.stairs,level.terracePools,level.beds,level.coffeeTables,
    level.consoles,level.wardrobes,level.fittings?.map(t=>t.ring),level.kitchens?.map(t=>t.top),
    level.sittingPieces?.map(t=>t.ring)].flatMap(items=>items??[]);
  const chairs:Point[][]=[],tables:Point[][]=[],armchairs:Point[][]=[],sideTables:Point[][]=[];
  let budget=60;
  function detect(origin:Point,u:number,v:number,scale:number,sign:number,dining:boolean){
    if(--budget<0||!(scale>.68&&scale<1.6))return;
    const at=(x:number,y:number)=>({x:origin.x+scale*(x*u-y*sign*v),y:origin.y+scale*(x*v+y*sign*u)});
    const point=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
    // Isolate fine, screened outlines. Exclude solid wall ink, annotation
    // colours and dense fills. A missing chair rejects the entire set.
    const ink=(p:Point)=>{
      const x=Math.floor(p.x),y=Math.floor(p.y);
      if(!(x>=0&&x<w&&y>=0&&y<h))return false;
      const n=pixels[x+y*w],r=n&255;
      return n>>>24>225&&r>115&&r<239&&abs(r-(n>>>16&255))<46;
    };
    function line(a:Point,b:Point){
      const dx=b.x-a.x,dy=b.y-a.y,len=hypot(dx,dy);
      let hits=0;
      for(let i=0;i<20;i++){
        const f=(i+.5)/20;
        if([0,-.8,.8].some(k=>ink({x:a.x+dx*f-k*dy/len,y:a.y+dy*f+k*dx/len})))hits++;
      }
      return hits;
    }
    const radius=dining?13:3.3;
    let best=-1,x=0,y=0;
    for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++){
      const cx=(dining?0:-12.5)+i*.6,cy=(dining?37:13)+j*.6;
      let hits=0,clear=0;
      for(let k=0;k<32;k++){
        const a=k*PI/16,ring=(r:number)=>at(cx+r*cos(a),cy+r*sin(a));
        if(ink(ring(radius)))hits+=2;
        else if(ink(ring(radius-.7))||ink(ring(radius+.7)))hits++;
        if(!ink(ring(.55*radius)))clear++;
      }
      if(clear>=24&&hits>best){best=hits;x=cx;y=cy;}
    }
    if(best<45)return;
    const r=radius;
    const table=[at(x-r,y-r),at(x+r,y-r),at(x+r,y+r),at(x-r,y+r)].map(point);
    let seats:Point[][]=[];
    if(dining){
      // A patio chair's back is edge 0–3. Recover the shared rotation
      // from four outward backs and both arms of every chair.
      let high=0;
      for(let k=0;k<30;k++){
        const set:Point[][]=[];
        let score=0;
        for(let i=0;i<4;i++){
          const a=k*PI/60+i*PI/2;
          const q=(s:number,t:number)=>at(x+s*cos(a)-t*sin(a),y+s*sin(a)+t*cos(a));
          const chair=[q(21,-5),q(10,-5),q(10,5),q(21,5)];
          const marks=[line(chair[0],chair[3]),line(chair[0],chair[1]),line(chair[3],chair[2])];
          if(Math.min(...marks)<12)break;
          score+=marks.reduce((s,n)=>s+n,0);
          set.push(chair.map(point));
        }
        if(set.length===4&&score>high){high=score;seats=set;}
      }
      if(high<186)return;
    }else{
      // The angled pair has separate transverse seams and different
      // headings. Keep the two backs (edge 0–1) facing the guard.
      for(const [dx,dy,degrees] of [[-11,11,-37],[15,0,-5]]){
        const a=degrees*PI/180;
        const q=(s:number,t:number)=>at(x+dx+s*cos(a)-t*sin(a),y+dy+s*sin(a)+t*cos(a));
        const chair=[q(-6.25,12),q(6.25,12),q(6.25,-12),q(-6.25,-12)];
        const marks=chair.map((p,i)=>line(p,chair[(i+1)%4]));
        if(Math.min(...marks)<12||line(q(-6,0),q(6,0))<13||marks.reduce((a,b)=>a+b,0)<62)return;
        seats.push(chair.map(point));
      }
    }
    const group=[table,...seats];
    const onSlab=(p:Point)=>footprints.reduce((odd,q)=>insideRoom(p,q)!==odd,false);
    for(const q of group){
      if(![...q,mid(q[0],q[2])].every(onSlab))return;
      const cross=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
      const blocks=(a:Point,b:Point)=>insideRoom(a,q)||q.some((c,i)=>{
        const d=q[(i+1)%4];
        return cross(c,d,a)*cross(c,d,b)<0&&cross(a,b,c)*cross(a,b,d)<0;
      });
      if(walls.some(e=>blocks(e.a,e.b)||insideRoom(e.b,q))||
        occupied.some(t=>t.length>=3&&(insideRoom(mid(q[0],q[2]),t)||insideRoom(q[0],t)||t.some((a,i)=>blocks(a,t[(i+1)%t.length])))))return;
    }
    occupied.push(...group);
    if(dining){tables.push(table);chairs.push(...seats);}
    else{sideTables.push(table);armchairs.push(...seats);}
  }
  const tracks=sliders.map(axis);
  if(!poolOnly)for(const [i,t] of tracks.entries())for(const other of tracks.slice(i+1)){
    if(abs(t.x*other.y-t.y*other.x)>.04)continue;
    const [a,b]=[t,other].map((s,i)=>{
      const o=i?t:other;
      return (o.m.x-s.m.x)*s.x+(o.m.y-s.m.y)*s.y>0?s.r:s.l;
    });
    const dx=b.x-a.x,dy=b.y-a.y,gap=hypot(dx,dy);
    if(abs(dx*t.y-dy*t.x)>.07*gap||Math.min(t.d,other.d)<gap*.75||Math.max(t.d,other.d)>gap*2.7)continue;
    for(const sign of [-1,1])detect(mid(a,b),t.x,t.y,gap/81,sign,true);
  }
  const guards=rails.map(axis);
  if(!poolOnly)for(const t of openings.map(axis))for(const g of guards){
    const dx=g.m.x-t.m.x,dy=g.m.y-t.m.y,d=dx*t.y-dy*t.x;
    if(abs(t.x*g.y-t.y*g.x)>.05||abs(g.d-t.d)>.22*t.d||abs(dx*t.x+dy*t.y)>.12*t.d||
       abs(abs(d)-t.d)>.19*t.d)continue;
    for(const k of [-1,1])detect(t.m,k*t.x,k*t.y,t.d/80,-k*Math.sign(d),false);
  }
  // A second bay can open onto the side of a pool. Its guard is
  // shared with the pool and extends well past the end of the slider.
  // Search in the local bay frame, keeping the independent circle,
  // both oblique chair outlines and both cushion seams mandatory.
  if(poolOnly&&level.terracePools?.length)for(const t of tracks){
    for(const g of guards){
      if(g.d<1.2*t.d||g.d>2.8*t.d||abs(t.x*g.y-t.y*g.x)>.025)continue;
      for(const end of [1,-1]){
        const corner=end===1?t.r:t.l;
        const u=-end*t.x,v=-end*t.y;
        const dx=g.m.x-corner.x,dy=g.m.y-corner.y;
        const depth=dy*u-dx*v,along=dx*u+dy*v;
        if(abs(along-g.d*.5)>.06*t.d||abs(depth)<.59*t.d||abs(depth)>.78*t.d)continue;
        const side=Math.sign(depth),s=t.d/99;
        const pool=level.terracePools.some(r=>r.length===4&&r.map(px).every(p=>{
          const x=(p.x-corner.x)*u+(p.y-corner.y)*v;
          const y=((p.y-corner.y)*u-(p.x-corner.x)*v)*side;
          return x>t.d&&x<g.d&&y>0&&y<abs(depth);
        }));
        if(pool)detect({x:corner.x+s*(40*u-8*side*v),y:corner.y+s*(40*v+8*side*u)},u,v,s,side,false);
      }
    }
  }
  if(!tables.length&&!sideTables.length)return level;
  return {...level,...(tables.length?{tables:[...level.tables??[],...tables],chairs:[...level.chairs??[],...chairs]}:{}),
    ...(sideTables.length?{armchairs:[...level.armchairs??[],...armchairs],sideTables:[...level.sideTables??[],...sideTables],
      sittingPieces:[...level.sittingPieces??[],...armchairs.map(ring=>({kind:'seat' as const,ring}))]}:{})};
}
