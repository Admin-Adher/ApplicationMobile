import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';

// A heavy stroke on the rim alone may be a dimension, sill or parapet.
// Look for perpendicular masonry, two faces and a clear channel between
// them. A broad band also needs a broken centre line and a measured room.
export function edgeReturns(sheet:SheetPixels,level:VolumeLevel,gaps:WallTrace[],
  protectedLines:WallTrace[],fixtures:Point[][]){
  const walls=level.structuralWalls??[],rings=level.footprints??[];
  const result:WallTrace[]=[];
  if(!walls.length||!gaps.length||gaps.length>12||!rings.length)return result;
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const supported=(p:Point)=>rings.reduce((hit,r)=>hit!==insideRoom(p,r),false);
  for(const gap of gaps){
    const a=px(gap.a),b=px(gap.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    if(len<48||len>extent*.16||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>1e-5)continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(s:number,t:number)=>({x:(a.x+s*u-t*v)*100/w,y:(a.y+s*v+t*u)*100/h});
    const tone=(s:number,t:number)=>{
      const x=Math.floor(a.x+s*u-t*v),y=Math.floor(a.y+s*v+t*u);
      if(x<0||y<0||x>=w||y>=h)return 255;
      const c=pixels[y*w+x];
      return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    if(!supported(at(len/2,2))||supported(at(len/2,-2)))continue;
    // Do not infer a wall on an inner ring or across a courtyard.
    const host=rings.find(r=>r.includes(gap.a));
    if(!host||!insideRoom(at(len/2,2),host))continue;
    function anchor(end:number){
      const picks:Point[]=[];
      for(const wall of walls){
        for(const [p,q] of [[wall.a,wall.b],[wall.b,wall.a]]){
          const x=px(p),y=px(q),offset=(along(x)-end)*(end?1:-1);
          if(offset< -2||offset>len*.28||Math.abs(across(x))>2||
             Math.abs(along(y)-along(x))>.5||Math.abs(across(y))<Math.min(24,len*.24))continue;
          picks.push(p);
        }
      }
      return picks.sort((p,q)=>Math.abs(along(px(p))-end)-Math.abs(along(px(q))-end))[0];
    }
    const start=anchor(0),end=anchor(len);
    if(!start&&!end)continue;
    const lo=start?along(px(start)):0,hi=end?along(px(end)):len;
    const near=(points:Point[],margin:number)=>{
      const q=points.map(px),s=q.map(along),t=q.map(across);
      return Math.max(...s)>lo+margin&&Math.min(...s)<hi-margin&&Math.max(...t)>=-4&&Math.min(...t)<=5;
    };
    if([...walls,...result].some(l=>near([l.a,l.b],2))||
       protectedLines.some(l=>near([l.a,l.b],-3))||fixtures.some(q=>near(q,-3))||
       rings.some(r=>r!==host&&near(r,0)))continue;
    // Every station, including the short extensions to the anchors, must
    // be printed. Reject a gap, filled pane, or second track at the face.
    let heavy=0,clear=0;
    const samples=Math.round(hi-lo);
    for(let i=0;i<samples;i++){
      const s=lo+i+.5;
      let count=0;
      for(let t=-2.5;t<=2.5;t++)if(tone(s,t)<168)count++;
      if(count>=2&&count<=4)heavy++;
      if(count>=1)clear++;
    }
    if(heavy<samples*.93||clear<samples)continue;
    const n=Math.round(len)-6;
    function row(t:number,limit:number){
      let marked=0;
      for(let k=0;k<n;k++)if(tone(k+3.5,t)<limit)marked++;
      return marked/n;
    }
    const measured=level.rooms.some(r=>r.kind==='room'&&!r.axis&&!r.reference&&!r.inferred&&!r.candidate&&!r.learned&&!r.confirmed&&r.polygon?.some((p,i,poly)=>{
      const x=px(p),y=px(poly[(i+1)%poly.length]);
      return Math.max(Math.abs(across(x)),Math.abs(across(y)))<=2&&
        Math.max(along(x),along(y))>=len-3&&Math.min(along(x),along(y))<=3;
    }));
    function cap(s:number,d:number){
      for(let offset=-2.5;offset<3;offset++){
        let marks=0;
        for(let j=.5;j<d;j++)if(tone(s+offset,j)<192)marks++;
        if(marks>=d*.8)return true;
      }
      return false;
    }
    let verified=false;
    for(let d=6.5;d<=extent*.01;d++){
      if(row(d,190)<.85||row(Math.floor(d/2)+.5,215)>.1||!cap(0,d)||!cap(len,d))continue;
      // A window or a clear interval in the companion face is a veto.
      let clear=true;
      for(let k=Math.floor(n*.12);k<n*.88;k++)if(tone(k+3.5,d)>=190){clear=false;break;}
      for(let j=3.5;j<d-1;j++)if(row(j,185)>.2){clear=false;break;}
      for(let j=d+2;j<=d+7;j++)if(row(j,185)>.65){clear=false;break;}
      if(clear&&(row(d,150)>.8||measured&&row(d,190)>.97)){verified=true;break;}
    }
    if(!verified&&start&&end&&measured){
      for(let d=9.5;d<=extent*.024;d++){
        if(row(-d,220)<.97||row(-Math.floor(d/4)-.5,220)>.1||row(-Math.floor(3*d/4)-.5,220)>.1)continue;
        const mid=-Math.floor(d/2)-.5;
        let marks=0,runs=0,on=false;
        for(let k=0;k<n;k++){
          const hit=tone(k+3.5,mid)<211;
          if(hit){marks++;if(!on)runs++;}
          on=hit;
        }
        if(runs>=4&&marks>=n*.35&&marks<n*.85){verified=true;break;}
      }
    }
    if(!verified)continue;
    const axis=Math.max(.5,across(px(start??end!)));
    const from=at(lo,axis),to=at(hi,axis);
    if(![.04,.2,.4,.6,.8,.96].every(t=>supported(at(lo+(hi-lo)*t,axis))))continue;
    // Keep an orthogonal face at the slab. Do not extend an existing
    // wall over white paper to absorb its sub-stroke tracing tolerance.
    result.push({a:from,b:to});
  }
  return result;
}
