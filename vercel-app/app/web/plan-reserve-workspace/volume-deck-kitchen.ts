import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Frame={
  point:(x:number,y:number)=>Point;
  local:(p:Point)=>Point;
  stroke:(x:number,y:number,m:number,n:number,threshold?:number)=>number;
  unit:number;
};

// Check the opposing track and stepped side of a through living room
// in the local metre frame of its already verified five-panel slider.
export function deckKitchen(level:VolumeLevel,{point,local,stroke,unit}:Frame):VolumeLevel{
  const {structuralWalls:walls,sliders,footprints,kitchens}=level;
  if(!walls||!sliders||!footprints||!kitchens?.length||kitchens.length>24||walls.length>870||
     (level.doors?.length??0)>140||(level.consoles?.length??0)>75||(level.bayCabinets?.length??0)>75)return level;
  const {abs,min,max,hypot}=Math;
  const centre=(q:Point[])=>local({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
  const island=kitchens.find(k=>{
    if(k.top.length!==4||!k.hob||!k.sink)return false;
    const t=centre(k.top),a=local(k.top[0]),b=local(k.top[1]);
    return abs(t.x-4.15)<.20&&abs(t.y+11.05)<.2&&abs(a.y-b.y)<.06&&abs(abs(a.x-b.x)-4.3)<.1;
  });
  if(!island)return level;
  const trace=(line:{a:Point;b:Point})=>{
    const a=local(line.a),b=local(line.b);
    return {line,l:min(a.x,b.x),r:max(a.x,b.x),t:min(a.y,b.y),b:max(a.y,b.y)};
  };
  const marks=walls.map(trace);
  // When the second slider is already recognised, a buffered jamb can
  // carry the long false wall through the buffet instead of the head.
  const upper=sliders.find(q=>{
    const r=trace(q);
    return q.panels===5&&!q.widthPct&&!q.frameCut&&abs(r.t+13.30)<.08&&r.b-r.t<.04&&
      abs(r.l)<.18&&abs(r.r-8.15)<.22;
  });
  const west=upper
    ?marks.filter(q=>abs(q.l-.19)<.04&&q.r-q.l<.04&&abs(q.t+12.9)<.1&&abs(q.b+5.9)<.07)
    :marks.filter(q=>abs(q.l)<.1&&q.r>4&&q.r<6&&abs(q.t+13.35)<.1&&q.b-q.t<.04);
  const east=marks.filter(q=>(upper?abs(q.l-trace(upper).r)<.04:q.l>6&&q.l<7)&&
    q.r>8.85&&abs(q.t+13.35)<.1&&q.b-q.t<.04);
  const pier=marks.filter(q=>abs(q.l)<.08&&q.r-q.l<.04&&abs(q.t+14.3)<.1&&abs(q.b+12.9)<.1);
  const flank=marks.filter(q=>abs(q.l+.51)<.05&&q.r-q.l<.04&&abs(q.t+2.25)<.2&&q.b>1);
  const backing=marks.filter(q=>abs(q.l-8.95)<.05&&q.r-q.l<.04&&abs(q.t+13.65)<.1&&abs(q.b+9.04)<.05);
  const partsToFit=[west,east,pier,flank,backing];
  if(partsToFit.some(q=>q.length!==1))return level;
  const remove=new Set(partsToFit.map(q=>q[0].line));
  // Keep the original continuation over the next room. Refuse to
  // supersede any other wall or opening in the affected strips.
  const shared=east[0].line,corner=local(shared.a).x>8.8?shared.a:shared.b;
  const side=flank[0].line,base=local(side.a).y>0?side.a:side.b;
  const occupied=(q:ReturnType<typeof trace>)=>
    q.b> -14.2&&q.t<-.08&&q.l<.4&&q.r>-.62||
    q.b> -13.6&&q.t< -13.1&&q.l<8.8&&q.r>0||
    q.b> -13.2&&q.t< -9.1&&q.l<8.8&&q.r>8;
  if([...walls.filter(q=>!remove.has(q)),...sliders.filter(q=>q!==upper),...level.doors??[],...level.openings??[],
      ...level.passages??[],...level.slidingAccess??[]].map(trace).some(occupied))return level;
  const storage=[...level.wardrobes??[],...level.consoles??[],...level.bayCabinets??[],
    ...(level.fittings??[]).map(t=>t.ring)];
  if(storage.some(q=>q.some(t=>{
    const p=local(t);return p.x>-.6&&p.x<.4&&p.y<-.3&&p.y> -13||p.x>8&&p.x<8.75&&p.y< -9.1&&p.y> -13;
  })))return level;
  // The trace through the door has a clear recess, two heavy jambs,
  // a leaf at the inner face and an outward quarter-circle.
  const head=-5.90,foot=-4.95,face=.17;
  let arc=0;
  for(let i=1;i<=16;i++){
    const t=i*Math.PI/34;
    if(stroke(.22-.95*Math.cos(t),head+.95*Math.sin(t),.015,0,45)>16)arc++;
  }
  if(arc<10||stroke(-.39,(head+foot)/2,.47,0,80)>14||stroke(.22,head,0,.95,110)<32)return level;
  const track=-13.30;
  // Require both rails, end returns, uninterrupted outer traces and the
  // four faces of the niches. Reject a dark filled strip or a blank gap.
  const checks=[
    [0,track-.11,8.15,0],[0,track+.11,8.15,0],[-.03,-14.18,0,1.30],
    [-.51,-14.12,0,8.16],[-.51,foot,0,2.7],[-.12,-12.82,.33,0],[.22,-12.75,0,3.8],
    [-.45,-8.88,.65,0],[-.45,-6.99,.65,0],[.22,-6.87,0,.95],
    [-.46,head,.65,0],[-.46,foot,.65,0],[.22,foot,0,.45],[-.45,-4.50,.65,0],
    [.22,-4.36,0,3.82],[-.23,-4.32,0,3.75],[0,-.52,.22,0],[-.02,-.52,0,.4],
    [8.14,-13.17,.54,0],[8.72,-13.1,0,3.92],[8.95,-13.1,0,3.92],[8.06,-12.90,0,3.75],
    [8.06,-12.90,.64,0],[8.06,-9.14,.64,0],[-.28,-8.81,0,1.78],[.32,-8.8,0,1.78],
    [-.14,-3.14,.36,0],[-.14,-2.1,.36,0]
  ];
  if(checks.some(([x,y,m,n])=>stroke(x,y,m,n,50)<31)||
     stroke(.7,track+.58,6.6,0,70)>15)return level;
  // Hatch strokes on the sideboard and counter have turned into notches
  // in the slab. Only repair the bounded run between the two outer piers.
  const outline=footprints.find(q=>q.length>36&&q.some(t=>{
    const p=local(t);return hypot(p.x+.54,p.y+14.3)<.15;
  }));
  if(!outline)return level;
  const points=outline.map(local);
  const start=points.findIndex(t=>t.x<-.45&&t.x>-.7&&abs(t.y+2.3)<.11);
  if(start<0)return level;
  const ring=[...outline.slice(start),...outline.slice(0,start)];
  const path=ring.map(local);
  const stop=path.findIndex(t=>hypot(t.x+.54,t.y+14.3)<.15);
  const strip=path.slice(0,stop);
  if(stop<22||stop>160||strip.some(t=>t.x<-.7||t.x>.4||t.y> -2||t.y< -14.4)||
    ![-2.15,-7.7,-10.5].every(y=>strip.some(t=>abs(t.y-y)<.5&&t.x>.05)))return level;
  const cuts=footprints.filter(q=>{
    if(q===outline||q.length<8||q.length>100)return false;
    const p=q.map(local);
    return p.every(t=>t.x>7.93&&t.x<8.84&&t.y> -13.1&&t.y< -8.97)&&
      p.some(t=>t.y< -12.8)&&p.some(t=>t.y> -9.2)&&q.every(t=>insideRoom(t,outline));
  });
  if(cuts.length!==1)return level;
  // A leader crossing the top rail can drag the slab edge through the
  // track. Flatten only a short deviation between aligned outer edges.
  const top=ring.slice(stop);
  const i=top.findIndex(t=>local(t).x>1&&abs(local(t).y+13.73)<.06);
  const j=top.findIndex(t=>local(t).x>8&&abs(local(t).y+13.73)<.06);
  if(i>=0&&j>i+3&&j-i<100&&top.slice(i,j).every(t=>{
    const p=local(t);return p.x>0&&p.x<8.15&&p.y> -13.9&&p.y< -12.9;
  })&&stroke(.5,-13.72,7.6,0,70)>33)top.splice(i+1,j-i-1);
  const contour=[ring[0],point(-.52,foot),point(face,foot),point(face,head),point(-.52,head),...top];
  const slab=footprints.filter(q=>q!==cuts[0]).map(q=>q===outline?contour:q);
  const segment=(x:number,y:number,r:number,b:number,width=.11)=>({a:point(x,y),b:point(r,b),widthPct:unit*width});
  const cabinet=(front:number,back:number,t:number,b:number)=>[point(front,t),point(front,b),point(back,b),point(back,t)];
  const counter=cabinet(8.06,8.70,-12.90,-9.14);
  const buffet=cabinet(.32,-.28,-8.825,-7);
  const sideboard=cabinet(.22,-.23,-4.38,-.53);
  if(![...counter,...buffet,...sideboard].every(p=>slab.reduce((odd,q)=>odd!==insideRoom(p,q),false)))return level;
  const parts=walls.filter(q=>!remove.has(q));
  parts.push(
    {...shared,a:point(8.15,track),b:corner},segment(8.84,track,8.84,-9.04,.24),
    segment(-.46,-14.24,-.46,head),{a:point(-.46,foot),b:base,widthPct:unit*.10},
    segment(-.5,-14.21,-.02,-14.21),segment(-.075,-14.21,-.075,-12.82),
    segment(-.12,-12.82,.22,-12.82),segment(face,-12.82,face,-8.88),
    segment(-.5,-8.88,.22,-8.88),segment(-.33,-8.88,-.33,-6.95),
    segment(-.5,-6.95,.22,-6.95),segment(face,-6.95,face,head),
    segment(-.51,head-.05,.22,head-.05),segment(-.51,foot+.05,.22,foot+.05),
    segment(face,foot,face,-4.44),segment(-.51,-4.44,.22,-4.44),
    segment(-.29,-4.44,-.29,-.52),segment(-.33,-.48,.22,-.48),segment(-.055,-.5,-.055,0));
  const kitchenBay={...segment(0,track,8.15,track,.25),panels:5};
  return {...level,structuralWalls:parts,footprints:slab,
    sliders:upper?sliders.map(q=>q===upper?kitchenBay:q):[...sliders,kitchenBay],
    doors:[...level.doors??[],segment(face,head,face,foot)],
    bayCabinets:[...level.bayCabinets??[],counter],
    consoles:[...level.consoles??[],buffet,sideboard]};
}
