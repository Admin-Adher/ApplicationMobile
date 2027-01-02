import type {VolumeLevel} from './volume-geometry';
import type {RowSpace,Bay} from './volume-guest-row';
const {abs,min,max}=Math;

// Cover the dry bay down to the glazing independently of the navigable
// label contour. A raster label can detour around fitted cupboards or
// get a new id on a prepared page. Never extend through a wet fixture.
export function dryBays(n:VolumeLevel,{box,rect}:RowSpace,bays:Bay[]):VolumeLevel{
  if(!n.measuredFloors||n.rooms.some(r=>r.confirmed)||!n.consoles?.length)return n;
  const patches=n.measuredFloors.patches.slice();
  const wet=[...n.basins??[],...n.baths??[],...n.toilets??[],...n.bidets??[],...n.stairs??[],
    ...n.serviceVoids??[],...n.fittings?.map(f=>f.ring)??[]].map(box);
  for(const {glass,hall,walls,beds} of bays){
    const l=max(...walls.filter(z=>z.x<=glass.l).map(z=>z.x));
    const r=min(...walls.filter(z=>z.x>=glass.r).map(z=>z.x));
    const t=hall.y,b=glass.y;
    if(!(l>0&&r<2000&&r>l&&b>t)||!beds.length||patches.length>=120)continue;
    const inside=(q:ReturnType<RowSpace['box']>)=>q.x>l&&q.x<r&&q.y>t&&q.y<b;
    const desk=n.consoles.map(box).filter(inside);
    if(desk.length!==1||desk[0].t<t||desk[0].b>b||desk[0].h<(b-t)*.5||
      min(desk[0].l-l,r-desk[0].r)>(r-l)*.12)continue;
    const overlaps=(q:ReturnType<RowSpace['box']>)=>min(q.r,r)-max(q.l,l)>.5&&min(q.b,b)-max(q.t,t)>.5;
    if(wet.some(overlaps)||patches.some(p=>overlaps(box(p.points))))continue;
    patches.push({points:rect(l,t,r,b),finish:'bedroom',printed:true});
  }
  return patches.length===n.measuredFloors.patches.length?n:{...n,measuredFloors:{...n.measuredFloors,patches}};
}

