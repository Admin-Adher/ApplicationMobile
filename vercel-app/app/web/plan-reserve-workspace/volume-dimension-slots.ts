import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { insideRoom } from './volume-geometry';

// Equal-spacing annotations can partition a measured room into a long
// false void along its outer wall. Both labels, the uninterrupted dimension
// stroke and a second continuous room edge must extend beyond the cell.
export function dimensionSlots(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines'],sites:Point[]){
  const rings=level.footprints??[],walls=level.structuralWalls??[];
  const result=new Map<Point[],Point[]>();
  if(!sites.length||sites.length>12||!Array.isArray(lines)||lines.length>3500||!walls.length||
     walls.length>200||rings.length<2||rings.length>32||level.rooms.length>32)return result;
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const labels=lines.flatMap(r=>Array.isArray(r)&&typeof r[2]==='string'&&/^(?:IG|EQ)\.?$/i.test(r[2].trim())&&
    Number.isFinite(r[0])&&Number.isFinite(r[1])&&r[0]>=0&&r[0]<=100&&r[1]>=0&&r[1]<=100?[{x:r[0],y:r[1],label:r[2].trim().toUpperCase()}]:[]);
  if(labels.length<2||labels.length>80)return result;
  const supported=(p:Point)=>rings.reduce((hit,r)=>hit!==insideRoom(p,r),false);
  for(const ring of rings){
    if(ring.length>32)continue;
    const marks=sites.filter(site=>ring.some((p,i)=>{
      const q=ring[(i+1)%ring.length];
      return Math.hypot((p.x+q.x)/2-site.x,(p.y+q.y)/2-site.y)<1e-7;
    }));
    if(marks.length!==1)continue;
    const center=px(marks[0]),xs=ring.map(p=>px(p).x),ys=ring.map(p=>px(p).y);
    const dx=Math.max(...xs)-Math.min(...xs),dy=Math.max(...ys)-Math.min(...ys);
    const vertical=dy>dx,span=Math.max(dx,dy),depth=Math.min(dx,dy);
    if(depth<extent*.012||depth>extent*.03||span<depth*2.35||span>depth*4.5)continue;
    const s=(p:Point)=>vertical?px(p).y:px(p).x;
    const low=Math.min(...ring.map(s)),high=low+span;
    const edge=vertical?center.x:center.y;
    const other=vertical?xs:ys;
    const sign=Math.abs(edge-Math.min(...other))<.1?1:-1;
    const t=(p:Point)=>((vertical?px(p).x:px(p).y)-edge)*sign;
    if(Math.abs(Math.min(...ring.map(t)))>.1)continue;
    const at=(u:number,d:number)=>{
      const v=edge+d*sign;
      return {x:(vertical?v:u)*100/w,y:(vertical?u:v)*100/h};
    };
    const middle=at(low+span/2,depth/2);
    if(supported(middle)||!insideRoom(middle,ring))continue;
    // Never consume a labelled opening. Only further plain dimensions
    // are compatible with a cell in a dimension chain.
    if(lines.some(r=>Array.isArray(r)&&typeof r[2]==='string'&&!/^\d+(?:[.,]\d+)?$/.test(r[2].trim())&&
      insideRoom({x:r[0],y:r[1]},ring)))continue;
    let area=0;
    for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      area+=(s(a)-low)*t(b)-(s(b)-low)*t(a);
    }
    if(Math.abs(area)<1.65*span*depth||!rings.some(r=>r!==ring&&ring.every(p=>insideRoom(p,r))))continue;
    const overlap=(r:Point[])=>Math.min(...r.map(s))<high&&Math.max(...r.map(s))>low&&
      Math.min(...r.map(t))<depth&&Math.max(...r.map(t))>0;
    const protectedLines=[walls,level.rails,level.posts,level.sliders,level.doors,level.passages,level.openings,
      level.sideAccess,level.suiteAccess,level.slidingAccess,level.thresholds,level.panelTracks,level.swingPairs,level.halls,level.jambs];
    if(rings.some(r=>r!==ring&&overlap(r)&&!ring.every(p=>insideRoom(p,r)))||
       protectedLines.some(l=>l?.some(e=>overlap([e.a,e.b])))||level.stairs?.some(overlap)||level.decks?.some(overlap))continue;
    if(![.1,.5,.9].every(k=>supported(at(low+k*span,-2))&&supported(at(low+k*span,depth+2))&&
      supported(at(low-2,k*depth))&&supported(at(high+2,k*depth))))continue;
    const aligned=labels.filter(p=>t(p)<-2&&t(p)>-depth*.32);
    const a=aligned.find(p=>s(p)>=low&&s(p)<=high);
    const b=a&&aligned.find(q=>q.label===a.label&&Math.abs(t(a)-t(q))<1.5&&
      Math.abs(s(q)-s(a))>span*.6&&(s(q)>high+depth*.25||s(q)<low-depth*.25));
    if(!a||!b)continue;
    // The local room extraction must itself terminate on the dimension
    // stroke and share a corner with the cell. No cross-sheet labels.
    const room=level.rooms.find(r=>r.kind==='room'&&!r.inferred&&!r.candidate&&!r.reference&&!r.axis&&!r.learned&&
      !r.confirmed&&r.polygon&&insideRoom(r,r.polygon)&&t(r)<-3&&t(r)>-2*depth&&
      s(r)>Math.min(s(a),s(b))&&s(r)<Math.max(s(a),s(b))&&r.polygon.some((p,i,poly)=>{
        const q=poly[(i+1)%poly.length];
        return Math.abs(t(p))<=3&&Math.abs(t(p)-t(q))<.5&&Math.abs(s(p)-s(q))>depth*.65&&
          [p,q].some(v=>Math.min(Math.abs(s(v)-low),Math.abs(s(v)-high))<3);
      }));
    if(!room)continue;
    const lo=Math.min(s(b),low),hi=Math.max(s(b),high);
    if(!walls.some(l=>Math.abs(t(l.a)-t(l.b))<1&&t(l.a)>depth&&t(l.a)<depth*1.35&&
       Math.min(hi,Math.max(s(l.a),s(l.b)))-Math.max(lo,Math.min(s(l.a),s(l.b)))>span*.45))continue;
    const dark=(u:number,d:number)=>{
      const p=px(at(u,d));
      if(!(p.x>=0&&p.x<w&&p.y>=0&&p.y<h))return false;
      const c=pixels[Math.floor(p.y)*w+Math.floor(p.x)];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<540;
    };
    const stroke=(d:number)=>[-1.5,-.5,.5,1.5].some(shift=>{
      for(let u=lo+.5;u<hi;u++)if(!dark(u,d+shift))return false;
      return true;
    });
    if(!stroke(0)||!stroke(depth))continue;
    const cross=[1,-1].some(direction=>{
      let marks=0;
      for(let i=2;i<29;i++){
        const x=low+span*(direction===1?i:30-i)/30,y=depth*i/30;
        if(dark(x,y-1)||dark(x,y)||dark(x,y+1))marks++;
      }
      return marks>=23;
    });
    if(!cross)result.set(ring,marks);
  }
  return result;
}
