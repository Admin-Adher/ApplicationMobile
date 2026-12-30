import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';

type Ink=(along:number,depth:number)=>number;

// A short landing can look like a facade. Require two equally spaced,
// bounded treads outside the sill, with white channels and closed ends.
// A through-going grid, an unbroken wall or a single ledge is insufficient.
function approach(ink:Ink,start:number,end:number,edge:number){
  const n=24;
  const row=(i:number,z:number)=>ink(start+2+(end-start-4)*i/(n-1),edge-z);
  let paired=0,light=0;
  for(let i=0;i<n;i++){
    if(Math.min(row(i,-1),row(i,1))>.5)paired++;
    if(row(i,0)<.58)light++;
  }
  if(paired<19||light<12)return false;
  for(let step=5;step<=9;step++){
    let clear=0,both=0,through=0;
    const mark=(t:number,z:number)=>Math.max(ink(t,z),ink(t,z-.8),ink(t,z+.8))>.19;
    const a=edge-1-step,b=a-step;
    for(let i=0;i<n;i++){
      const t=start+2+(end-start-4)*i/(n-1);
      if(mark(t,a)&&mark(t,b))both++;
      if(ink(t,a+step/2)<.3&&ink(t,b+step/2)<.3)clear++;
    }
    if(both<20||clear<18)continue;
    for(const t of [start-4,start-7,end+4,end+7])for(const z of [a,b])if(mark(t,z))through++;
    if(through>2)continue;
    if([start,end].every(t=>{
      let cap=0;
      for(let j=1;j<10;j++){
        const d=b+2*step*j/10;
        if(Math.max(ink(t-1,d),ink(t,d),ink(t+1,d))>.2)cap++;
      }
      return cap>=7;
    }))return true;
  }
  return false;
}

// Find both jambs by the change in ink density. Check for two tracks
// with variable ink between them and a clear approach on each side.
function track(ink:Ink,axis:number,width:number){
  const n=Math.ceil(width*2.35);
  const band=Array.from({length:n},(_,i)=>{
    let sum=0;
    for(let j=-4;j<=6;j++)sum+=ink(axis+j,i);
    return sum;
  });
  const mean=(start:number,len:number)=>band.slice(start,start+len).reduce((a,b)=>a+b,0)/len;
  let best:{lo:number;hi:number;score:number}|undefined;
  for(let lo=Math.ceil(width*.4);lo<=width*.85;lo++){
    for(let hi=lo+Math.ceil(width*.86);hi<=Math.min(lo+width*1.5,n-4);hi++){
      const left=mean(lo-4,4),right=mean(hi,4),run=mean(lo,hi-lo);
      if(run<1.6||run>4.35||Math.min(left,right)<Math.max(4.5,run+1.25))continue;
      // Stop at the first heavy jamb, not a stronger neighbouring return.
      if(mean(lo,2)>4.65||mean(hi-2,2)>4.65||band.slice(lo,hi).some((n,i)=>i>0&&n>5&&band[lo+i-1]>5))continue;
      const a=mean(lo-2,2)-mean(lo,2),b=mean(hi,2)-mean(hi-2,2);
      if(Math.min(a,b)<1.1)continue;
      const score=a+b+Math.min(left,right)-run;
      if(!best||score>best.score)best={lo,hi,score};
    }
  }
  if(!best)return;
  const {lo,hi}=best;
  let clear=0;
  for(let i=lo;i<hi;i++){
    let empty=0;
    for(const side of [-1,1])for(let t=7;t<=14;t++)if(ink(axis+t*side,i)<.38)empty++;
    if(empty>=14)clear++;
  }
  if(clear<(hi-lo)*.75)return;
  for(let j=-2;j<=2;j++)for(let gap=3;gap<=5;gap++){
    let twin=0,open=0,run=0,mark=0;
    for(let i=lo;i<hi;i++){
      const t=axis+j;
      if(Math.min(ink(t,i),ink(t+gap,i))>.57)twin++;
      let mid=1,peak=0;
      for(let k=1;k<gap;k++){
        const c=ink(t+k,i);
        mid=Math.min(mid,c);peak=Math.max(peak,c);
      }
      if(mid<.48)open++;
      // The short central direction mark is distinct from the jambs.
      run=peak>.84&&Math.abs(i-(lo+hi)/2)<(hi-lo)/4?run+1:0;
      mark=Math.max(mark,run);
    }
    if(twin>=(hi-lo)*.8&&open>=(hi-lo)*.4&&mark>=3&&mark<(hi-lo)*.4)return {lo,hi};
  }
}

