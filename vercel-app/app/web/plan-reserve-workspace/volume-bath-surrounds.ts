import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const ends=(l:WallTrace)=>[l.a,l.b];
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)*.5,y:(a.y+b.y)*.5});
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const span=(q:Point[],axis:(p:Point)=>number)=>[Math.min(...q.map(axis)),Math.max(...q.map(axis))];

// Where a fitted bath meets a vanity, their fine common edge can be
// traced as a short wall. Check both surfaces, the complete outside
// corner and the open floor before restoring the actual low surround.
export function bathSurrounds(sheet:SheetPixels,level:VolumeLevel){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],baths=level.baths??[],tops=level.insetCounters??[];
  const rings=level.footprints??[],sinks=level.basins??[];
  const surrounds:Point[][]=[],unchanged={walls,surrounds};
  if(level.bathSurrounds?.length||!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||
      !Number.isInteger(w)||!Number.isInteger(h)||!walls.length||walls.length>512||!rings.length||
      rings.length>128||rings.some(r=>r.length<3||r.length>512||!r.every(valid))||
      rings.reduce((n,r)=>n+r.length,0)>4096||tops.length>100||
      !baths.length||baths.length>96||sinks.length>96)return unchanged;
  const fixed=[level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,
    level.rails,level.openings,level.sliders,level.thresholds,level.jambs,level.posts,level.panelTracks,
    level.swingPairs].flatMap(a=>a??[]);
  const items=[baths,tops,sinks,level.toilets,level.bidets,level.stairs,level.beds,level.wardrobes,
    level.tables,level.chairs,level.consoles,level.serviceCounters,level.serviceCabinets,level.serviceSinks,
    level.bayCabinets,level.sofas,level.benches,level.nightstands,level.armchairs,level.loungers,
    level.coffeeTables,level.lowTables,level.sideTables].flatMap(a=>a??[]);
  if(fixed.length>768||items.length>768||items.some(q=>q.length!==4||!q.every(valid))||
     [...walls,...fixed].some(l=>!valid(l.a)||!valid(l.b)))return unchanged;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const seen=new Set<Point[]>(),trimmed=new Map<WallTrace,WallTrace>();
  for(const top of tops){
    const bowls=sinks.filter(q=>insideRoom(mid(q[0],q[2]),top));
    if(bowls.length!==2)continue;
    for(const n of [0,1]){
      const corner=top[3-n],o=px(corner),back=px(top[n]);
      const depth=Math.hypot(o.x-back.x,o.y-back.y);
      if(depth<11||depth>23)continue;
      const u=(o.x-back.x)/depth,v=(o.y-back.y)/depth;
      const X=(p:Point)=>(px(p).x-o.x)*u+(px(p).y-o.y)*v;
      const across=(p:Point)=>(px(p).y-o.y)*u-(px(p).x-o.x)*v;
      const other=top[2+n],sign=Math.sign(across(other)),Y=(p:Point)=>sign*across(p);
      const run=Y(other),drift=X(other);
      if(run<50||run>88||Math.abs(drift)>2||Math.min(...bowls.flat().map(Y))<23)continue;
      const candidates=baths.filter(q=>{
        const [l,r]=span(q,X),[t,b]=span(q,Y);
        return l>=-.4&&l<7&&r-l>26&&r-l<41&&t>1&&t<7&&b-t>11&&b-t<20;
      });
      if(candidates.length!==1||seen.has(candidates[0]))continue;
      const bath=candidates[0],[,far]=span(bath,X),[,toe]=span(bath,Y);
      const sides=walls.filter(l=>{
        const [a,b]=span(ends(l),X),[lo,hi]=span(ends(l),Y);
        return b-a<1.6&&lo<1&&hi>toe+4&&a>far+2&&a<far+12;
      });
      if(sides.length!==1)continue;
      const side=sides[0],sideAt=(y:number)=>X(side.a)+(X(side.b)-X(side.a))*(y-Y(side.a))/(Y(side.b)-Y(side.a));
      const length=sideAt(0);
      const rear=walls.filter(l=>{
        const [a,b]=span(ends(l),X);
        return a< -depth+1&&b>=length-.7&&ends(l).every(p=>Math.abs(Y(p))<.7);
      });
      if(rear.length!==1)continue;
      const at=(x:number,y:number)=>({x:(o.x+u*x-v*y*sign)*100*scale/w,y:(o.y+v*x+u*y*sign)*100*scale/h});
      const tone=(x:number,y:number)=>{
        const i=Math.floor((o.x+u*x-v*y*sign)*scale),j=Math.floor((o.y+v*x+u*y*sign)*scale);
        if(i<0||i>=w||j<0||j>=h)return 255;
        const p=pixels[j*w+i];
        return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      // A hatch alternates between paper and several distinct strokes.
      // Neither a solid wall nor a single bath outline is sufficient.
      const hatched=(samples:number[])=>{
        const strokes=samples.filter((a,i)=>a<166&&(!i||samples[i-1]>=166)).length;
        return strokes>=3&&samples.filter(a=>a>185).length>=samples.length*.38;
      };
      const row=(y:number)=>Array.from({length:36},(_,k)=>tone(2+(k+.5)*(length-6)/36,y));
      let lip=0;
      for(let d=Math.max(18,toe+1);d<=Math.min(26,toe+6);d+=.25){
        if(row(d).filter(t=>t<163).length<32||row(d+1.6).filter(t=>t>190).length<28)continue;
        if(![1,1.5,2,2.5].some(offset=>hatched(row(d-offset))))continue;
        lip=d;break;
      }
      if(!lip||Math.min(...bowls.flat().map(Y))<lip+1)continue;
      const seam=(y:number)=>y*drift/run;
      const column=(d:number)=>Array.from({length:24},(_,i)=>{
        const y=2+(lip-3)*(i+.5)/24;return tone(seam(y)+d,y);
      });
      // A third dark pixel can be the adjacent ceramic rim. Require
      // visible white hatching on the vanity side of the fine seam.
      const seamInk=[-2,-1,0,1,2].map(d=>column(d).filter(t=>t<165).length);
      if(![-1,-.5,0,.5,1].some(d=>column(d).filter(t=>t<165).length>=21)||
         ![-2,-3,-4].some(d=>hatched(column(d)))||
         seamInk.every(t=>t>=20))continue;
      const quad=[corner,at(length,0),at(sideAt(lip),lip),at(seam(lip),lip)];
      const center=mid(quad[0],quad[2]);
      const intersects=(pts:Point[],margin=.2)=>{
        const [l,r]=span(pts,p=>X(p)-seam(Y(p))),[t,b]=span(pts,Y);
        return l<length-margin&&r> -1.65&&b>margin&&t<lip+margin;
      };
      if(!quad.every(p=>valid(p)&&rings.reduce((inSlab,r)=>inSlab!==insideRoom(mid(p,center),r),false))||
         rings.some(r=>r.some((p,i)=>intersects([p,r[(i+1)%r.length]])))||
         fixed.some(l=>intersects(ends(l),.01))||
         [...items,...surrounds].some(q=>q!==bath&&q!==top&&intersects(q)))continue;
      const cuts=walls.filter(l=>l!==rear[0]&&l!==side&&intersects(ends(l)));
      if(cuts.length){
        // Only shorten one free end on the common seam. Keep the
        // section on the far side of the rear wall, in its own axis.
        if(cuts.length!==1||trimmed.has(cuts[0]))continue;
        const trace=cuts[0],[tail,tip]=ends(trace).sort((a,b)=>Y(a)-Y(b));
        if(Y(tail)>-3||Y(tip)<lip*.58||Y(tip)>lip+1.1||Math.abs(X(tip)-X(tail))>.6||
           Math.abs(X(tip)-seam(Y(tip)))>1.3||Math.abs(X(tail))>1.3)continue;
        const x=X(tail)-(X(tip)-X(tail))*Y(tail)/(Y(tip)-Y(tail));
        const wall=rear[0],m=(Y(wall.b)-Y(wall.a))/(X(wall.b)-X(wall.a));
        const slope=(X(tip)-X(tail))/(Y(tip)-Y(tail));
        const y=(Y(wall.a)+m*(x-X(wall.a)))/(1-m*slope);
        trimmed.set(trace,{a:tail,b:at(x+slope*y,y)});
      }
      surrounds.push(quad);
      seen.add(bath);
    }
  }
  // An independent bath in a three-sided recess has no common seam
  // with a vanity. Require the printed apron and diagonal hatch before
  // fitting a low deck. Never move a wall or extend a cabinet here.
  for(const bath of baths){
    if(seen.has(bath))continue;
    const center=px(mid(bath[0],bath[2]));
    const frames=walls.flatMap(wall=>{
      const a=px(wall.a),b=px(wall.b),len=Math.hypot(b.x-a.x,b.y-a.y);
      if(len<30)return [];
      const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
      const along=(center.x-a.x)*u+(center.y-a.y)*v;
      const offset=(center.y-a.y)*u-(center.x-a.x)*v;
      if(along<14||len-along<14||Math.abs(offset)<6||Math.abs(offset)>16)return [];
      const sign=Math.sign(offset);
      const X=(p:Point)=>((px(p).y-a.y)*u-(px(p).x-a.x)*v)*sign;
      const Y=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
      const [near,front]=span(bath,X),[start,end]=span(bath,Y);
      if(near<1||near>5||front-near<12||front-near>21||end-start<28||end-start>46||
         start<.5||len-end<.5||Math.abs(X(bath[0])-X(bath[3]))>.65||
         Math.abs(X(bath[1])-X(bath[2]))>.65)return [];
      const point=(x:number,y:number)=>({x:(a.x+u*y-v*x*sign)*100*scale/w,y:(a.y+v*y+u*x*sign)*100*scale/h});
      return [{wall,X,Y,front,start,end,point,len}];
    });
    if(frames.length!==1)continue;
    const {wall,X,Y,front,start,end,point,len}=frames[0];
    const returns=walls.flatMap(l=>{
      const [left,right]=span(ends(l),X),[lo,hi]=span(ends(l),Y);
      if(left>.15||right<front+1.5||hi-lo>.2)return [];
      return [{l,y:(lo+hi)*.5,right}];
    });
    const head=returns.filter(r=>start-r.y>=1&&start-r.y<=7);
    const foot=returns.filter(r=>r.y-end>=1&&r.y-end<=7);
    if(head.length!==1||foot.length!==1)continue;
    const top=head[0].y,bottom=foot[0].y;
    if(top<-.1||bottom>len+.1)continue;
    const tone=(x:number,y:number)=>{
      const p=point(x,y);
      if(!valid(p)||p.x>=100||p.y>=100)return 255;
      const c=pixels[Math.floor(p.y*h/100)*w+Math.floor(p.x*w/100)];
      return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const samples=Array.from({length:32},(_,i)=>(i+.5)/32);
    if(samples.some(t=>tone(0,top+(bottom-top)*t)>170||tone(front*t,top)>170||
        tone(front*t,bottom)>170))continue;
    const step=1/scale,edges:number[]=[];
    const rows=samples.map(t=>start+step+t*(end-start-2*step));
    for(let d=front+2*step;d<=Math.min(front+6,head[0].right,foot[0].right);d+=step/4){
      if(rows.every(y=>tone(d,y)<115&&tone(d+step,y)>195))edges.push(d);
    }
    if(!edges.length||edges[edges.length-1]-edges[0]>step)continue;
    const lip=(edges[0]+edges[edges.length-1])*.5;
    // At thumbnail resolution the hatch can be only two pixels wide.
    // Follow at least three distinct strokes into the next column, all
    // sloping the same way. Parallel outlines alone do not qualify.
    const hatched=[-1,1].some(dir=>{
      let n=0,last=-Infinity;
      for(let y=start+2*step;y<end-2*step;y+=step){
        if(y-last<2.5*step)continue;
        const x=lip-2*step,z=y+dir*step;
        if(tone(x,y)<185&&tone(x,y-step)>193&&tone(x,y+step)>193&&
           tone(x+step,z)+12<Math.min(tone(x+step,z-step),tone(x+step,z+step))){
          last=y;n++;
        }
      }
      return n>=3;
    });
    if(!hatched)continue;
    const quad=[point(0,top),point(lip,top),point(lip,bottom),point(0,bottom)];
    const intersects=(pts:Point[])=>{
      const [l,r]=span(pts,X),[t,b]=span(pts,Y);
      return l<lip&&r>0&&t<bottom&&b>top;
    };
    if(!quad.every(p=>valid(p)&&rings.reduce((inSlab,r)=>inSlab!==insideRoom(p,r),false))||
       rings.some(r=>r.some((p,i)=>intersects([p,r[(i+1)%r.length]])))||
       fixed.some(l=>intersects(ends(l)))||
       walls.some(l=>l!==wall&&l!==head[0].l&&l!==foot[0].l&&intersects(ends(l)))||
       [...items,...surrounds].some(q=>q!==bath&&intersects(q)))continue;
    surrounds.push(quad);
  }
  return {surrounds,walls:trimmed.size?walls.map(l=>trimmed.get(l)??l):walls};
}
