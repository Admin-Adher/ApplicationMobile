import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Frame={P:(x:number,y:number)=>Point;local:(p:Point)=>Point;inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;scale:number};
type Wall={a:Point;b:Point;widthPct?:number};
const {abs,min,max}=Math;
const near=(x:number,y:number,d=1)=>abs(x-y)<d;

// Refine a bounded arrival with an inset pier, a closet, a double
// washstand and a transverse tub wall. Work in the wing's own basis.
export function stairBay(n:VolumeLevel,{P,local,inside,ink,scale}:Frame):VolumeLevel{
  if(!n.guestWallView||!n.stairs||!n.wingFloors||!n.sliders||!n.decks||!n.insetCounters||
    n.rooms.some(r=>r.confirmed)||!Number.isFinite(scale)||scale<=0)return n;
  const box=(q:Point[])=>{
    const a=q.map(local),l=min(...a.map(p=>p.x)),r=max(...a.map(p=>p.x)),t=min(...a.map(p=>p.y)),b=max(...a.map(p=>p.y));
    return {q,l,t,r,b,w:r-l,h:b-t,x:(l+r)/2,y:(t+b)/2};
  };
  const rect=(l:number,t:number,r:number,b:number)=>[P(l,t),P(r,t),P(r,b),P(l,b)];
  const flights=n.stairs.map(box).filter(inside);
  if(flights.length!==1)return n;
  const f=flights[0],run=n.stairRuns?.[n.stairs.indexOf(f.q)];
  if(!run?.arrival||!run.inferred||run.fold||run.exterior||f.w<30||f.w>55||f.h<110||f.l<9||f.l>21||
    !near(local(f.q[0]).x,f.l)||!near(local(f.q[0]).y,f.t)||!near(local(f.q[2]).x,f.r))return n;
  const trace=(s:Wall)=>({...box([s.a,s.b]),s});
  const all=n.guestWallView.map(trace).filter(inside),v=all.filter(z=>z.w<.5),h=all.filter(z=>z.h<.5);
  const cuts=[...n.passages??[],...n.doors??[],...n.slidingAccess??[],...n.openings??[],...n.suiteAccess??[]].map(trace);
  const end=v.find(z=>z.x>f.r+2&&z.x<f.r+12&&near(z.b,f.b,5)&&z.h>10&&z.h<29&&z.s.widthPct);
  if(!end)return n;
  const side=v.find(z=>near(z.x,end.x)&&near(z.b,end.t)&&z.t<3);
  const lining=v.find(z=>z.x<f.l&&z.x>f.l-7&&near(z.b,end.b)&&z.t<3);
  const cap=h.find(z=>z.l<1&&near(z.y,end.b)&&z.r>end.x&&z.r<end.x+6);
  const back=v.find(z=>near(z.t,end.b)&&z.x>end.x&&z.x<end.x+6&&z.h>30);
  const head=h.find(z=>z.l<end.x&&z.l>f.r-3&&z.t<3&&z.w>100);
  if(!side||!lining||!cap||!back||!head||!near(back.x,cap.r))return n;
  const tubWall=h.find(z=>near(z.y,back.b)&&z.l>7&&z.l<16&&z.r>back.x+20);
  const top=n.insetCounters.map(box).find(q=>near(q.l,back.x,3)&&near(q.t,end.t,3)&&near(q.b,back.b,3));
  const closet=n.wardrobes?.map(box).find(q=>near(q.l,back.x,3)&&near(q.b,end.t,3));
  if(!tubWall||!top||!closet||n.basins?.map(box).filter(z=>z.x>top.l&&z.x<top.r&&z.y>top.t&&z.y<top.b).length!==2||
    !n.baths?.map(box).some(q=>near(q.l,tubWall.l,8)&&near(q.t,tubWall.y,7)&&q.h>q.w*1.6)||
    cuts.some(z=>z.r>0&&z.l<back.x+2&&z.t<back.b&&z.b>0))return n;
  const coverage=(x:number,y:number,u:number,t:number,tol=0)=>{
    let count=0;
    for(let i=0;i<32;i++){
      const a=x+(u-x)*(i+.5)/32,b=y+(t-y)*(i+.5)/32;
      for(let d=-tol;d<=tol;d++)if(ink(a+(x===u?d:0),b+(t===y?d:0))){count++;break;}
    }
    return count;
  };
  // Pick a continuous stroke, ignoring the short interruptions of door
  // arcs. A blank drawing or isolated tread ends must not qualify.
  const stroke=(k:number,r:number,test:(p:number)=>number)=>{
    for(let d=0;d<=r;d+=.25)for(const p of [k-d,k+d])if(test(p)>=27)return p;
    return NaN;
  };
  const cheek=stroke(end.x-end.s.widthPct!/(2*scale),1.75,x=>coverage(x,f.t,x,end.b));
  const outer=stroke(back.x,2,x=>coverage(x,end.t,x,back.b-4));
  const inner=stroke(end.x+1,2,x=>coverage(x,cap.y+6,x,back.b-5));
  const left=stroke(lining.x+2,1.5,x=>coverage(x,f.t,x,end.b));
  const firstStep=stroke(f.t+1.25,1.25,y=>coverage(f.l+2,y,f.r-2,y));
  const lint=stroke(head.y+2,1.5,y=>coverage(end.x+4,y,head.r-6,y));
  const last=stroke(f.b,2,y=>coverage(f.l+2,y,f.r-2,y));
  const heel=stroke(cap.y+4,2,y=>coverage(f.l+2,y,f.r-2,y));
  if(![cheek,outer,inner,left,last,heel,firstStep,lint].every(Number.isFinite)||outer-inner<2||outer-inner>5||
    cheek<=f.r||cheek-f.r>6||f.l-left<0||f.l-left>5||heel-last<3||heel-last>8||
    coverage(0,heel,inner,heel,1)<28||coverage(cheek,head.y,side.x,head.y,2)<24)return n;
  const edits=new Map<Wall,Wall>();
  const vert=(l:number,r:number,t:number,b:number)=>({a:P((l+r)/2,t),b:P((l+r)/2,b),widthPct:(r-l)*scale});
  const cross=(l:number,r:number,t:number,b:number)=>({a:P(l,(t+b)/2),b:P(r,(t+b)/2),widthPct:(b-t)*scale});
  // Flush faces rather than independently extended centre lines. Keep
  // the change in thickness on the recess side only.
  edits.set(side.s,vert(cheek,outer,lint,end.t));
  edits.set(end.s,vert(cheek,outer,end.t,last));
  edits.set(lining.s,vert(2*lining.x-left,left,lint,last));
  edits.set(cap.s,cross(0,outer,last,heel));
  edits.set(back.s,vert(inner,outer,heel,back.b));
  edits.set(head.s,cross(cheek,head.r,lint,lint+5));
  for(const z of h)if(near(z.l,side.x)&&z.y>side.t&&z.y<=end.t+.1)
    edits.set(z.s,{a:P((cheek+outer)/2,z.y),b:P(z.r,z.y)});
  const upperReturn=h.find(z=>near(z.l,0)&&near(z.r,lining.x)&&near(z.y,lining.t));
  if(upperReturn)edits.set(upperReturn.s,cross(0,left,lint,lint+2));
  // End the returns on the face of the cross wall. Giving them a
  // physical width prevents the renderer adding another end cap.
  for(const z of v)if(z.x>outer&&near(z.t,head.y)&&z.b<end.t){
    const connected=h.some(a=>near(a.r,z.x)&&near(a.y,z.b));
    const half=connected?1.5:2.5;
    edits.set(z.s,vert(z.x-half,z.x+half,lint,z.b));
  }
  const stairs=n.stairs.map(q=>q===f.q?rect(left,firstStep,cheek,last):q);
  const align=(q:Point[])=>q.map(p=>{const z=local(p);return near(z.x,box(q).l)?P(outer,z.y):p;});
  const wardrobes=n.wardrobes?.map(q=>q===closet.q?align(q):q);
  const insetCounters=n.insetCounters.map(q=>q===top.q?align(q):q);
  const floors=n.wingFloors.map(g=>{
    if(!inside(box(g.outline)))return g;
    // The closed pocket has no floor tile pattern, door or furniture.
    // Leave the structural slab visible rather than assigning a landing.
    const patches=g.patches.filter(q=>{
      const z=box(q.points);
      return !(q.finish==='living'&&near(z.l,0)&&near(z.r,back.x,2)&&near(z.t,cap.y,2)&&near(z.b,back.b,2));
    });
    return {...g,patches:patches.map(q=>{
      const z=box(q.points);
      return q.finish==='living'&&near(z.t,0)&&z.r>outer?
        {...q,points:q.points.map(p=>{const a=local(p);return near(a.y,0)?P(a.x,lint):p;})}:q;
    })};
  });
  // Require two discrete runs on the room side of the partition, one
  // centred over the tub and one opposite the freestanding block.
  let doors=n.doors;
  const guestMarks=[...n.guestMarks??[]];
  const bath=n.baths.map(box).find(q=>near(q.l,tubWall.l,8)&&near(q.t,tubWall.y,7));
  const block=guestMarks.find(q=>q.kind==='block'&&near(box(q.ring).b,bath?.b??-10,6)&&
    box(q.ring).l>top.l-25&&box(q.ring).r<top.r);
  const jamb=v.find(z=>near(z.t,tubWall.y)&&near(z.x,tubWall.l));
  if(bath&&block&&jamb){
    const edge=tubWall.y+3.5;
    const runs:{l:number;r:number}[]=[];
    for(let x=Math.ceil(tubWall.l+4);x<tubWall.r-3;x++){
      if(!ink(x,edge)||!ink(x,edge+.5))continue;
      const prev=runs.at(-1);
      if(prev&&prev.r===x)prev.r++;else runs.push({l:x,r:x+1});
    }
    const bands=runs.filter(z=>z.r-z.l>=12&&z.r-z.l<=25);
    if(bands.length===2&&bands.every(({l,r},i)=>near((l+r)/2,i?box(block.ring).x:bath.x,3)&&
      !guestMarks.some(m=>near(box(m.ring).x,(l+r)/2,4)&&near(box(m.ring).y,edge,5)))){
      const face=min(bath.t,edge)-3;
      const rear=stroke(tubWall.y-4,1.5,y=>coverage(tubWall.l+2,y,tubWall.r-4,y));
      if(Number.isFinite(rear)&&face-rear>2&&face-rear<7){
        edits.set(tubWall.s,cross(jamb.x-2,tubWall.r,rear,face));
        edits.set(jamb.s,vert(jamb.x-2,jamb.x+2,face,jamb.b));
        edits.set(back.s,vert(inner,outer,heel,rear));
        const door=n.doors?.find(s=>near(trace(s).l,tubWall.r)&&near(trace(s).y,tubWall.y)&&trace(s).h<.5);
        const tail=door&&h.find(z=>near(z.l,trace(door).r)&&near(z.y,tubWall.y)&&z.w<10);
        if(door&&tail){
          edits.set(tail.s,cross(tail.l,tail.r,rear,face));
          doors=n.doors?.map(s=>s===door?{...door,...cross(local(s.a).x,local(s.b).x,rear,face)}:s);
        }
        for(const z of bands)guestMarks.push({kind:'shelf',ring:rect(z.l,face,z.r-1,face+3)});
      }
    }
  }
  // The door swing is drawn against one face of the short pier.
  // Recover the centre from the continuation beside the hand basin.
  const approach=v.find(z=>near(z.t,head.y)&&z.x>outer+10&&z.b<top.t&&z.h<24);
  if(approach){
    const sill=h.find(z=>near(z.l,side.x)&&near(z.r,approach.x)&&z.y>approach.b+16&&z.y<approach.b+40);
    const stub=sill&&v.find(z=>near(z.x,approach.x)&&near(z.b,sill.y)&&z.h<8);
    const continuation=sill&&v.find(z=>near(z.t,sill.y)&&z.h>20&&approach.x-z.x>1&&approach.x-z.x<4);
    const door=stub&&doors?.find(s=>near(trace(s).x,approach.x)&&near(trace(s).t,approach.b)&&near(trace(s).b,stub.t));
    if(sill&&stub&&continuation&&door&&trace(door).w<2&&
      coverage(approach.x,lint+2,approach.x,approach.b,1)>27&&
      coverage(continuation.x,sill.y+2,continuation.x,sill.y+12,1)>27){
      const x=continuation.x,half=approach.x-x+.5;
      edits.set(approach.s,vert(x-half,x+half,lint,approach.b));
      edits.set(stub.s,vert(x-half,x+half,stub.t,sill.y));
      edits.set(sill.s,cross(outer,x+half,stub.t,sill.y+3));
      edits.set(continuation.s,vert(x-half,x+half,sill.y,continuation.b));
      doors=doors?.map(s=>s===door?{...s,a:P(x,local(s.a).y),b:P(x,local(s.b).y),widthPct:half*2*scale}:s);
    }
  }
  const result={...n,doors,guestMarks,stairs,wardrobes,insetCounters,wingFloors:floors};
  const finish=()=>({...result,guestWallView:n.guestWallView!.map(s=>edits.get(s)??s)});
  const deck=n.decks.map(box).find(z=>near(z.l,0)&&near(z.r,head.r)&&near(z.b,400));
  if(!deck)return finish();
  const w=deck.r,y=deck.t;
  const spans=n.sliders.map(s=>({...trace(s),source:s})).filter(q=>near(q.y,y)&&q.l>=0&&q.r<=w).sort((a,b)=>a.l-b.l);
  if(spans.length!==2||spans.some(z=>z.h>.5||z.source.panels!==3||z.w<w*.36||z.w>w*.49))return finish();
  const [a,b]=spans;
  const start=h.find(z=>near(z.y,y)&&near(z.r,a.l)&&z.w<9);
  const mid=h.find(z=>near(z.y,y)&&near(z.l,a.r)&&near(z.r,b.l));
  const stop=h.find(z=>near(z.y,y)&&near(z.l,b.r)&&z.w<16);
  const divider=v.find(z=>near(z.b,y)&&z.x>a.r&&z.x<b.l);
  const returns=[0,w].map(x=>h.find(z=>near(z.l,x)||near(z.r,x)?z.w<18&&y-z.y>7&&y-z.y<20:false));
  const [lo,hi]=returns;
  if(!start||!mid||!stop||!divider||!lo||!hi||cuts.some(q=>q.r>0&&q.l<w&&q.b>min(lo.y,hi.y)&&q.t<y+4))return finish();
  const nearEdge=stroke(start.l,2,x=>coverage(x,lo.y+2,x,y-2));
  const farEdge=stroke(stop.r,2,x=>coverage(x,hi.y+2,x,y-2));
  const track=stroke(y+5,2,t=>coverage(a.l,t,b.r,t));
  if(![nearEdge,farEdge,track].every(Number.isFinite)||nearEdge<3||nearEdge>10||w-farEdge<4||w-farEdge>12||
    coverage(nearEdge,y,farEdge,y,1)<28||coverage(nearEdge,y+10,nearEdge,deck.b-5,1)<27||
    coverage(farEdge,y+10,farEdge,deck.b-5,1)<27||coverage(nearEdge,deck.b-2,farEdge,deck.b-2,1)<28)return finish();
  // Bring the two three-panel tracks to the actual inner jambs. Carry
  // their thickness and the two return widths through the projection.
  const depth=track-y+3,axis=y+depth/2-1;
  // Trace the neck separately from the partition. Some piers narrow
  // before the track, and the innermost leaves then run on the inside.
  const neck=(x:number)=>coverage(x,y-9,x,y-4)>26;
  let l=divider.x,r=l;
  while(l>divider.x-7&&neck(l-.25))l-=.25;
  while(r<divider.x+7&&neck(r+.25))r+=.25;
  const narrow=r-l>3&&r-l<8&&near((l+r)/2,divider.x,2)&&divider.h>25;
  const center=narrow?(l+r)/2:divider.x,half=narrow?max(1.25,(r-l)/2-1.6):min(2,mid.w/3);
  const shaded=(u:number,v:number)=>coverage(u,axis,v,axis);
  const reversed=shaded(a.l+4,a.l+a.w*.25)>26&&shaded(a.r-a.w*.22,a.r-4)<8&&
    shaded(b.l+4,b.l+b.w*.22)<8&&shaded(b.r-b.w*.25,b.r-4)>26;
  const flank=v.find(z=>near(z.x,0)&&near(z.b,y)&&near(z.t,head.y));
  const opposite=v.find(z=>near(z.x,w)&&near(z.b,y)&&near(z.t,head.y));
  // An outer pier may extend past the slab line. Carry its outside
  // face along the wall only if both ends and the printed edge agree.
  const posts=n.posts?.filter(s=>s.square).map(trace).filter(q=>q.l<0&&q.l>-4&&near(q.r,lining.x,2))??[];
  const pier=posts.find(z=>near(z.b+z.w/2,lo.y,2));
  const lip=flank&&opposite&&pier&&posts.some(z=>near(z.l,pier.l,1)&&z.y<firstStep)&&
    coverage(pier.l,firstStep,pier.l,lo.y,1)>27?pier.l:0;
  if(flank&&opposite){
    if(lip&&upperReturn)edits.set(upperReturn.s,cross(lip,left,lint,lint+2));
    edits.set(flank.s,vert(lip,lip?0.35:2.6,lint,lo.y));
    edits.set(opposite.s,vert(w-3,w,lint,hi.y));
  }
  edits.set(start.s,vert(lip,nearEdge,lo.y,axis+depth/2));
  edits.set(stop.s,vert(farEdge,w,hi.y,axis+depth/2));
  const shoulder=narrow?max(lo.y,hi.y):y;
  edits.set(mid.s,vert(center-half,center+half,shoulder,axis+depth/2));
  if(narrow){
    const width=min(4,(r-l)/2+1);
    edits.set(divider.s,vert(divider.x-width,divider.x+width,divider.t,shoulder));
  }else edits.set(divider.s,vert(center-half,center+half,divider.t,y));
  const sliders=n.sliders.map(s=>{
    if(s!==a.source&&s!==b.source)return s;
    const first=s===a.source;
    return {...s,a:P(first?nearEdge:center+half,axis),b:P(first?center-half:farEdge,axis),
      widthPct:depth*scale,stagger:first!==reversed?1 as const:-1 as const};
  });
  const extend=(q:Point[])=>q.map(p=>{
    const z=local(p);return near(z.x,0)?P(lip,z.y):p;
  });
  const decks=n.decks.map(q=>q===deck.q&&lip?extend(q):q);
  // The paving and the outline must share all four corners, otherwise
  // a generic slab fill hides the measured joints.
  const wingFloors=lip?floors.map(g=>({...g,patches:g.patches.map(q=>{
    const z=box(q.points);
    return q.finish==='terrace'&&near(z.l,0)&&near(z.r,w)&&near(z.t,y)&&near(z.b,deck.b)?
      {...q,points:extend(q.points)}:q;
  })})):floors;
  return {...finish(),sliders,decks,wingFloors};
}