// Work in the frame of a previously verified swing. A pair of returns
// must connect it to a single slab edge on one side and a pocket door on
// the other. The landing and the turn are an atomic, drawing-only repair.
export function suiteAccess(sheet:SheetPixels,level:VolumeLevel){
  const walls=level.structuralWalls??[],doors=level.doors??[],rings=level.footprints??[];
  const keep={walls,gaps:[] as WallTrace[],sliding:[] as WallTrace[]};
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  if(!doors.length||doors.length>64||!walls.length||walls.length>512||!rings.length||
     level.suiteAccess?.length||level.slidingAccess?.length||scale<.75||scale>1.2||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||w*h>4e6||pixels?.length!==w*h||
     rings.reduce((s,r)=>s+r.length,0)>4096)return keep;
  const fixed=[...level.sliders??[],...level.passages??[],...level.halls??[],...level.sideAccess??[],
    ...level.thresholds??[],...level.openings??[],...level.posts??[],...level.rails??[]];
  const items=[...level.beds??[],...level.stairs??[],...level.decks??[],...level.basins??[],...level.baths??[],
    ...level.toilets??[],...level.bidets??[],...level.sofas??[],...level.armchairs??[],...level.sideTables??[],
    ...level.lowTables??[],...level.tables??[],...level.chairs??[],...level.loungers??[],...level.coffeeTables??[]];
  const valid=(p:Point)=>p?.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(fixed.length>1000||items.length>800||[...rings,...items].some(r=>r.length<3||!r.every(valid))||
     [...walls,...doors,...fixed].some(l=>!valid(l.a)||!valid(l.b)))return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const edges=(r:Point[])=>r.map((a,i)=>({a,b:r[(i+1)%r.length]}));
  const outlines=rings.flatMap(edges),obstacles=items.flatMap(edges);
  const overlap=(p:Point)=>rings.reduce((n,r)=>n+Number(insideRoom(p,r)),0);
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[],sliding:WallTrace[]=[];
  let budget=32;
  for(const door of doors){
    const a=px(door.a),b=px(door.b),width=Math.hypot(a.x-b.x,a.y-b.y);
    if(!(width>=19&&width<=28))continue;
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
    for(const dir of [-1,1])for(const side of [-1,1]){
      const u=dir*(b.x-a.x)/width,v=dir*(b.y-a.y)/width;
      const t=(p:Point)=>(px(p).x-x)*u+(px(p).y-y)*v;
      const d=(p:Point)=>side*((px(p).y-y)*u-(px(p).x-x)*v);
      const at=(s:number,z:number)=>({x:(x+s*u-z*v*side)*scale*100/w,y:(y+s*v+z*u*side)*scale*100/h});
      const ink=(s:number,z:number)=>{
        const i=Math.floor((x+s*u-z*v*side)*scale),j=Math.floor((y+s*v+z*u*side)*scale);
        if(i<0||i>=w||j<0||j>=h)return 1;
        const c=pixels[j*w+i];
        return 1-((c&255)+(c>>>8&255)+(c>>>16&255))/765;
      };
      const long=(l:WallTrace)=>Math.min(t(l.a),t(l.b))< -width&&Math.max(t(l.a),t(l.b))>width*1.3;
      const parallel=walls.filter(l=>long(l)&&Math.abs(d(l.a)-d(l.b))<2&&
        d(l.a)<-width*.55&&d(l.a)>-width*1.2);
      if(parallel.length!==1)continue;
      if(--budget<0)return keep;
      const face=parallel[0],edge=(d(face.a)+d(face.b))/2;
      const rim=outlines.filter(l=>long(l)&&Math.max(Math.abs(d(l.a)-edge),Math.abs(d(l.b)-edge))<2.5);
      if(rim.length!==1)continue;
      const returns=walls.filter(l=>Math.abs(t(l.a)-t(l.b))<2&&
        Math.abs(Math.min(d(l.a),d(l.b))-edge)<3&&Math.max(d(l.a),d(l.b))>width*.7);
      const axis=(l:WallTrace)=>(t(l.a)+t(l.b))/2;
      const top=returns.filter(l=>axis(l)<-width*.5&&axis(l)>-width);
      const bottom=returns.filter(l=>axis(l)>width*.5&&axis(l)<width*1.2&&Math.max(d(l.a),d(l.b))>width*1.6);
      if(top.length!==1||bottom.length!==1)continue;
      const start=axis(top[0]),end=axis(bottom[0]);
      if(!approach(ink,start,end,edge))continue;
      const panel=track(ink,Math.round(end),width);
      if(!panel)continue;
      const {lo,hi}=panel;
      if(Math.max(d(bottom[0].a),d(bottom[0].b))<hi+4)continue;
      // The same opening may have two overlapping wall axes. Only trim
      // co-linear traces inside the jambs. Reject any other crossing.
      const layers=walls.filter(l=>Math.max(Math.abs(t(l.a)-end),Math.abs(t(l.b)-end))<2.5&&
        Math.min(d(l.a),d(l.b))<hi&&Math.max(d(l.a),d(l.b))>lo);
      if(!layers.includes(bottom[0])||layers.length>2||
         layers.some(l=>Math.abs(d(l.a)-d(l.b))<8||Math.abs(t(l.a)-t(l.b))>2))continue;
      const hits=(l:WallTrace,s:number,e:number,z:number,k:number)=>
        Math.max(t(l.a),t(l.b))>s&&Math.min(t(l.a),t(l.b))<e&&
        Math.max(d(l.a),d(l.b))>z&&Math.min(d(l.a),d(l.b))<k;
      const blocks=(l:WallTrace)=>hits(l,start+2,end-2,edge-16,-1)||
        hits(l,-width*.4,end-2,1,hi-1)||hits(l,end-10,end+10,lo+1,hi-1);
      if([...walls,...fixed,...doors,...obstacles,...outlines].some(l=>l!==door&&l!==rim[0]&&l!==face&&
         !layers.includes(l)&&blocks(l)))continue;
      // Check actual exterior, not an interior courtyard or another slab.
      const floor=[at(0,edge+4),at(0,lo),at(end-6,(lo+hi)/2),at(end+6,(lo+hi)/2)];
      if(!floor.every(p=>overlap(p)===1&&!items.some(r=>insideRoom(p,r)))||
         [start+3,0,end-3].some(s=>overlap(at(s,edge-5))))continue;
      const cut=(l:WallTrace,project:typeof t,min:number,max:number)=>{
        const first=project(l.a),last=project(l.b);
        const point=(z:number)=>{
          const f=Math.max(0,Math.min(1,(z-first)/(last-first)));
          return {x:l.a.x+f*(l.b.x-l.a.x),y:l.a.y+f*(l.b.y-l.a.y)};
        };
        const gap={a:point(min),b:point(max)};
        const left=first<last?l.a:l.b,right=first<last?l.b:l.a;
        const rest:WallTrace[]=[];
        if(project(left)<min)rest.push({a:left,b:gap.a});
        if(project(right)>max)rest.push({a:gap.b,b:right});
        changes.set(l,rest);
        return gap;
      };
      if([face,...layers].some(l=>changes.has(l)))return keep;
      gaps.push(cut(face,t,start,end));
      for(const layer of layers){
        const opening=cut(layer,d,lo,hi);
        if(layer===bottom[0])sliding.push(opening);
      }
    }
  }
  if(!gaps.length)return keep;
  const result=walls.flatMap(l=>changes.get(l)??[l]);
  return result.length>512?keep:{walls:result,gaps,sliding};
}
