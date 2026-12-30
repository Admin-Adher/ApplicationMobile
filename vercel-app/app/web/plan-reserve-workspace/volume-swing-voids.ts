import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';
import { connectingDoors } from './volume-connecting';
import { insideRoom } from './volume-geometry';

type Point=WallTrace['a'];
const signedArea=(r:Point[])=>r.reduce((s,p,i)=>{
  const q=r[(i+1)%r.length];
  return s+p.x*q.y-q.x*p.y;
},0)/2;

// Flood filling sometimes traces the empty quarter disc between a leaf
// and its arc as a hole in the floor. A small or concave ring by itself
// is never evidence. Fit it to one of two independently verified swings.
export function swingVoids(sheet:SheetPixels,rings:Point[][],walls:WallTrace[]){
  const matches=new Map<Point[],WallTrace[]>();
  if(rings.length<2||!walls.length)return matches;
  const {width:w,height:h}=sheet;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const candidates=rings.filter(r=>r.length>=8&&r.length<=32&&signedArea(r)<0);
  if(!candidates.length||candidates.length>32)return matches;
  function fits(r:Point[],door:WallTrace,other:WallTrace){
    const a=px(door.a),b=px(door.b),dx=b.x-a.x,dy=b.y-a.y,rr=dx*dx+dy*dy;
    const cross=(p:Point)=>((p.y-a.y)*dx-(p.x-a.x)*dy)/rr;
    const sign=Math.sign(cross(px(other.a)));
    const shape=r.map(px).map(p=>({x:cross(p)*sign,y:((p.x-a.x)*dx+(p.y-a.y)*dy)/rr}));
    const xs=shape.map(p=>p.x),ys=shape.map(p=>p.y);
    const l=Math.min(...xs),t=Math.min(...ys),u=Math.max(...xs),v=Math.max(...ys);
    const area=Math.abs(signedArea(shape)),fill=area/((u-l)*(v-t));
    if(l<-.07||t<-.07||l>.27||t>.27||u>1.08||v>1.08||u<.68||v<.68||
       area<.35||area>.89||fill<.72||fill>.945)return false;
    // Two straight radii meeting near the hinge and a convex, sampled
    // arc between their tips. Reject rectangular shafts and chamfers.
    const near=(x:number,y:number)=>shape.some(p=>Math.hypot(p.x-x,p.y-y)<.075);
    if(!near(l,t)||!near(l,v)||!near(u,t)||near(u,v))return false;
    const arc=shape.filter(p=>p.x>l+.08&&p.y>t+.08);
    if(arc.length<5||arc.some(p=>Math.abs(Math.hypot(p.x,p.y)-1)>.25))return false;
    return [.44,.78,1.12].every(a=>arc.some(p=>Math.abs(Math.atan2(p.y,p.x)-a)<.25));
  }
  connectingDoors(sheet,walls,()=>true,(a,b)=>{
    for(const ring of candidates){
      if(!fits(ring,a,b)&&!fits(ring,b,a))continue;
      if(rings.filter(r=>r!==ring&&insideRoom(ring[0],r)).length!==1)continue;
      if(rings.some(r=>r!==ring&&insideRoom(r[0],ring)))continue;
      matches.set(ring,[a,b]);
    }
  });
  return matches;
}
