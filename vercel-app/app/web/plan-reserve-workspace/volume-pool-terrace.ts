import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

// Work in the pool's paper frame. The first corner is beside the pool
// fitting, so mirrored terraces still have the same across/depth axes.
export function poolTerrace(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(!level.terracePools?.length||level.terracePools.length>12||!level.footprints?.length||
    level.footprints.length>128||!level.poolFittings?.length||level.cover||level.purpose||
    width<900||height<600||width*height!==pixels.length||pixels.length>4000000)return level;
  const {abs,hypot,floor,min,max}=Math,h=20*height/width;
  let footprints=level.footprints,walls=level.structuralWalls;
  const fittings=[...level.fittings??[]],coffeeTables=[...level.coffeeTables??[]];
  const occupied=[...level.loungers??[],...level.chairs??[],...level.tables??[],...level.sideTables??[],
    ...level.lowTables??[],...coffeeTables,...fittings.map(f=>f.ring)];
  for(const pool of level.terracePools){
    if(pool.length!==4)continue;
    const [a,b,,d]=pool,u=(b.x-a.x)*20,v=(b.y-a.y)*h,span=hypot(u,v);
    if(!(span>120&&span<174))continue;
    const c=u/span,s=v/span,axis=Math.sign(c*(d.y-a.y)*h-s*(d.x-a.x)*20);
    const rel=(t:Point)=>{
      const x=(t.x-a.x)*20,y=(t.y-a.y)*h;
      return {x:c*x+s*y,y:axis*(c*y-s*x)};
    };
    if(abs(rel(d).x)>.5||abs(rel(d).y-51)>4||
      !level.poolFittings.some(q=>q.length===4&&q.some(t=>hypot(rel(t).x,rel(t).y)<1)))continue;
    const p=(x:number,y:number)=>({x:a.x+(c*x-axis*s*y)/20,y:a.y+(s*x+axis*c*y)/h});
    const box=(x:number,y:number,w:number,l:number)=>[p(x,y),p(x+w,y),p(x+w,y+l),p(x,y+l)];
    const ink=(x:number,y:number)=>{
      const i=floor((a.x*20+c*x-axis*s*y)*width/2000),j=floor((a.y*h+s*x+axis*c*y)*width/2000);
      if(i<0||j<0||i>=width||j>=height)return 0;
      const val=pixels[j*width+i];
      return val>>>24<230?0:255-(val&255);
    };
    const stroke=(x:number,y:number,w:number,l:number,t=12,r=.9)=>{
      let n=0;
      for(let j=0;j<32;j++){
        const f=(j+.5)/32,u=x+w*f,v=y+l*f;
        if(max(ink(u,v),ink(u+(l?r:0),v+(w?r:0)),ink(u-(l?r:0),v-(w?r:0)))>=t)n++;
      }
      return n;
    };
    // A dimension extending from jamb to jamb can cut a thin false hole
    // above the rails. Require the numeric anchor, both ticks, clear space,
    // a separate four-panel slider and a fully enclosed, stepped contour.
    for(const door of (level.sliders??[]).slice(0,64)){
      if(door.panels!==4)continue;
      const l=rel(door.a),r=rel(door.b),x=min(l.x,r.x),y=(l.y+r.y)/2,w=abs(r.x-l.x);
      if(abs(l.y-r.y)>.6||abs(x+6)>2||abs(x+w-span-6)>2||abs(y+80)>6)continue;
      const note=lines?.find(([tx,ty,text])=>{
        if(!/^\d[.,]\d{3}$/.test(text))return false;
        const t=rel({x:tx,y:ty});
        return abs(t.x-(x+w/2))<4&&abs(t.y-y+17.5)<2&&abs(Number(text.replace(',','.'))*21.8-w)<2;
      });
      if(!note||stroke(x,y-13.4,w,0,66)<29||stroke(x,y-3,w,0,65)<29||
        stroke(x+w*.16,y-9,w*.68,0,59)>9||
        [x,x+w].some(t=>stroke(t,y-15,0,3.2,110)<19))continue;
      const cuts=footprints.filter(q=>{
        if(q.length<6||q.length>32)return false;
        const pts=q.map(rel),xs=pts.map(t=>t.x-x),ys=pts.map(t=>t.y-y);
        return min(...xs)>w*.1&&max(...xs)<w*.9&&max(...xs)-min(...xs)>w*.5&&
          abs(min(...ys)+13.4)<1.1&&abs(max(...ys)+4.8)<1.6&&
          ys.filter(t=>abs(t+13.4)<1.1).length===2&&ys.every(t=>abs(t+13.4)<1.1||abs(t+5.4)<1.7)&&
          footprints.some(outer=>outer!==q&&q.every(t=>insideRoom(t,outer)));
      });
      if(cuts.length!==1||walls?.some(e=>[e.a,e.b].some(t=>insideRoom(t,cuts[0]))))continue;
      footprints=footprints.filter(q=>q!==cuts[0]);
      // A slanted stub can bridge from the end of the slider to half
      // of the pier. Restore the two continuous faces only when both
      // are printed all the way to the perpendicular return.
      const face=x+w;
      const stub=walls?.find(e=>{
        const a=rel(e.a),b=rel(e.b);
        return !e.widthPct&&hypot(a.x-face,a.y-y)<.3&&hypot(b.x-face-4,b.y-y-3)<.6;
      });
      if(!stub||!walls)continue;
      const pier=walls.find(e=>{
        const a=rel(e.a),b=rel(e.b);
        return abs(a.x-rel(stub.b).x)<.1&&abs(a.x-b.x)<.1&&abs(a.y-y+43)<2&&
          abs(b.y-y-73)<2&&abs((e.widthPct??0)*20-3.8)<.4;
      });
      if(!pier)continue;
      const t=rel(pier.a),b=rel(pier.b),outer=b.x+10*pier.widthPct!;
      if([face,outer].some(u=>stroke(u,t.y+1,0,b.y-t.y-2,110)<30))continue;
      const mid=(face+outer)/2;
      walls=walls.filter(e=>e!==stub).map(e=>e!==pier?e:{
        a:p(mid,t.y),b:p(mid,b.y),widthPct:(outer-face)/20
      });
    }

    // Look for both long outlines and both cross seams on each seat.
    // The small square between their heads has its own independent test.
    const border=(x:number,y:number,w:number,l:number)=>[
      stroke(x,y,w,0),stroke(x,y+l,w,0),stroke(x,y,0,l),stroke(x+w,y,0,l)];
    const seat=(x:number,y:number)=>[...border(x,y,21.8,43.6),stroke(x,y+12,21.8,0),stroke(x,y+17.45,21.8,0)];
    let best=0,origin:Point|undefined;
    for(let i=-9;i<=8;i++)for(let y=-70;y<=-53;y++){
      const x=span-57+i;
      if(stroke(x,y+12,21.8,0)<28||stroke(x,y+17.45,21.8,0)<28)continue;
      const scores=[...seat(x,y),...seat(x+35.2,y)];
      if(min(...scores)<27)continue;
      const score=scores.reduce((a,b)=>a+b,0)-[x,x+35.2].reduce((n,t)=>
        n+stroke(t+4,y+29,13,0)+stroke(t+4,y+36,13,0),0);
      if(score>max(338,best)){best=score;origin={x,y};}
    }
    if(!origin||fittings.length>318)continue;
    const {x,y}=origin;
    const near=(t:Point)=>{const a=rel(t);return a.x>x-1&&a.x<x+58&&a.y>y-1&&a.y<y+44.6;};
    const seats=[x,x+35.2].map(t=>box(t,y,21.8,43.6).reverse());
    const inside=(t:Point)=>footprints.reduce((hit,q)=>hit!==insideRoom(t,q),false);
    if(occupied.some(q=>q.some(near)||insideRoom(p(x+11,y+22),q)||insideRoom(p(x+46,y+22),q))||
      !seats.every(q=>q.every(inside))||walls?.some(e=>near(e.a)||near(e.b)))continue;
    for(const ring of seats){fittings.push({kind:'deckChair',ring,room:'',poolCushion:true});occupied.push(ring);}
    const table=box(x+23,y+4.4,11,11);
    if(coffeeTables.length<80&&min(...border(x+23,y+4.4,11,11))>=27&&table.every(inside)){
      coffeeTables.push(table);occupied.push(table);
    }
  }
  if(footprints===level.footprints&&fittings.length===(level.fittings?.length??0))return level;
  return {...level,footprints,...walls?{structuralWalls:walls}:{},...fittings.length?{fittings}:{},...coffeeTables.length?{coffeeTables}:{}};
}
