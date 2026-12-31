import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {fitServiceSymbols} from './volume-fittings';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Item=['bidetBowl'|'wcBowl',number[][]];
type Region=Point&{w:number;h:number;fill:number};
type Sample=(u:number,v:number)=>number;
const directions:Point[]=[{x:0,y:1},{x:1,y:0},{x:0,y:-1},{x:-1,y:0}];

function light(s:SheetPixels,x:number,y:number){
  if(x<0||x>=s.width||y<0||y>=s.height)return 255;
  const p=s.pixels[x+y*s.width];
  return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
}

// Scan only small verified toilet rooms. A closed white region is evidence
// of a cavity, never an equipment type on its own. Reject clipped components.
function cavities(s:SheetPixels,x:number,y:number,w:number,h:number){
  const mask=new Uint8Array(w*h),queue=new Int32Array(w*h),out:Region[]=[];
  for(let j=0;j<h;j++)for(let i=0;i<w;i++)if(light(s,x+i,y+j)<180)mask[i+j*w]=1;
  for(let k=0;k<mask.length;k++){
    if(mask[k])continue;
    let n=1,l=w,r=0,t=h,b=0;
    mask[k]=1;
    queue[0]=k;
    for(let i=0;i<n;i++){
      const index=queue[i],u=index%w,v=Math.floor(index/w);
      l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
      if(u>0&&!mask[index-1]){mask[index-1]=1;queue[n++]=index-1;}
      if(u+1<w&&!mask[index+1]){mask[index+1]=1;queue[n++]=index+1;}
      if(v>0&&!mask[index-w]){mask[index-w]=1;queue[n++]=index-w;}
      if(v+1<h&&!mask[index+w]){mask[index+w]=1;queue[n++]=index+w;}
    }
    const a=r-l+1,d=b-t+1;
    if(l&&t&&r<w-1&&b<h-1&&Math.min(a,d)>=6&&Math.max(a,d)<=40&&n>.58*a*d){
      if(out.length>=96)return [];
      out.push({x:x+(l+r)/2,y:y+(t+b)/2,w:a,h:d,fill:n/(a*d)});
    }
  }
  return out;
}

// Local units are measured bowl widths. AB is against the wall, v increases
// towards the rounded nose. Allow less than one pen width of antialiasing.
function frame(s:SheetPixels,x:number,y:number,d:number,{x:a,y:b}:Point){
  const at=(u:number,v:number)=>light(s,Math.round(x+(b*u+a*v)*d),Math.round(y+(b*v-a*u)*d));
  const map=(u:number,v:number)=>[100*(x+.5+(b*u+a*v)*d)/s.width,100*(y+.5+(b*v-a*u)*d)/s.height];
  return {at,ring:[map(-.5,0),map(.5,0),map(.5,1.55),map(-.5,1.55)]};
}

function arc(at:Sample,r:number){
  let ink=0;
  for(let i=0;i<=10;i++){
    const u=Math.cos(i*Math.PI/10),v=Math.sin(i*Math.PI/10);
    if([r-.05,r,r+.05].some(k=>at(k*u,1.04+k*v)<180))ink++;
  }
  return ink;
}

function outside(at:Sample){
  for(const sign of [-1,1]){
    const side=[.14,.3,.49,.68,.86,1].filter(v=>[.455,.5,.545].some(u=>at(sign*u,v)<180));
    if(side.length<5)return false;
  }
  const wall=[-.45,-.3,-.15,0,.15,.3,.45].filter(u=>Math.min(at(u,-.055),at(u,-.105))<135);
  return wall.length>=6&&arc(at,.5)>=10&&[-.22,0,.22].every(u=>at(u,1.71)>205);
}

function toilet(at:Sample){
  // Blank pan with a complete transverse lid edge, distinct hinges and
  // a light strip separating its centre from the supporting wall.
  if(!outside(at)||at(0,.14)<210||at(0,.98)<210)return false;
  for(const side of [-1,1]){
    if(Math.min(at(side*.22,.22),at(side*.27,.22))>150)return false;
    if(at(side*.38,.15)<195||at(side*.3,.83)<200)return false;
  }
  let edge=0;
  for(let i=-4;i<=4;i++)if([.27,.31,.36].some(v=>at(i*.1,v)<175))edge++;
  return edge>=8&&arc(at,.35)<6;
}

