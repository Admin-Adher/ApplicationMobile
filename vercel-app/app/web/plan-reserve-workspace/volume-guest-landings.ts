import type {VolumeLevel} from './volume-geometry';
import type {Bay,RowSpace} from './volume-guest-row';
import type {FixtureFinish} from './volume-fixture-finishes';

const {abs}=Math;
export function guestLandings({span,box,rect,P}:RowSpace,n:VolumeLevel,bays:Bay[]=[]):VolumeLevel{
  if((!n.guestFloors?.length&&bays.length<2)||n.measuredFloors||n.cover||!n.footprints?.length||n.footprints.length>60||
    !n.halls?.length||!n.stairs?.length||!n.structuralWalls?.length||!n.sliders?.length)return n;
  const walls=(n.guestWallView??n.structuralWalls).map(span);
  const doors=[...n.passages??[],...n.doors??[]].map(span).filter(s=>s.h<1&&s.w>17);
  const h=walls.filter(z=>z.h<.5),v=walls.filter(z=>z.w<.5);
  // A prepared page can split the slab into rings or omit the room label.
  // An entry does not depend on room labels. Retain the renderer's even-odd
  // slab clip and derive only the local material from verified bay edges.
  const rooms=(n.guestFloors??[]).map(q=>box(q.ring));
  for(const {hall,glass,walls} of bays){
    if(rooms.some(q=>glass.x>=q.l&&glass.x<=q.r&&abs(q.b-glass.y)<3))continue;
    const l=walls.find(a=>a.x<=glass.l),r=walls.find(a=>a.x>=glass.r);
    if(l&&r)rooms.push(box(rect(l.x,hall.y,r.x,glass.y)));
  }
  if(!rooms.length)return n;
  const rings=n.footprints.filter(q=>q.length>=3&&q.length<=512);
  const slab=rings.map(box).find(q=>rooms.every(a=>a.x>=q.l&&a.x<=q.r&&a.y>=q.t&&a.y<=q.b));
  if(!slab)return n;
  const patches:FixtureFinish[]=[],outline=slab.q.length<=64?slab.q:rect(slab.l,slab.t,slab.r,slab.b);
  const changes=new Map<typeof walls[number],typeof walls[number]['s']>();
  const extra:typeof n.structuralWalls=[];
  const paint=(l:number,t:number,r:number,b:number,finish:'living'|'terrace')=>{
    if(l<slab.l||r>slab.r||t<slab.t||b>slab.b||r<=l||b<=t)return;
    patches.push({points:rect(l,t,r,b),finish,printed:true,localGrid:true});
  };
  const arrivals=n.stairs.map(box);
  const seats=(n.loungers??[]).map(box);
  for(const a of rooms){
    const hall=n.halls.map(span).find(s=>abs(s.y-a.t)<2&&s.l>=a.l&&s.r<=a.r);
    if(!hall)continue;
    const entry=doors.find(s=>abs(s.x-hall.x)<5&&hall.y-s.y>80&&hall.y-s.y<135);
    if(!entry)continue;
    paint(hall.l,entry.y,hall.r,hall.y,'living');
    // End the two parallel traces of a wet service duct at the
    // vestibule wall, without extending either trace over the door.
    for(const side of v.filter(b=>abs(b.x-hall.r)<1&&b.t>entry.y&&b.t<entry.y+9&&b.b>entry.y+24)){
      const bottom=h.find(s=>abs(s.y-side.t)<1&&s.w>75&&s.l>=entry.r-1&&s.l<side.x);
      const top=h.find(s=>s.w>75&&s.l>=entry.r-1&&s.l<=side.x&&s.y<entry.y&&entry.y-s.y<8);
      if(!bottom||!top||side.x-entry.r>6)continue;
      for(const s of [bottom,top])changes.set(s,{...s.s,a:P(side.x,s.y),b:P(s.r,s.y)});
      for(const other of v.filter(b=>abs(b.x-side.x)<1&&b.t>side.b&&b.b<=hall.y+1))
        for(const z of h.filter(z=>z.y>other.t&&z.y<other.b&&z.l<other.x&&other.x-z.l<6&&z.r>other.x+8))
          changes.set(z,{...z.s,a:P(other.x,z.y),b:P(z.r,z.y)});
      changes.set(side,{...side.s,a:P(side.x,top.y),b:P(side.x,side.b)});
    }
  }
  // Communicating doors across a pair of wardrobes enclose a short
  // vestibule. Both cross walls and both openings must be present.
  const cross=[...n.passages??[],...n.doors??[]].map(span).filter(s=>s.w<.5&&s.h>15);
  for(const a of cross){
    const b=cross.find(b=>b.x-a.x>28&&b.x-a.x<48&&abs(a.y-b.y)<4&&abs(a.h-b.h)<5);
    if(!b||!n.halls.some(s=>abs(span(s).r-a.x)<3)||!n.halls.some(s=>abs(span(s).l-b.x)<3))continue;
    const rails=h.filter(s=>abs(s.l-a.x)<2&&abs(s.r-b.x)<2&&abs(s.y-a.y)<18).sort((a,b)=>a.y-b.y);
    if(rails.length===2&&rails[0].y<=a.t+1&&rails[1].y>=a.b-1)paint(a.x,rails[0].y,b.x,rails[1].y,'living');
  }
  const front=rooms[0].b;
  if(seats.length>=rooms.length/2&&rooms.every(a=>abs(a.b-front)<3)&&slab.b-front>40&&slab.b-front<90){
    for(const a of rooms)paint(a.l,a.b,a.r,slab.b,'terrace');
  }
  for(const a of arrivals){
    const l=v.find(s=>s.x<a.l&&s.x>a.l-8&&s.t<a.t-25&&s.b>a.b+15);
    const r=v.find(s=>s.x>a.r&&s.x<a.r+8&&s.t<a.t-25&&s.b>a.b+15);
    const entry=doors.find(z=>abs(z.x-a.x)<4&&z.l>=a.l-1&&z.r<=a.r+1&&z.y<a.t&&z.y>a.t-100);
    if(!l||!r||!entry||!h.some(s=>abs(s.y-front)<2&&s.l<=l.x&&s.r>=r.x))continue;
    paint(l.x,entry.y,r.x,a.t,'living');
    paint(l.x,a.b,r.x,front,'living');
    paint(l.x,a.t,a.l,a.b,'living');
    paint(a.r,a.t,r.x,a.b,'living');
    if(seats.some(s=>s.x>l.x&&s.x<r.x&&s.t>front))paint(l.x,front,r.x,slab.b,'terrace');
    if(l.t<entry.y&&entry.y-l.t<8&&h.some(s=>s.l<l.x&&abs(s.r-entry.l)<1&&abs(s.y-entry.y)<2))
      changes.set(l,{...l.s,a:P(l.x,entry.y-1),b:P(l.x,l.b)});
    for(const s of h.filter(s=>s.y>=r.t-1&&s.y<a.b&&s.r>r.x+8&&s.l<r.x&&s.l>r.x-8))
      changes.set(s,{...s.s,a:P(r.x,s.y),b:P(s.r,s.y)});
    if(r.x-entry.r>4&&r.x-entry.r<10&&r.t<=entry.y&&!h.some(s=>abs(s.y-entry.y)<2&&s.l<r.x&&s.r>entry.r))
      extra.push({a:P(entry.r,entry.y),b:P(r.x,entry.y)});
  }
  if(!patches.length||patches.length>120)return n;
  return {...n,measuredFloors:{outline,patches},guestWallView:[...walls.map(s=>changes.get(s)??s.s),...extra]};
}
