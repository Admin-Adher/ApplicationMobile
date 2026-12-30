import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

// The inside face of a thick exterior wall can be clipped by the floor
// mask. Only restore a run between a glazing jamb and a transverse wall
// when both strokes are legible, with a bright core, at the edge of a slab.
// Never use the inferred wall to register drawings or change a floor.
export function lateralReturns(sheet:SheetPixels,walls:WallTrace[],sliders:WallTrace[],slabs:Point[][]) {
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const px=(p:Point)=>({x:w*p.x/100,y:h*p.y/100});
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||extent>2400||
    w*h>4_000_000||pixels.length!==w*h||!walls.length||walls.length>=480||!sliders.length||sliders.length>80||
    !slabs.length||slabs.reduce((s,r)=>s+r.length,0)>4096||slabs.some(r=>r.length<3||!r.every(valid))||
    [...walls,...sliders].some(s=>!valid(s.a)||!valid(s.b)))return walls;
  const face=slabs.map(r=>r.map(px));
  function inside(p:Point) {
    let hit=false;
    for(const ring of face){
      let a=ring[ring.length-1];
      for(const b of ring){
        if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y))hit=!hit;
        a=b;
      }
    }
    return hit;
  }
  const ends=walls.map(l=>[px(l.a),px(l.b)]);
  const additions:WallTrace[]=[];
  let budget=0;
  for(const slider of sliders)for(const start of [slider.a,slider.b]){
    const a=px(start),b=px(start===slider.a?slider.b:slider.a);
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    if(length<100||length>extent*.16)continue;
    const u=(b.x-a.x)/length,v=(b.y-a.y)/length;
    if(Math.min(Math.abs(u),Math.abs(v))<.01)continue;
    const at=(d:number,t:number)=>({x:a.x-v*d+u*t,y:a.y+u*d+v*t});
    const along=(p:Point)=>u*(p.x-a.x)+v*(p.y-a.y);
    const normal=(p:Point)=>u*(p.y-a.y)-v*(p.x-a.x);
    const candidates:number[]=[];
    for(const [x,y] of ends){
      const size=Math.abs(along(y)-along(x));
      if(size<extent*.016||Math.abs(normal(x)-normal(y))>size*.065)continue;
      const end=along(x)<along(y)?x:y;
      const reach=normal(end);
      if(Math.abs(along(end))<=length*.085&&Math.abs(reach)>.5*length&&Math.abs(reach)<1.9*length)candidates.push(reach);
    }
    for(const reach of candidates.sort((a,b)=>Math.abs(a)-Math.abs(b))){
      if(++budget>96)return walls;
      const n=Math.floor(Math.abs(reach));
      if(ends.some(([x,y])=>Math.max(Math.abs(along(x)),Math.abs(along(y)))<length*.085&&
        Math.max(normal(x)/reach,normal(y)/reach)>.2&&Math.min(normal(x)/reach,normal(y)/reach)<.8&&
        Math.abs(normal(x)-normal(y))>n*.15))continue;
      const depth=Math.min(15,length*.08);
      if(![.2,.4,.6,.8].every(f=>inside(at(f*reach,depth))&&!inside(at(f*reach,-depth))))continue;
      const tone=(d:number,t:number)=>{
        const p=at(d,t),x=Math.floor(p.x),y=Math.floor(p.y);
        if(x<0||y<0||x>=w||y>=h)return 255;
        const c=pixels[y*w+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      // Allow minor rotation quantisation, never a missing stretch such
      // as a door opening. The outside rail must itself contain paired ink.
      let best=0,from=0,to=0;
      for(let offset=0;offset<=6;offset+=2)for(const tilt of [-2,0,2])for(const gap of [8,10,12]){
        let blank=0,hits=0,light=0,dense=0;
        for(let i=3;i<n-2;i++){
          const d=reach*i/n,t=offset+tilt*i/n;
          let inner=0,outer=0;
          for(let j=-2;j<=2;j++){
            if(tone(d,t+j)<154)inner++;
            if(tone(d,t-gap+j)<154)outer++;
          }
          if(!inner||!outer){
            if(++blank>=4)break;
            continue;
          }
          blank=0;hits++;
          if(outer>=2&&inner>=2)dense++;
          if(tone(d,t-gap/2)>205)light++;
        }
        const score=hits+light+dense;
        if(hits>=.94*(n-5)&&dense>=n*.65&&light>=n*.62&&score>best){
          best=score;from=offset;to=offset+tilt;
        }
      }
      if(!best)continue;
      const pct=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
      const line={a:pct(at(0,from)),b:pct(at(reach,to))};
      if(!valid(line.a)||!valid(line.b))continue;
      const mid=at(reach*.5,(from+to)*.5);
      if(!additions.some(s=>{
        const x=px(s.a),y=px(s.b);
        return Math.hypot(mid.x-(x.x+y.x)/2,mid.y-(x.y+y.y)/2)<depth;
      }))additions.push(line);
      if(additions.length>16||walls.length+additions.length>480)return walls;
      break;
    }
  }
  return additions.length?[...walls,...additions]:walls;
}
