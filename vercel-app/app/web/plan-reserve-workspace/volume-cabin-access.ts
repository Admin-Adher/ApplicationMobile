import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

// In a compact washroom two opposing leaves swing away from the vanity.
// Use the existing shower return for gauge, never the section through the aisle.
export function cabinAccess(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,fittings}=level;
  if(!walls?.length||walls.length>600||!fittings?.length||fittings.length>320||
    w*h!==pixels.length||w*h>4000000||level.purpose)return level;
  const {abs,min,max}=Math;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  for(const vanity of fittings){
    if(vanity.kind!=='vanitySingle'||vanity.ring.length!==4)continue;
    const [,q,o]=vanity.ring.map(px),dx=(q.x-o.x)/12,dy=(q.y-o.y)/12,d=dx*dx+dy*dy;
    if(!(d>.5&&d<5))continue;
    const local=(p:Point)=>{
      const r=px(p),u=r.x-o.x,v=r.y-o.y;
      return {x:(u*dx+v*dy)/d,y:(v*dx-u*dy)/d};
    };
    const point=(x:number,y:number)=>({x:(o.x+dx*x-dy*y)*100/w,y:(o.y+dy*x+dx*y)*100/h});
    const length=local(vanity.ring[3]).y;
    if(!(length>28&&length<32))continue;
    const shower=fittings.find(f=>f.kind==='shower'&&f.ring.length===4&&
      abs(local(f.ring[1]).x+3)<1.5&&abs(local(f.ring[1]).y+4)<1.5);
    if(!shower||!fittings.some(f=>f.kind==='wcBowl'&&f.ring.length===4&&
      abs(local(f.ring[2]).x)<1&&abs(local(f.ring[2]).y-length-9)<2))continue;
    const segments=walls.map(e=>({a:local(e.a),b:local(e.b),e}));
    const side=segments.find(({a,b})=>abs(a.x-13)<1&&abs(a.x-b.x)<.4&&a.y< -23&&b.y>length+20);
    const upper=segments.find(({a,b})=>abs(b.x+25)<1&&abs(a.x-b.x)<.4&&a.y< -23&&abs(b.y+1)<1);
    const lower=segments.find(({a,b})=>abs(a.x+25)<1.5&&abs(a.x-b.x)<.4&&abs(a.y-.65*length)<2&&b.y>length+20);
    const stub=segments.find(({a,b,e})=>e.widthPct&&abs(a.x-13)<1&&abs(a.y+3)<1&&abs(b.x+3)<1&&abs(a.y-b.y)<.4);
    if(!side||!upper||!lower||!stub?.e.widthPct||abs(stub.a.x-side.a.x)>.25)continue;
    const widthPct=stub.e.widthPct,gauge=widthPct*w/100/Math.sqrt(d);
    if(!(gauge>1.5&&gauge<2.8))continue;
    const ink=(x:number,y:number)=>{
      const u=Math.floor(o.x+dx*x-dy*y),v=Math.floor(o.y+dy*x+dx*y);
      if(u<0||u>=w||v<0||v>=h)return false;
      const c=pixels[u+w*v];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<540;
    };
    const count=(hit:(t:number)=>boolean)=>{
      let n=0;
      for(let j=1;j<20;j++)if(hit(j/20))n++;
      return n;
    };
    const right=local(shower.ring[1]).x,left=right-length*.515,span=right-left;
    // Look for both hinge lines, three sectors of each quarter-circle, a
    // narrow sill with clear margins and solid returns on either side.
    const clear=(sign:number,x:number)=>{
      const y=sign<0?-gauge*.75:length+gauge*.65;
      const radius=span*.96;
      if(count(t=>ink(left+t*span,y)&&!ink(left+t*span,y+sign*gauge))<13||
        count(t=>ink(left,y+sign*radius*t))<12||
        count(t=>ink(x+t*(left-x),y+.45*sign*gauge))<15||
        count(t=>ink(right+t*(side.a.x-right),y+.45*sign*gauge))<15)return false;
      return [0,1,2].every(k=>count(t=>{
        const angle=(k+t)*Math.PI/6;
        const mark=(r:number)=>ink(left+r*Math.cos(angle),y+sign*r*Math.sin(angle));
        return !mark(.72*radius)&&[-.7,0,.7].some(f=>mark(radius+f));
      })>=10);
    };
    if(!clear(-1,upper.b.x)||!clear(1,lower.a.x))continue;
    const crosses=(a:Point,b:Point)=>min(a.x,b.x)<side.a.x-.5&&max(a.x,b.x)>lower.a.x+.5&&
      ((min(a.y,b.y)<0&&max(a.y,b.y)>-4)||(min(a.y,b.y)<length+4&&max(a.y,b.y)>length));
    if(segments.some(s=>s!==stub&&s!==upper&&s!==lower&&s!==side&&crosses(s.a,s.b))||
      [level.doors,level.passages,level.halls,level.jambs,level.openings,level.sliders,level.thresholds,level.rails,
        level.slidingAccess,level.suiteAccess,level.sideAccess,level.posts,level.panelTracks,level.swingPairs]
        .some(g=>g?.some(e=>crosses(local(e.a),local(e.b))))||
      [level.stairs,level.serviceVoids,level.liftWells].some(g=>g?.some(r=>r.some((p,i)=>
        crosses(local(p),local(r[(i+1)%r.length]))))))continue;
    const y=stub.a.y+gauge/2,bottom=length-y;
    const entry=(v:number)=>({a:point(left,v),b:point(right,v),widthPct});
    const a=entry(y),b=entry(bottom);
    const out=walls.filter(e=>e!==stub.e);
    for(const [door,x,v] of [[a,upper.b.x,y],[b,lower.a.x,bottom]] as const){
      out.push({a:point(x,v),b:door.a,widthPct},{a:door.b,b:point(side.a.x,v),widthPct});
    }
    return {...level,structuralWalls:out,doors:[...level.doors??[],a,b]};
  }
  return level;
}
