import {defaultCeiling,metersAtScale} from './volume-heights';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Frame={P:(x:number,y:number)=>Point;local:(p:Point)=>Point;inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;faint?:(x:number,y:number)=>boolean;scale:number};
const {abs,min,max}=Math;
const near=(x:number,y:number,t=1)=>abs(x-y)<t;

// Called only for a recognised inset suite. Measure in the local axes
// so rotation and the aspect ratio of the source sheet cancel out.
export function insetFittings(n:VolumeLevel,{local,P,inside,ink,faint,scale}:Frame):VolumeLevel{
  if(!faint||!n.guestWallView||n.rooms.some(r=>r.confirmed)||!(scale>0))return n;
  const box=(q:Point[])=>{
    const a=q.map(local),l=min(...a.map(p=>p.x)),r=max(...a.map(p=>p.x)),t=min(...a.map(p=>p.y)),b=max(...a.map(p=>p.y));
    return {q,l,t,r,b,w:r-l,h:b-t,x:(l+r)/2,y:(t+b)/2};
  };
  const items=(a?:Point[][])=>(a??[]).filter(q=>q.length===4).map(box).filter(inside);
  const hits=(v:boolean,k:number,a:number,b:number,dark=false)=>{
    let count=0;
    for(let i=0;i<32;i++){
      const u=a+(b-a)*(i+.5)/32;
      if((dark?ink:faint)(v?k:u,v?u:k))count++;
    }
    return count;
  };
  const peak=(v:boolean,k:number,a:number,b:number,dark=false,radius=2.5)=>{
    const scan=[];
    for(let x=k-radius;x<=k+radius+.01;x+=.25)scan.push({x,h:hits(v,x,a,b,dark)});
    const best=max(...scan.map(z=>z.h));
    if(best<26)return k;
    const run=scan.filter(z=>z.h>=best-1);
    const lo=run[0].x,hi=run[run.length-1].x;
    return hi-lo>2?k:(lo+hi)/2;
  };
  const rect=(l:number,t:number,r:number,b:number)=>[P(r,t),P(r,b),P(l,b),P(l,t)];
  const beds=items(n.beds),seats=items(n.benches),rugs=items(n.rugs).sort((a,b)=>a.y-b.y);
  const stands=items(n.nightstands).sort((a,b)=>a.y-b.y),lights=items(n.bedsideLights);
  let result=n;
  // The short inset has its own double edge. Restore the adjoining
  // section only when the outer rectangle continues on both sides.
  if(beds.length===1&&seats.length===1&&rugs.length===2&&stands.length===2){
    const bed=beds[0],seat=seats[0],[upper,lower]=rugs,[first,last]=stands;
    const start=peak(false,bed.t-2,seat.l+1,seat.r-1);
    const end=peak(false,seat.b,seat.l+1,seat.r-1);
    const split=peak(false,seat.t,seat.l+1,seat.r-1);
    const left=peak(true,seat.l-1,start+1,split-1);
    if((n.benches?.length??0)<100&&near(seat.r,bed.l,5)&&near(seat.b,bed.b,3)&&seat.h>bed.h*.48&&seat.h<bed.h*.72&&
       split-start>seat.w*1.35&&split-start<seat.w*2.35&&left<seat.l&&seat.l-left<2&&
       hits(false,start,seat.l+1,seat.r-1)>=28&&hits(false,split,seat.l+1,seat.r-1)>=28&&
       hits(false,split-2,seat.l+1,seat.r-1)<18&&hits(true,left,start+1,split-1)>=28&&
       hits(true,seat.r+.6,start+1,split-1)>=27&&hits(false,end,seat.l+1,seat.r-1)>=28&&
       !items(n.consoles).some(q=>q.r>left&&q.l<seat.r&&q.b>start&&q.t<split)){
      const pair=[rect(left,start,seat.r+.6,split),rect(seat.l,split,seat.r,end)];
      result={...result,benches:n.benches?.flatMap(q=>q===seat.q?pair:[q])};
    }
    // Trace the two independent textile outlines. The long one can
    // continue under a sofa. Ignore the callout beside the near edge.
    if(hits(true,upper.l-5,upper.t+2,upper.b-2)<22&&near(upper.b,bed.t,8)&&near(lower.t,bed.b,8)&&lower.h>upper.h*3&&
       near(upper.l,lower.l,4)&&near(first.l,upper.r,4)&&near(last.l,lower.r,4)&&
       near(first.b,bed.t,9)&&near(last.t,bed.b,9)&&first.h<last.h&&
       items(n.sofas).some(s=>s.t>lower.t&&s.b<lower.b&&s.l<lower.r)){
      // The clear strip along a backrest may be an inset in the
      // upholstered symbol. Keep the front fixed when the end lines
      // continue to a single uninterrupted wall behind the sofa.
      const couches=items(n.sofas);
      const couch=couches[0],breadth=n.metersPerWidth??metersAtScale(n.width,n.printScale);
      if(couches.length===1&&couch.w>20&&couch.h>couch.w*1.35&&couch.h<couch.w*2.15&&
         couch.t>last.b&&couch.t-last.b<14&&couch.b<lower.b&&near(couch.r,last.r,6)&&
         near(local(couch.q[0]).x,couch.r)&&near(local(couch.q[1]).x,couch.r)&&
         breadth&&Number.isFinite(breadth)&&breadth>0){
        const backs=n.guestWallView.map(s=>({...box([s.a,s.b]),s})).filter(z=>
          z.w<.4&&z.t<couch.t&&z.b>couch.b&&z.x>couch.r&&z.x<couch.r+couch.w*.3);
        if(backs.length===1){
          const wall=backs[0],width=wall.s.widthPct??(defaultCeiling*.065*100/breadth);
          const face=wall.x-width/(2*scale),gap=face-couch.r;
          const conflict=[...n.openings??[],...n.doors??[],...n.sliders??[],...n.passages??[],
            ...n.slidingAccess??[],...n.suiteAccess??[],...n.panelTracks??[],
            ...n.guestWallView.filter(s=>s!==wall.s)].map(s=>box([s.a,s.b])).some(z=>
              z.l<=wall.x+1&&z.r>=couch.r-1&&z.t<couch.b&&z.b>couch.t);
          const crosses=(y:number)=>[-.5,0,.5].some(d=>hits(false,y+d,couch.l+2,face-1)>27);
          const seam=(y:number)=>[-.75,0,.75].some(d=>
            hits(false,y+d,couch.r-couch.w*.25,couch.r)>26&&hits(false,y+d,couch.r-couch.w*.25,couch.r,true)>6);
          if(!conflict&&gap>1&&gap<couch.w*.16&&hits(true,face,couch.t+1,couch.b-1,true)>28&&
             crosses(couch.t)&&crosses(couch.b)&&hits(true,couch.l-1,couch.t+2,couch.b-2)>26&&
             seam(couch.y-couch.h*.15)&&seam(couch.y+couch.h*.15)&&
             hits(true,couch.x,couch.t+1,couch.b-1,true)<20){
            const fitted=couch.q.map((p,i)=>i<2?P(face,local(p).y):p);
            result={...result,sofas:n.sofas?.map(q=>q===couch.q?fitted:q),
              threePanelBacks:[...n.threePanelBacks??[],fitted[0]]};
          }
        }
      }
      const replace=new Map<Point[],Point[]>();
      for(const q of rugs){
        const l=peak(true,q.l,q.t+2,q.b-3);
        const t=peak(false,q.t,q===lower?q.x+3:q.l+2,q.r-4);
        const b=peak(false,q.b,q.l+2,q.r-4);
        if(hits(true,l,t+2,b-2)<27||hits(false,b,q.l+2,q.r-4)<26||
           hits(false,t,q===lower?q.x+3:q.l+2,q.r-4)<25)continue;
        // Use the exposed far side between the long cabinet and sofa as
        // a width reference where the bedside overlaps the carpet.
        const sofa=items(n.sofas).find(s=>s.t>lower.t&&s.b<lower.b&&s.l<lower.r)!;
        const edge=peak(true,lower.r,last.b+1,sofa.t-1);
        const r=sofa.t-last.b>5&&hits(true,edge,last.b+1,sofa.t-1)>=26?
          l+edge-lower.l:q.r;
        replace.set(q.q,rect(l,b,r,t));
      }
      if(replace.size===2)result={...result,rugs:n.rugs?.map(q=>replace.get(q)??q)};
      for(const s of stands){
        const lamp=lights.filter(z=>near(z.x,s.x,3)&&z.y>s.t&&z.y<s.b);
        if(lamp.length!==1||hits(true,s.l,s.t+3,s.b-3,true)<24)continue;
        const t=peak(false,s.t,s.l+3,s.r-2,true),b=peak(false,s.b,s.l+3,s.r-2,true);
        const l=peak(true,s.l,s.t+3,s.b-3,true);
        if(hits(false,t,l+3,s.r-2,true)<23||hits(false,b,l+3,s.r-2,true)<23)continue;
        const x=(l+s.r)/2,y=s===first?b-s.w*.67:t+s.w*.67;
        const light=lamp[0],radius=min(light.w/2,(s.r-l)*.44);
        if(!near(y,light.y,3)||y-radius<t||y+radius>b)continue;
        replace.set(s.q,s===first?rect(l,b,s.r,t):rect(l,t,s.r,b));
        replace.set(light.q,[P(x-radius,y-radius),P(x+radius,y-radius),P(x+radius,y+radius),P(x-radius,y+radius)]);
      }
      result={...result,nightstands:n.nightstands?.map(q=>replace.get(q)??q),
        bedsideLights:n.bedsideLights?.map(q=>replace.get(q)??q)};
    }
  }
  // Opposed fixtures in a narrow compartment. The wall detector can
  // follow the wardrobe edge instead of the two faces of its partition.
  const pans=items(n.toilets);
  if(pans.length!==1)return result;
  const pan=pans[0];
  const sinks=items(n.basins).filter(z=>near(z.y,pan.y,3)&&z.l>pan.r+12);
  if(sinks.length!==1||local(pan.q[0]).x>pan.x)return result;
  const basin=sinks[0];
  const counters=items(n.insetCounters).filter(z=>z.l<basin.l&&z.r>basin.r&&z.t<basin.t&&z.b>basin.b);
  if(counters.length!==1||local(basin.q[0]).x<basin.x)return result;
  const top=counters[0];
  const trace=<T extends {a:Point;b:Point}>(s:T)=>({...box([s.a,s.b]),s});
  const doors=n.doors?.map(trace).filter(z=>z.h<.4&&near(z.y,top.t)&&z.l>pan.r&&z.r<top.l&&z.w>18&&z.w<30);
  if(doors?.length!==1||top.h<30||top.h>43||top.w<13||top.w>23)return result;
  const gap=doors[0];
  const walls=n.guestWallView.map(trace);
  const a=walls.find(z=>near(z.r,gap.l)&&z.h<.4&&near(z.y,gap.y)&&z.l<pan.l);
  const b=walls.find(z=>near(z.l,gap.r)&&z.h<.4&&near(z.y,gap.y)&&near(z.r,top.r));
  const side=walls.find(z=>near(z.t,gap.y)&&near(z.b,top.b)&&z.w<.4&&z.x<pan.l&&near(z.x,pan.l,3));
  const rear=walls.find(z=>z.h<.4&&near(z.y,top.b,2)&&z.l<pan.l&&z.r>basin.r&&z.s.widthPct);
  const back=walls.find(z=>z.w<.4&&near(z.x,top.r,2)&&z.t<gap.y&&near(z.b,top.b)&&z.s.widthPct);
  if(!a||!b||!side||!rear||!back||side.s.widthPct||!rear.s.widthPct||!back.s.widthPct)return result;
  const blocked=[...n.passages??[],...n.doors??[],...n.openings??[],...n.slidingAccess??[],...n.panelTracks??[]]
    .filter(s=>s!==gap.s).map(trace).some(z=>z.r>side.x&&z.l<back.x&&z.b>=gap.y-1&&z.t<top.b);
  if(blocked)return result;
  const hinge=peak(true,gap.l,gap.y+6,pan.t-1,true);
  const lip=rear.y-rear.s.widthPct/(2*scale);
  const face=back.x-back.s.widthPct/(2*scale);
  // Locate the second dark rail on both jambs and the open leaf.
  const rail=(y:number)=>min(hits(false,y,pan.l+2,gap.l-1,true),hits(false,y,gap.r+1,face-2,true));
  let inner=gap.y;
  for(let y=gap.y+3;y<gap.y+7;y+=.25)if(rail(y)>=26)inner=y-.5;
  if(inner-gap.y<3||inner-gap.y>6||rail(gap.y)<24||rail(inner+2)>20||
     hits(true,hinge,gap.y+6,pan.t-1,true)<26||hinge<gap.l+.4||hinge>gap.l+2.6||
     hits(true,top.l,inner+1,lip-1,true)<25||hits(true,basin.r,inner+1,lip-1,true)<25||
     face<=basin.r||face>top.r||lip<=basin.b||lip>top.b||near(hinge,pan.r,2))return result;
  const axis=(inner+gap.y)/2,widthPct=(inner-gap.y)*scale;
  const cy=(inner+lip)/2;
  const edge=pan.l+.5;
  // The door leaf and bowl can merge at low raster resolution.
  // Leave the swing clear and cap the adjustment of the original pan.
  const nose=min(hinge-1.6,pan.r+pan.w*.17);
  if(abs(pan.y-cy)>1.5||abs(basin.y-cy)>1.5||hits(true,edge,inner+1,pan.t-1,true)<26||
     hits(true,nose,cy-2,cy+2,true)<23||nose<=pan.r||side.x*2-edge<0)return result;
  const returns=walls.filter(z=>z.w<.4&&near(z.t,top.b)&&z.x>top.l&&z.x<basin.r&&z.b>rear.y+8);
  const shift=(p:Point)=>P(local(p).x<gap.x?hinge:gap.r,axis);
  const wash=rect(basin.l,cy+basin.h/2,basin.r,cy-basin.h/2);
  const wc=rect(edge-(nose-edge)*.0125,cy-pan.h/2,nose,cy+pan.h/2).reverse();
  return {...result,
    guestWallView:n.guestWallView.map(s=>{
      if(returns.length===1&&s===returns[0].s&&local(s.a).y<rear.y)
        return {...s,a:P(returns[0].x,rear.y)};
      if(s===side.s)return {...s,a:P(side.x,axis),b:P(side.x,top.b),widthPct:2*(edge-side.x)*scale};
      if(s===a.s)return {...s,a:P(a.l,axis),b:P(hinge,axis),widthPct};
      if(s===b.s)return {...s,a:P(gap.r,axis),b:P(b.r,axis),widthPct};
      return s;
    }),
    doors:n.doors?.map(s=>s===gap.s?{...s,a:shift(s.a),b:shift(s.b),widthPct}:s),
    insetCounters:n.insetCounters?.map(q=>q===top.q?rect(top.l,lip,face,inner):q),
    toilets:n.toilets?.map(q=>q===pan.q?wc:q),
    basins:n.basins?.map(q=>q===basin.q?wash:q)};
}
