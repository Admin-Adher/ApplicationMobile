import type {PlanFeature, Point} from '../../../../lib/copilot/plan-intelligence';
import type {FittingKind} from './volume-fittings';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Room=PlanFeature&{polygon:Point[]};
type Item={kind:FittingKind;ring:Point[]};
type Line={a:Point;b:Point;widthPct?:number};
type Rect={x:number;y:number;r:number;b:number};
type Band={v:boolean;axis:number;start:number;end:number;gauge:number};
type Placed={box:Rect;room:Point[];kind:FittingKind};

const abs=Math.abs;
const span=(a:number,b:number,c:number,d:number)=>Math.min(b,d)-Math.max(a,c);
const box=(p:Point[]):Rect=>{
  const xs=p.map(a=>a.x),ys=p.map(a=>a.y);
  return {x:Math.min(...xs),y:Math.min(...ys),r:Math.max(...xs),b:Math.max(...ys)};
};
const mid=({x,y,r,b}:Rect)=>({x:(x+r)/2,y:(y+b)/2});
const inset=({x,y,r,b}:Rect,e:number)=>({x:x+e,y:y+e,r:r-e,b:b-e});
const corners=({x,y,r,b}:Rect)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const overlap=(a:Rect,b:Rect)=>span(a.x,a.r,b.x,b.r)>=0&&span(a.y,a.b,b.y,b.b)>=0;
const bounds=(v:boolean,axis:number,start:number,end:number):Rect=>
  v?{x:axis,y:start,r:axis,b:end}:{x:start,y:axis,r:end,b:axis};
const along=(v:boolean,p:Point)=>v?p.y:p.x;
const across=(v:boolean,p:Point)=>v?p.x:p.y;
const frame=(v:boolean,q:Rect)=>v?[q.y,q.b,q.x,q.r]:[q.x,q.r,q.y,q.b];
const cuts=(q:Rect,p:Point[])=>p.some((a,i)=>overlap(q,box([a,p[(i+1)%p.length]])));
const inside=(q:Rect,p:Point[])=>insideRoom(mid(q),p)&&!cuts(q,p);

function read(raw:unknown,width:number,height:number){
  const packet=raw as {version?:unknown;walls?:unknown;swings?:unknown};
  if(packet?.version!==1||!Array.isArray(packet.walls)||packet.walls.length>512||
      !Array.isArray(packet.swings)||packet.swings.length>48)return;
  const bands:Band[]=[],swings:Rect[]=[];
  for(const entry of packet.walls){
    if(!Array.isArray(entry)||entry.length!==5||!entry.every(Number.isFinite))return;
    const [direction,axis,start,end,gauge]=entry;
    if((direction!==0&&direction!==1)||gauge<2||gauge>6||axis<gauge/2||
        axis+gauge/2>(direction?width:height)||start<0||end-start<9||end>(direction?height:width))return;
    bands.push({v:direction===1,axis,start,end,gauge});
  }
  for(const entry of packet.swings){
    if(!Array.isArray(entry)||entry.length!==4||!entry.every(Number.isFinite))return;
    const [x,y,r,b]=entry;
    if(x<0||r>width||y<0||b>height||b-y<15||b-y>48||abs((r-x)/(b-y)-2)>.25)return;
    swings.push({x,y,r,b});
  }
  return {bands,swings};
}

// A room edge, the printed long edge of a rack, and the inside face of
// an independently hatched or double-lined partition must all agree.
function anchors(item:Placed,v:boolean,axis:number,lo:number,hi:number,bands:Band[]){
  const [a,b,x,r]=frame(v,item.box),depth=r-x;
  if(depth<7||depth>28||b-a<1.15*depth||b-a>4.5*depth||
    axis<x+.14*depth||axis>r-.14*depth||span(a,b,lo,hi)<.3*(b-a))return [];
  return bands.filter(w=>{
    const edge=w.axis<axis?x:r,face=w.axis+(w.axis<axis?1:-1)*w.gauge/2;
    if(abs(edge-face)>1||span(a,b,w.start,w.end)<.78*(b-a))return false;
    // A competing printed partition through the body or on the opposite
    // side is ambiguous, even if only one of the rooms was traced.
    if(bands.some(t=>abs(t.axis-w.axis)>.4&&t.axis+t.gauge/2>=x-1&&
        t.axis-t.gauge/2<=r+1&&span(t.start,t.end,a,b)>.25*(b-a)))return false;
    return item.room.some((p,i)=>{
      const q=item.room[(i+1)%item.room.length],m=along(v,p),n=along(v,q);
      return abs(across(v,p)-across(v,q))<.04&&abs(across(v,p)-edge)<1.2&&
        abs(across(v,p)-face)<1.4&&span(a,b,Math.min(m,n),Math.max(m,n))>.88*(b-a);
    });
  });
}

