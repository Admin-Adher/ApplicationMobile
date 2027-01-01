import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Measure along the headboard and into the bedroom. Require evidence for
// each piece separately. A rug alone is never evidence for a chair.
export function readingCorner(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {beds,nightstands,consoles,rugs,sliders}=level,{width:w,height:h,pixels}=sheet;
  if(!beds?.length||beds.length>80||!nightstands?.length||!rugs?.length||!consoles?.length||
    !sliders?.length||level.cover||level.purpose||pixels.length!==w*h||w*h>4000000||
    (level.fittings?.length??0)>318||(level.chairs?.length??0)>159)return level;
  const {hypot,abs,floor,cos,sin,PI}=Math;
  for(const bed of beds){
    if(bed.length!==4)continue;
    const [a,b,,d]=bed,ux=(b.x-a.x)*w/3827,uy=(b.y-a.y)*h/3827,k=ux*ux+uy*uy;
    if(k<.55||k>2)continue;
    const dir=Math.sign(ux*(d.y-a.y)*h-uy*(d.x-a.x)*w);
    if(!dir)continue;
    const p=(x:number,y:number)=>({x:a.x+(ux*y-uy*x*dir)*100/w,y:a.y+(uy*y+ux*x*dir)*100/h});
    const rel=(t:Point)=>{
      const x=(t.x-a.x)*w/100,y=(t.y-a.y)*h/100;
      return {x:dir*(ux*y-uy*x)/k,y:(x*ux+y*uy)/k};
    };
    const near=(t:Point,x:number,y:number,tol=2)=>hypot(rel(t).x-x,rel(t).y-y)<tol;
    const box=(x:number,y:number,r:number,s:number)=>[p(x,y),p(x,s),p(r,s),p(r,y)];
    if(!near(d,47.4,0)||!sliders.some(t=>near(t.a,97,86)&&near(t.b,-2,86))||
      !rugs.some(q=>q.length===4&&near(q[0],10.6,72.6)&&near(q[2],44,44))||
      !box(-2,-30,98,86).every(t=>t.x>0&&t.x<100&&t.y>0&&t.y<100))continue;
    const ink=(x:number,y:number)=>{
      const q=p(x,y),v=pixels[floor(q.y*h/100)*w+floor(q.x*w/100)];
      return (v>>>24)<230?0:255-(v&255);
    };
    const stroke=(x:number,y:number,r:number,s:number,threshold=13)=>{
      const dx=r-x,dy=s-y,l=hypot(dx,dy);
      let n=0;
      for(let j=0;j<32;j++){
        const f=(j+.5)/32;
        if([-.95,0,.95].some(i=>ink(x+dx*f-i*dy/l,y+dy*f+i*dx/l)>=threshold))n++;
      }
      return n;
    };
    const disc=(x:number,y:number)=>{
      let hits=0;
      for(let j=0;j<24;j++){
        const ang=2*PI*j/24;
        if([2.4,3.2,3.9].some(t=>ink(x+t*cos(ang),y+t*sin(ang))>91))hits++;
      }
      return hits>=20;
    };
    const tops=[...level.bedsideShelves??[]],lights=[...level.bedsideLights??[]];
    const desks=[...consoles],deskLights=[...level.deskLights??[]],chairs=[...level.chairs??[]];
    const fittings=[...level.fittings??[]];
    const busy=(x:number,y:number,r:number,s:number)=>[...level.armchairs??[],...chairs,
      ...level.wardrobes??[],...level.benches??[],...fittings.map(f=>f.ring)].some(q=>q.some(t=>{
        const u=rel(t);return u.x>x&&u.x<r&&u.y>y&&u.y<s;
      }));
    let changed=false;
    let walls=level.structuralWalls;
    for(const [start,end,bulb,base] of [[-25,-3.4,-12.4,-16],[41.4,73.6,49.1,43.3]]){
      if(!nightstands.some(q=>q.length===4&&near(q[0],0,base)&&near(q[2],10,base+10))||
        [...tops,...lights].some(q=>q.some(t=>{const u=rel(t);return abs(u.x-5)<7&&u.y>=start-1&&u.y<=end+1;}))||
        stroke(10.1,start+2,10.1,end-2)<28||stroke(1,start,8,start)<22||
        stroke(1,end,8,end)<22||!disc(5.3,bulb))continue;
      tops.push(box(0,start,10.15,end));
      lights.push(box(1.3,bulb-4,9.3,bulb+4));changed=true;
    }
    const desk=desks.findIndex(q=>q.length===4&&near(q[0],95.2,-28)&&near(q[2],83,41));
    if(desk>=0&&stroke(83,-27,83,64)>=30&&stroke(94,-27,94,64)>=29&&
      stroke(80,64.3,95,64.3,58)>=27&&stroke(79.4,65,79.4,75,58)>=27&&
      stroke(80,75,95,75,58)>=27&&disc(88.5,46.2)&&
      !deskLights.some(q=>q.some(t=>near(t,88.5,46,9)))&&!busy(70,50,96,76)){
      // Two strokes across the short return indicate three sections.
      // Keep them separate from the long writing surface.
      const split=desks.length<=97&&[84,89.5].every(x=>stroke(x,67,x,72.5,120)>=26)&&
        [87,92].every(x=>stroke(x,67,x,72.5,80)<8);
      const rear=walls?.find(t=>near(t.a,98.2,-29,.75)&&near(t.b,98.2,87,.75)&&
        t.widthPct&&abs(t.widthPct*w/100/Math.sqrt(k)-6)<.5);
      let back=95.2,start=-28;
      if(rear&&split&&stroke(94,-27,94,63,59)>26){
        const edge=rel(rear.a).x+rear.widthPct!*w/200/Math.sqrt(k);
        back=93.9;start=rel(rear.a).y;
        walls=walls!.map(t=>t===rear?{...t,a:p((edge+back)/2,start),b:p((edge+back)/2,rel(t.b).y),
          widthPct:(edge-back)*Math.sqrt(k)*100/w}:t);
      }
      desks[desk]=box(back,start,83,64);
      const stops=split?[back,89.5,84,79.4]:[back,79.4];
      // Set the interior faces back slightly so the joint stays legible
      // when the cutaway is viewed from above.
      for(let i=1;i<stops.length;i++){
        const a=stops[i-1]-(i>1 ? .25 : 0),b=stops[i]+(i<stops.length-1 ? .25 : 0);
        desks.push(box(a,64,b,75.1));
      }
      deskLights.push(box(92.5,42.2,84.5,50.2));
      if(stroke(82.5,52.4,75,53.1)>=22&&stroke(75,61,82.5,61.8)>=22&&stroke(73.1,54.2,73.1,60)>=20)
        chairs.push([p(72,52),p(82.8,52),p(82.8,62.2),p(72,62.2)]);
      changed=true;
    }
    if(!busy(11,47,37,74)&&stroke(34.2,56.4,21.8,72.5)>=28&&stroke(24.9,49.2,12.6,65.3)>=28&&
      stroke(34.2,56.4,24.9,49.2)>=26&&stroke(21.8,72.5,12.6,65.3)>=25){
      fittings.push({kind:'paddedSeat',room:'',ring:[p(34.2,56.4),p(24.9,49.2),p(12.6,65.3),p(21.8,72.5)]});
      changed=true;
    }
    if(changed)return {...level,structuralWalls:walls,consoles:desks,deskLights,chairs,fittings,bedsideShelves:tops,bedsideLights:lights};
  }
  return level;
}
