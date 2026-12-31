import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Line={a:Point;b:Point};
type Span={at:number;lo:number;hi:number};
const eps=1e-6;
const same=(a:number,b:number)=>Math.abs(a-b)<eps;
const spans=(s:Span,a:number,b:number)=>s.lo<=a+eps&&s.hi>=b-eps;

// A room, obstacle or slab void can cross an entire bay with all of its
// vertices outside. Clip each edge to the open interior, then test parity.
function relation(ring:Point[],w:number,h:number){
  let inside=false;
  for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length];
    let start=0,end=1;
    for(const axis of ['x','y'] as const){
      const lo=eps-a[axis],hi=(axis==='x'?w:h)-eps-a[axis],d=b[axis]-a[axis];
      if(!d){if(lo>0||hi<0)end=-1;continue;}
      start=Math.max(start,(d>0?lo:hi)/d);
      end=Math.min(end,(d>0?hi:lo)/d);
    }
    if(start<=end)return 'crosses';
    if((a.y>h/2)!==(b.y>h/2)&&w/2<a.x+(b.x-a.x)*(h/2-a.y)/(b.y-a.y))inside=!inside;
  }
  return inside?'contains':'outside';
}

// Operate in units of the measured counter run. Its back is x=0 and the
// partition between the two wet compartments is y=1, in either handedness.
function bay(level:VolumeLevel,a:Point,b:Point,c:Point,obstacles:Point[][]){
  const dx=(b.x-a.x)*level.width,dy=(b.y-a.y)*level.height,len2=dx*dx+dy*dy;
  if(!(len2>0))return;
  const sign=Math.sign((c.x-a.x)*level.width*dy-(c.y-a.y)*level.height*dx);
  const local=(p:Point)=>{
    const x=(p.x-a.x)*level.width,y=(p.y-a.y)*level.height;
    return {x:sign*(x*dy-y*dx)/len2,y:(x*dx+y*dy)/len2};
  };
  const point=(x:number,y:number)=>({x:a.x+(sign*x*dy+y*dx)/level.width,y:a.y+(y*dy-sign*x*dx)/level.height});
  const depth=local(c).x;
  if(!(depth>.16&&depth<.42&&Math.abs(local(c).y-1)<.05))return;
  const runs=(lines:Line[]=[],axis:'x'|'y')=>{
    const along=axis==='x'?'y':'x';
    const out:Span[]=[];
    for(const line of lines){
      const p=local(line.a),q=local(line.b);
      if(same(p[axis],q[axis]))out.push({at:p[axis],lo:Math.min(p[along],q[along]),hi:Math.max(p[along],q[along])});
    }
    return out;
  };
  const entries=runs(level.sideAccess,'x').filter(s=>s.at>.7&&s.at<1.3&&s.lo>0&&s.hi<1);
  if(entries.length!==1)return;
  const {at:w,lo,hi}=entries[0];
  const across=runs(level.structuralWalls,'y'),along=runs(level.structuralWalls,'x');
  if(!across.some(s=>same(s.at,0)&&spans(s,0,w)))return;
  const internal=(s:Span)=>same(s.at,1)&&s.lo>0&&s.hi<w&&s.hi-s.lo>.1;
  const swings=runs(level.doors,'y').filter(internal),slides=runs(level.slidingAccess,'y').filter(internal);
  const twin=swings.length===2&&!slides.length;
  if(!twin&&(swings.length||slides.length!==1))return;
  // Only measured openings bridge a break in the middle partition.
  const partition=across.filter(s=>same(s.at,1)&&s.lo<w-eps&&s.hi>eps);
  const chain=[...partition,...swings,...slides].sort((p,q)=>p.lo-q.lo);
  if(!partition.length||chain[0].lo>eps||chain[chain.length-1].hi<w-eps||
     chain.some((s,i)=>i>0&&!same(s.lo,chain[i-1].hi)))return;
  // Stop at the first return, not the parallel wall behind a service void.
  const ends=across.filter(s=>s.at>1+eps&&spans(s,.16,w)).sort((p,q)=>p.at-q.at);
  const h=ends[0]?.at;
  if(!(h>1.2&&h<2)||!along.some(s=>same(s.at,0)&&spans(s,0,h)))return;
  const facing=along.filter(s=>same(s.at,w));
  if(!facing.some(s=>same(s.hi,lo)&&s.lo<=eps)||!facing.some(s=>same(s.lo,hi)&&s.hi>=h-eps)||
     facing.some(s=>s.lo<hi-eps&&s.hi>lo+eps))return;
  const returns=along.filter(s=>s.at>eps&&s.at<w-eps&&spans(s,1,h));
  const linings=returns.filter(s=>s.at<.16);
  if(returns.length!==(twin?2:0)||linings.length!==(twin?1:0))return;
  const step=linings[0]?.at??0;
  if(!spans(ends[0],step,w))return;
  if(twin){
    const [left,right]=swings.sort((p,q)=>p.lo-q.lo);
    if(!same(linings[0].hi,h)||!returns.some(s=>s.at>=left.hi-eps&&s.at<=right.lo+eps))return;
  }
  const fixtures=(items:Point[][]=[])=>items.filter(q=>q.length===4).map(q=>
    local({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2})).filter(p=>p.x>0&&p.x<w&&p.y>0&&p.y<h);
  const bowls=fixtures(level.basins),tubs=fixtures(level.baths),wcs=fixtures(level.toilets);
  if(bowls.length!==2||bowls.some(p=>p.x>=depth||p.y>=1)||Math.abs(bowls[0].y-bowls[1].y)<.12||
     tubs.length!==1||wcs.length!==1||tubs[0].x<=depth||
     !(twin?tubs[0].y<lo&&wcs[0].y>1&&wcs[0].x>step&&wcs[0].x<depth:
       tubs[0].y>1&&wcs[0].y<1&&wcs[0].x>depth))return;
  let covered=false;
  for(const slab of level.footprints??[]){
    const state=relation(slab.map(local),w,h);
    if(state==='crosses')return;
    if(state==='contains')covered=!covered;
  }
  if(!covered||obstacles.some(q=>relation(q.map(local),w,h)!=='outside'))return;
  const ring=[point(0,0),point(w,0),point(w,h),point(step,h)];
  if(step)ring.push(point(step,1),point(0,1));
  return sign>0?ring:ring.reverse();
}