// Clip an interior defect along a measured jamb or room edge. Only a
// single connected bite may change. Leave every other vertex untouched.
function clip(p:Point[],axis:'x'|'y',limit:number){
  const keep=p.map(a=>a[axis]<=limit);
  if(keep.filter((v,i)=>v&&!keep[(i+p.length-1)%p.length]).length!==1)return p;
  const out:Point[]=[];
  p.forEach((a,i)=>{
    const j=(i+1)%p.length,b=p[j];
    if(keep[i])out.push(a);
    if(keep[i]!==keep[j]){
      const t=(limit-a[axis])/(b[axis]-a[axis]);
      if(t>0&&t<1)out.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
    }
  });
  return out.length>=3?out:p;
}

function repairHole(p:Point[],items:Placed[],bands:Band[],swings:Rect[]){
  const hole=box(p);
  for(const {box:q,room,kind} of items){
    if(!overlap(hole,q))continue;
    if(kind==='rack'){
      // A sub-stroke sliver strictly inside one measured shelf.
      if(p.length===4&&p.every(a=>a.x>q.x&&a.x<q.r&&a.y>q.y&&a.y<q.b)&&
          Math.min(hole.r-hole.x,hole.b-hole.y)<1.6&&
          bands.some(w=>w.v&&abs(w.axis-w.gauge/2-q.r)<1&&w.start<=q.y&&w.end>=q.b))return [];
      // A traced double leaf has overshot its printed jamb. Restore only
      // the part beyond the jamb, never the sweep or the threshold.
      for(const s of swings){
        if(p.length<8||abs(hole.y-s.y)>1||abs(hole.b-s.b)>7||abs(hole.x-s.x)>12||
          q.x<s.r+1||q.x>s.r+3||abs(q.r-hole.r)>2||abs(q.b-s.b)>3||q.y>s.y||
          !bands.some(w=>!w.v&&abs(w.start-s.r)<1&&abs(w.axis-w.gauge/2-s.b)<1&&w.end>=q.r)||
          !bands.some(w=>w.v&&abs(w.axis-w.gauge/2-q.r)<1&&w.start<=q.y&&w.end>=q.b))continue;
        return clip(p,'x',s.r+1);
      }
    }else{
      // A square drain in a rectangular wet room on a recessed slab.
      // Demand three independently printed walls on the room perimeter.
      const a=box(room),size=q.r-q.x;
      if(room.length!==4||!corners(a).every(c=>room.some(k=>k.x===c.x&&k.y===c.y))||
        size<6||size>18||abs(size-q.b+q.y)>.25||!inside(q,p)||!inside(q,room)||
        a.b-a.y<2*size||a.b-a.y>7*size||a.r-a.x>9*size||p.length<6||
        abs(hole.b-a.b)>2||abs(hole.r-a.r)>2||abs(hole.x-a.x)>6||
        hole.y>a.y||a.y-hole.y>a.b-a.y+.5||p.some(k=>k.y>a.y+1&&k.y<a.b-2&&
          abs(k.x-a.x)>1&&abs(k.x-a.r)>1))continue;
      if([-1,1].every(side=>bands.some(w=>w.v&&abs(w.axis-side*w.gauge/2-(side<0?a.x:a.r))<1&&
          w.start<a.y+1&&w.end>a.b-1))&&bands.some(w=>!w.v&&abs(w.axis-w.gauge/2-a.b)<1&&
          w.start<a.x+1&&w.end>a.r-1))return clip(p,'y',a.y);
    }
  }
  return p;
}

