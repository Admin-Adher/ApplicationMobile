import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Interior,Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { traceSliders } from './volume-sliders';

const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
function bounds(q:Point[]){
  const x=q.map(p=>p.x),y=q.map(p=>p.y);
  return {l:Math.min(...x),r:Math.max(...x),t:Math.min(...y),b:Math.max(...y)};
}

// An exterior recess can be clipped at a dark multi-track threshold during
// slab extraction. Require corroborating contours and all four printed
// edges. Do not assign a height, extend a room or move a registration wall.
export function recoverTerraces(sheet:SheetPixels,level:VolumeLevel,interiors:Interior[]=[]):VolumeLevel {
  const {width:w,height:h,pixels}=sheet,{footprints:rings,structuralWalls:walls}=level;
  if(level.purpose||level.cover||!rings?.length||!walls?.length||interiors.length<2||interiors.length>1800||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||
     w*h>4e6||pixels.length!==w*h||rings.length>96||walls.length>480||
     rings.some(q=>q.length<3||q.length>512||!q.every(valid))||rings.reduce((n,r)=>n+r.length,0)>4096)return level;
  const roofs=level.roofPatches??[];
  if(roofs.length>24||roofs.some(q=>q.length<3||q.length>512||!q.every(valid))||
     level.decks?.some(q=>q.length!==4||!q.every(valid)))return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const candidates=interiors.filter(a=>a.terrace&&a.clue==='closed'&&!a.fragment&&!a.wet&&!a.sanitary&&
    a.polygon&&a.polygon.length>=4&&a.polygon.length<=96&&a.polygon.every(valid));
  if(candidates.length<2||candidates.length>48)return level;
  const lines=[...level.rails??[],...level.doors??[],...level.openings??[],...level.passages??[],
    ...level.thresholds??[],...level.sideAccess??[],...level.suiteAccess??[],...level.slidingAccess??[],
    ...level.halls??[],...level.jambs??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  const objects=[...level.stairs??[],...level.beds??[],...level.baths??[],...level.basins??[],
    ...level.toilets??[],...level.bidets??[],...level.sofas??[],...level.wardrobes??[],
    ...level.nightstands??[],...level.chairs??[],...level.tables??[],...level.armchairs??[],
    ...level.consoles??[],...level.racks??[],...level.equipment??[],
    ...level.loungers??[],...level.kitchens?.map(q=>q.top)??[],...level.fittings?.map(f=>f.ring)??[]];
  if(lines.length>500||objects.length>600||(level.sliders?.length??0)>80||(level.decks?.length??0)>64||
     [...walls,...lines,...level.sliders??[]].some(l=>!valid(l.a)||!valid(l.b))||
     objects.some(r=>r.length<3||r.length>512||!r.every(valid))||
     objects.reduce((n,r)=>n+r.length,0)>5000)return level;
  const zones=candidates.map(a=>({q:a.polygon!.map(px),supplement:a.supplement}));
  let result=level;
  for(const zone of zones){
    if(zone.supplement)continue;
    const {q}=zone;
    let dx=0,dy=0,len=0,area=0;
    q.forEach((a,i)=>{
      const b=q[(i+1)%q.length],x=b.x-a.x,y=b.y-a.y,d=Math.hypot(x,y);
      if(d>len){len=d;dx=x/d;dy=y/d;}
      area+=a.x*b.y-b.x*a.y;
    });
    if(len<50)continue;
    for(const dir of [1,-1]){
      const c=dx*dir,s=dy*dir;
      const frame=(p:Point)=>({x:p.x*c+p.y*s,y:p.y*c-p.x*s});
      const {l,r,t,b}=bounds(q.map(frame)),W=r-l,D=b-t;
      if(W<70||D<32||W<D||W>D*3||W>Math.max(w,h)*.15||len<W*.85||Math.abs(area)<1.95*W*D)continue;
      if(!zones.some(other=>{
        if(!other.supplement)return false;
        const a=bounds(other.q.map(frame));
        return Math.max(Math.abs(a.l-l),Math.abs(a.r-r),Math.abs(a.t-t),Math.abs(a.b-b))<=3;
      }))continue;
      const local=(p:Point)=>{const a=frame(px(p));return {x:a.x-l,y:a.y-t};};
      const point=(x:number,y:number)=>({x:((x+l)*c-(y+t)*s)*100/w,y:((x+l)*s+(y+t)*c)*100/h});
      const span=(line:{a:Point;b:Point})=>bounds([local(line.a),local(line.b)]);
      const touches=(a:ReturnType<typeof bounds>)=>a.l<W+1&&a.r> -1&&a.t<D+2&&a.b> -5;
      const active=result.structuralWalls!,paths=result.footprints!;
      const thresholds=active.filter(line=>{
        const a=span(line);
        return Math.abs(a.l)<4&&Math.abs(a.r-W)<4&&a.t>=-5&&a.b<=1&&a.b-a.t<5;
      });
      if(thresholds.length!==1||lines.some(line=>touches(span(line)))||
        result.sliders?.some(line=>touches(span(line)))||objects.some(o=>touches(bounds(o.map(local))))||
        result.decks?.some(o=>touches(bounds(o.map(local))))||
        active.some(line=>line!==thresholds[0]&&touches(span(line))&&span(line).b>1))continue;
      const ink=(x:number,y:number)=>{
        const u=Math.floor((x+l)*c-(y+t)*s),v=Math.floor((x+l)*s+(y+t)*c);
        if(u<0||u>=w||v<0||v>=h)return 255;
        const k=pixels[v*w+u];
        return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
      };
      // Each rim needs two uninterrupted parallel lines and a clear return
      // on its inside. A single dimension line or filled hatch is insufficient.
      function rim(n:number,at:(i:number,d:number)=>number){
        let clear=0;
        for(let i=2;i<n-2;i++){
          if(Math.min(at(i,0),at(i,1),at(i,2))>160||Math.min(at(i,3),at(i,4),at(i,5))>165)return false;
          if(at(i,-3)>190)clear++;
        }
        return clear>n*.65;
      }
      if(!rim(W,(x,d)=>ink(x,-2-d))||!rim(W,(x,d)=>ink(x,D+d))||!rim(D,(y,d)=>ink(-d,y))||!rim(D,(y,d)=>ink(W+d,y)))continue;
      // The possible addition must be entirely outside every ring, even
      // where the even-odd slab contains a courtyard. Only splice a single
      // monotone run on the original exterior. Keep the raster's small steps
      // outside the two cuts and never attach to another wing.
      const left=1.5,right=W-1.5;
      type Cut={ring:number;i:number;x:number;y:number;sign:number};
      const cuts:Cut[]=[];
      let blocked=false;
      [...paths,...roofs].forEach((ring,k)=>{
        const path=ring.map(local);
        let contains=false;
        path.forEach((a,i)=>{
          const b=path[(i+1)%path.length];
          if((a.y>D/2)!==(b.y>D/2)&&a.x+(b.x-a.x)*(D/2-a.y)/(b.y-a.y)>W/2)contains=!contains;
          const lo=Math.min(a.x,b.x),hi=Math.max(a.x,b.x);
          if(hi<left||lo>right)return;
          if(Math.max(a.y,b.y)>1.5&&Math.min(a.y,b.y)<=D)blocked=true;
          if((lo===left||hi===left||lo===right||hi===right)&&Math.max(a.y,b.y)>=-1.5&&Math.min(a.y,b.y)<=D)blocked=true;
          for(const x of [left,right])if(lo<x&&x<hi){
            const y=a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x);
            if(Math.abs(y)<=1.5)cuts.push({ring:k,i,x,y,sign:Math.sign(b.x-a.x)});
          }
        });
        if(contains)blocked=true;
      });
      if(blocked||cuts.length!==2||cuts[0].ring>=paths.length||cuts[0].ring!==cuts[1].ring||cuts[0].sign!==cuts[1].sign||cuts[0].x===cuts[1].x)continue;
      const [a,z]=cuts.sort((a,b)=>(a.x-b.x)*a.sign),ring=paths[a.ring];
      const keep=(a.i-z.i+ring.length)%ring.length||ring.length;
      const retained=Array.from({length:keep},(_,i)=>ring[(z.i+1+i)%ring.length]);
      for(let i=(a.i+1)%ring.length;i!==(z.i+1)%ring.length;i=(i+1)%ring.length){
        const p=local(ring[i]);
        const prev=local(ring[(i+ring.length-1)%ring.length]);
        if(p.x<=left||p.x>=right||Math.abs(p.y)>1.5||(p.x-prev.x)*a.sign<-.15)blocked=true;
      }
      if(blocked||retained.length+4>512||paths.reduce((n,r)=>n+r.length,0)-ring.length+retained.length+4>4096)continue;
      const deck=[point(a.x,a.y),point(a.x,D),point(z.x,D),point(z.x,z.y)];
      if(!deck.every(valid))continue;
      const footprints=paths.map((r,i)=>i===a.ring?[...retained,...deck]:r);
      // Re-test the oblique track at the printed angle, keeping the jambs
      // and the original solid wall whenever the panel evidence fails.
      const threshold=thresholds[0],ends=span(threshold);
      // Use the first and last covered pixels. The two rail bands span
      // seven pixels behind the clear terrace at the extraction resolution.
      const short={a:point(Math.round(ends.l),-3.5),b:point(Math.round(ends.r)-1,-3.5)};
      const found=traceSliders(sheet,[short],footprints);
      result={...result,footprints,decks:[...result.decks??[],deck]};
      if(found.sliders.length===1&&found.walls.length===2&&active.length<480&&(result.sliders?.length??0)<80){
        const {a,b}=local(threshold.a).x<local(threshold.b).x?threshold:{a:threshold.b,b:threshold.a};
        const glass=found.sliders[0];
        result={...result,structuralWalls:active.flatMap(wall=>wall===threshold?[{a,b:glass.a},{a:glass.b,b}]:[wall]),
          sliders:[...result.sliders??[],glass]};
      }
      break;
    }
  }
  return result;
}
