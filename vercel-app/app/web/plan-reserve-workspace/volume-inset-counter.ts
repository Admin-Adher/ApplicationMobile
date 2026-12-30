import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { insideRoom } from './volume-geometry';

const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// Only an observed pair inside a three-sided recess can use a measured
// countertop. Derive its depth from the continuous lip, not the sink size.
export function insetCounter(sheet:SheetPixels,level:VolumeLevel):Point[][]{
  const {width:w,height:h,pixels}=sheet;
  const walls=level.structuralWalls??[],sinks=level.basins??[],rings=level.footprints??[];
  const entries=[level.doors,level.passages,level.halls,level.openings,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.thresholds,level.sliders].flatMap(a=>a??[]);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||Math.max(w,h)>2400||
    w*h>4e6||pixels.length!==w*h||sinks.length<2||sinks.length>96||walls.length>512||entries.length>512||
    !rings.length||rings.length>128||rings.reduce((n,r)=>n+r.length,0)>4096||
    sinks.some(q=>q.length!==4||!q.every(valid))||rings.some(q=>q.length<3||!q.every(valid))||
    [...walls,...entries].some(l=>!valid(l.a)||!valid(l.b)))return [];
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const lines=walls.map(l=>[px(l.a),px(l.b)]),marks=sinks.map(q=>q.map(px));
  const access=entries.map(l=>[px(l.a),px(l.b)]);
  const used=new Set<Point[]>(),tops:Point[][]=[];
  let probes=0;
  for(const [a,b] of lines){
    const len=distance(a,b);
    if(len<38)continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const x=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const normal=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    for(const sign of [-1,1]){
      const y=(p:Point)=>normal(p)*sign;
      const at=(s:number,t:number)=>({x:(a.x+s*u-t*v*sign)*100/w,y:(a.y+s*v+t*u*sign)*100/h});
      const tone=(s:number,t:number)=>{
        const i=Math.floor(a.x+s*u-t*v*sign),j=Math.floor(a.y+s*v+t*u*sign);
        if(i<0||j<0||i>=w||j>=h)return 255;
        const c=pixels[j*w+i];
        return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const candidates=marks.filter(q=>!used.has(q)&&q.every(p=>x(p)>0&&x(p)<len)&&
        Math.abs(y(q[0])-y(q[1]))<1&&y(q[0])>3&&y(q[0])<10&&y(q[3])-y(q[0])>5)
        .map(q=>({q,s:x(mid(q[0],q[2])),t:y(mid(q[0],q[2]))})).sort((p,q)=>p.s-q.s);
      for(let j=1;j<candidates.length;j++){
        const p=candidates[j-1],q=candidates[j];
        if(used.has(p.q)||q.s-p.s<16||q.s-p.s>26||Math.abs(q.t-p.t)>1)continue;
        if(++probes>64)return [];
        const ends=lines.filter(([c,d])=>Math.abs(x(c)-x(d))<1.6&&
          Math.min(y(c),y(d))<=1&&Math.max(y(c),y(d))>=20)
          .map(([c,d])=>x(c)-y(c)*(x(d)-x(c))/(y(d)-y(c)))
          .filter(s=>s>=-1&&s<=len+1&&s>p.s-22&&s<q.s+22);
        if(ends.length!==2)continue;
        const left=Math.min(...ends),right=Math.max(...ends);
        if(left>p.s-11||right<q.s+11)continue;
        const average=(p.t+q.t)/2;
        let front=0,best=0,ties=0;
        for(let t=average+4.75;t<=average+8;t+=.25){
          let dark=0,clear=0;
          for(let k=1;k<=40;k++){
            const s=left+2+(right-left-4)*k/41;
            if(tone(s,t)<160)dark++;
            if(tone(s,t+2)>185)clear++;
          }
          if(dark<36||clear<30)continue;
          if(dark+clear>best){best=dark+clear;front=t;ties=1;}
          else if(dark+clear===best&&t-front<1.5)front+=(t-front)/++ties;
        }
        if(!front||![p.q,q.q].every(r=>r.every(m=>x(m)>left&&x(m)<right&&y(m)>0&&y(m)<front)))continue;
        const crosses=([c,d]:Point[])=>Math.min(x(c),x(d))<right-1&&Math.max(x(c),x(d))>left+1&&
          Math.min(y(c),y(d))<front-.5&&Math.max(y(c),y(d))>1;
        if(access.some(crosses)||lines.some(crosses))continue;
        // Look for repeated oblique strokes between the bowls and at the
        // free ends. A shelf edge, door leaf or two isolated rims cannot
        // justify filling the entire recess.
        const zones=[(left+p.s-6)/2,(q.s+p.s)/2,(right+q.s+6)/2];
        const hatched=[-.4,.4].some(slope=>zones.filter(s=>{
          let first=0;
          for(let t=average-2.5;t<=front-1.6;t+=.25){
            let hit=0;
            for(let k=-2;k<=2;k++){
              const z=t+k*slope;
              if(tone(s+k,z)<176&&Math.max(tone(s+k,z-1.5),tone(s+k,z+1.5))>190)hit++;
            }
            if(hit<4)continue;
            if(!first)first=t;
            else if(t-first>=2.5)return true;
          }
          return false;
        }).length>=2);
        if(!hatched)continue;
        let support=0;
        for(let i=1;i<=24;i++){
          const s=left+(right-left)*i/25,t=front*i/25;
          if([-1,0,1].some(k=>tone(s,k)<160)&&[-1,0,1].some(k=>tone(left+k,t)<160)&&
             [-1,0,1].some(k=>tone(right+k,t)<160))support++;
        }
        if(support<20)continue;
        const inside=(p:Point)=>rings.reduce((hit,ring)=>hit!==insideRoom(p,ring),false);
        const top=[at(left,0),at(right,0),at(right,front),at(left,front)];
        if(!top.every(valid)||!top.every(p=>inside(mid(p,at((left+right)/2,front/2))))||
           rings.some(r=>r.some(v=>insideRoom(v,top)))||
           sinks.filter(r=>insideRoom(mid(r[0],r[2]),top)).length!==2)continue;
        tops.push(top);used.add(p.q);used.add(q.q);
      }
    }
  }
  return tops;
}

// Orient in sheet pixels; percentages alone distort angles on a wide page.
export function alignedBasins(basins:Point[][],tops:Point[][],sheet:Pick<SheetPixels,'width'|'height'>){
  const {width:w,height:h}=sheet;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  return basins.map(q=>{
    if(q.length!==4)return q;
    const center=mid(q[0],q[2]),top=tops.find(t=>t.length===4&&q.every(p=>insideRoom(p,t)));
    if(!top)return q;
    const [a,b,,d]=top.map(px),[p,r,,s]=q.map(px);
    const u=Math.sign((b.x-a.x)*(r.x-p.x)+(b.y-a.y)*(r.y-p.y))*distance(p,r)/distance(a,b)/2;
    const v=distance(p,s)/distance(a,d)/2;
    const at=(x:number,y:number)=>({x:center.x+((b.x-a.x)*u*x+(d.x-a.x)*v*y)*100/w,
      y:center.y+((b.y-a.y)*u*x+(d.y-a.y)*v*y)*100/h});
    return [at(-1,-1),at(1,-1),at(1,1),at(-1,1)];
  });
}
