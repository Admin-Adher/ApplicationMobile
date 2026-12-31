import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Segment={a:Point;b:Point;widthPct?:number};
const eps=1e-6;
const one=<T>(q:T[])=>q.length===1?q[0]:undefined;

// A pocket entrance beside a vanity can leave both faces of its partition
// in the wall graph. Locate the jambs from the actual openings first.
// A short distance between parallel lines alone is never sufficient.
export function wetLinings(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  const {structuralWalls:walls,slidingAccess:gates,footprints:slabs,fittings=[]}=level;
  if(!walls?.length||!gates?.length||!slabs?.length||level.purpose==='ceiling'||
    walls.length>900||gates.length>80||fittings.length>320||w*h!==pixels.length||
    !(w>0&&h>0&&level.width>0&&level.height>0))return level;
  const rooms=level.rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.reference&&!r.candidate&&
    !r.learned&&!r.inferred&&r.polygon?.length===4);
  const links=[...level.doors??[],...level.passages??[]];
  const boundaries=[links,gates,level.openings,level.sliders,level.halls,level.thresholds,level.sideAccess,
    level.suiteAccess,level.jambs,level.posts,level.rails,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const obstacles=[...fittings.map(f=>f.ring),...level.stairs??[],...level.decks??[],...level.wardrobes??[],
    ...level.beds??[],...level.baths??[],...level.basins??[],...level.toilets??[]];
  const scale={x:level.width/100,y:level.height/100};
  const removed=new Set<Segment>(),add:Segment[]=[];
  for(const gate of gates){
    const u=gate.a.x===gate.b.x?'x':gate.a.y===gate.b.y?'y':undefined;
    if(!u)continue;
    const v=u==='x'?'y':'x',axis=gate.a[u];
    const start=Math.min(gate.a[v],gate.b[v]),end=Math.max(gate.a[v],gate.b[v]);
    const size=(end-start)*scale[v];
    if(size<24||size>65)continue;
    const mid=(end+start)/2;
    const sink=one(fittings.filter(f=>f.kind.startsWith('vanity')&&f.backReach&&f.ring.length===4&&
      f.ring[0][u]===f.ring[1][u]&&Math.abs(f.ring[0][u]-axis)*scale[u]<3*size&&
      Math.min(f.ring[0][v],f.ring[1][v])<mid&&Math.max(f.ring[0][v],f.ring[1][v])>mid));
    if(!sink)continue;
    const [a,,,d]=sink.ring,sign=Math.sign(a[u]-axis);
    const back=a[u]+(a[u]-d[u])*sink.backReach!;
    const span=(back-axis)*sign*scale[u];
    if(span<1.6*size||span>3*size)continue;
    const face=one(rooms.filter(r=>r.label===sink.room));
    if(!face||!insideRoom({[u]:axis+sign*.5*span/scale[u],[v]:mid} as Point,face.polygon!))continue;
    for(const direction of [-1,1]){
      const origin=direction<0?start:end;
      const x=(p:Point)=>(p[u]-axis)*sign*scale[u],y=(p:Point)=>(p[v]-origin)*direction*scale[v];
      const pt=(s:number,t:number)=>({[u]:axis+sign*s/scale[u],[v]:origin+direction*t/scale[v]} as Point);
      const seg=(s:number,t:number,m:number,n:number,width=0):Segment=>({a:pt(s,t),b:pt(m,n),
        ...(width?{widthPct:100*width/level.width}:{})});
      const box=(q:Point[])=>({l:Math.min(...q.map(x)),r:Math.max(...q.map(x)),t:Math.min(...q.map(y)),b:Math.max(...q.map(y))});
      const project=(line:Segment)=>({...box([line.a,line.b]),line});
      const opening=one(links.map(project).filter(q=>q.b-q.t<eps&&q.t>.2*size&&q.t<size&&
        q.l>4&&q.l<.39*span&&q.r<.86*span&&q.r-q.l>.42*size));
      if(!opening)continue;
      const split=opening.t;
      const room=one(rooms.filter(r=>fittings.some(f=>f.room===r.label&&['wcBowl','shower'].includes(f.kind))&&
        insideRoom(pt(span*.5,split+size*.5),r.polygon!)));
      if(!room)continue;
      const target=box(room.polygon!);
      if(Math.abs(target.t-split)>12||target.l<0||target.l>19||target.r>span||span-target.r>20)continue;
      const lines=walls.filter(w=>!w.widthPct&&!removed.has(w)).map(project);
      const across=lines.filter(q=>q.b-q.t<eps),along=lines.filter(q=>q.r-q.l<eps);
      const far=one(across.filter(q=>q.t>=target.b-1&&q.t<=target.b+19&&q.l<=10&&q.r>=span-12));
      const short=one(across.filter(q=>Math.abs(q.t-split)<=6&&q.l>=-5&&q.l<opening.l&&Math.abs(q.r-opening.l)<3));
      const long=one(across.filter(q=>Math.abs(q.t-split)<=6&&Math.abs(q.l-opening.r)<6&&Math.abs(q.r-span)<12));
      if(!far||!short||!long||far.t<=split+size*.68||far.t>=split+size*2)continue;
      const depth=far.t;
      const edges=along.filter(q=>q.l>=-7&&q.l<=13&&q.t>=-4&&q.t<=split+1&&q.b>=-eps&&q.b<=depth+110);
      const core=one(edges.filter(q=>q.t<4&&q.b>=depth-2));
      if(!core||Math.abs(core.l)>7||!along.some(q=>Math.abs(q.l-span)<eps&&q.t<=split&&q.b>=depth-1))continue;
      const rim=one(along.filter(q=>q.l>=span-20&&q.l<span-5&&Math.abs(q.t-split)<1&&Math.abs(q.b-depth)<1));
      const cap=one(across.filter(q=>q.t<depth-4&&q.t>=depth-18&&q.l>=0&&q.l<17&&q.r<span&&q.r>.32*span));
      if(!rim&&!cap&&Math.abs(short.l-core.l)<1&&edges.every(e=>e===core||e.b-e.t<10))continue;
      const passes=(s:number,t:number,ds:number,dt:number)=>{
        let count=0;
        for(let i=1;i<=16;i++){
          const p=pt(s+ds*i/17,t+dt*i/17);
          const col=Math.floor(p.x*w/100),row=Math.floor(p.y*h/100);
          if(col<1||row<1||col>=w-1||row>=h-1)return false;
          const k=row*w+col,step=(dt!==0)===(u==='x')?1:w;
          if([-1,0,1].some(offset=>{
            const c=pixels[k+step*offset];
            return (c&255)+(c>>>8&255)+(c>>>16&255)<405;
          }))count++;
        }
        return count>=14;
      };
      // Verify both ends of a jamb and the two transverse returns. The
      // pocket itself is allowed to be white between its printed faces.
      if(!passes(core.l,0,0,depth)||!passes(short.l,short.t,short.r-short.l,0)||
         !passes(long.l,long.t,long.r-long.l,0)||!passes(5,depth,span-10,0))continue;
      if(rim&&!passes(rim.l,split,0,depth-split)||cap&&!passes(12,cap.t,span-24,0))continue;
      if(edges.some(q=>q!==core&&q.b-q.t>10&&
        (Math.abs(q.b-depth)>1.6&&(!cap||Math.abs(q.b-cap.t)>1.6)||!passes(q.l,q.t,0,q.b-q.t))))continue;
      const covers=(l:number,r:number,t:number,b:number)=>{
        const hit=(q:ReturnType<typeof box>)=>q.r>l+eps&&q.l<r-eps&&q.b>t+eps&&q.t<b-eps;
        const corners=[pt(l,t),pt(l,b),pt(r,t),pt(r,b)];
        return corners.every(p=>slabs.reduce((odd,q)=>odd!==insideRoom(p,q),false))&&
          !slabs.some(q=>q.some((a,i)=>hit(box([a,q[(i+1)%q.length]]))))&&
          !boundaries.some(q=>q!==gate&&q!==opening.line&&hit(project(q)))&&
          !obstacles.some(q=>hit(box(q)))&&
          !rooms.some(r=>r!==room&&r!==face&&hit(box(r.polygon!)));
      };
      const left=Math.min(0,...edges.map(q=>q.l)),right=Math.max(0,short.l,...edges.map(q=>q.l));
      if(!covers(left,right,0,depth-1)||rim&&!covers(rim.l,span,split+2,depth-2)||
         cap&&!covers(right,span-5,cap.t,depth))continue;
      const retained=edges.filter(q=>q.b>depth+1);
      const attached=boundaries.some(q=>[q.a,q.b].some(p=>Math.abs(x(p)-far.l)<eps&&Math.abs(y(p)-depth)<eps));
      const nearEnd=(attached||retained.length)&&far.l<0&&far.l>=-12?far.l:0;
      const farEnd=Math.max(span,far.r);
      // A supporting wall running through adjoining rooms is immutable.
      // Let the jamb meet it while leaving its full length and width intact.
      const through=far.l< -21&&!cap&&far.r>=span-3&&passes(-5,depth,-15,0);
      if(!through&&(attached&&nearEnd!==far.l||far.l< -21||far.r>span+10||
         retained.some(q=>q.l<nearEnd-eps)||
         far.l< -12&&(!passes(0,depth,10,0)||passes(far.l-6,depth,-13,0))))continue;
      // Preserve a continuation beyond the enclosure. No new line crosses
      // an access span. Keep the two original ends of each opening.
      for(const q of [...edges,short,long])removed.add(q.line);
      if(!through)removed.add(far.line);
      for(const q of retained)add.push(seg(q.l,depth,q.l,q.b));
      const thickness=Math.min(14,Math.max(9,size*.25));
      add.push(seg(0,0,0,depth,thickness),seg(0,split,opening.l,split),seg(opening.r,split,span,split));
      if(cap){
        removed.add(cap.line);
        add.push(seg(nearEnd,(depth+cap.t)/2,farEnd,(depth+cap.t)/2,depth-cap.t+1));
      }else if(!through)add.push(seg(nearEnd,depth,farEnd,depth));
      if(rim){
        // A short lining backed by a continuous wall. Retain the host
        // and its fixture supports, close the lining only on this run.
        removed.add(rim.line);
        const inside=Math.max(rim.l,target.r);
        add.push(seg((inside+span)/2,split,(inside+span)/2,cap?.t??depth,span-inside));
      }
    }
  }
  return removed.size?{...level,structuralWalls:[...walls.filter(w=>!removed.has(w)),...add]}:level;
}
