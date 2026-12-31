import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { contours } from './volume-seat-dining';

// Call only for a verified corner sofa and its low table. Measure closed
// regions on the original sheet to avoid opening thin oblique strokes.
export function loungeArmchairs(sheet:SheetPixels,table:Point[],allowed:(q:Point[])=>boolean){
  const {width:w,height:h,pixels}=sheet;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const [a,b,c,d]=table.map(px);
  const span=Math.hypot(b.x-a.x,b.y-a.y),depth=Math.hypot(d.x-a.x,d.y-a.y);
  if(!(span>=24&&span<=108&&depth>0))return [];
  const u=(b.x-a.x)/span,v=(b.y-a.y)/span,r=(d.x-a.x)/depth,s=(d.y-a.y)/depth;
  const x=(c.x+d.x)/2,y=(c.y+d.y)/2;
  const at=(i:number,j:number)=>({x:x+i*u+j*r,y:y+i*v+j*s});
  const corners=[at(-span,0),at(span,0),at(-span,1.4*span),at(span,1.4*span)];
  const xs=corners.map(p=>p.x),ys=corners.map(p=>p.y);
  const bounds={left:Math.max(0,Math.floor(Math.min(...xs))),top:Math.max(0,Math.floor(Math.min(...ys))),
    right:Math.min(w,Math.ceil(Math.max(...xs))),bottom:Math.min(h,Math.ceil(Math.max(...ys)))};
  const ink=(i:number,j:number)=>{
    if(i<0||j<0||i>=w||j>=h)return false;
    const z=pixels[j*w+i];
    return (z&255)+(z>>>8&255)+(z>>>16&255)<=226*3;
  };
  const parts=contours(bounds,ink).filter(p=>p.fill>.52&&Math.max(p.w,p.h)<1.36*Math.min(p.w,p.h))
    .map(p=>({x:(p.x-x)*u+(p.y-y)*v,y:(p.x-x)*r+(p.y-y)*s,size:p.side,fill:p.fill}));
  if(parts.length>40)return [];
  const seats=parts.filter(p=>Math.abs(p.x)<.72*span&&p.y>.34*span&&p.y<span&&
    p.size>.24*span&&p.size<.45*span&&p.fill>.6).sort((a,b)=>a.x-b.x);
  const pairs:Point[][][]=[];
  for(const left of seats)for(const right of seats){
    const len=(left.size+right.size)/2,dx=right.x-left.x;
    if(left.x>=0||right.x<=0||Math.abs(left.y-right.y)>.11*len||Math.abs(left.size-right.size)>.11*len||
      dx<2.1*len||dx>2.65*len||Math.abs(left.x+right.x)>.38*span)continue;
    // The smaller object between them is only a spacing cue. It may
    // represent a fixture and is deliberately never emitted as furniture.
    if(!parts.some(p=>Math.abs(p.x-(left.x+right.x)/2)<.15*len&&
      p.size>.58*len&&p.size<.79*len&&p.fill<.87&&left.y-p.y>.08*len&&left.y-p.y<.36*len))continue;
    const pair:Point[][]=[];
    for(const seat of [left,right]){
      const pos=(i:number,j:number)=>at(seat.x+i*seat.size,seat.y+j*seat.size);
      const read=(i:number,j:number)=>{
        const p=pos(i,j);
        return ink(Math.floor(p.x),Math.floor(p.y));
      };
      let arms=0,front=0,back=0,clear=0;
      for(let k=-8;k<=8;k++){
        const t=k*.047;
        for(const sign of [-1,1])if([.48,.54,.60].some(i=>read(sign*i,t)))arms++;
        if([.52,.58,.64].some(j=>read(t,-j)))front++;
        if(read(t,.65)&&[.72,.78,.84].some(j=>read(t,j)))back++;
        if(!read(t,.24)&&!read(-.27,t)&&!read(.27,t))clear++;
      }
      if(arms<30||front<14||back<13||clear<15)break;
      const corner=(i:number,j:number)=>{
        const p=pos(i,j);
        return {x:p.x*100/w,y:p.y*100/h};
      };
      const box=[corner(-.61,.80),corner(.61,.80),corner(.61,-.60),corner(-.61,-.60)];
      if(!allowed(box))break;
      pair.push(box);
    }
    if(pair.length===2)pairs.push(pair);
  }
  return pairs.length===1?pairs[0]:[];
}
