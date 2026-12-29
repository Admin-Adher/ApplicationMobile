import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';

// Only consider a bathroom alongside a previously verified vestibule.
// A sliding panel often appears as two tracks inside a thick wall. Look for
// two jambs, a comparatively pale run and clear floor on both faces.
// This estimates a clear width. It does not infer a hinge or a leaf direction.
export function lateralAccess(sheet:SheetPixels,level:VolumeLevel,halls:WallTrace[]){
  const walls=level.structuralWalls??[],rings=level.footprints??[];
  const result:WallTrace[]=[],gaps:WallTrace[]=[];
  const keep={walls,gaps:[] as WallTrace[]};
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  if(!halls.length||halls.length>100||walls.length>512||!rings.length||
     scale<.75||scale>1.2||pixels.length!==w*h||!level.basins?.length||!level.baths?.length)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const center=(q:Point[])=>px(q.reduce((c,p)=>({x:c.x+p.x/4,y:c.y+p.y/4}),{x:0,y:0}));
  const wet=level.basins.map(center),tubs=level.baths.map(center);
  const items=[...level.basins,...level.baths,...level.toilets??[],...level.bidets??[],
    ...level.stairs??[],...level.decks??[],...level.beds??[],...level.sofas??[]];
  const barriers=[...walls,...level.doors??[],...level.passages??[],...level.sliders??[],
    ...level.rails??[],...level.posts??[],...level.openings??[],...level.thresholds??[]];
  if(items.length>700||barriers.length>1000||rings.reduce((n,r)=>n+r.length,0)>4096)return keep;
  const limits=[...items,...rings].map(q=>q.map(px));
  const corridors=halls.map(({a,b})=>({a:px(a),b:px(b)}));
  const cross=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y);
  let budget=220;
  for(const wall of walls){
    const a=px(wall.a),b=px(wall.b),L=cross(a,b);
    if(!(L>64&&L<420)){result.push(wall);continue;}
    const u=(b.x-a.x)/L,v=(b.y-a.y)/L;
    const t=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const d=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(s:number,z=0)=>({x:(a.x+s*u-z*v)*scale*100/w,y:(a.y+s*v+z*u)*scale*100/h});
    const options:{lo:number;hi:number}[]=[];
    for(const hall of corridors){
      const p=Math.abs(d(hall.a))<Math.abs(d(hall.b))?hall.a:hall.b;
      const q=p===hall.a?hall.b:hall.a;
      if(Math.abs(d(p))>2||Math.abs(t(p)-t(q))>2||Math.min(Math.abs(t(p)),Math.abs(L-t(p)))>12)continue;
      if(--budget<0)return keep;
      const width=cross(p,q),side=-Math.sign(d(q)),forward=t(p)<L/2?1:-1;
      if(width<20||width>39||!side)continue;
      const toward=(z:Point)=>(t(z)-t(p))*forward;
      const paired=wet.filter(x=>d(x)*side>width&&d(x)*side<2.1*width&&
        toward(x)>width&&toward(x)<3.5*width);
      if(paired.length!==2||Math.abs(d(paired[0])-d(paired[1]))>4)continue;
      const separation=Math.abs(t(paired[0])-t(paired[1]));
      if(separation<width*.48||separation>width*.95)continue;
      const target=(t(paired[0])+t(paired[1]))/2;
      if(!tubs.some(x=>d(x)*side>5&&d(x)*side<1.6*width&&
         Math.abs(t(x)-target)>width*.66&&Math.abs(t(x)-target)<2.1*width))continue;
      if(wet.some(x=>d(x)*side<0&&d(x)*side>-2*width&&Math.abs(t(x)-target)<width))continue;
      const ink=(s:number,z:number)=>{
        const x=Math.floor(scale*(a.x+s*u-z*v)),y=Math.floor(scale*(a.y+s*v+z*u));
        if(x<0||y<0||x>=w||y>=h)return 1;
        const c=pixels[y*w+x];return 1-((c&255)+(c>>>8&255)+(c>>>16&255))/765;
      };
      const bands:number[]=[];
      for(let j=0;j<L;j++){
        let marks=0;
        for(let z=-6;z<=6;z++)marks+=ink(j,z);
        bands.push(marks);
      }
      let best:{lo:number;hi:number;score:number}|undefined;
      const mean=(i:number,n:number)=>bands.slice(i,i+n).reduce((a,b)=>a+b,0)/n;
      // The clearest discontinuities should be at both ends of a
      // door-width run. Solid, uninterrupted strokes fail this test.
      for(let m=Math.round(target-width*.6);m<=target+width*.6;m++){
        for(let half=9;half<=12;half++){
          const lo=m-half,hi=m+half;
          if(lo<10||hi+10>=L||half*2>width*.92)continue;
          const body=mean(lo,hi-lo),near=mean(lo-8,7),far=mean(hi+1,7);
          const edge=Math.min(near,far),drop=edge-body;
          if(body<2.4||body>5.45||edge<5.4||drop<.62||Math.max(near,far)-body<1.45||
             mean(lo-3,3)-mean(lo,3)<.66||mean(hi,3)-mean(hi-3,3)<.66)continue;
          let clear=0;
          for(let j=lo+1;j<hi-1;j++){
            let n=0;
            for(const sign of [-1,1])for(let z=8;z<=14;z++)if(ink(j,z*sign)<.42)n++;
            if(n>=12)clear++;
          }
          if(clear<(hi-lo-2)*.80)continue;
          const score=mean(lo-3,3)+mean(hi,3)-mean(lo,3)-mean(hi-3,3)+drop;
          if(!best||score>best.score)best={lo,hi,score};
        }
      }
      if(!best)continue;
      const {lo,hi}=best;
      const touches=(r:Point,s:Point)=>Math.max(t(r),t(s))>lo+1&&Math.min(t(r),t(s))<hi-1&&
        Math.max(d(r),d(s))>-8&&Math.min(d(r),d(s))<8;
      if(limits.some(r=>r.some((v,i)=>touches(v,r[(i+1)%r.length])))||
         barriers.some(edge=>edge!==wall&&touches(px(edge.a),px(edge.b))))continue;
      if([-9,0,9].some(z=>{
        const mid=at((lo+hi)/2,z);
        return !rings.reduce((odd,r)=>odd!==insideRoom(mid,r),false)||items.some(r=>insideRoom(mid,r));
      }))continue;
      options.push({lo,hi});
    }
    if(options.length!==1){result.push(wall);continue;}
    const {lo,hi}=options[0];
    const gap={a:at(lo),b:at(hi)};
    gaps.push(gap);
    result.push({a:wall.a,b:gap.a},{a:gap.b,b:wall.b});
  }
  return !gaps.length||gaps.length>halls.length||result.length>512?keep:{walls:result,gaps};
}
