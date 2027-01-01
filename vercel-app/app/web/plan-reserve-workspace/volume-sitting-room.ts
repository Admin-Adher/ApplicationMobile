import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {sofaGroups} from './volume-sofa-groups';

export type SittingPiece={kind:'seat'|'end'|'bench'|'pebble'|'round'|'standingLamp'|'tableLamp';ring:Point[]};

// Register the small symbols in a local frame from the *inside* return
// of an already matched sectional. Do not extrapolate past missing lines.
export function sittingRoom(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {sofas,armchairs,lowTables}=level,{width:w,height:h,pixels}=sheet;
  if(level.sittingPieces||!sofas?.length||sofas.length>64||!armchairs?.length||armchairs.length>100||
    !lowTables?.length||level.cover||level.purpose||pixels.length!==w*h||w*h>4000000)return level;
  const items:SittingPiece[]=[],rugs=[...level.rugs??[]];
  const {hypot,abs,cos,sin,PI}=Math;
  for(const {main,side} of sofaGroups(sofas)){
    if(!side||main.length!==4)continue;
    const [a,b,,d]=main,u=(b.x-a.x)*w/7620,v=(b.y-a.y)*h/7620;
    const sign=Math.sign(u*(d.y-a.y)*h-v*(d.x-a.x)*w);
    if(!sign||abs(hypot(u,v)-1)>.25)continue;
    const p=(x:number,y:number)=>({x:a.x+(u*x-sign*v*y)*100/w,y:a.y+(v*x+sign*u*y)*100/h});
    const rect=(x:number,y:number,r:number,s:number)=>[p(x,y),p(r,y),p(r,s),p(x,s)];
    const near=(q:Point,t:Point,r=2)=>hypot((q.x-t.x)*w,(q.y-t.y)*h)<r*100;
    const center=(q:Point[])=>({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
    if(!near(d,p(0,19.5))||!near(side[2],p(19,56))||
      !lowTables.some(q=>q.length===4&&near(center(q),p(52,41),3))||
      !rect(-9,-5,110,94).every(t=>t.x>0&&t.x<100&&t.y>0&&t.y<100))continue;
    const ink=(x:number,y:number)=>{
      const t=p(x,y),n=pixels[Math.floor(t.y*h/100)*w+Math.floor(t.x*w/100)];
      return (n>>>24)>230?255-(n&255):0;
    };
    const probes=[-1.25,-.6,0,.6,1.25];
    function stroke(x:number,y:number,r:number,s:number){
      const dx=r-x,dy=s-y,l=hypot(dx,dy);
      let count=0;
      for(let i=0;i<32;i++){
        const f=(i+.5)/32;
        if(probes.some(j=>ink(x+f*dx-j*dy/l,y+f*dy+j*dx/l)>=12))count++;
      }
      return count>=24;
    }
    const outline=(x:number,y:number,r:number,s:number)=>stroke(x,y,r,y)&&stroke(r,y,r,s)&&stroke(r,s,x,s)&&stroke(x,s,x,y);
    function circle(x:number,y:number,r:number,threshold:number){
      let hits=0;
      for(let i=0;i<24;i++){
        const t=i*PI/12;
        if(probes.some(j=>ink(x+(r+j)*cos(t),y+(r+j)*sin(t))>=threshold))hits++;
      }
      return hits>=21;
    }
    const pair=[23.35,54.7].map(x=>armchairs.find(q=>q.length===4&&near(center(q),p(x+8.1,70.6))&&
      near(q[0],p(x,79.8))&&near(q[2],p(x+16.3,61.3))&&outline(x,61.3,x+16.3,79.8)));
    if(!pair[0]||!pair[1])continue;
    for(const ring of [pair[0],pair[1]])items.push({kind:'seat',ring});
    const free=(q:Point[])=>![...level.sideTables??[],...level.consoles??[],...level.benches??[],
      ...level.fittings?.map(t=>t.ring)??[]].some(t=>t.length===4&&near(center(t),center(q),6));
    const add=(kind:SittingPiece['kind'],ring:Point[])=>{if(free(ring))items.push({kind,ring});};
    for(const bottom of [85.2,90.5]){
      if(!outline(-5.7,-2.7,105.5,bottom))continue;
      const rug=rect(-5.7,-2.7,105.5,bottom);
      if(!rugs.some(t=>t.length===4&&near(center(t),center(rug),6)))rugs.push(rug);
      break;
    }
    if(outline(78.4,3.3,87.65,17.1))add('end',rect(78.4,3.3,87.65,17.1));
    if(outline(91.6,34.3,101.5,58.4))add('bench',rect(91.6,34.3,101.5,58.4));
    if(stroke(47.2,60,43.6,63)&&stroke(43.6,63,41.1,69.5)&&stroke(53.1,69.5,50.7,63)&&
      stroke(50.7,63,47.2,60)&&stroke(42,71.2,52,71.2))add('pebble',rect(41,59.7,53.2,71.8));
    if(circle(47.62,77.25,4.55,96))add('standingLamp',rect(42.4,72.05,52.8,82.45));
    const table=rect(0,58.8,19.5,78.3);
    if(circle(9.7,68.55,9.76,12)&&free(table)){
      items.push({kind:'round',ring:table});
      if(circle(9.7,68.55,4,96))items.push({kind:'tableLamp',ring:rect(5.2,64.05,14.2,73.05)});
    }
  }
  return items.length?{...level,rugs,sittingPieces:items}:level;
}
