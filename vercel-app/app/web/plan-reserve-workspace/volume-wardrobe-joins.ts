import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

// Verify the room around a recessed cabinet independently of its detector.
// A front that fits the hatch says nothing about the free end of the return.
// Report only: a break could be a doorway, so this check never adds a wall.
export function wardrobeJoinChecks(sheet:SheetPixels,level:VolumeLevel) {
  const {pixels,width:w,height:h}=sheet;
  const walls=level.structuralWalls??[],seats=level.sofas??[];
  const result:{checked:number;gaps:Point[]}={checked:0,gaps:[]};
  if(!walls.length||!seats.length||!level.wardrobes?.length)return result;
  const scale=Math.max(w,h)/2000;
  const openings=[...level.doors??[],...level.passages??[],...level.slidingAccess??[],
    ...level.sliders??[],...level.openings??[],...level.sideAccess??[],...level.halls??[]];
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  for(const quad of level.wardrobes) {
    if(quad.length!==4)continue;
    const [a,b,,d]=quad.map(px);
    const run=Math.hypot(b.x-a.x,b.y-a.y),depth=Math.hypot(d.x-a.x,d.y-a.y);
    if(run<20||run>40||depth<8||depth>20)continue;
    const u=(b.x-a.x)/run,v=(b.y-a.y)/run;
    const hand=Math.sign((d.x-a.x)*v-(d.y-a.y)*u);
    if(!hand)continue;
    const local=(p:Point)=>{
      const q=px(p),x=q.x-a.x,y=q.y-a.y;
      return {s:u*x+v*y,t:hand*(u*y-v*x)};
    };
    const nearby=seats.map(q=>q.map(local)).filter(q=>q.length===4&&
      q.every(p=>p.t>0&&p.t<run*3)&&Math.min(...q.map(p=>p.t))<depth*2);
    if(!nearby.length)continue;
    const traces=walls.map(l=>{
      const p=local(l.a),q=local(l.b);
      return p.s<q.s?{start:p,end:q,at:l.b}:{start:q,end:p,at:l.a};
    });
    // The second front corner is the jamb opposite the entry. Only the
    // short extension next to a seat is expected to meet another lining.
    const lips=traces.filter(({start:p,end:q})=>Math.abs(p.s-run)<3&&Math.abs(p.t)<3&&
      Math.abs(p.t-q.t)<2.5&&q.s>run+8&&q.s<run+40);
    if(lips.length!==1)continue;
    const {end,at}=lips[0];
    if(!nearby.some(q=>Math.abs(Math.max(...q.map(p=>p.s))-end.s)<11))continue;
    const near=(p:Point)=>{const q=local(p);return Math.hypot(q.s-end.s,q.t-end.t)<6;};
    if(openings.some(l=>near(l.a)||near(l.b)))continue;
    result.checked++;
    if(traces.some(({start:p,end:q})=>{
      const low=Math.min(p.t,q.t),high=Math.max(p.t,q.t);
      if(low>end.t+2||high<end.t+12||Math.abs(q.s-p.s)>.12*(high-low))return false;
      const atLip=p.s+(q.s-p.s)*(end.t-p.t)/(q.t-p.t);
      return Math.abs(atLip-end.s)<2;
    }))continue;
    // Confirm a long perpendicular stroke near the unjoined end. A few
    // pixels of furniture, a dashed axis or a genuinely open end do not count.
    for(let offset=-4;offset<=10;offset+=.5){
      let ink=0;
      for(let i=0;i<28;i++){
        const s=end.s+offset,t=end.t+3+i*1.5;
        const x=Math.floor(scale*(a.x+u*s-hand*v*t)),y=Math.floor(scale*(a.y+v*s+hand*u*t));
        if(x<0||y<0||x>=w||y>=h)continue;
        const c=pixels[y*w+x];
        if((c&255)+(c>>>8&255)+(c>>>16&255)<450)ink++;
      }
      if(ink>=22){result.gaps.push(at);break;}
    }
  }
  return result;
}
