import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';

// A thin sill can be merged into a partition by the line tracer. Only trim
// the mouth of a long, flanked entrance next to a bathroom. Never count a
// new door, move a return, change a room polygon or bridge a separate slab.
export function restoreCorridors(sheet:SheetPixels,level:VolumeLevel){
  const source=level.structuralWalls??[], rings=level.footprints??[];
  const gaps:WallTrace[]=[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const keep={walls:source,gaps};
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||scale<.75||scale>1.2||
     pixels?.length!==w*h||w*h>4e6||!source.length||source.length>512||!rings.length||
     rings.reduce((n,r)=>n+r.length,0)>4096||level.rooms.length>512)return keep;
  const valid=(p:Point)=>p?.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(rings.some(r=>r.length<3||!r.every(valid))||level.rooms.some(r=>r.polygon&&
    (r.polygon.length>512||!r.polygon.every(valid))))return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const center=(q:Point[])=>px(q.reduce((s,p)=>({x:s.x+p.x/4,y:s.y+p.y/4}),{x:0,y:0}));
  const blocked=[...level.stairs??[],...level.decks??[],...level.beds??[],...level.baths??[],
    ...level.basins??[],...level.toilets??[],...level.bidets??[]];
  const occupied=[...level.doors??[],...level.passages??[],...level.sliders??[],...level.rails??[],...level.openings??[]];
  if(blocked.length>800||blocked.some(q=>q.length!==4||!q.every(valid))||
     occupied.length>1000||[...source,...occupied].some(l=>!valid(l.a)||!valid(l.b)))return keep;
  const beds=(level.beds??[]).map(center);
  const wet=[...level.baths??[],...level.basins??[],...level.toilets??[]].map(center);
  if(!beds.length||!wet.length||beds.length>100||wet.length>300)return keep;
  const limits=[...rings,...blocked].map(r=>r.map(px));
  const lines=source.map(({a,b})=>({a:px(a),b:px(b)}));
  const barriers=lines.concat(occupied.map(l=>({a:px(l.a),b:px(l.b)})));
  const result:WallTrace[]=[];
  let budget=900,pairs=50000;
  for(let i=0;i<source.length;i++){
    const {a,b}=lines[i],L=Math.hypot(a.x-b.x,a.y-b.y);
    if(!(L>=58)){result.push(source[i]);continue;}
    const u=(b.x-a.x)/L,v=(b.y-a.y)/L;
    const at=(t:number,d:number)=>({x:100*scale*(a.x+t*u-d*v)/w,y:100*scale*(a.y+t*v+d*u)/h});
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const depth=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const shade=(t:number,d:number)=>{
      const x=Math.floor(scale*(a.x+t*u-d*v)),y=Math.floor(scale*(a.y+t*v+d*u));
      if(x<0||x>=w||y<0||y>=h)return 0;
      const c=pixels[y*w+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const dark=(t:number,d:number)=>shade(t,d)<168;
    const cuts:{lo:number;hi:number}[]=[];
    for(const s of [-1,1]){
      const ends:number[]=[];
      for(const line of lines){
        const x=along(line.a),y=along(line.b);
        const z=depth(line.a)*s,k=depth(line.b)*s;
        if(Math.abs(x-y)>2||Math.max(z,k)<30||Math.abs(Math.min(z,k))>10)continue;
        const t=z<k?x:y;
        if(t>=-1&&t<=L+1)ends.push(t<=1.5?0:t>=L-1.5?L:t);
      }
      // The outside jamb may be a closet face with no wall primitive.
      // Permit it only at a trace endpoint with a long, visible return.
      const starts=new Set([...ends,0,L]),returns=new Set(ends);
      for(const start of starts)for(const end of returns){
        if(--pairs<0)return {walls:source,gaps:[]};
        const dir=Math.sign(end-start),span=Math.abs(end-start);
        if(span<20||span>39||(dir>0?start:L-start)>span*.75||end+dir*24>L||end+dir*24<0)continue;
        if(--budget<0)return {walls:source,gaps:[]};
        const mid=(start+end)/2;
        const t=(p:Point)=>dir*(along(p)-end),d=(p:Point)=>depth(p)*s;
        // A sleeping area across the corridor or a wall continuing into
        // the bedroom makes this a potential party wall. Do not cut it.
        if(!wet.some(p=>t(p)>0&&t(p)<2.6*span&&d(p)>10&&d(p)<4.5*span)||
           beds.some(p=>t(p)>-2*span&&t(p)<3*span&&d(p)>0&&d(p)<4.5*span))continue;
        const room=level.rooms.find(r=>r.kind==='room'&&!r.candidate&&r.polygon?.length&&
          [9,20,34].every(z=>insideRoom(at(mid,-s*z),r.polygon!))&&
          beds.some(p=>t(p)>0&&t(p)<3*span&&d(p)<-15&&d(p)>-5*span&&insideRoom(at(along(p),depth(p)),r.polygon!)));
        if(!room)continue;
        const lo=Math.min(start,end),hi=Math.max(start,end);
        // The narrow space must be a provisional zone, never another
        // identified room. Confirm its depth independently of the returns.
        const hall=level.rooms.some(r=>{
          if(r.kind!=='room'||!r.candidate||r.confirmed||!r.polygon?.length||
             ![.5,1.3,2.1].every(z=>insideRoom(at(mid,s*z*span),r.polygon!)))return false;
          const xs=r.polygon.map(p=>along(px(p)));
          return Math.max(...xs)-Math.min(...xs)<span*1.7;
        });
        if(!hall)continue;
        if(barriers.some((l,j)=>j!==i&&
           Math.max(along(l.a),along(l.b))>lo+3&&Math.min(along(l.a),along(l.b))<hi-3&&
           Math.min(depth(l.a),depth(l.b))<6&&Math.max(depth(l.a),depth(l.b))>-6))continue;
        // Reject even narrow voids or stair edges between probe points.
        if(limits.some(r=>r.some((p,j)=>{
          const q=r[(j+1)%r.length];
          return Math.max(along(p),along(q))>lo+1&&Math.min(along(p),along(q))<hi-1&&
            Math.min(depth(p),depth(q))<6&&Math.max(depth(p),depth(q))>-6;
        })))continue;
        let safe=true;
        for(const f of [.18,.5,.82])for(const offset of [-16,-5,0,6,16,28]){
          const p=at(start+(end-start)*f,s*offset);
          if(!rings.reduce((odd,r)=>odd!==insideRoom(p,r),false)||blocked.some(q=>insideRoom(p,q)))safe=false;
        }
        if(!safe)continue;
        // Require independent pixel support for the two returns. The
        // opposite field beyond the threshold must be clear of heavy ink.
        function jamb(x:number,long=false){
          for(let offset=-3;offset<=3;offset++){
            let n=0;
            for(let j=3;j<=(long?42:25);j++)if(dark(x+offset,j*s))n++;
            if(n>=(long?36:20))return true;
          }
          return false;
        }
        if(!jamb(start,!ends.includes(start))||!jamb(end))continue;
        let clear=0,solid=0;
        for(let j=0;j<20;j++){
          const x=mid+span*(j-9.5)*.032;
          let n=0,beyond=0,thick=0,ink=0;
          for(let k=-4;k<=4;k++){
            const tone=shade(x,k);
            if(tone<168){n++;ink+=255-tone;}
            if(dark(end+dir*(5+j),k))thick++;
          }
          for(let k=5;k<=24;k++)if(dark(x,s*k))beyond++;
          if(n<=2&&ink<1.8*255&&beyond<=3)clear++;
          if(thick>=4)solid++;
        }
        if(clear<18||solid<16)continue;
        cuts.push({lo,hi});
      }
    }
    cuts.sort((x,y)=>x.lo-y.lo);
    if(!cuts.length||cuts.length>2||cuts.length===2&&cuts[1].lo-cuts[0].hi<24){result.push(source[i]);continue;}
    const point=(t:number)=>t===0?source[i].a:t===L?source[i].b:at(t,0);
    let cursor=0;
    for(const {lo,hi} of cuts){
      if(lo-cursor>1)result.push({a:point(cursor),b:point(lo)});
      gaps.push({a:point(lo),b:point(hi)});
      cursor=hi;
    }
    if(L-cursor>1)result.push({a:point(cursor),b:point(L)});
  }
  return result.length>512||gaps.length>100?{walls:source,gaps:[]}:gaps.length?{walls:result,gaps}:keep;
}