const delta=(a:Point,b:Point)=>({x:b.x-a.x,y:b.y-a.y});
const cross=(a:Point,b:Point)=>a.x*b.y-a.y*b.x;
const length=(p:Point)=>Math.hypot(p.x,p.y);
const orient=(a:Point,b:Point,p:Point)=>cross(delta(a,b),delta(a,p));
const next=(ring:Point[],i:number)=>ring[(i+1)%ring.length];
function contains(ring:Point[],p:Point){
  let inside=false;
  for(let i=0;i<ring.length;i++){
    const a=ring[i],b=next(ring,i);
    if(Math.abs(orient(a,b,p))<eps&&(p.x-a.x)*(p.x-b.x)<=eps&&(p.y-a.y)*(p.y-b.y)<=eps)return false;
    if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y))inside=!inside;
  }
  return inside;
}
function cuts(ring:Point[],q:Point[]){
  return ring.some((a,i)=>{
    const b=next(ring,i);
    return q.some((c,j)=>{
      const d=next(q,j);
      return orient(a,b,c)*orient(a,b,d)<-eps&&orient(c,d,a)*orient(c,d,b)<-eps;
    });
  });
}

// Oblique suites can have separate vanity, WC and bath compartments.
// Split measured segments at junctions. Walk both sides of each edge in
// angular order so a closed face has exactly the same sill as its neighbour.
function enclosed(level:VolumeLevel,obstacles:Point[][]){
  const gates=[...level.doors??[],...level.passages??[],...level.slidingAccess??[]];
  const lines=[...gates,...level.structuralWalls??[],...level.sliders??[]];
  if(lines.length>420||!gates.length)return [];
  const metric=(p:Point)=>({x:p.x*level.width,y:p.y*level.height});
  const sizes=(level.basins??[]).filter(q=>q.length===4).map(q=>
    Math.min(...q.map((p,i)=>length(delta(metric(p),metric(next(q,i))))))).sort((a,b)=>a-b);
  const unit=sizes[Math.floor(sizes.length/2)];
  if(!(unit>0))return [];
  const local=(p:Point)=>({x:p.x*level.width/unit,y:p.y*level.height/unit});
  const points:Point[]=[],adj:Map<number,number>[]=[];
  // Only allow line-end rounding shorter than a fifth of a basin width.
  const snap=.19;
  function node(p:Point){
    const id=points.findIndex(q=>Math.abs(p.x-q.x)<snap&&length(delta(p,q))<snap);
    if(id!==-1)return id;
    adj.push(new Map());
    return points.push(p)-1;
  }
  const walls=(level.structuralWalls??[]).map(s=>({a:local(s.a),b:local(s.b)}));
  // A sliding symbol may show only the moving half of a track. A material
  // stop needs a flush end and a collinear joint between two wall segments.
  function track(p:Point,q:Point){
    const v=delta(p,q),len=length(v);
    if(len<1)return;
    const joints:Point[]=[],ends:Point[]=[];
    for(const {a,b} of walls){
      const d=delta(a,b),det=cross(v,d);
      if(Math.abs(det)<=.9*len*length(d))continue;
      const t=cross(delta(p,a),d)/det,u=cross(delta(p,a),v)/det;
      if(u<-eps||u>1+eps)continue;
      const hit={x:p.x+t*v.x,y:p.y+t*v.y};
      if(t<0&&t>-.125)ends.push(hit);
      if(t>1.5&&t<2.3&&Math.min(length(delta(hit,a)),length(delta(hit,b)))<.02)joints.push(hit);
    }
    if(ends.length===1&&joints.length===2&&length(delta(joints[0],joints[1]))<.02)
      return [ends[0],joints[0]];
  }
  const segments=lines.map(line=>{
    let p=local(line.a),q=local(line.b);
    if(level.slidingAccess?.includes(line)){
      const stop=track(p,q)??track(q,p);
      if(stop)[p,q]=stop;
    }
    const v=delta(p,q);
    return {p,v,len:length(v),nodes:new Set([node(p),node(q)])};
  });
  for(const [i,s] of segments.entries()){
    for(let j=0;j<i;j++){
      const t=segments[j],det=cross(s.v,t.v);
      if(Math.abs(det)<=.1*s.len*t.len)continue;
      const d=delta(s.p,t.p),u=cross(d,t.v)/det,v=cross(d,s.v)/det;
      if(Math.max(-u,u-1)*s.len>snap||Math.max(-v,v-1)*t.len>snap)continue;
      const id=node({x:s.p.x+u*s.v.x,y:s.p.y+u*s.v.y});
      if(points.length>1300)return [];
      s.nodes.add(id);t.nodes.add(id);
    }
  }
  for(const [i,s] of segments.entries()){
    const ids=[...s.nodes].sort((a,b)=>(points[a].x-points[b].x)*s.v.x+(points[a].y-points[b].y)*s.v.y);
    for(let j=1;j<ids.length;j++){
      const a=ids[j-1],b=ids[j];
      adj[a].set(b,i);adj[b].set(a,i);
    }
  }
  const order=adj.map((row,i)=>{
    const angle=(j:number)=>Math.atan2(points[j].y-points[i].y,points[j].x-points[i].x);
    return [...row.keys()].sort((a,b)=>angle(a)-angle(b));
  });
  const centres=(items:Point[][]=[])=>items.filter(q=>q.length===4).map(q=>
    local({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2}));
  const sinks=centres(level.basins),tubs=centres(level.baths),wcs=centres(level.toilets);
  const counters=(level.insetCounters??[]).map(q=>q.map(local));
  const slabs=(level.footprints??[]).map(q=>q.map(local)),dry=obstacles.map(q=>q.map(local));
  const loose=segments.slice(0,gates.length).filter(s=>[...s.nodes].every(id=>adj[id].size<2));
  const seen=adj.map(()=>new Set<number>());
  const faces:{ring:Point[];access:number[];twin:boolean;independent:boolean}[]=[];
  for(const [i,row] of order.entries())for(const j of row){
    if(seen[i].has(j))continue;
    let a=i,b=j;
    const ids:number[]=[];
    do{
      seen[a].add(b);ids.push(a);
      const fan=order[b];
      [a,b]=[b,fan[(fan.indexOf(a)+fan.length-1)%fan.length]];
    }while(!seen[a].has(b));
    if(ids.length>80)continue;
    // Discard short jambs, never hide a long unfinished partition.
    const jambs=new Set<number>();
    while(ids.length>3){
      const k=ids.findIndex((v,n)=>v===ids[(n+2)%ids.length]);
      if(k<0)break;
      ids.push(...ids.splice(0,k));
      const [root,tip]=ids;
      if((adj[root].get(tip)??Infinity)<gates.length||jambs.has(tip))jambs.add(root);
      else if(length(delta(points[root],points[tip]))>1)break;
      ids.splice(0,2);
    }
    if(ids.length<4||new Set(ids).size!==ids.length)continue;
    const ring=ids.map(id=>points[id]);
    const area=ring.reduce((sum,p,k)=>sum+cross(p,next(ring,k)),0)/2;
    if(area<10||area>100||cuts(ring,ring))continue;
    const access=ids.map((id,k)=>adj[id].get(ids[(k+1)%ids.length])!).filter(id=>id<gates.length);
    if(!access.length)continue;
    const inside=(p:Point)=>contains(ring,p);
    if(loose.some(s=>[...s.nodes].some(id=>inside(points[id]))))continue;
    const bowls=sinks.filter(inside),bath=tubs.filter(inside),wc=wcs.filter(inside);
    const twin=bowls.length===2&&counters.some(q=>bowls.every(p=>contains(q,p)));
    if(bath.length+wc.length>1||(!twin&&!(bath.length+wc.length===1&&bowls.length<=1)))continue;
    const anchor=bowls[0]??bath[0]??wc[0];
    if(slabs.filter(q=>contains(q,anchor)).length%2!==1||slabs.some(q=>q.some(inside)||cuts(ring,q))||
       dry.some(q=>q.some(inside)||ring.some(p=>contains(q,p))||contains(q,anchor)||cuts(ring,q)))continue;
    faces.push({ring,access,twin,independent:twin||bowls.length===1&&wc.length===1});
  }
  // A lone tub or WC needs a shared, measured door to the double vanity.
  const linked=new Set(faces.filter(f=>f.twin).flatMap(f=>f.access));
  return faces.filter(f=>f.independent||f.access.some(id=>linked.has(id)))
    .map(f=>f.ring.map(p=>({x:p.x*unit/level.width,y:p.y*unit/level.height})));
}

