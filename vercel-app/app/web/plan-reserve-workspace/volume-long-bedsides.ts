import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {insideRoom} from './volume-geometry';

// A short drawer unit may occupy just the lamp end of a much longer
// hatched top. Measure the return after all the bedroom passes have run.
// The search frame is the cabinet, with positive y pointing away from the bed.
export function longBedsides(sheet:SheetPixels,level:VolumeLevel,confirmed?:(top:Point[])=>boolean):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  const {nightstands,beds,bedsideLights,footprints}=level;
  if(!nightstands?.length||!beds?.length||!bedsideLights?.length||!footprints?.length||
    level.purpose||level.cover||nightstands.length>100||beds.length>100||bedsideLights.length>100||
    (level.bedsideShelves?.length??0)>100||w*h!==pixels.length||w*h>6e6)return level;
  const {min,max,hypot,abs,floor}=Math;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const uprights=[level.structuralWalls,level.doors,level.sliders,level.passages,level.openings,level.rails,
    level.thresholds,level.slidingAccess,level.panelTracks,level.halls,level.sideAccess,level.suiteAccess,
    level.swingPairs,level.posts,level.jambs].flatMap(a=>a??[]);
  const occupied=[beds,level.wardrobes,level.consoles,level.armchairs,level.chairs,level.benches,level.rugs,
    level.bayCabinets,level.tables,level.lowTables,level.sofas,level.stairs,level.serviceVoids,
    level.fittings?.map(t=>t.ring),level.sittingPieces?.map(t=>t.ring)].flatMap(g=>g??[]);
  if(uprights.length>1600||occupied.length>1400)return level;
  const stands=nightstands.slice(),tops=[...level.bedsideShelves??[]];
  let changed=false;
  for(const [index,base] of nightstands.entries()){
    if(base.length!==4)continue;
    const [a,b,c,d]=base.map(px);
    const depth=hypot(d.x-a.x,d.y-a.y),span=hypot(b.x-a.x,b.y-a.y);
    if(!(depth>=7&&depth<=52&&span>.66*depth&&span<2.1*depth))continue;
    const ux=(d.x-a.x)/depth,uy=(d.y-a.y)/depth,vx=(b.x-a.x)/span,vy=(b.y-a.y)/span;
    if(abs(ux*vy-uy*vx)<.998||hypot(b.x+d.x-a.x-c.x,b.y+d.y-a.y-c.y)>.05*depth)continue;
    const local=(t:Point)=>{
      const p=px(t),x=p.x-a.x,y=p.y-a.y;
      return {x:x*ux+y*uy,y:x*vx+y*vy};
    };
    const nearby=beds.filter(q=>{
      if(q.length!==4)return false;
      const [m,n,,f]=q.map(local);
      return abs(m.x)<.45*depth&&abs(n.x)<.45*depth&&f.x-m.x>2.7*depth&&
        abs(m.y-n.y)>2.1*depth&&min(abs(max(m.y,n.y)),abs(min(m.y,n.y)-span))<.6*depth;
    });
    if(nearby.length!==1)continue;
    const [m,n]=nearby[0].map(local),reverse=m.y+n.y>span;
    const point=(x:number,t:number)=>{
      const y=reverse?span-t:t;
      return {x:(a.x+ux*x+vx*y)*100/w,y:(a.y+uy*x+vy*y)*100/h};
    };
    const lamps=bedsideLights.filter(q=>q.length===4&&insideRoom({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},base));
    if(lamps.length!==1||tops.some(q=>insideRoom(point(depth/2,span/2),q)))continue;
    const ink=(x:number,y:number)=>{
      const p=point(x,y),i=floor(p.x*w/100),j=floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const z=pixels[j*w+i];
      return z>>>24>220?255-max(z&255,z>>>8&255,z>>>16&255):0;
    };
    const mean=(fn:(f:number)=>number,count=16)=>{
      let sum=0;for(let i=0;i<count;i++)sum+=fn((i+.5)/count);return sum/count;
    };
    // A transverse end must close the hatched band, then clear it. A
    // dimension or a section running across the room cannot serve as a cap.
    let end=0,score=0;
    for(let t=span+1.25*depth;t<=span+5.25*depth;t+=.25){
      const cross=(y:number)=>mean(f=>min(95,ink((.13+.55*f)*depth,y)));
      const strength=cross(t);
      if(strength<41||cross(t+2)>20||cross(t+3)>20||
         mean(f=>ink((1.28+f*.42)*depth,t))>37)continue;
      if(strength>score){score=strength;end=t;}
    }
    if(!end)continue;
    const reach=end-span,run=(f:number)=>span+(.04+.87*f)*reach;
    // Prefer the first continuous ridge over the parallel edge of a rug.
    let face=0,best=0;
    for(let x=.78*depth;x<1.17*depth;x+=.25){
      const s=mean(f=>min(91,ink(x,run(f))),36);
      if(s>best&&mean(f=>ink(x,run(f))>23?1:0,36)>.82){face=x;best=s;}
      if(best>43&&s<best*.74)break;
    }
    if(best<39||mean(f=>ink(face,end+1.6+f*2.2))>24)continue;
    // Repeated sloping strokes inside the front and back edges. Require
    // dark and clear bands at more than one place, allowing mirrored symbols.
    const hatch=(sign:number,threshold:number)=>{
      let peaks=0,last=-depth;
      for(let y=span+.38*depth;y<end-.38*depth;y+=.4){
        const stripe=(t:number)=>mean(f=>min(90,ink(face*(.44+(f-.5)*.35),t+sign*(f-.5)*face*.7)),10);
        if(y-last>.37*depth&&stripe(y)>max(threshold,threshold*.39+(stripe(y-2)+stripe(y+2))/2)){peaks++;last=y;}
      }
      return peaks>=2;
    };
    const clear=hatch(1,31)||hatch(-1,31);
    // Faint ink still needs repeated diagonal peaks, a measured cap and
    // an unambiguous full-length match from a different reviewed drawing.
    if(!clear&&(!confirmed||(!hatch(1,18)&&!hatch(-1,18))))continue;
    const overlaps=(q:Point[],pad=0)=>{
      const pts=q.map(local),xs=pts.map(p=>p.x),ys=pts.map(p=>reverse?span-p.y:p.y);
      return max(...xs)+pad>.08*depth&&min(...xs)-pad<face-.03*depth&&
        max(...ys)+pad>span+.02*depth&&min(...ys)-pad<end-.02*depth;
    };
    if(uprights.some(wall=>overlaps([wall.a,wall.b],('widthPct' in wall&&typeof wall.widthPct==='number'?wall.widthPct:0)*w/200))||
      [...occupied,...tops,...stands,...bedsideLights].some(q=>overlaps(q)))continue;
    const top=[point(face,0),point(face,end),point(0,end),point(0,0)];
    if(!top.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100&&footprints.reduce((odd,r)=>insideRoom(p,r)!==odd,false))||
      !lamps[0].every(p=>insideRoom(p,top))||(confirmed&&!confirmed(top)))continue;
    // Keep the drawer and lamp together. The top's first side faces the room.
    stands[index]=[point(0,0),point(0,span),point(face,span),point(face,0)];
    tops.push(top);changed=true;
  }
  return changed?{...level,nightstands:stands,bedsideShelves:tops}:level;
}
