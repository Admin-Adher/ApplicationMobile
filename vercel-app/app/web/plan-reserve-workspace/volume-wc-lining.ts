import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// A shaft or a deep exterior wall can leave the cistern apparently suspended
// in front of the only detected wall. Look for an independent printed inner
// face between existing transverse walls. Coordinates follow the tank, never
// the horizontal of the page. Do not shift the porcelain to close a gap.
export function wcLinings(sheet:SheetPixels,level:VolumeLevel,gate:(l:WallTrace)=>boolean){
  const add:WallTrace[]=[];
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],wc=level.toilets??[];
  if(!(scale>=.75&&scale<=1.2)||pixels.length!==w*h||!walls.length||walls.length>512||wc.length>96)return add;
  const protectedLines=[...level.doors??[],...level.passages??[],...level.openings??[],...level.sliders??[],
    ...level.slidingAccess??[],...level.suiteAccess??[],...level.halls??[],...level.sideAccess??[],...level.thresholds??[],...level.posts??[],...level.rails??[],...level.jambs??[]];
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  for(const quad of wc){
    if(quad.length!==4)continue;
    const [a,b,,d]=quad.map(px),size=Math.hypot(d.x-a.x,d.y-a.y);
    if(!(size>=8&&size<=18))continue;
    const ox=(a.x+b.x)/2,oy=(a.y+b.y)/2,u=(d.x-a.x)/size,v=(d.y-a.y)/size;
    const x=(p:Point)=>(px(p).x-ox)*v-(px(p).y-oy)*u;
    const y=(p:Point)=>(px(p).x-ox)*u+(px(p).y-oy)*v;
    const at=(s:number,t:number)=>({x:(ox+s*v+t*u)*100*scale/w,y:(oy-s*u+t*v)*100*scale/h});
    const line=(i:number,j:number,k:number,l:number)=>({a:at(i,j),b:at(k,l)});
    const local=(l:WallTrace)=>({l,x:Math.min(x(l.a),x(l.b)),X:Math.max(x(l.a),x(l.b)),
      y:Math.min(y(l.a),y(l.b)),Y:Math.max(y(l.a),y(l.b))});
    const all=[...walls,...add].map(local),cross=all.filter(r=>r.X-r.x<Math.max(1,(r.Y-r.y)*.035));
    const along=all.filter(r=>r.Y-r.y<3);
    const back=all.find(r=>r.Y-r.y<Math.max(3,(r.X-r.x)*.018)&&r.y>=-16&&r.Y<=-4&&r.x< -9&&r.X>9);
    if(!back||along.some(r=>r.y> -4&&r.Y<3&&r.x<5&&r.X> -5))continue;
    const ink=(s:number,t:number)=>{
      const i=Math.floor((ox+s*v+t*u)*scale),j=Math.floor((oy-s*u+t*v)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const c=pixels[j*w+i];
      return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    // Two parallel strokes, with no interruption large enough for a door.
    const faces=(start:number,end:number,mid:number)=>{
      let hits=0,miss=0;
      const n=Math.ceil(end-start);
      for(let i=0;i<n;i++){
        const s=start+(i+.5)*(end-start)/n;
        if([-1,1].every(sign=>[1,1.5,2].some(k=>ink(s,mid+k*sign)>128))){hits++;miss=0;}
        else if(++miss>=4)return false;
      }
      return n>=12&&hits>=n*.78;
    };
    const fixed=protectedLines.map(local);
    function clear(wall:WallTrace){
      const r=local(wall);
      if(fixed.some(e=>e.x<r.X+.45&&e.X>r.x-.45&&e.y<r.Y+.45&&e.Y>r.y-.45))return false;
      const n=Math.ceil(Math.hypot(r.X-r.x,r.Y-r.y)/4);
      const point=(t:number)=>({x:wall.a.x+(wall.b.x-wall.a.x)*t,y:wall.a.y+(wall.b.y-wall.a.y)*t});
      for(let i=0;i<n;i++)if(!gate({a:point(i/n),b:point((i+1)/n)}))return false;
      return n>0;
    }
    const center=(r:ReturnType<typeof local>,depth:number)=>{
      const p=r.l.a,q=r.l.b;
      return x(p)+(x(q)-x(p))*(depth-y(p))/(y(q)-y(p));
    };
    const depth=-1.25;
    // The short jamb starts at the missing inner face. The opposite basin,
    // a second rear corner and a wall on the far side must all agree.
    for(const sign of [-1,1]){
      const short=cross.find(r=>r.x*sign>18&&r.x*sign<36&&Math.abs(r.y)<1.5&&r.Y>1.8&&r.Y<7);
      if(!short||!fixed.some(g=>g.X-g.x<1&&Math.abs(g.x-short.x)<1&&Math.abs(g.y-short.Y)<1&&g.Y-g.y>10))continue;
      const corner=cross.find(r=>r.x*sign>45&&r.x*sign<80&&r.y< -4&&r.Y>4);
      const far=cross.find(r=>r.x*sign< -9&&r.x*sign> -24&&r.y< -4&&r.Y>16);
      if(!corner||!far||!level.basins?.some(q=>q.length===4&&Math.abs(x(q[0]))<21&&y(q[0])>30&&y(q[0])<76))continue;
      const left=center(corner,depth),right=center(far,depth);
      if(!faces(Math.min(left,right)+2,Math.max(left,right)-2,depth))continue;
      const inner=line(left,depth,right,depth);
      if(clear(inner))add.push(inner);
      break;
    }
    // A companion bidet and a measured side passage identify a corner
    // cubicle. Restore its return only up to the open jamb.
    for(const q of level.bidets??[]){
      if(q.length!==4||Math.abs(y(q[0]))>3)continue;
      const offset=(x(q[0])+x(q[1]))/2,sign=Math.sign(offset);
      if(Math.abs(offset)<10||Math.abs(offset)>21)continue;
      const side=cross.find(r=>r.x*sign< -8&&r.x*sign> -20&&r.y< -4&&r.Y>44);
      const end=cross.find(r=>r.x*sign>Math.abs(offset)+7&&r.x*sign<36&&r.y< -4&&r.Y>15&&r.Y<26);
      if(!side||!end)continue;
      const gap=(level.passages??[]).map(local).find(g=>g.X-g.x<1&&Math.abs(g.x-end.x)<2&&Math.abs(g.y-end.Y)<1&&g.Y-g.y>11);
      if(!gap)continue;
      const hook=along.find(r=>r.y>gap.Y+2&&r.y<gap.Y+8&&Math.abs((sign>0?r.x:r.X)-gap.x)<2);
      if(!hook)continue;
      const tip=x(hook.l.a)*sign<x(hook.l.b)*sign?hook.l.a:hook.l.b;
      const left=center(side,depth),right=center(end,depth),front=y(tip);
      const lo=Math.min(left,right),hi=Math.max(left,right);
      if(!faces(lo+2,hi-2,depth)||!faces(lo+3,hi-2,front)||along.some(r=>Math.abs(r.y-front)<3&&r.x<0&&r.X>0))continue;
      const jamb=y(gap.l.a)>y(gap.l.b)?gap.l.a:gap.l.b;
      const cap={a:at(center(side,front),front),b:tip};
      const rear=line(left,depth,right,depth);
      const link={a:jamb,b:at(x(jamb),front)};
      if(!clear(cap)||!clear(rear)||fixed.some(r=>r.l!==gap.l&&r.x<gap.X+2&&r.X>gap.x-2&&r.y<front&&r.Y>gap.Y))continue;
      if(!Array.from({length:10},(_,i)=>gap.Y+(i+.5)*(front-gap.Y)/10)
        .every(t=>[-1,0,1].some(k=>ink(gap.x+k,t)>125)))continue;
      if(gate(link))add.push(rear,cap,link);
      break;
    }
  }
  return add;
}