export function resolveServiceConflicts(level:VolumeLevel,raw:unknown,objects:Item[],rooms:Room[],
    allowed:(kind:FittingKind,label:string)=>boolean):VolumeLevel{
  const {width,height,structuralWalls:walls,footprints:slabs}=level;
  if(!raw||level.purpose==='ceiling'||!walls?.length||!slabs?.length||walls.length>640||
      objects.length>320||rooms.length>320||slabs.length>96||slabs.reduce((n,r)=>n+r.length,0)>6000)return level;
  const evidence=read(raw,width,height);
  if(!evidence)return level;
  const {bands,swings}=evidence;
  const points=(a:Point)=>({x:a.x*width/100,y:a.y*height/100});
  const pct=(a:Point)=>({x:a.x*100/width,y:a.y*100/height});
  const areas=rooms.map(r=>({label:r.label,p:r.polygon.map(points)}));
  const items:Placed[]=[];
  for(const item of objects){
    if((item.kind!=='rack'&&item.kind!=='drain')||item.ring.length!==4)continue;
    const q=box(item.ring.map(points)),core=inset(q,1.15);
    const small=Math.min(q.r-q.x,q.b-q.y),large=Math.max(q.r-q.x,q.b-q.y);
    if(item.kind==='rack'&&(small<7||small>28||large/small<1.15||large/small>4.5))continue;
    const owners=areas.filter(a=>insideRoom(mid(q),a.p)||cuts(core,a.p));
    if(owners.length!==1||!allowed(item.kind,owners[0].label)||!inside(core,owners[0].p))continue;
    items.push({box:q,room:owners[0].p,kind:item.kind});
  }
  if(!items.length)return level;
  const protectedLines=[level.openings,level.passages,level.doors,level.sliders,level.posts,level.jambs,
    level.rails,level.thresholds,level.halls,level.suiteAccess,level.sideAccess,level.slidingAccess,
    level.panelTracks,level.swingPairs].flatMap(list=>list??[]).map(l=>box([points(l.a),points(l.b)]));
  const occupied=[level.stairs,level.beds,level.chairs,level.tables,level.baths,level.wardrobes,level.sofas,
    level.toilets,level.basins,level.serviceCounters,level.serviceSinks,level.serviceCabinets,level.recycling,
    level.kitchens?.map(k=>k.top),level.fittings?.map(f=>f.ring)].flatMap(a=>a??[]);
  const hard=[...protectedLines,...occupied.map(p=>box(p.map(points)))];
  // Ignore only raster fragments visibly superseded by a printed item.
  // An unrelated raster unit may extend slightly beyond the PDF wall.
  const legacy=[...level.racks??[],...level.equipment??[]].map(p=>box(p.map(points)))
    .filter(q=>!items.some(i=>overlap(q,inset(i.box,1.15))));
  const obstacles=[...hard,...swings];
  const rings=slabs.map(r=>r.map(points));
  const repaired=rings.map(p=>{
    const q=box(p);
    if(!items.some(i=>overlap(i.box,q))||hard.some(o=>overlap(o,q))||
       rings.filter(r=>r!==p&&inside(q,r)).length!==1||
       rings.some(r=>r!==p&&(cuts(q,r)||insideRoom(mid(box(r)),p))))return p;
    return repairHole(p,items,bands,swings);
  });
  const result=rings.some((r,i)=>repaired[i]!==r)?
    {...level,footprints:repaired.flatMap((p,i)=>!p.length?[]:[p===rings[i]?slabs[i]:p.map(pct)])}:level;
  const remove=new Set<Line>(),add:Band[]=[];
  for(const line of walls){
    if(line.widthPct!=null)continue;
    const a=points(line.a),b=points(line.b),v=a.x===b.x;
    if(!v&&a.y!==b.y)continue;
    const [start,end,axis]=frame(v,box([a,b])),length=end-start;
    if(length<20||length>240)continue;
    const parallel=bands.filter(w=>w.v===v&&span(start,end,w.start,w.end)>0);
    // Never edit a registered wall or one that carries an observed opening.
    const source=box([a,b]);
    // Endpoints can meet the rim at a T. The intervening trace itself
    // must be inside supported floor, never part of a facade or a hole.
    const insetEnd=Math.min(5,length*.12);
    const core=inset(bounds(v,axis,start+insetEnd,end-insetEnd),-.5);
    if(parallel.some(w=>abs(w.axis-axis)<w.gauge/2+1)||
       obstacles.some(o=>overlap(o,source))||protectedLines.some(o=>overlap(o,inset(source,-1)))||
       !repaired.reduce((ok,p)=>ok!==insideRoom(mid(core),p),false)||repaired.some(p=>cuts(core,p)))continue;
    const matches=items.filter(i=>i.kind==='rack').flatMap(item=>
      anchors(item,v,axis,start,end,parallel).map(w=>({w,q:item.box})));
    if(!matches.length||matches.some(({w})=>abs(w.axis-matches[0].w.axis)>.4))continue;
    const seeds=matches.map(m=>m.w);
    const targets=parallel.filter(w=>seeds.some(s=>abs(w.axis-s.axis)<.4));
    if(targets.reduce((n,w)=>n+span(start,end,w.start,w.end),0)<.55*length||
       matches.reduce((n,{q})=>{const [l,r]=frame(v,q);return n+span(start,end,l,r);},0)<.24*length)continue;
    const extra:Band[]=[];
    for(const w of targets){
      const cross=bands.filter(t=>t.v!==v&&w.axis>=t.start-2&&w.axis<=t.end+2);
      const cap=(u:number,old:number)=>{
        // Continue to a nearby perpendicular partition only within the
        // measured run, never past a break in the PDF evidence.
        if(abs(old-u)>Math.min(72,1.65*length))return old;
        return cross.find(t=>abs(t.axis-u)<=t.gauge/2+.1)?.axis??u;
      };
      let lo=cap(w.start,Math.max(start,w.start)),hi=cap(w.end,Math.min(end,w.end));
      // Stop just short of an existing unit if the end cap grazes it.
      // Refuse the adjustment on a deeper crossing or a mid-run obstacle.
      for(const fixture of legacy){
        const [l,r,x,y]=frame(v,fixture),half=w.gauge/2;
        if(span(l,r,lo,hi)<0||span(x,y,w.axis-half,w.axis+half)<0)continue;
        if(l<=lo&&r-lo<=w.gauge)lo=r+.02;
        else if(r>=hi&&hi-l<=w.gauge)hi=l-.02;
        else {hi=lo;break;}
      }
      // Resolve exact rim tangency by at most two hundredths of a point
      // towards the measured interior face, without extending the slab.
      const offset=repaired.some(p=>cuts(bounds(v,w.axis,lo,hi),p))?Math.sign(axis-w.axis)*.02:0;
      const q=bounds(v,w.axis+offset,lo,hi);
      if(hi-lo<9||obstacles.some(o=>overlap(o,inset(q,-w.gauge/2)))||
          !repaired.reduce((ok,p)=>ok!==insideRoom(mid(q),p),false)||
          repaired.some(p=>cuts(q,p))||items.some(item=>overlap(inset(item.box,1),q)))break;
      extra.push({...w,axis:w.axis+offset,start:lo,end:hi});
    }
    if(extra.length!==targets.length)continue;
    remove.add(line);
    add.push(...extra);
  }
  if(!remove.size)return result;
  // Both sides of a single partition can produce separate raster axes.
  // Coalesce only overlapping measurements on that same printed strip.
  const merged:Band[]=[];
  for(const band of add.sort((a,b)=>a.start-b.start)){
    const prior=merged.find(w=>w.v===band.v&&w.axis===band.axis&&w.gauge===band.gauge&&w.end>=band.start);
    if(prior)prior.end=Math.max(prior.end,band.end);
    else merged.push({...band});
  }
  const aligned=merged.map(w=>{
    const [a,,b]=corners(bounds(w.v,w.axis,w.start,w.end));
    return {a:pct(a),b:pct(b),widthPct:100*w.gauge/width};
  });
  return {...result,structuralWalls:[...walls.filter(l=>!remove.has(l)),...aligned]};
}
