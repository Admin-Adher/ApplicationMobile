import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const ends=(l:WallTrace)=>[l.a,l.b];

// The lip of a basin can extend the line of a sliding doorway through a
// party wall. Require two opposed pairs and a separate return on the far
// side. Only the free end of the doorway return can move.
export function basinOverhang(sheet:SheetPixels,level:VolumeLevel):WallTrace[]{
  const walls=level.structuralWalls??[],sinks=level.basins??[],access=level.slidingAccess??[];
  const rings=level.footprints??[],{width:w,height:h,pixels}=sheet,s=Math.max(w,h)/2000;
  if(!(s>=.75&&s<=1.2&&w>0&&h>0&&pixels.length===w*h)||!walls.length||walls.length>512||
     sinks.length<4||sinks.length>96||!access.length||access.length>96||
     !rings.length||rings.reduce((n,r)=>n+r.length,0)>4096)return walls;
  const fixed=[access,level.doors,level.passages,level.halls,level.sliders,level.suiteAccess,
    level.sideAccess,level.openings,level.posts,level.jambs,level.rails,level.thresholds,
    level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const obstacles=[level.stairs,level.decks,level.baths,level.toilets,level.bidets,level.beds,
    level.wardrobes,level.insetCounters,level.serviceCounters].flatMap(a=>a??[]);
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(fixed.length>768||obstacles.length>512||[...walls,...fixed].some(l=>!valid(l.a)||!valid(l.b))||
     [...sinks,...obstacles].some(q=>q.length!==4||!q.every(valid)))return walls;
  const px=(p:Point)=>({x:p.x*w/100/s,y:p.y*h/100/s});
  const changes=new Map<WallTrace,WallTrace>();
  for(const wall of walls){
    const anchors=ends(wall).filter(p=>access.some(g=>ends(g).some(q=>
      Math.hypot(px(p).x-px(q).x,px(p).y-px(q).y)<.7)));
    if(anchors.length!==1)continue;
    const start=anchors[0],a=px(start),b=px(start===wall.a?wall.b:wall.a);
    const span=Math.hypot(b.x-a.x,b.y-a.y);
    if(span<24||span>52)continue;
    const u=(b.x-a.x)/span,v=(b.y-a.y)/span;
    const along=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const y=(p:Point)=>(px(p).y-a.y)*u-(px(p).x-a.x)*v;
    if(access.filter(g=>ends(g).every(p=>Math.abs(y(p))<.8)&&
      Math.abs(Math.max(...ends(g).map(along)))<.7&&Math.min(...ends(g).map(along))<-10).length!==1)continue;
    const supports=walls.filter(l=>Math.min(...ends(l).map(y))<-30&&Math.max(...ends(l).map(y))>30&&
      Math.abs(along(l.a)-along(l.b))<.035*Math.abs(y(l.a)-y(l.b))&&
      Math.min(...ends(l).map(along))<span&&Math.max(...ends(l).map(along))>0);
    if(supports.length!==1)continue;
    const divider=supports[0],{a:p,b:q}=divider;
    const joint=along(p)-y(p)*(along(q)-along(p))/(y(q)-y(p)),tip=span-joint;
    if(joint<12||joint>31||tip<11||tip>22)continue;
    const x=(p:Point)=>along(p)-joint;
    const point=(t:number)=>({x:(a.x+u*(joint+t))*s*100/w,y:(a.y+v*(joint+t))*s*100/h});
    const touches=(r:Point[])=>Math.max(...r.map(x))>=-1&&Math.min(...r.map(x))<=tip+1&&
      Math.max(...r.map(y))>=-1&&Math.min(...r.map(y))<=1;
    if(!rings.reduce((inSlab,r)=>inSlab!==insideRoom(point(tip/2),r),false)||
      rings.some(r=>r.some((p,i)=>touches([p,r[(i+1)%r.length]])))||obstacles.some(touches)||
      fixed.some(l=>touches(ends(l)))||walls.some(l=>l!==wall&&l!==divider&&touches(ends(l))))continue;
    // Both counters face away from the separator. Only one basin rim
    // should coincide with the suspect stroke. The near pair is offset.
    const bowls=sinks.filter(r=>r.every(p=>Math.abs(x(p))<25&&Math.abs(y(p))<55));
    if(bowls.length!==4)continue;
    const pair=(side:number)=>bowls.filter(([a,b,c,d])=>{
      const depth=(x(d)-x(a))*side,width=Math.abs(y(a)-y(b));
      return x(a)*side>4&&x(a)*side<14&&depth>6&&depth<11&&width>9&&width<16&&
        Math.abs(x(a)-x(b))<1&&Math.abs(x(c)-x(d))<1&&Math.abs(y(a)-y(d))<1&&Math.abs(y(b)-y(c))<1;
    }).sort((a,b)=>Math.abs(y(a[0])+y(a[2]))-Math.abs(y(b[0])+y(b[2])));
    const far=pair(1),near=pair(-1);
    if(far.length!==2||near.length!==2||Math.abs(x(far[0][3])-tip)>2)continue;
    const sign=Math.sign(y(far[0][0])+y(far[0][2]));
    const rim=(r:Point[])=>Math.min(...r.map(p=>sign*y(p)));
    if(!sign||Math.abs(rim(far[0]))>2||rim(near[0])<6||
      [near,far].some(([r,t])=>Math.abs(x(r[0])-x(t[0]))>2||rim(t)-rim(r)<16||rim(t)-rim(r)>27))continue;
    const returns=walls.filter(l=>Math.abs(y(l.a)-y(l.b))<1&&
      ends(l).every(p=>-sign*y(p)>6&&-sign*y(p)<18)&&
      Math.abs(Math.min(...ends(l).map(x)))<1&&Math.max(...ends(l).map(x))>=tip-1);
    if(returns.length!==1)continue;
    const offset=(y(returns[0].a)+y(returns[0].b))/2;
    const tone=(t:number,d:number)=>{
      const i=Math.floor((a.x+u*(joint+t)-v*d)*s),j=Math.floor((a.y+v*(joint+t)+u*d)*s);
      if(i<0||j<0||i>=w||j>=h)return 155;
      const k=pixels[j*w+i];
      return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
    };
    const hits=(test:(k:number)=>boolean)=>{
      let n=0;
      for(let i=0;i<20;i++)if(test((i+.5)/20))n++;
      return n;
    };
    // Confirm the retained wall thickness, divider and separate return.
    // The thin rim must have a light bowl interior and light counter
    // beyond it. Solid fill, a missing rim or a blank raster veto the cut.
    if(hits(k=>[-1.6,0,1.6].every(d=>tone(-joint+2+k*(joint-5),d)<155))<18||
      hits(k=>tone(0,40*k-20)<155)<18||hits(k=>tone(1+k*(tip-2),offset)<155)<18)continue;
    const depth=x(far[0][3])-x(far[0][0]);
    const sample=(k:number)=>x(far[0][0])+depth*(.28+.44*k);
    if(hits(k=>tone(sample(k),0)<155)<18||hits(k=>tone(sample(k),4*sign)>190)<13||
       hits(k=>tone(sample(k),-2*sign)>190)<12||hits(k=>tone(sample(k),-3*sign)>190)<12)continue;
    const end=point(0);
    changes.set(wall,start===wall.a?{a:start,b:end}:{a:end,b:start});
  }
  return changes.size?walls.map(l=>changes.get(l)??l):walls;
}
