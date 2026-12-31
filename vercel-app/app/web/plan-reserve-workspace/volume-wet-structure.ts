import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Line={a:Point;b:Point;widthPct?:number};
const tuples=(v:unknown,n:number,limit:number):number[][]=>Array.isArray(v)&&v.length<=limit?
  v.filter(a=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite)):[];
const near=(x:number,y:number,d=1.6)=>Math.abs(x-y)<=d;

// Apply only isolated, confirmed overprint frames in rooms containing
// the corresponding verified equipment. Never infer a doorway from a label.
export function wetStructure(level:VolumeLevel,raw:unknown,barriers:Line[],occupied:Point[][],
  crosses:(p:Point[],a:Point,b:Point)=>boolean,touches:(a:Point[],b:Point[])=>boolean){
  const v=raw as {wetFrames?:unknown;wetOpenings?:unknown;wetNiches?:unknown};
  const frames=tuples(v?.wetFrames,4,64);
  if(!frames.length||!level.structuralWalls?.length||level.structuralWalls.length>900)return level;
  const {width,height,fittings=[],footprints=[]}=level;
  const roomList=level.rooms.filter(r=>r.kind==='room'&&r.polygon?.length&&!r.axis&&!r.candidate&&!r.reference&&!r.learned&&!r.inferred);
  const sx=width/100,sy=height/100;
  const pt=(x:number,y:number)=>({x:x/sx,y:y/sy});
  const rect=(l:number,t:number,r:number,b:number)=>[pt(l,t),pt(r,t),pt(r,b),pt(l,b)];
  const supported=(p:Point[])=>p.every(a=>footprints.reduce((odd,q)=>odd!==insideRoom(a,q),false))&&
    !footprints.some(q=>q.some((a,i)=>crosses(p,a,q[(i+1)%q.length])));
  const intersects=(p:Point[])=>(w:Line)=>crosses(p,w.a,w.b);
  const removed=new Set<Line>(),showers:{x:number;y:number;name:string}[]=[];
  let walls=level.structuralWalls;
  for(const [x,y,r,b] of frames){
    if(!(x>0&&y>0&&r<width&&b<height&&b-y>5&&b-y<20&&r-x>3.5*(b-y)&&r-x<4.5*(b-y)))continue;
    const center=pt((x+r)/2,(y+b)/2);
    const rooms=roomList.filter(q=>insideRoom(center,q.polygon!));
    if(rooms.length!==1)continue;
    const name=rooms[0].label;
    const local=fittings.filter(f=>f.room===name&&insideRoom(f.ring[0],rooms[0].polygon!));
    const shower=local.some(f=>f.kind==='shower');
    if(!shower&&!local.some(f=>f.kind==='wcBowl'))continue;
    if(shower)showers.push({x,y,name});
    for(const z of [y,b]){
      const matches=walls.filter(({a,b,widthPct})=>widthPct==null&&a.y===b.y&&
        near(a.y*sy,z)&&near(Math.min(a.x,b.x)*sx,x)&&near(Math.max(a.x,b.x)*sx,r));
      if(matches.length!==1)continue;
      const band=rect(x-2,z-2,r+2,z+2);
      if(!supported(band)||barriers.some(intersects(band))||
        walls.some(w=>w!==matches[0]&&intersects(band)(w))||occupied.some(q=>touches(band,q)))continue;
      removed.add(matches[0]);
    }
  }
  if(removed.size)walls=walls.filter(w=>!removed.has(w));
  // Replace only the broken inner edge of a cross-hatched recess.
  // Both remaining ends and a paired jamb must agree with the vectors.
  for(const [l,y,r,tag] of tuples(v.wetNiches,4,32)){
    if(!(l>0&&y>0&&r<width&&tag<height&&r-l>18&&r-l<80&&tag-y>.3*(r-l)&&tag-y<.55*(r-l)))continue;
    if(showers.filter(s=>near(s.y,tag,.2)&&near(s.x,l,.25*(r-l))).length!==1)continue;
    const runs=walls.filter(w=>w.widthPct==null&&w.a.y===w.b.y&&w.a.x<w.b.x&&
      w.a.y*sy>tag-.55*(tag-y)&&w.a.y*sy<tag-1);
    const left=runs.filter(w=>near(w.b.x*sx,l,3)&&w.a.x*sx<l-6);
    const right=runs.filter(w=>w.b.x*sx>r+6&&w.a.x*sx>l+3&&w.a.x*sx<r);
    if(left.length!==1||right.length!==1)continue;
    const a=left[0],b=right[0],band=rect(l-3,y-1,r+1,tag-.5);
    if(!supported(band)||walls.some(w=>w!==a&&w!==b&&intersects(band)(w))||
       barriers.some(intersects(band))||[...occupied,...fittings.map(f=>f.ring)].some(q=>touches(band,q)))continue;
    const lo=pt(l,y),hi=pt(r,y);
    walls=walls.filter(w=>w!==a&&w!==b);
    const points=[a.a,{x:lo.x,y:a.b.y},lo,hi,{x:hi.x,y:b.a.y},b.b];
    for(let i=1;i<points.length;i++)walls.push({a:points[i-1],b:points[i]});
  }
  const doors=[...level.doors??[]];
  for(const [left,right,top,end,foot] of tuples(v.wetOpenings,5,32)){
    const gap=end-top;
    if(!(left>1&&right<width&&top>0&&foot<height&&gap>20&&gap<65&&right-left>.12*gap&&right-left<.4*gap&&
      foot-end>.35*gap&&foot-end<gap))continue;
    const evidence=showers.filter(f=>f.x-left>.6*gap&&f.x-left<2*gap&&near(f.y,top,5));
    if(evidence.length!==1)continue;
    const into=pt(right+.12*gap,(top+end)/2);
    if(!roomList.some(r=>r.label===evidence[0].name&&insideRoom(into,r.polygon!)))continue;
    const heads=walls.filter(w=>w.widthPct==null&&w.a.x===w.b.x&&near(w.a.x*sx,left,.6)&&
      near(Math.max(w.a.y,w.b.y)*sy,top,2.6)&&Math.min(w.a.y,w.b.y)*sy<top-4);
    if(heads.length!==1)continue;
    const head=heads[0],x=head.a.x*sx;
    const hosts=walls.filter(w=>w.a.y===w.b.y&&near(w.a.y*sy,foot,1)&&
      Math.min(w.a.x,w.b.x)*sx<=x&&Math.max(w.a.x,w.b.x)*sx>=right);
    if(hosts.length!==1)continue;
    const host=hosts[0],start=Math.max(top,head.a.y*sy,head.b.y*sy);
    const band=rect(x-1,start+.25,right,host.a.y*sy-.25);
    if(!supported(band)||walls.some(w=>w!==head&&w!==host&&intersects(band)(w))||
       [...barriers,...doors].some(intersects(band))||
       [...occupied,...fittings.map(f=>f.ring)].some(q=>touches(band,q)))continue;
    // Keep the taller of the two measured head ends. Never cut a longer
    // wall to fit a swing and never run a return through an existing door.
    if(start===top&&Math.max(head.a.y,head.b.y)*sy<top-.5)continue;
    const a=pt(x,Math.max(head.a.y,head.b.y)*sy),b=pt(x,end);
    doors.push({a,b});
    walls=[...walls,{a:b,b:{x:b.x,y:host.a.y}}];
  }
  return walls===level.structuralWalls?level:{...level,structuralWalls:walls,doors};
}
