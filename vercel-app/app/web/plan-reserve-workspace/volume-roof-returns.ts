import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

function inside(p:Point,q:Point[]){
  let hit=false;
  for(let i=0;i<q.length;i++){
    const a=q[i],b=q[(i+1)%q.length];
    if((a.y>p.y)!==(b.y>p.y)&&a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)>p.x)hit=!hit;
  }
  return hit;
}
const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
function area(r:Point[]){
  return r.reduce((s,p,i)=>{const a=r[(i+1)%r.length];return s+p.x*a.y-p.y*a.x;},0)/2;
}

// At a set-back facade a narrow perimeter band can separate the printed
// roof hatch from the traced upper slab. Only carry the finish inward
// towards a parallel slab edge over a registered, continuous lower floor.
// This affects the illustration only, never the source slabs or walls.
export function roofReturns(lower:VolumeLevel,upper:VolumeLevel):VolumeLevel{
  const roof=upper.roofPatches,base=lower.footprints,rings=upper.footprints;
  const {width:w,height:h}=upper;
  const walls=[...upper.structuralWalls??[],...upper.rails??[]];
  if(!roof?.length||!base?.length||!rings?.length||!walls?.length||upper.cover||lower.cover||
      upper.purpose||lower.purpose||upper.viewScale||lower.viewScale||roof.length>24||walls.length>500||
      !(w>0&&h>0&&Number.isFinite(w+h))||lower.width!==w||lower.height!==h)return upper;
  const scale=Math.max(w,h)/1000;
  const W=w/scale,H=h/scale;
  const dx=(upper.offset?.x??0)-(lower.offset?.x??0),dy=(upper.offset?.y??0)-(lower.offset?.y??0);
  const px=(p:Point)=>({x:p.x*W/100,y:p.y*H/100});
  const sheet=(p:Point)=>({x:p.x*100/W,y:p.y*100/H});
  const apertures=[...upper.openings??[],...upper.doors??[],...upper.passages??[],...upper.sideAccess??[],...upper.halls??[],...upper.suiteAccess??[],...upper.slidingAccess??[]];
  const obstacles=[...upper.stairs??[],...upper.decks??[],...upper.walkways??[]];
  const all=[...base,...rings,...roof,...obstacles];
  if(all.length>250||apertures.length>500||all.some(q=>q.length<3||q.length>512||!q.every(valid))||
     all.reduce((n,q)=>n+q.length,0)>8500||roof.reduce((n,q)=>n+q.length,0)>420||
     [...walls,...apertures].some(l=>!valid(l.a)||!valid(l.b)))return upper;
  const inLower=(p:Point)=>base.reduce((on,q)=>on!==inside({x:p.x+dx,y:p.y+dy},q),false);
  const slab=rings.map(q=>q.map(px));
  const edges=walls.map(l=>[px(l.a),px(l.b)]),doors=apertures.map(l=>[px(l.a),px(l.b)]);
  const lowerPaths=base.map(q=>q.map(p=>px({x:p.x-dx,y:p.y-dy})));
  const below=(lower.stairs??[]).map(q=>q.map(p=>px({x:p.x-dx,y:p.y-dy})));
  if(below.length>64||(lower.stairs??[]).some(q=>q.length>128||!q.every(valid)))return upper;
  let changed=false,work=0;
  const patched=roof.map((r,index)=>{
    const points=r.map(px),sign=Math.sign(area(points));
    if(r.length<5||r.length>60||!sign)return r;
    const offsets=points.map((a,i)=>{
      const b=points[(i+1)%points.length],len=Math.hypot(b.x-a.x,b.y-a.y);
      if(len<32)return;
      const c=(b.x-a.x)/len,s=(b.y-a.y)/len;
      const local=(p:Point)=>({x:(p.x-a.x)*c+(p.y-a.y)*s,y:((p.x-a.x)*s-(p.y-a.y)*c)*sign});
      const world=(x:number,y:number)=>({x:a.x+x*c+y*s*sign,y:a.y+x*s-y*c*sign});
      const runs=edges.map(([p,q])=>[local(p),local(q)]).filter(([p,q])=>
        Math.max(p.x,q.x)>0&&Math.min(p.x,q.x)<len&&Math.abs(q.x-p.x)>8&&
        Math.abs(q.y-p.y)<.13*Math.abs(q.x-p.x)&&Math.min(p.y,q.y)>0&&Math.max(p.y,q.y)<15);
      if(!runs.length||(work+=Math.ceil(len/6))>512)return;
      const sections=slab.map(q=>q.map(local));
      const n=Math.max(7,Math.ceil(len/6));
      const widths:number[]=[];
      let hits=0;
      for(let j=1;j<n-1;j++){
        const x=len*(j+.5)/n;
        let width=Infinity;
        for(const q of sections)for(let k=0;k<q.length;k++){
          const p=q[k],z=q[(k+1)%q.length];
          if((p.x>x)===(z.x>x))continue;
          const d=p.y+(x-p.x)*(z.y-p.y)/(z.x-p.x);
          if(d>0&&d<width)width=d;
        }
        if(width<1||width>11||!insideAny(world(x,width+.15))||insideAny(world(x,0)))return;
        if(![0,.5,1].every(t=>inLower(sheet(world(x,t*width)))))return;
        widths.push(width);
        if(runs.some(([p,q])=>x>=Math.min(p.x,q.x)&&x<=Math.max(p.x,q.x)&&
          Math.abs(p.y+(x-p.x)*(q.y-p.y)/(q.x-p.x)-width)<5))hits++;
      }
      const d=Math.max(...widths);
      if(hits<(n-2)*.1||d-Math.min(...widths)>5||len<4*d)return;
      // Include crossings whose endpoints are both outside the band.
      const crosses=(path:Point[],margin=1)=>{
        const localPath=path.map(local);
        return localPath.some((p,j)=>{
          const q=localPath[(j+1)%localPath.length];
          return Math.max(p.x,q.x)>=-margin&&Math.min(p.x,q.x)<=len+margin&&
            Math.max(p.y,q.y)>=-margin&&Math.min(p.y,q.y)<=d+margin;
        });
      };
      const barriers=[...below,...obstacles.map(r=>r.map(px)),...roof.filter((_,k)=>k!==index).map(r=>r.map(px))];
      if(doors.some(p=>crosses(p))||barriers.some(p=>crosses(p)||inside(world(len/2,d/2),p))||
        lowerPaths.some(p=>crosses(p,-1)))return;
      return {x:s*sign*(d+.5),y:-c*sign*(d+.5),strong:hits>=(n-2)*.55};
      function insideAny(p:Point){return slab.reduce((on,q)=>on!==inside(p,q),false);}
    });
    // A partial wall is usable only as a return at a confirmed corner.
    for(const [i,t] of offsets.entries()){
      if(!t||t.strong)continue;
      if(![(i+r.length-1)%r.length,(i+1)%r.length].some(k=>{
        const p=offsets[k];
        return p?.strong&&Math.abs(t.x*p.x+t.y*p.y)<.15*Math.hypot(t.x,t.y)*Math.hypot(p.x,p.y);
      }))offsets[i]=undefined;
    }
    if(!offsets.some(Boolean))return r;
    const moved=points.map((p,i)=>{
      const prev=offsets[(i+r.length-1)%r.length],next=offsets[i];
      if(!prev&&!next)return r[i];
      return sheet({x:p.x+(prev?.x??0)+(next?.x??0),y:p.y+(prev?.y??0)+(next?.y??0)});
    });
    if(!moved.every(valid)||area(moved)/area(r)>1.5||area(moved)/area(r)<=1)return r;
    if(moved.some((p,i)=>p!==r[i]&&!inLower(p)))return r;
    changed=true;
    return moved;
  });
  return changed?{...upper,roofPatches:patched}:upper;
}
