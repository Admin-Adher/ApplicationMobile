import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

type Edge={x:number;top:number;bottom:number};
export type Cover = { outer:Point[]; inner:Point[] };

function area(ring:Point[]) {
  let sum=0;
  for(let i=0;i<ring.length;i++){
    const a=ring[i], b=ring[(i+1)%ring.length];
    sum+=a.x*b.y-b.x*a.y;
  }
  return Math.abs(sum)*.5;
}
function inside(p:Point,a:Point,b:Point) {
  return p.x>a.x && p.x<b.x && p.y>a.y && p.y<b.y;
}

// A roof shown in projection is a different object from a room or a
// circulation slab. Look for an independent double perimeter with long
// uninterrupted end returns and real corners. A dashed grid, a page frame,
// the gap between suites, and the lower floor alone cannot create a roof.
export function traceCover(raster:SheetPixels, footprints:Point[][], stairs:Point[][]):Cover|undefined {
  const {width:w,height:h,pixels}=raster;
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<150||h<120||w>2400||h>2400||w*h>4000000||
    pixels.length!==w*h || !stairs.length || stairs.length>32 ||
    footprints.reduce((n,r)=>n+r.length,0)>4096)return;
  const portions=footprints.filter(r=>area(r)>32);
  if(portions.length<2)return;
  const black=(x:number,y:number)=>{
    const p=pixels[y*w+x];
    return (p&255)+(p>>>8&255)+(p>>>16&255)<3*209;
  };
  const vertical:Edge[]=[];
  for(let x=Math.ceil(.022*w);x<.978*w;x++){
    let top=0;
    for(let y=0;y<=h;y++){
      if(y<h&&black(x,y))continue;
      if(y-top>h*.16 && top>h*.025 && y<h*.965)vertical.push({x,top,bottom:y-1});
      top=y+1;
    }
  }
  if(vertical.length>240)return;
  const twin=(a:Edge,side:number)=>vertical.filter(b=>{
    const distance=(b.x-a.x)*side;
    return distance>=Math.max(3,.002*w)&&distance<.018*w&&
      Math.abs(b.top-a.top-distance)<2.8 && Math.abs(a.bottom-b.bottom-distance)<2.8;
  });
  const horizontal=(a:number,b:number,line:number)=>{
    for(let y=line-1;y<=line+1;y++){
      let total=0,start=a,longest=0;
      const min=Math.max(9,(b-a)*.024);
      let left=false,right=false;
      for(let x=a;x<=b+1;x++){
        if(x<=b&&black(x,y))continue;
        if(x-start>=min){
          if(start<=a+3)left=true;
          if(x>=b-3)right=true;
          total+=x-start;longest=Math.max(longest,x-start);
        }
        start=x+1;
      }
      if(left && right && total>(b-a)*.52 && longest>(b-a)*.19)return true;
    }
    return false;
  };
  const rectangle=(a:Edge,b:Edge)=>{
    const top=Math.round((a.top+b.top)*.5),bottom=Math.round((a.bottom+b.bottom)*.5);
    return [{x:a.x,y:top},{x:b.x,y:top},{x:b.x,y:bottom},{x:a.x,y:bottom}]
      .map(p=>({x:(p.x+.5)*100/w,y:(p.y+.5)*100/h}));
  };
  const matched=(a:Edge,b:Edge)=>Math.abs(a.top-b.top)<3&&Math.abs(a.bottom-b.bottom)<3&&
    horizontal(a.x,b.x,a.top)&&horizontal(a.x,b.x,a.bottom);
  let best:Cover|undefined;
  for(const a of vertical){
    const left=twin(a,1);
    if(!left.length)continue;
    for(const b of vertical){
      if(b.x-a.x<w*.33 || b.x-a.x<w*.8*(b.bottom-b.top)/h || Math.abs(a.top-b.top)>2 ||
        Math.abs(a.bottom-b.bottom)>2)continue;
      const right=twin(b,-1);
      if(!right.length||!matched(a,b))continue;
      for(const u of left)for(const v of right){
        if(Math.abs((u.x-a.x)-(b.x-v.x))>2||!matched(u,v))continue;
        const outer=rectangle(a,b),inner=rectangle(u,v);
        if(!stairs.every(r=>r.length===4 && r.every(p=>inside(p,inner[0],inner[2]))))continue;
        // Require independent setback footprints that actually straddle a
        // perimeter. Do not join detached pavilions inside a property line.
        const straddles=portions.filter(r=>r.some(p=>inside(p,inner[0],inner[2]))&&r.some(p=>!inside(p,outer[0],outer[2])));
        if(straddles.length<2 || !straddles.some(r=>r.some(p=>p.y<outer[0].y)) ||
           !straddles.some(r=>r.some(p=>p.y>outer[2].y)))continue;
        if(best && best.outer.some((p,i)=>Math.hypot(p.x-outer[i].x,p.y-outer[i].y)>.6))return;
        best={outer,inner};
      }
    }
  }
  return best;
}

// In a registered pair the lower storey can veto an apparent roof, never
// supply a missing one. Require both a matching perimeter and a common stair.
export function corroboratedCover(lower:VolumeLevel,upper:VolumeLevel) {
  const c=upper.cover;
  if(!c||!lower.footprints?.length||!upper.stairs?.length||!lower.stairs?.length)return false;
  const main=lower.footprints.reduce((a,b)=>area(a)>area(b)?a:b);
  if(!main.length || area(main)<area(c.outer)*.90)return false;
  const shift=(p:Point,l:VolumeLevel)=>({x:p.x+(l.offset?.x??0),y:p.y+(l.offset?.y??0)});
  const corners=main.map(p=>shift(p,lower));
  if(!c.outer.every(q=>{
    const t=shift(q,upper);
    return corners.some(p=>Math.hypot(p.x-t.x,p.y-t.y)<1.1);
  }))return false;
  const centre=(r:Point[],l:VolumeLevel)=>shift({
    x:r.reduce((s,p)=>s+p.x,0)/r.length,y:r.reduce((s,p)=>s+p.y,0)/r.length
  },l);
  return upper.stairs.some(r=>lower.stairs!.some(s=>{
    const p=centre(r,upper),q=centre(s,lower);
    return Math.hypot(p.x-q.x,p.y-q.y)<1;
  }));
}
