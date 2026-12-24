import { inside,type SheetPixels } from './plan-extract-raster';
import type { Interior, PlanFeature,Point } from './plan-intelligence';

// An appliance or shelf can close a room-sized loop against a wall.
// Compare all parallel runs facing the same way, including small steps
// in the outline. Never discard an area based on a single short gap.
export function withoutFurniture(sheet:SheetPixels,features:PlanFeature[],areas:Interior[]){
  const rooms=features.filter(f=>f.kind==='room'&&!f.candidate&&!f.reference);
  const codes=rooms.map(f=>/(?:^|\s)([a-z]{1,3}[-.]?\d{1,4})$/i.exec(f.label.trim())?.[1].toUpperCase()).filter(Boolean);
  if(new Set(codes).size<8||rooms.length>200)return areas;
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||w*h!==pixels.length||
     Math.min(w,h)<200||extent>8192||w*h>4_000_000)return areas;
  function grayFace(p:Point[]){
    const radius=Math.max(2,Math.round(extent*.0015));
    const total=[0,0,0,0],dark=[0,0,0,0],gray=[0,0,0,0];
    for(let i=0;i<p.length;i++){
      const a=p[i],b=p[(i+1)%p.length];
      if(!(b.x>1&&b.y>1&&b.x<99&&b.y<99&&a.x>1&&a.y>1&&a.x<99&&a.y<99)||a.x!==b.x&&a.y!==b.y)return false;
      const x=Math.round(a.x*w/100),y=Math.round(a.y*h/100);
      const dx=Math.round(b.x*w/100)-x,dy=Math.round(b.y*h/100)-y;
      const dir=dx>0?0:dy>0?1:dx<0?2:3;
      const step=Math.sign(dx)+w*Math.sign(dy),normal=dx?w:1;
      const n=Math.abs(dx)+Math.abs(dy);
      total[dir]+=n;
      for(let j=0;j<n;j++){
        const k=y*w+x+j*step;
        let ink=765;
        for(let u=-radius;u<=radius;u++){
          const v=pixels[k+u*normal];
          if(v>>>24)ink=Math.min(ink,(v&255)+(v>>>8&255)+(v>>>16&255));
        }
        if(ink<300)dark[dir]++;
        else if(ink<510)gray[dir]++;
      }
    }
    const min=Math.max(12,extent*.012);
    return total.some((n,i)=>n>=min&&dark[i]>=n*.8)&&
      total.some((n,i)=>n>=min&&dark[i]<=n*.08&&gray[i]>=n*.38);
  }
  return areas.filter(area=>{
    const p=area.polygon;
    return !p||p.length<4||p.length>48||area.outlineFor||area.sanitary||area.terrace||area.wet||
      area.clue!=='door'&&area.clue!=='closed'||rooms.some(f=>inside(f,p))||!grayFace(p);
  });
}
