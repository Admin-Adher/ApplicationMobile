import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {fitServiceSymbols} from './volume-fittings';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Item=['wcBowl',number[][]];
type Part=Point & {w:number;h:number;fill:number};
function light(s:SheetPixels,x:number,y:number){
  if(x<0||y<0||x>=s.width||y>=s.height)return 255;
  const p=s.pixels[x+y*s.width];
  return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
}

// Only enclosed paper within the room's search window can be the pan.
// Keep smaller regions too, to reject a possible adjacent basin or bidet.
function parts(sheet:SheetPixels,x:number,y:number,w:number,h:number){
  const marks=new Uint8Array(w*h),queue=new Int32Array(w*h),out:Part[]=[];
  for(let j=0;j<h;j++)for(let i=0;i<w;i++)marks[i+w*j]=Number(light(sheet,x+i,y+j)<175);
  const push=(k:number,n:number)=>{
    if(!marks[k]){marks[k]=1;queue[n++]=k;}
    return n;
  };
  for(let k=0;k<marks.length;k++){
    if(marks[k])continue;
    let n=push(k,0),l=w,r=-1,t=h,b=-1;
    for(let i=0;i<n;i++){
      const pos=queue[i],u=pos%w,v=Math.floor(pos/w);
      l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
      if(u)n=push(pos-1,n);
      if(u+1<w)n=push(pos+1,n);
      if(v)n=push(pos-w,n);
      if(v+1<h)n=push(pos+w,n);
    }
    const a=r-l+1,d=b-t+1;
    if(!l||!t||r===w-1||b===h-1||Math.min(a,d)<6||Math.max(a,d)>40)continue;
    out.push({x:x+(l+r)/2,y:y+(t+b)/2,w:a,h:d,fill:n/(a*d)});
    if(out.length>80)return [];
  }
  return out;
}

// Local v runs from the lid seam to the nose. A compact drawing may
// leave only one pixel of light between the hinge pair and the wall.
function match(s:SheetPixels,parts:Part[],walls:NonNullable<VolumeLevel['structuralWalls']>){
  let found:Item|undefined;
  for(const p of parts){
    const span=Math.min(p.w,p.h),depth=Math.max(p.w,p.h);
    if(span<10||span>28||depth<1.14*span||depth>1.4*span||p.fill<.84||p.fill>.963)continue;
    for(const dir of [-1,1]){
      const a=p.w>p.h?dir:0,b=p.w>p.h?0:dir;
      const x=p.x-a*(depth+1)/2,y=p.y-b*(depth+1)/2;
      const at=(u:number,v:number)=>light(s,Math.round(x+u*b+v*a),Math.round(y+v*b-u*a));
      const radius=(span+1)/2,len=depth+1;
      // A drain, tap or second inner rim contradicts the blank lid.
      let clear=true;
      for(let v=2;v<.8*len&&clear;v++)for(let u=-Math.floor(span*.29);u<=span*.29;u++)
        if(at(u,v)<195){clear=false;break;}
      if(!clear)continue;
      if([-.2,0,.2].some(t=>at(t*span,len+2)<205))continue;
      // A full straight transverse stroke with two separate hinges.
      const offsets=[-.4,-.3,-.2,-.1,0,.1,.2,.3,.4].map(t=>t*span);
      if(offsets.filter(u=>at(u,0)<150).length<8||at(0,-1)<185)continue;
      if([-1,1].some(sign=>Math.min(at(sign*span*.23,-1),at(sign*span*.28,-1))>112||
        at(sign*span*.44,-1)<135))continue;
      // Both straight sides must turn into one continuous semicircle.
      let arc=0;
      for(let i=0;i<=12;i++){
        const angle=i*Math.PI/12;
        if([-.7,0,.7].some(d=>at((radius+d)*Math.cos(angle),
          len-radius+(radius+d)*Math.sin(angle))<168))arc++;
      }
      if(arc<12||[-1,1].some(sign=>[.15,.32,.49].some(v=>
        ![-.7,0,.7].some(d=>at(sign*(radius+d),v*len)<168))))continue;
      let back=2;
      while(back<=span*.55&&offsets.filter(u=>at(u,-back)<140).length<8)back++;
      if(back>span*.55)continue;
      const u=(q:Point)=>b*(q.x*s.width/100-x-.5)-a*(q.y*s.height/100-y-.5);
      const v=(q:Point)=>a*(q.x*s.width/100-x-.5)+b*(q.y*s.height/100-y-.5);
      if(!walls.some(line=>Math.abs(v(line.a)-v(line.b))<.2&&Math.abs(v(line.a)+back)<span*.65&&
        Math.min(u(line.a),u(line.b))<=-span*.4&&Math.max(u(line.a),u(line.b))>=span*.4))continue;
      if(parts.some(q=>q!==p&&Math.abs((q.x-x)*b-(q.y-y)*a)<2.65*span&&
        Math.abs((q.x-p.x)*a+(q.y-p.y)*b)<.32*span&&Math.min(q.w,q.h)>.5*span))continue;
      const point=(u:number,v:number)=>[(x+.5+u*b+v*a)*100/s.width,(y+.5+v*b-u*a)*100/s.height];
      if(found)return;
      found=['wcBowl',[point(-radius,1-back),point(radius,1-back),point(radius,len),point(-radius,len)]];
    }
  }
  return found;
}

export function singlePanSymbols(sheet:SheetPixels,level:VolumeLevel):Item[]{
  const {width,height,pixels}=sheet,walls=level.structuralWalls;
  if(level.purpose==='ceiling'||!walls?.length||walls.length>1600||!level.footprints?.length||
    !Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
    pixels.length!==width*height||!(Math.abs(width*level.height/(height*level.width)-1)<.01))return [];
  const out:Item[]=[];
  let budget=600_000;
  for(const room of level.rooms){
    const poly=room.polygon;
    if(room.kind!=='room'||room.axis||room.candidate||room.reference||room.inferred||room.learned||
       typeof room.label!=='string'||!poly||poly.length<3||poly.length>96||
       !/\b(INODORO|WC|TOILETS?|SERVICIOS? SANITARIOS?|SANITAIRES?|TOCADOR)\b/i.test(room.label))continue;
    if(level.fittings?.some(f=>f.room===room.label||f.ring.some(p=>insideRoom(p,poly))))continue;
    const xs=poly.map(p=>p.x*width/100),ys=poly.map(p=>p.y*height/100);
    const x=Math.floor(Math.min(...xs)),y=Math.floor(Math.min(...ys));
    const w=Math.ceil(Math.max(...xs))-x,h=Math.ceil(Math.max(...ys))-y;
    if(!(w>=24&&h>=24&&w*h<=100_000&&x>=0&&y>=0&&x+w<=width&&y+h<=height))continue;
    budget-=w*h;
    if(budget<0)return [];
    const item=match(sheet,parts(sheet,x,y,w,h),walls);
    if(!item)continue;
    const fit=fitServiceSymbols(level,{version:1,width:level.width,height:level.height,items:[item]});
    if(fit!==level&&fit.fittings?.length===1&&fit.fittings[0].room===room.label.slice(0,100))out.push(item);
    if(out.length>64)return [];
  }
  return out;
}