function bidet(at:Sample){
  // A second independent contour, two side taps, a centred spout and an
  // isolated drain. Two WCs or two repeated basins do not form this pair.
  if(!outside(at)||arc(at,.35)<9)return false;
  if([.1,.2,.3,.43,.56,.63].filter(v=>at(0,v)<176).length<5)return false;
  if(Math.min(at(0,.96),at(0,1.02),at(0,1.07))>145)return false;
  for(const side of [-1,1]){
    if(Math.min(at(side*.28,.2),at(side*.28,.24))>145)return false;
    if(at(side*.28,.08)<190||at(side*.28,.39)<195)return false;
    if([.85,1.02,1.15].some(v=>at(side*.16,v)<195))return false;
    if([.7,.83,.98].filter(v=>[.315,.355,.395].some(u=>at(side*u,v)<170)).length<2)return false;
  }
  return true;
}

function match(s:SheetPixels,parts:Region[]){
  const pairs:Item[][]=[];
  for(const bowl of parts){
    if(bowl.fill<.85||bowl.fill>.977)continue;
    for(const dir of directions){
      const {x:a,y:b}=dir;
      const span=a?bowl.h:bowl.w,depth=a?bowl.w:bowl.h;
      if(span<10||span>29||depth<1.12*span||depth>1.41*span)continue;
      const d=span*1.16,offset=(depth-1)/2+.425*d;
      const x=bowl.x-a*offset,y=bowl.y-b*offset;
      const pan=frame(s,x,y,d,dir);
      if(!toilet(pan.at))continue;
      for(const other of parts){
        const u=(other.x-x)*b-(other.y-y)*a,v=(other.x-x)*a+(other.y-y)*b;
        const w=a?other.h:other.w,h=a?other.w:other.h;
        if(Math.abs(u)<1.55*d||Math.abs(u)>2.1*d||Math.abs(v-.9*d)>.105*d||
           w<.51*d||w>.72*d||h<.73*d||h>.97*d||other.fill<.63||other.fill>.92)continue;
        const companion=frame(s,x+b*u,y-a*u,d,dir);
        if(!bidet(companion.at))continue;
        pairs.push([['bidetBowl',companion.ring],['wcBowl',pan.ring]]);
        if(pairs.length>1)return [];
      }
    }
  }
  return pairs[0]??[];
}

// Optional fallback for a matching, authorized sheet without a prepared
// vector layer. This never repairs a floor, imports another revision or
// synthesizes an unobserved companion. Admit only complete unambiguous pairs.
export function livePanSymbols(sheet:SheetPixels,level:VolumeLevel):Item[]{
  const {width,height,pixels}=sheet;
  if(level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length||
    !Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
    pixels.length!==width*height||!(Math.abs(width*level.height/(height*level.width)-1)<.01))return [];
  const out:Item[]=[];
  let budget=600_000;
  for(const room of level.rooms){
    if(room.kind!=='room'||room.axis||room.candidate||room.reference||room.inferred||room.learned||
       typeof room.label!=='string'||!room.polygon||room.polygon.length<3||room.polygon.length>96)continue;
    const label=room.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
    if(!/\b(INODORO|WC|TOILETS?|SERVICIOS? SANITARIOS?|SANITAIRES?|TOCADOR)\b/.test(label))continue;
    const poly=room.polygon;
    if(level.fittings?.some(f=>f.ring.some(p=>insideRoom(p,poly))))continue;
    const xs=poly.map(p=>p.x*width/100),ys=poly.map(p=>p.y*height/100);
    const x=Math.floor(Math.min(...xs)),y=Math.floor(Math.min(...ys));
    const w=Math.ceil(Math.max(...xs))-x,h=Math.ceil(Math.max(...ys))-y;
    if(!(w>=24&&h>=24&&w*h<=100_000&&x>=0&&y>=0&&x+w<=width&&y+h<=height))continue;
    budget-=w*h;
    if(budget<0)return [];
    const pair=match(sheet,cavities(sheet,x,y,w,h));
    if(!pair.length)continue;
    if(!pair.every(([,q])=>insideRoom({x:(q[0][0]+q[2][0])/2,y:(q[0][1]+q[2][1])/2},poly)))continue;
    const fit=fitServiceSymbols(level,{version:1,width:level.width,height:level.height,items:pair});
    if(fit!==level&&fit.fittings?.length===2&&fit.fittings.every(f=>f.room===room.label.slice(0,100)))out.push(...pair);
    if(out.length>64)return [];
  }
  return out;
}