export function terraceEdge(n:VolumeLevel,space:RowSpace):VolumeLevel{
  if(!n.rails?.length||!n.posts?.length||!n.guestWallView?.length||!n.measuredFloors||
    n.rooms.some(r=>r.confirmed)||n.rails.length>100||n.posts.length>150)return n;
  const {span,ink,P,box}=space;
  const slab=box(n.measuredFloors.outline),rails=n.rails.map(span),walls=n.guestWallView.map(span);
  const gates=(n.thresholds??[]).map(span).filter(z=>z.h<.4&&z.w>20&&abs(z.y-slab.b)<4);
  if(gates.length!==1)return n;
  const gate=gates[0],outer=gate.y;
  const lower=rails.filter(a=>a.h<.4&&abs(a.y-outer)<1);
  const inner=rails.filter(a=>a.h<.4&&outer-a.y>8&&outer-a.y<14).sort((a,b)=>a.l-b.l);
  if(lower.length<2||inner.length<2||inner.some(z=>abs(z.y-inner[0].y)>.5))return n;
  const y=inner[0].y,d=outer-y,m=(outer+y)/2;
  const cuts=[...n.openings??[],...n.doors??[],...n.passages??[],...n.sliders??[],...n.thresholds??[]].map(span);
  const remove=new Set<typeof walls[number]>(),added:typeof n.guestWallView=[];
  const beams:typeof n.rails=[],posts=n.posts.slice();
  const groups:{l:number;r:number}[]=[];
  for(const a of inner){
    const last=groups[groups.length-1];
    if(last&&abs(last.r-a.l)<.6)last.r=a.r;
    else groups.push({l:a.l,r:a.r});
  }
  if(groups.length!==2||abs(groups[0].r-gate.l)>1||groups[1].l<gate.r-.5)return n;
  const solid=(x:number,limit:number)=>{
    let count=0;
    for(let i=1;i<=8;i++)if(ink(x,y+d*i/9,limit))count++;
    return count>=7;
  };
  // The grey return beside the stair has a continuous fill. It is
  // separate from the open frame and must stop at the entrance.
  const abut=walls.find(a=>a.h<.5&&abs(a.y-y)<.6&&abs(a.l-gate.r)<1&&abs(a.r-groups[1].l)<1);
  if(abut){
    if(abut.w>100||cuts.some(z=>z.l<abut.r-1&&z.r>abut.l+1&&z.b>y&&z.t<outer))return n;
    for(let x=abut.l+1;x<abut.r;x++)if(!solid(x,180))return n;
    remove.add(abut);
    added.push({a:P(abut.l,m),b:P(abut.r,m),widthPct:d/20});
  }else if(abs(groups[1].l-gate.r)>1)return n;
  for(const {l,r} of groups){
    if(r-l<6*d||l<0||r>2000||!lower.some(a=>a.l>=l-1&&a.r<=r+1)||
      cuts.some(z=>z.l<r-1&&z.r>l+1&&z.b>=y-.5&&z.t<=outer+.5))return n;
    // Confirm both parallel edges and the repeated solid supports.
    // Refuse to span even a short blank interruption.
    let gap=0,from:number|undefined,count=0;
    for(let i=Math.floor(l);i<=Math.ceil(r);i++){
      const x=i+.5;
      if([y,outer].every(t=>[-1,0,1].some(j=>ink(x,t+j,218))))gap=0;
      else if(++gap>2)return n;
      if(x<r&&solid(x,172)){from??=i;continue;}
      if(from===undefined)continue;
      const w=i-from,c=(i+from)/2;
      from=undefined;
      if(w<d*.45||w>d*1.65||c<l+d*.5||c>r-d*.5)continue;
      count++;
      if(posts.some(p=>abs(span(p).x-c)<d*.6&&abs(span(p).y-m)<d*.6))continue;
      if(w>=d*.85)posts.push({a:P(c-d/2,m),b:P(c+d/2,m),square:true});
      else added.push({a:P(c,y),b:P(c,outer),widthPct:max(1,w-1)/20});
    }
    if(count<3||posts.length>160)return n;
    beams.push({a:P(l,m),b:P(r,m),widthPct:d/20});
  }
  if(lower.some(a=>!groups.some(z=>a.l>=z.l-1&&a.r<=z.r+1)))return n;
  // Fit the end pier up to the entry, never across its threshold.
  const end=gate.l-d/2;
  if([.2,.5,.8].every(f=>solid(gate.l-f*d,175))&&!posts.some(p=>abs(span(p).x-end)<d/2&&abs(span(p).y-m)<d/2))
    posts.push({a:P(gate.l-d,m),b:P(gate.l,m),square:true});
  if(posts.length>160)return n;
  for(const a of walls){
    // Partitions stop at the inside face of a verified support.
    if(a.w<.4&&a.t<y-2*d&&abs(a.b-outer)<1&&groups.some(z=>a.x>=z.l&&a.x<=z.r)&&
       posts.some(p=>p.square&&abs(span(p).x-a.x)<d*.65&&abs(span(p).y-m)<1.5)){
      remove.add(a);
      added.push({...a.s,a:P(a.x,a.t),b:P(a.x,y)});
    }
    if(a.h<.4&&a.w<d&&abs(a.y-outer)<1&&solid(a.x,175)&&
       (groups.some(g=>a.x>=g.l&&a.x<=g.r)||abut&&a.x>abut.l&&a.x<abut.r))remove.add(a);
    if(abut&&abs(a.x-abut.l)<.5&&a.w<.4&&abs(a.t-y)<1&&abs(a.b-outer)<1)remove.add(a);
  }
  // Follow the hatched outer leaf between paired square piers. Require
  // both strokes, an empty cavity and an inner wall on each segment.
  const squares=n.posts.filter(p=>p.square).map(span);
  for(const dir of [1,-1]){
    const side=dir>0?slab.l:slab.r;
    const row=squares.filter(p=>abs(p.x-side)<d&&abs(p.w-d)<3).sort((a,b)=>a.y-b.y);
    if(row.length<3||abs(row[row.length-1].y-m)>2)continue;
    const axis=row.reduce((sum,z)=>sum+z.x,0)/row.length;
    if(row.some(p=>abs(p.x-axis)>1.5))continue;
    const skin=walls.find(a=>a.w<.5&&abs(a.x-axis)<2&&abs(a.t-row[0].y)<d&&abs(a.b-m)<d);
    const runs:typeof added=[];
    for(let j=1;j<row.length;j++){
      const t=row[j-1].y,b=row[j].y;
      if(b-t<2*d||b-t>24*d||!walls.some(a=>a.w<.5&&dir*(a.x-axis)>d*.35&&dir*(a.x-axis)<d*1.2&&a.t<=t+d&&a.b>=b-d)||
        cuts.some(z=>abs(z.x-axis)<d&&z.t<b-d/2&&z.b>t+d/2))continue;
      let hits=0;
      for(let k=0;k<32;k++){
        const v=t+d/2+(b-t-d)*(k+.5)/32;
        if(!ink(axis+dir*d*.25,v,168)&&[0,-d/2].every(o=>[-1,0,1].some(dx=>ink(axis+dir*o+dx,v,190))))hits++;
      }
      if(hits>=28){
        const x=axis-dir*d/4;
        runs.push({a:P(x,t+d/2),b:P(x,b-d/2),widthPct:d/40});
      }
    }
    if(runs.length<2||skin&&runs.length!==row.length-1)continue;
    if(skin)remove.add(skin);
    added.push(...runs);
    // Return the outer leaf at the blind end, between two existing
    // corner piers, only where the second pair of lines is present.
    if(dir===1){
      const corner=row[row.length-1];
      const next=squares.find(p=>abs(p.y-m)<2&&abs(p.x-groups[0].l)<2);
      if(!next||next.l-corner.r<2*d||next.l-corner.r>12*d||
        !walls.some(z=>abs(z.y-y)<1&&abs(z.l-corner.r)<1&&z.r>=next.l)||
        cuts.some(z=>z.l<next.l&&z.r>corner.r&&z.b>=y))continue;
      let hits=0;
      for(let j=0;j<32;j++){
        const x=corner.r+(next.l-corner.r)*(j+.5)/32;
        if(!ink(x,m-d/4,170)&&[m,outer].every(t=>[-1,0,1].some(v=>ink(x,t+v,190))))hits++;
      }
      if(hits>=28)added.push({a:P(corner.r,m+d/4),b:P(next.l,m+d/4),widthPct:d/40});
    }
  }
  const drop=new Set([...lower,...inner].map(a=>a.s));
  return {...n,posts,rails:[...n.rails.filter(s=>!drop.has(s)),...beams],
    guestWallView:[...walls.filter(a=>!remove.has(a)).map(a=>a.s),...added]};
}