// Material only. No added room, wall, access or footprint.
export function guestFinishes(level:VolumeLevel):Point[][]{
  const counters=level.insetCounters??[];
  if(level.purpose==='ceiling'||!counters.length||counters.length>64||
     !level.baths?.length||!level.toilets?.length||!level.basins?.length||!level.footprints?.length||
     !level.structuralWalls?.length||level.structuralWalls.length>1600)return [];
  // Auto-segmentation can emit an unconfirmed candidate for each WC or
  // doorway. These hints carry no finish. Preserve all actual room outlines.
  const obstacles=[...level.rooms.flatMap(r=>r.kind==='room'&&r.polygon&&(!r.candidate||r.confirmed)?[r.polygon]:[]),
    ...level.stairs??[],...level.wardrobes??[],...level.beds??[],...level.sofas??[],...level.decks??[]];
  if(!level.sideAccess?.length)return enclosed(level,obstacles);
  const out:Point[][]=[];
  for(const q of counters){
    if(q.length!==4)continue;
    const first=bay(level,q[0],q[1],q[2],obstacles),second=bay(level,q[1],q[0],q[3],obstacles);
    if(first&&second)continue;
    const ring=first??second;
    if(ring){
      out.push(ring);
      obstacles.push(ring);
    }
  }
  return out;
}
