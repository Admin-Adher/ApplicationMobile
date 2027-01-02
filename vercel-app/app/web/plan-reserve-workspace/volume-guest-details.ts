import {dryBays,terraceEdge} from './volume-terrace-edge';
import {rowSeating} from './volume-row-seating';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {RowSpace,Bay} from './volume-guest-row';
import {defaultCeiling,metersAtScale,parseCeilingMeters} from './volume-heights';
import {wallGauge} from './volume-jamb-ends';

const {abs,min,max}=Math;
type Span=ReturnType<RowSpace['span']>;
export function guestDetails(space:RowSpace,n:VolumeLevel,bays:Bay[]):VolumeLevel{
  if(!n.guestWallView||!n.measuredFloors||bays.length<2||n.rooms.some(r=>r.confirmed)||
    (n.panelTracks?.length??0)>100||(n.bedsideLights?.length??0)>120||
    (n.rugs?.length??0)>120||(n.sofas?.length??0)>120)return n;
  const {P,X,Y,box,rect,span,ink}=space;
  const walls=n.guestWallView.map(span);
  const tracks=[...n.panelTracks??[]],lamps=[...n.bedsideLights??[]],rugs=[...n.rugs??[]];
  const moved=new Map<Point[],Point[]>();
  const breadth=n.metersPerWidth??metersAtScale(n.width,n.printScale);
  const half=breadth?wallGauge((parseCeilingMeters(n.ceilingMeters)??defaultCeiling)*2000/breadth,0)/2:0;
  // A side approach alone does not establish a door. Require two jambs,
  // parallel ink across the gap and clear space next to the runners.
  function leaf(z:Span){
    const v=z.w<.5,k=v?z.x:z.y,a=v?z.t:z.l,b=v?z.b:z.r;
    if(min(z.w,z.h)>.5||b-a<16||b-a>25||tracks.length>=120)return;
    const axis=(q:Span)=>v?q.w<.5&&abs(q.x-k)<2:q.h<.5&&abs(q.y-k)<2;
    const on=walls.filter(axis);
    if(!on.some(q=>abs((v?q.b:q.r)-a)<1.5)||!on.some(q=>abs((v?q.t:q.l)-b)<1.5)||
      [...on,...[...tracks,...n.doors??[],...n.passages??[]].map(span).filter(axis)]
        .some(q=>(v?q.t:q.l)<b-1&&(v?q.b:q.r)>a+1))return;
    const score=(d:number)=>{
      let hits=0;
      for(let j=0;j<16;j++){
        const u=a+(b-a)*(j+.5)/16;
        if(v?ink(k+d,u,185):ink(u,k+d,185))hits++;
      }
      return hits;
    };
    if(score(0)>=12&&max(score(-1),score(1))>=12&&min(score(-4),score(4),score(-5),score(5))<=7)
      tracks.push({...z.s,panels:1});
  }
  for(const {beds,glass,hall,walls:sides,side} of bays){
    const inRoom=(q:Point[])=>{const a=box(q);return a.x>glass.l&&a.x<glass.r&&a.y>hall.y&&a.y<glass.y;};
    const wet=(q:Point[])=>{const a=box(q);return a.x>glass.l&&a.x<glass.r&&a.y>side.y-glass.w&&a.y<hall.y;};
    if(n.basins?.filter(wet).length===2&&n.toilets?.filter(wet).length===1&&n.baths?.filter(wet).length===1){
      leaf(side);
      for(const q of n.slidingAccess?.map(span)??[])
        if(q.h<.5&&q.l>glass.l&&q.r<glass.r&&q.y>side.b&&q.y<hall.y)leaf(q);
    }
    const group=beds.slice().sort((a,b)=>a.t-b.t);
    const head=X(group[0].q[0]),dir=group[0].x>head?1:-1;
    const wall=sides.filter(q=>dir*(head-q.x)>0&&abs(q.x-head)<11&&q.t<hall.y+3&&q.b>=glass.y-1);
    if(wall.length!==1||!half||half>4||group.some(z=>abs(X(z.q[0])-head)>1||abs(X(z.q[1])-head)>1))continue;
    const edge=wall[0].x+dir*(wall[0].s.widthPct?wall[0].s.widthPct*10:half);
    const stands=n.nightstands?.filter(inRoom).map(box).sort((a,b)=>a.t-b.t);
    const twin=group.length===2;
    if(!stands||stands.length!==(twin?1:2)||stands.some(z=>abs(X(z.q[0])-head)>1||abs(X(z.q[1])-head)>1||
      dir*(z.x-head)<1||z.h<8||z.h>23||z.w>11||z.t<hall.y||z.b>glass.y||
      group.some(b=>z.t<b.b-.2&&z.b>b.t+.2))||dir*(head-edge)<0||abs(head-edge)>8)continue;
    if(twin?stands[0].t<group[0].b-.2||stands[0].b>group[1].t+.2:
      abs(stands[0].b-group[0].t)>5||abs(stands[1].t-group[0].b)>5)continue;
    // Keep the front edges, including the end of the shared twin
    // table. Extend only the rear edge to the rendered partition.
    for(const z of stands){
      const [a,b,c,d]=z.q;
      moved.set(z.q,[P(edge,Y(a)),P(edge,Y(b)),c,d]);
      const front=(X(c)+X(d))/2,x=(front+edge)/2;
      const y=twin?(group[0].b+group[1].t)/2:z.h>14?z.b-5:z.y;
      const r=min(3.35,abs(front-edge)*.44,y-z.t-.1,z.b-y-.1);
      let hits=0,clear=0;
      for(let i=0;i<24;i++){
        const t=i*Math.PI/12,at=(s:number)=>ink(x+s*Math.cos(t),y+s*Math.sin(t),226);
        if([2.4,3.2,3.9].some(at))hits++;
        if(!at(4.5))clear++;
      }
      if(r>2.5&&hits>=15&&clear>=3&&lamps.length<120&&!lamps.some(q=>abs(box(q).x-x)<6&&abs(box(q).y-y)<6))
        lamps.push(rect(x-r,y-r,x+r,y+r));
    }
    for(const q of n.headboardBackings??[]){
      const [a,b,c,d]=q;
      if(abs(X(a)-head)<1&&abs(X(b)-head)<1&&abs(X(c)-edge)<2&&abs(X(d)-edge)<2&&
        group.some(z=>abs(z.t-box(q).t)<1&&abs(z.b-box(q).b)<1))
        moved.set(q,[a,b,P(edge,Y(c)),P(edge,Y(d))]);
    }
    if(twin)continue;
    const sofa=n.sofas?.filter(q=>q.length===4&&inRoom(q)).map(box);
    if(sofa?.length!==1||sofa[0].t<stands[1].b||abs(X(sofa[0].q[0])-head)>2||abs(X(sofa[0].q[1])-head)>2)continue;
    const couch=sofa[0],shift=edge-X(couch.q[0]);
    if(abs(shift)<8&&dir*shift<=0)moved.set(couch.q,couch.q.map(p=>P(X(p)+shift,Y(p))));
    // Follow the faint rug outline from behind the foot bench to
    // the settee. Reject borders supported by furniture alone.
    const bench=n.benches?.filter(inRoom).map(box);
    if(bench?.length!==1||rugs.some(inRoom)||rugs.length>=120)continue;
    const x0=dir>0?bench[0].r:bench[0].l,top=hall.y+2,bottom=couch.b+1;
    let best=0,border=x0;
    for(let d=1;d<=8;d++){
      const x=x0+dir*d;
      let hits=0;
      for(let i=0;i<56;i++)if(ink(x,top+(bottom-top)*(i+.5)/56,248))hits++;
      if(hits>best){best=hits;border=x;}
    }
    const across=(y:number)=>{
      let hits=0;
      for(let i=0;i<32;i++)if([-1,0,1].some(d=>ink(border+(edge-border)*(i+.5)/32,y+d,248)))hits++;
      return hits;
    };
    if(best>=36&&across(top)>=21&&across(bottom)>=21&&bottom<glass.y-3)
      rugs.push(rect(min(edge,border),top,max(edge,border),bottom));
  }
  // A service wing has an external threshold separating a pair of
  // long walls. Trace each landing around the flight, never through it.
  const patches=n.measuredFloors.patches.slice(),slab=box(n.measuredFloors.outline);
  const extra:NonNullable<VolumeLevel['guestWallView']>=[];
  const h=walls.filter(z=>z.h<.5),v=walls.filter(z=>z.w<.5);
  const finish=(l:number,t:number,r:number,b:number,kind:'living'|'laundry'='living')=>{
    if(l<slab.l||r>slab.r||t<slab.t||b>slab.b||r<=l||b<=t||patches.length>=120)return;
    for(const z of patches){
      const a=box(z.points);
      if(min(r,a.r)>max(l,a.l)+.01&&min(b,a.b)>max(t,a.t)+.01)return;
    }
    patches.push({points:rect(l,t,r,b),finish:kind,printed:true,localGrid:true});
  };
  const doors=[...n.passages??[],...n.doors??[]].map(span);
  const thresholds=(n.thresholds??[]).map(span);
  for(const a of (n.stairs??[]).map(box)){
    const outer=thresholds.find(s=>s.w<.5&&s.x<a.l-5&&s.x>a.l-16&&s.t>a.b&&s.t<a.b+32);
    if(!outer)continue;
    const left=outer.x;
    const pier=(n.posts??[]).map(span).find(z=>abs(z.l-left)<2&&abs(z.y-a.t)<8&&z.w>8&&z.w<13);
    const inner=v.find(s=>s.x>left+5&&s.x<a.l&&abs(s.b-outer.t)<1&&s.t>a.t&&s.t<a.y);
    const far=v.find(s=>s.x>a.r&&s.x<a.r+12&&s.t<a.t&&s.b>=outer.b);
    const gate=doors.find(s=>s.w<.5&&abs(s.x-left)<1&&inner&&abs(s.b-inner.t)<1);
    const head=h.find(s=>abs(s.y-a.t)<4&&s.l<a.l&&s.r>a.r);
    const window=(n.openings??[]).map(span).find(s=>s.h<.5&&s.l>left&&s.l<a.l&&s.r>=a.r-1&&s.y<a.t-55);
    if(!pier||!inner||!far||!gate||!head||!window||abs(inner.x-pier.r)>1||
      !n.serviceSinks?.map(box).some(q=>q.x>left&&q.x<a.r&&q.y>window.y&&q.y<head.y))continue;
    const partition=v.find(z=>abs(z.x-window.r)<3&&abs(z.t-window.y)<2&&z.b<head.y&&head.y-z.b<18);
    if(!partition||head.r>far.x+18)continue;
    finish(left,window.y,partition.x,head.y,'laundry');
    finish(partition.x,partition.b,head.r,head.y,'laundry');
    finish(inner.x,head.y,far.x,a.t);
    finish(inner.x,a.t,a.l,a.b);
    finish(a.r,a.t,far.x,a.b);
    finish(inner.x,a.b,far.x,outer.t);
    finish(left,outer.t,far.x,outer.b);
    finish(left,gate.t,inner.x,gate.b);
    const exit=thresholds.find(z=>z.h<.5&&abs(z.r-left)<1&&abs(z.y-outer.b)<16&&z.w>40&&z.w<100);
    const opposite=v.find(z=>exit&&abs(z.x-exit.l)<1&&abs(z.b-exit.y)<2&&abs(z.t-window.y)<3);
    if(exit&&opposite){
      const top=min(opposite.t,window.y);
      finish(exit.l,top,left,exit.y);
      const rail=(n.rails??[]).map(span).find(s=>s.h<.5&&s.w>slab.w*.85&&s.y<top-30&&s.y>top-100);
      if(rail&&bays.every(b=>b.glass.l>=rail.l&&b.glass.r<=rail.r&&b.hall.y>top))finish(rail.l,rail.y,rail.r,top);
    }
    const solid=(x:number,y:number,u:number,t:number)=>{
      let hits=0;
      for(let i=0;i<16;i++){
        const f=(i+.5)/16;
        if([-1,0,1].some(d=>ink(x+(u-x)*f+(u===x?d:0),y+(t-y)*f+(t===y?d:0))))hits++;
      }
      return hits>=13;
    };
    if(h.some(z=>abs(z.y-gate.t)<1&&z.l<inner.x&&z.r>left)||
      v.some(z=>abs(z.x-inner.x)<1&&z.t<gate.t&&z.b>head.y)||
      !solid(inner.x,head.y,inner.x,gate.t)||!solid(left,gate.t,inner.x,gate.t)||!solid(left,gate.b,inner.x,gate.b))continue;
    extra.push({a:P(inner.x,head.y),b:P(inner.x,gate.t),widthPct:inner.s.widthPct},
      ...[gate.t,gate.b].map(y=>({a:P(left,y),b:P(inner.x,y),widthPct:inner.s.widthPct})));
  }
  // Opposite annex: verify the compartment and the two successive
  // doorways before assigning a neutral service finish.
  for(const end of h.filter(s=>s.w>65&&s.w<94&&s.y>slab.b-18&&s.l<slab.l+20)){
    const side=v.find(s=>abs(s.x-end.r)<1&&s.b>=end.y&&s.h>280);
    const entry=doors.find(s=>side&&s.h<1&&s.l>end.l&&s.r<end.r&&s.y>side.t&&s.y<side.t+10);
    if(!side||!entry||!v.some(z=>abs(z.x-end.l)<1&&z.t<end.y-100&&z.b>=end.y))continue;
    const cross=doors.filter(s=>s.h<1&&s.l>end.l&&s.r<end.r&&s.y>entry.y+130&&s.y<end.y&&
      h.some(z=>abs(z.y-s.y)<1&&abs(z.l-end.l)<1&&abs(z.r-s.l)<1)&&
      h.some(z=>abs(z.y-s.y)<1&&abs(z.l-s.r)<1&&abs(z.r-end.r)<1));
    if(cross.length===2&&n.guestMarks?.filter(m=>m.kind==='round'&&box(m.ring).x>end.l&&box(m.ring).x<end.r).length===2)
      finish(end.l,entry.y,end.r,end.y,'laundry');
  }
  // On the hall side a cross wall may be traced past its supporting
  // jamb. Only trim a repeated overrun into an empty vestibule, never
  // the head of an entry door or a perpendicular continuation.
  const ends=new Map<Span['s'],Span['s']>();
  for(const {hall,side} of bays){
    const sign=Math.sign(side.x-hall.x);
    const stubs=h.filter(z=>{
      const end=sign>0?z.l:z.r,d=sign*(side.x-end);
      return d>2&&d<7&&z.w>d+6&&z.y<hall.y&&z.y>side.y-50&&
        v.some(t=>abs(t.x-side.x)<.5&&t.t<=z.y&&t.b>=z.y)&&
        !v.some(t=>abs(t.x-end)<1&&t.t<=z.y&&t.b>=z.y)&&
        !doors.some(t=>abs(t.y-z.y)<2&&min(abs(t.l-end),abs(t.r-end))<2);
    });
    if(stubs.length<2)continue;
    for(const z of stubs){
      const s=ends.get(z.s)??z.s;
      const key=sign*(X(s.a)-X(s.b))<0?'a':'b';
      ends.set(z.s,{...s,[key]:P(side.x,z.y)});
    }
  }
  const fit=(q:Point[])=>moved.get(q)??q;
  const seated=rowSeating({...n,measuredFloors:{...n.measuredFloors,patches},guestWallView:[...n.guestWallView.map(q=>ends.get(q)??q),...extra],
    nightstands:n.nightstands?.map(fit),headboardBackings:n.headboardBackings?.map(fit),sofas:n.sofas?.map(fit),
    ...(lamps.length?{bedsideLights:lamps}:{}),...(rugs.length?{rugs}:{}),...(tracks.length?{panelTracks:tracks}:{})},space,half);
  return terraceEdge(dryBays(seated,space,bays),space);
}
