import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis,PlanFeature,Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Band={lo:number;hi:number};
type Probe=Band & {index:number; depth:number; x:number; y:number; angle:number};
const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// A low edge is a display convention. It has no bearing on the source
// polygons, registration, room count, opening dimensions or safety height.
export function traceTerraceEdges(raster:SheetPixels,walls:WallTrace[],footprints:Point[][],
  rooms:PlanFeature[],sliders:WallTrace[]=[],interiors:NonNullable<PlanAnalysis['interiors']>=[]):
  {walls:WallTrace[];edges:WallTrace[]} {
  const empty={walls,edges:[] as WallTrace[]};
  const {width:w,height:h,pixels}=raster,extent=Math.max(w,h);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||extent>2400||
     w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>480||sliders.length>100||
     !footprints.length||footprints.reduce((n,r)=>n+r.length,0)>4096||
     footprints.some(r=>r.length<3||!r.every(valid))||walls.some(l=>!valid(l.a)||!valid(l.b))||
     rooms.length>512||interiors.length>2048)return empty;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const rings=footprints.map(r=>r.map(px));
  const inside=(x:number,y:number)=>{
    let hit=false;
    for(const ring of rings){
      let a=ring[ring.length-1];
      for(const b of ring){
        if((a.y>y)!==(b.y>y)&&x<a.x+(b.x-a.x)*(y-a.y)/(b.y-a.y))hit=!hit;
        a=b;
      }
    }
    return hit;
  };
  const terraces=interiors.filter(r=>r.terrace&&!r.fragment&&r.polygon&&r.polygon.length>=3&&
    r.polygon.length<=512&&r.polygon.every(valid)).map(r=>r.polygon!.map(px));
  if(terraces.reduce((n,r)=>n+r.length,0)>8000)return empty;
  const panels=sliders.filter(l=>valid(l.a)&&valid(l.b)).map(l=>[px(l.a),px(l.b)]);
  const reach=Math.max(4,extent*.008);
  const hits:Band[][]=walls.map(()=>[]);
  const probes:Probe[]=[];
  const spaces=rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.reference&&valid(r)).map(px);
  for(const [index,wall] of walls.entries()){
    const a=px(wall.a),b=px(wall.b),len=Math.hypot(a.x-b.x,a.y-b.y);
    if(len<Math.max(14,extent*.015))continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const normal=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const inAt=(t:number,d:number)=>inside(a.x+u*t-v*d,a.y+v*t+u*d);
    const shade=(t:number,d:number)=>{
      const x=Math.floor(a.x+u*t-v*d),y=Math.floor(a.y+v*t+u*d);
      if(x<0||y<0||x>=w||y>=h)return 255;
      const p=pixels[y*w+x];return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    for(const sign of [-1,1]){
      const facade=(lo:number,hi:number)=>{
        if(hi-lo<Math.max(12,extent*.012))return false;
        let support=0;
        for(const f of [.1,.3,.5,.7,.9]){
          const t=lo+f*(hi-lo);
          if(inAt(t,sign*reach)&&!inAt(t,-sign*reach)&&
             Math.min(shade(t,-1),shade(t,0),shade(t,1))<175)support++;
        }
        return support>=4;
      };
      // Only the long outward face opposite the room may be lowered.
      // Cut at evidence endpoints, not across the whole collinear facade.
      for(const polygon of terraces){
        const x=polygon.map(along),y=polygon.map(p=>normal(p)*sign);
        const left=Math.min(...x),right=Math.max(...x),outer=Math.min(...y),back=Math.max(...y);
        if(outer < -reach*.4||outer>reach||back<reach*1.6||right-left<1.38*(back-outer)||
          back>extent*.075||!spaces.some(p=>along(p)>=left&&along(p)<=right&&normal(p)*sign>back))continue;
        const lo=Math.max(0,left-reach*.45),hi=Math.min(len,right+reach*.45);
        if(facade(lo,hi))hits[index].push({lo,hi});
      }
      if(hits[index].length||len>extent*.18||!facade(0,len))continue;
      // On rotated sheets the terrace may be missing from the room
      // analysis. Check for an independently observed parallel threshold.
      const supported=(d:number)=>spaces.some(p=>along(p)>-reach&&along(p)<len+reach&&
        normal(p)*sign>d*.2&&normal(p)*sign<d*4.5);
      let matched=false;
      for(const [p,q] of panels){
        const d=normal(p)*sign;
        const overlap=Math.min(len,Math.max(along(p),along(q)))-Math.max(0,Math.min(along(p),along(q)));
        if(Math.abs(normal(q)*sign-d)>Math.max(3,extent*.003)||d<reach*1.5||d>extent*.06||
          overlap<.74*len||len<1.65*d||!supported(d))continue;
        hits[index].push({lo:0,hi:len});matched=true;break;
      }
      if(matched||len<extent*.025)continue;
      // A repeated narrow exterior bay facing a heavier threshold.
      // No isolated blank strip is enough to reclassify a wall.
      let run=0,ink=0,thin=0;
      const dark=(d:number)=>{
        let count=0;
        for(let i=1;i<=16;i++)if(shade(len*i/17,d*sign)<175)count++;
        return count>=12;
      };
      for(let d=-Math.ceil(reach*.36);d<=reach*.36;d++)if(dark(d))thin++;
      if(!thin||thin>Math.max(4,extent*.0026))continue;
      for(let d=1;d<=Math.min(len*1.07,extent*.055);d++){
        if(dark(d)){
          if(d>reach*.65)ink++;
          run++;
        }else run=0;
        if(run<Math.max(4,extent*.002)||d<reach*2)continue;
        if(ink<=run+3 && supported(d)&&[.2,.5,.8].every(f=>inAt(len*f,sign*d*.5))){
          probes.push({index,lo:0,hi:len,x:(a.x+b.x)/2,y:(a.y+b.y)/2,depth:d,angle:Math.atan2(v,u)});
        }
        break;
      }
    }
  }
  for(const p of probes){
    const peers=probes.filter(q=>Math.abs(p.depth-q.depth)<.15*p.depth&&Math.hypot(p.x-q.x,p.y-q.y)>2*p.depth);
    if(peers.some(q=>Math.abs(Math.sin(q.angle-p.angle))>.055&&peers.some(r=>
      Math.hypot(q.x-r.x,q.y-r.y)>2*p.depth)))hits[p.index].push(p);
  }
  const result:WallTrace[]=[],edges:WallTrace[]=[];
  walls.forEach((wall,i)=>{
    const intervals:Band[]=[];
    for(const band of hits[i].sort((a,b)=>a.lo-b.lo)){
      const previous=intervals[intervals.length-1];
      if(previous&&band.lo<=previous.hi)previous.hi=Math.max(previous.hi,band.hi);
      else intervals.push({...band});
    }
    if(!intervals.length){result.push(wall);return;}
    const len=Math.hypot((wall.a.x-wall.b.x)*w/100,(wall.a.y-wall.b.y)*h/100);
    const at=(d:number)=>({x:wall.a.x+(wall.b.x-wall.a.x)*d/len,y:wall.a.y+(wall.b.y-wall.a.y)*d/len});
    let last=0;
    for(const {lo,hi} of intervals){
      if(hi<=last)continue;
      if(lo>last)result.push({a:at(last),b:at(lo)});
      edges.push({a:at(Math.max(last,lo)),b:at(hi)});last=hi;
    }
    if(last<len)result.push({a:at(last),b:wall.b});
  });
  return edges.length&&edges.length<=150?{walls:result,edges}:empty;
}
