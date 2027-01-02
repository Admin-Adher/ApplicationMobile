import {restoreNotches} from './volume-ink-evidence';
import {serviceEquipment} from './volume-service-equipment';
import { insideRoom } from './volume-geometry';
import { finePartitions, type FineDetail } from './volume-fine-walls';
import { measuredBays, type Bay } from './volume-bays';
import { pairedBays } from './volume-paired-bays';
import { restoreWalkway } from './volume-walkway';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';
import { usableRaster } from '../../../../lib/copilot/plan-page-cache';

const validSize = (w:number,h:number) => Number.isInteger(w) && Number.isInteger(h) &&
  w >= 32 && h >= 32 && Math.max(w,h) <= 2400 && w*h <= 4_000_000;

// Only decode the JPEG returned by the authorized reader. No request,
// persistence or URL fallback, even if a cached page is malformed.
export async function readVolumeRaster(image?:string):Promise<SheetPixels | undefined> {
  if (!usableRaster(image,1,1) || typeof document === 'undefined') return;
  const canvas = document.createElement('canvas');
  try {
    const source = new Image();
    source.src = image;
    await source.decode();
    const width = source.naturalWidth, height = source.naturalHeight;
    if (!validSize(width,height)) return;
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(source,0,0);
    const {data} = context.getImageData(0,0,width,height);
    return {width,height,pixels:new Uint32Array(data.buffer,data.byteOffset,width*height)};
  } catch { return; }
  finally { canvas.width = canvas.height = 0; }
}

// For orthogonal runs require two adjacent dark strokes for their whole
// length. Reject isolated dimension lines along the sheet grid.
// No interpolation across openings, even when both ends are aligned.
function partitions({width:w,height:h,pixels}:SheetPixels,oblique:boolean) {
  const dark = new Uint8Array(w*h), walls = new Uint8Array(w*h), limit=3*(oblique ? 125 : 155);
  for (let i=0;i<dark.length;i++) {
    const p = pixels[i];
    if ((p & 255) + ((p >>> 8) & 255) + ((p >>> 16) & 255) < limit) dark[i]=1;
  }
  // Scan runs only from their first dark pixel. Orthogonal strokes
  // require two adjacent rows or columns, oblique strokes do not.
  const length=oblique?Math.max(9,Math.round(Math.max(w,h)*.01)):Math.max(6,Math.round(Math.max(w,h)*.0055));
  const axes=oblique?new Uint8Array(w*h):walls;
  for(let k=0;k<dark.length;k++){
    if(!dark[k])continue;
    const x=k%w;
    // Retain two-by-two cores when oblique, then exclude thin grid
    // lines from the remaining sloping strokes using the axes mask.
    if(oblique&&x&&k>=w&&dark[k-1]&&dark[k-w]&&dark[k-w-1])
      walls[k]=walls[k-1]=walls[k-w]=walls[k-w-1]=1;
    if((oblique||k>=w&&dark[k-w])&&(!x||!dark[k-1]||!oblique&&!dark[k-w-1])){
      const end=k+w-x;
      let j=k+1;
      while(j<end&&dark[j]&&(oblique||dark[j-w]))j++;
      if(j-k>=length){
        axes.fill(1,k,j);
        if(!oblique)axes.fill(1,k-w,j-w);
      }
    }
    if((oblique||x&&dark[k-1])&&(k<w||!dark[k-w]||!oblique&&!dark[k-w-1])){
      let j=k+w;
      while(j<dark.length&&dark[j]&&(oblique||dark[j-1]))j+=w;
      if(j-k>=length*w)for(let i=k;i<j;i+=w){
        axes[i]=1;
        if(!oblique)axes[i-1]=1;
      }
    }
  }
  if(oblique)for(let i=0;i<dark.length;i++)if(dark[i]&&!axes[i])walls[i]=1;
  return walls;
}

function tilted(rooms:PlanFeature[],w:number,h:number) {
  return rooms.some(({polygon,kind,axis,reference})=>kind==='room' && !axis && !reference &&
    polygon && polygon.length<=512 && polygon.filter((a,i)=>{
    const b=polygon[(i+1)%polygon.length];
    return Math.min(Math.abs(a.x-b.x)*w,Math.abs(a.y-b.y)*h)>Math.max(w,h)*.1;
  }).length>=2);
}

function supportedRim(polygon:Point[] | undefined,near:Uint8Array,w:number,h:number,ratio:number,closed=false) {
  if (!polygon || polygon.length<3 || polygon.length>512 ||
      polygon.some(p=>!(p.x>=0 && p.x<=100 && p.y>=0 && p.y<=100))) return false;
  let hits=0, count=0;
  let gap=0,first=-1,maxGap=0;
  for (let i=0;i<polygon.length;i++) {
    const a=polygon[i], b=polygon[(i+1)%polygon.length];
    const n=Math.ceil(Math.hypot((b.x-a.x)*w,(b.y-a.y)*h)/200);
    if (count+n>8*Math.max(w,h)) return false;
    for (let j=0;j<n;j++) {
      const x=Math.floor((a.x+(b.x-a.x)*j/n)*w/100);
      const y=Math.floor((a.y+(b.y-a.y)*j/n)*h/100);
      if (x<w && y<h && near[y*w+x]) {
        if(first<0)first=count;
        gap=0;
        hits++;
      } else if(closed)maxGap=Math.max(maxGap,++gap);
      count++;
    }
  }
  return count>0 && hits>=count*ratio && (!closed || Math.max(maxGap,gap+first)<count*.225);
}

// A label inside a rectangular drawing grid can be associated with an
// irrelevant background polygon. On mixed orientations do not extrude
// such a zone without actual wall support. Retain all confirmed edits.
export function volumeSupportedRooms(raster:SheetPixels | undefined,analysis:PlanAnalysis,rooms:PlanFeature[]) {
  if (!raster || rooms.length>512) return rooms;
  const {width:w,height:h,pixels}=raster;
  if (!validSize(w,h) || pixels.length!==w*h || !tilted(rooms,w,h) ||
    !(Math.abs(w*analysis.height/h/analysis.width-1)<.003)) return rooms;
  const observed=new Set(analysis.interiors?.map(i=>i.polygon));
  if (rooms.every(r=>r.confirmed || observed.has(r.polygon))) return rooms;
  const near=partitions(raster,true);
  filter(near,new Uint8Array(w*h),w,Math.max(2,Math.round(Math.max(w,h)*.002)),true);
  return rooms.filter(r=>r.confirmed || observed.has(r.polygon) || supportedRim(r.polygon,near,w,h,.7));
}

// Rasterize in the original percent-of-page coordinate system. Only
// accepted rooms can support a building. An independently detected
// terrace may extend its slab but never becomes an enclosed room.
function supportMask(w:number,h:number,analysis:PlanAnalysis,rooms:PlanFeature[],mask:Uint8Array=new Uint8Array(w*h),weight=2) {
  let work = 0;
  function paint(polygon:Point[] | undefined,weight:number) {
    if (!polygon || polygon.length < 3 || polygon.length > 512 ||
      polygon.some(p=>!(p.x>=0 && p.x<=100 && p.y>=0 && p.y<=100))) return;
    const pts = polygon.map(p=>({x:p.x*w/100,y:p.y*h/100}));
    const top = Math.floor(Math.min(...pts.map(p=>p.y))), bottom = Math.ceil(Math.max(...pts.map(p=>p.y)));
    work += (bottom-top)*pts.length;
    if (work>4_000_000) return;
    for (let y=top;y<bottom;y++) {
      const xs:number[] = [];
      let a = pts[pts.length-1];
      for (const b of pts) {
        if ((a.y>y+.5)!==(b.y>y+.5)) xs.push(Math.ceil(a.x+(y+.5-a.y)*(b.x-a.x)/(b.y-a.y)-.5));
        a=b;
      }
      xs.sort((a,b)=>a-b);
      for (let i=1;i<xs.length;i+=2) mask.fill(weight,y*w+xs[i-1],y*w+xs[i]);
    }
  }
  for (const zone of analysis.interiors??[]) if (zone.terrace && !zone.fragment) paint(zone.polygon,1);
  for (const room of rooms) if (room.kind==='room' && !room.axis && !room.reference) paint(room.polygon,weight);
  return work<=4_000_000 ? mask : undefined;
}

// Four-connected cells. Queue pairs [left,right) instead of individual
// pixels, so a blank exterior never needs a full sheet of queue writes.
function components(mask:Uint8Array,w:number,queue:Uint32Array,visit:(size:number,border:boolean,used:number)=>void) {
  const n=mask.length;
  let size=0,used=0,border=false;
  function add(k:number) {
    const row=k-k%w,end=row+w;
    let left=k,right=k+1;
    while(left>row&&!mask[left-1])left--;
    while(right<end&&!mask[right])right++;
    if(left===row||right===end||row===0||end===n)border=true;
    mask.fill(1,left,right);
    queue[used++]=left;
    queue[used++]=right;
    size+=right-left;
    return right;
  }
  // Inspect only the span above or below. Each newly reached row extends
  // the full run at its first contact, without joining diagonal corners.
  function adjacent(start:number,end:number){
    for(let k=start;k<end;){
      if(mask[k])k++;
      else k=add(k);
    }
  }
  for(let first=mask.indexOf(0);first>=0;first=mask.indexOf(0,first+1)){
    size=0;used=0;border=false;
    add(first);
    for(let i=0;i<used;i+=2){
      const a=queue[i],b=queue[i+1];
      if(a>=w)adjacent(a-w,b-w);
      if(a+w<n)adjacent(a+w,b+w);
    }
    visit(size,border,used);
  }
}

// A square dilation expands each run by the radius in both dimensions.
// Erosion is the same operation on zero runs, with zero padding outside
// the sheet. Merge overlaps before writing to keep the total work linear.
function filter(mask:Uint8Array,tmp:Uint8Array,w:number,r:number,grow:boolean) {
  const h=mask.length/w, ink=grow?1:0, background=1-ink;
  tmp.fill(background);
  for(let y=0;y<h;y++){
    const row=mask.subarray(y*w,(y+1)*w);
    let start=row.indexOf(ink);
    while(start>=0){
      const left=Math.max(0,start-r);
      let end:number;
      do {
        const stop=row.indexOf(background,start);
        end=stop<0?w:stop;
        start=row.indexOf(ink,end+1);
      } while(start>=0 && start-end<=2*r);
      const right=Math.min(w,end+r);
      for(let j=Math.max(0,y-r);j<=Math.min(h-1,y+r);j++)
        tmp.fill(ink,j*w+left,j*w+right);
    }
  }
  if(!grow){
    tmp.fill(0,0,r*w);
    tmp.fill(0,(h-r)*w);
    for(let i=1;i<h;i++)tmp.fill(0,i*w-r,i*w+r);
  }
  mask.set(tmp);
}

// Each exposed face is traversed with the occupied cell on its right.
// Return outer rings and holes together for an even-odd path. Fail
// closed on ambiguous topology or overflow instead of truncating holes.
function boundaries(mask:Uint8Array,w:number,h:number) {
  const stride=w+1, edges=new Uint8Array(stride*(h+1));
  for (let k=0;k<mask.length;k++) if (mask[k]) {
    const y=Math.floor(k/w), v=k+y;
    if (!mask[k-w]) edges[v]|=1;
    if (!mask[k+1]) edges[v+1]|=2;
    if (!mask[k+w]) edges[v+stride+1]|=4;
    if (!mask[k-1]) edges[v+stride]|=8;
  }
  const steps=[1,stride,-1,-stride], rings:Point[][]=[];
  let total=0;
  for (let start=0;start<edges.length;start++) {
    if (!edges[start]) continue;
    const ring:Point[]=[];
    let at=start, previous=-1;
    do {
      const bits=edges[at];
      if (!bits || (bits & (bits-1))) return [];
      edges[at]=0;
      const direction=31-Math.clz32(bits);
      if (direction!==previous) {
        ring.push({x:(at%stride)*100/w,y:Math.floor(at/stride)*100/h});
        if (ring.length>2048) return [];
      }
      at+=steps[direction];
      previous=direction;
    } while (at!==start);
    if (ring.length<4) return [];
    // A diagonal stroke produces a stair-step on the pixel grid. Replace
    // alternating single-pixel corners with their chords. The discarded
    // triangle spans at most one pixel on its short side.
    // A one-pixel rectangular opening has no diagonal staircase to simplify.
    const corners=ring.length===4?ring:ring.filter((_,i)=>{
      if (!(i%2)) return true;
      const a=ring[i-1], c=ring[(i+1)%ring.length];
      const dx=Math.abs(a.x-c.x)*w/100, dy=Math.abs(a.y-c.y)*h/100;
      return Math.min(dx,dy)>1.001 || Math.max(dx,dy)>5.001;
    });
    // A compressed oblique drawing can exceed the vertex budget even
    // after the stair steps are paired. Drop exact in-line points only,
    // leaving the topology and the downstream limits unchanged.
    let simple=corners.length<=512 ? corners : corners.filter((p,i)=>{
      const a=corners[(i+corners.length-1)%corners.length],b=corners[(i+1)%corners.length];
      const dx=Math.round((p.x-a.x)*w/100),dy=Math.round((p.y-a.y)*h/100);
      const ux=Math.round((b.x-p.x)*w/100),uy=Math.round((b.y-p.y)*h/100);
      return dx*uy!==dy*ux || dx*ux+dy*uy<=0;
    });
    // A long diagonal assembled from many little pixel steps can still
    // exceed the ring budget. Shorten only monotone runs with a deviation
    // strictly below one pixel. Never skip adjacent corners or a reversal
    // (e.g. the two sides of a slot). Preserve the original point limits.
    if(simple.length>512){
      let keepAt=-1;
      simple=simple.filter((p,i,path)=>{
        if(!i||i===path.length-1||i===keepAt)return true;
        const a=path[i-1],b=path[i+1];
        const dx=Math.round((p.x-a.x)*w/100),dy=Math.round((p.y-a.y)*h/100);
        const ux=Math.round((b.x-p.x)*w/100),uy=Math.round((b.y-p.y)*h/100);
        if(dx*ux<0 || dy*uy<0 || Math.abs(dx*uy-dy*ux)>=Math.hypot(dx+ux,dy+uy))return true;
        keepAt=i+1;
        return false;
      });
    }
    total+=simple.length;
    if (simple.length<4 || simple.length>512 || total>4096) return [];
    rings.push(simple);
  }
  return rings;
}

type Support = {
  w:number; h:number; n:number; extent:number;
  support:Uint8Array; slab:Uint8Array; tmp:Uint8Array; queue:Uint32Array;
  rooms:PlanFeature[];
};

function restoreLabelledFloor(context:Support,anchors:Point[],paired:Uint8Array,near:Uint8Array,rim:Uint8Array){
  // A room label alone cannot create a floor. When it falls in a
  // closed pocket bordered by measured rooms and paired wall ink,
  // restore the visible floor only, never a room or a pin binding.
  if(!anchors.length||anchors.length>128)return;
  const {w,h,n,extent,tmp,slab,queue}=context;
  // A printed caption or a leader line may occupy the exact
  // anchor. Require an actual patch, not a single adjacent pixel.
  near.fill(0);
  for(const p of anchors)if(p.x>0&&p.x<100&&p.y>0&&p.y<100)
    near[Math.floor(p.x*w/100)+w*Math.floor(p.y*h/100)]=1;
  filter(near,tmp,w,Math.round(extent*.015),true);
  const buffer=Math.round(extent*.004);
  const enclosed=new Uint8Array(n);
  // A measured room ends at the far face of a shared wall.
  const contactDepth=buffer+1+Math.ceil(extent*.008);
  for(let i=0;i<n;i++)rim[i]=slab[i]||paired[i];
  filter(rim,tmp,w,buffer,true);
  components(rim,w,queue,(size,border,used)=>{
    if(border||size<n*.001||size>n*.1)return;
    let seed=0,contact=0;
    let left=w,right=0,top=h,bottom=0;
    for(let j=0;j<used;j+=2){
      const y=Math.floor(queue[j]/w);
      left=Math.min(left,queue[j]%w);right=Math.max(right,queue[j+1]%w);
      top=Math.min(top,y);bottom=Math.max(bottom,y);
      for(let k=queue[j];k<queue[j+1];k++){
        seed+=near[k];
        const x=k%w;
        if((x>=contactDepth&&slab[k-contactDepth])||(x+contactDepth<w&&slab[k+contactDepth])||
          slab[k-w*contactDepth]||slab[k+w*contactDepth])contact++;
      }
    }
    if(seed<n*.00006||contact<Math.sqrt(size)*.7||size<(right-left)*(bottom-top)*.34)return;
    for(let j=0;j<used;j+=2)enclosed.fill(1,queue[j],queue[j+1]);
  });
  if(enclosed.includes(1)){
    filter(enclosed,tmp,w,buffer,true);
    for(let i=0;i<n;i++)if(enclosed[i])slab[i]=1;
  }
}

// Wide openings can connect multiple rooms to the exterior flood.
// Independently close paired outlines and heavy ink for floor support
// only. A cell needs measured overlap or both a local caption and an
// adjacent slab. The wall masks keep every interruption intact.
function restoreConnectedFloors(context:Support, captions:Point[], paired:Uint8Array,
  walls:Uint8Array, near:Uint8Array, rim:Uint8Array){
  if(captions.length<4||captions.length>128)return;
  const {w,h,n,extent,tmp,slab,support,queue}=context;
  const fill=new Uint8Array(n),connection=slab.slice();
  near.fill(0);
  for(const p of captions)if(p.x>0&&p.x<100&&p.y>0&&p.y<100)
    near[Math.floor(p.x*w/100)+w*Math.floor(p.y*h/100)]=1;
  filter(near,tmp,w,Math.round(extent*.019),true);
  filter(connection,tmp,w,Math.round(extent*.013),true);
  for(const barriers of [paired,walls]){
    const distance=Math.max(1,Math.round(extent*(barriers===paired ? .012 : .009)));
    for(let i=0;i<n;i++)rim[i]=slab[i]||barriers[i];
    filter(rim,tmp,w,distance,true);
    filter(rim,tmp,w,distance,false);
    components(rim,w,queue,(size,border,used)=>{
      if(border||size<n*.0004||size>n*.18)return;
      let hits=0,labels=0,close=0;
      for(let j=0;j<used;j+=2)for(let k=queue[j];k<queue[j+1];k++){
        labels+=near[k];
        close+=connection[k];
        if(support[k]===2)hits++;
      }
      if(hits<size*.1&&(labels<n*.00006||close<Math.sqrt(size)))return;
      for(let j=0;j<used;j+=2)fill.fill(1,queue[j],queue[j+1]);
    });
  }
  filter(fill,tmp,w,Math.max(1,Math.round(extent*.004)),true);
  for(let i=0;i<n;i++)if(fill[i])slab[i]=1;
}

function verifyFrames(context:Support,long:Uint8Array,paired:Uint8Array){
  const {w,h,n,extent,tmp,slab,support,queue,rooms}=context;
  // On dimensioned plans, short leaders can cut notches into a
  // measured room. Accept only nearly rectangular closed faces with
  // four long printed sides, adjacent wall ink and interior support.
  const frames=new Uint8Array(n);
  filter(long,tmp,w,Math.max(1,Math.round(extent*.002)),true);
  components(long,w,queue,(size,border,used)=>{
    if(border||size<n*.015||size>n*.15)return;
    let l=w,r=0,t=h,b=0,hits=0,seen=0;
    for(let j=0;j<used;j+=2){
      const y=Math.floor(queue[j]/w);
      l=Math.min(l,queue[j]%w);r=Math.max(r,queue[j+1]%w);
      t=Math.min(t,y);b=Math.max(b,y+1);
      for(let k=queue[j];k<queue[j+1];k++){
        if(support[k]===2)hits++;
        if(slab[k])seen++;
      }
    }
    if(size<(r-l)*(b-t)*.94||Math.min(r-l,b-t)<extent*.072)return;
    if(hits<size*.58&&seen<size*.80){
      // A tiny measured island is sometimes all that is left around
      // a printed caption. Require another measured room beside the
      // enclosure and long paired strokes on its perimeter.
      if(hits<size*.005||seen<size*.04)return;
      let inside=false,adjacent=false;
      for(const room of rooms){
        if(room.kind!=='room'||room.axis||room.reference||room.candidate||room.confirmed)continue;
        const x=room.x*w/100,y=room.y*h/100;
        if(x>l&&x<r&&y>t&&y<b)inside=true;
        else if(x>l-extent*.12&&x<r+extent*.12&&y>t-extent*.12&&y<b+extent*.12)adjacent=true;
      }
      if(!inside||!adjacent)return;
      let pairedEnds=0;
      const margin=Math.ceil(extent*.011);
      for(let y=t;y<b;y++)for(let d=0;d<=margin;d++){
        if((l>=d&&paired[y*w+l-d])||(r+d<w&&paired[y*w+r+d])){pairedEnds++;break;}
      }
      for(let x=l;x<r;x++)for(let d=0;d<=margin;d++){
        if(paired[(t-d)*w+x]||paired[(b+d)*w+x]){pairedEnds++;break;}
      }
      if(pairedEnds<(b-t+r-l)*.48)return;
    }
    // Suppress weak leaders across the verified interior, including
    // those which themselves cut a slit in the observed face.
    for(let y=t;y<b;y++)frames.fill(1,y*w+l,y*w+r);
    for(let i=0;i<used;i+=2)slab.fill(1,queue[i],queue[i+1]);
  });
  if(frames.includes(1)){
    filter(frames,tmp,w,Math.max(1,Math.round(extent*.004)),false);
    const expanded=slab.slice();
    filter(expanded,tmp,w,Math.max(1,Math.round(extent*.002)),true);
    for(let i=0;i<n;i++)if(frames[i]&&expanded[i])slab[i]=1;
  }
  return frames;
}

// Only retry a poorly supported orthogonal sheet. Existing high-confidence
// drawings do not pay for the additional scans or change their geometry.
function restoreFineDrawing(context:Support,raster:SheetPixels,analysis:PlanAnalysis,walls:Uint8Array,detail?:FineDetail){
  const {w,h,n,extent,support,slab,tmp,queue,rooms}=context;
  let inside=0,present=0;
  for(let k=0;k<n;k++)if(support[k]===2){inside++;present+=slab[k];}
  if(inside<=n*.012 || present>=inside*.58)return;
  const {straight,paired,cores,long}=finePartitions(raster);
  const near=paired.slice();
  filter(near,tmp,w,Math.max(3,Math.round(extent*.004)),true);
  const rim=straight.slice();
  filter(rim,tmp,w,Math.max(2,Math.round(extent*.002)),true);
  const measured=rooms.filter(room=>room.kind==='room'&&!room.axis&&!room.reference &&
    supportedRim(room.polygon,near,w,h,.26) && supportedRim(room.polygon,rim,w,h,.68,true));
  if(!measured.length)return;
  supportMask(w,h,{...analysis,interiors:[]},measured,slab,1);
  for(let k=0;k<n;k++)if(paired[k])walls[k]=1;
  // Some labels cover only part of a printed room. Recover enclosed
  // regions with measured support, keeping unmarked voids open.
  for(let k=0;k<n;k++)rim[k]=straight[k]||walls[k];
  filter(rim,tmp,w,Math.max(1,Math.round(extent*.0015)),true);
  filter(rim,tmp,w,Math.max(1,Math.round(extent*.0015)),false);
  components(rim,w,queue,(size,border,used)=>{
    if(border || size<8 || size>n*.17)return;
    let hits=0,edge=0;
    for(let j=0;j<used;j+=2)for(let k=queue[j];k<queue[j+1];k++){
      if(support[k]===2)hits++;
      if(near[k])edge++;
    }
    if(hits>=size*.23 && edge>Math.sqrt(size)*2)for(let i=0;i<used;i+=2)slab.fill(1,queue[i],queue[i+1]);
  });
  restoreLabelledFloor(context,detail?.anchors??[],paired,near,rim);
  restoreConnectedFloors(context,detail?.anchors??[],paired,walls,near,rim);
  const frames=verifyFrames(context,long,paired);
  if(!detail)return;
  // Only add printed wall cores next to a measured room boundary.
  // Exclude parallel dimensions crossing the middle of a room.
  for(let i=0;i<n;i++)near[i]=support[i]===2?1:0;
  const inner=near.slice();
  filter(near,tmp,w,Math.round(extent*.009),true);
  filter(inner,tmp,w,Math.round(extent*.006),false);
  for(let i=0;i<n;i++)if(!near[i]||inner[i])cores[i]=0;
  for(let i=0;i<n;i++)if(frames[i]&&!cores[i])cores[i]=2;
  detail.ink=cores;
}

// A wall can be legible on a local patch even if the sheet as a whole
// did not qualify for the faint-line pass. Work only from explicit
// measured rooms and the original slab, never from linked suggestions.
function restoreMeasured(context:Support,raster:SheetPixels,analysis:PlanAnalysis,walls:Uint8Array,correction=false) {
  const {w,h,n,extent,rooms,slab,tmp,queue}=context;
  if(!Array.isArray(analysis.features)||analysis.features.length>4096)return false;
  const printed=new Set(analysis.features.filter(f=>f.kind==='room'&&!f.axis&&!f.reference&&
    !f.confirmed&&!f.candidate&&!f.learned&&!f.inferred&&typeof f.label==='string'&&f.label.trim()).map(f=>f.polygon));
  const missing=rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.reference&&!r.confirmed&&!r.candidate&&
    r.polygon&&r.polygon.length>=4&&r.polygon.length<=128&&printed.has(r.polygon)&&
    r.x>0&&r.x<100&&r.y>0&&r.y<100&&!slab[Math.floor(r.y*h/100)*w+Math.floor(r.x*w/100)]&&
    insideRoom(r,r.polygon));
  if(!missing.length||missing.length>32)return false;
  const depth=Math.max(2,Math.round(extent*.0025)),distance=Math.max(3,Math.round(extent*.004));
  const tone=(k:number)=>{
    const p=raster.pixels[k];
    return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
  };
  let budget=extent*20;
  const verified=missing.filter(r=>{
    const ps=r.polygon!.map(p=>({x:p.x*w/100,y:p.y*h/100}));
    if(ps.some(p=>!(p.x>distance&&p.x<w-distance&&p.y>distance&&p.y<h-distance)))return false;
    // A blank courtyard with a misplaced outline must remain open.
    const center=Math.floor(r.y*h/100)*w+Math.floor(r.x*w/100);
    let marks=0,paper=0;
    for(let i=-depth;i<=depth;i++)for(let j=-depth;j<=depth;j++){
      const v=tone(center+i*w+j);
      if(v<185)marks++;
      if(v>220)paper++;
    }
    if(marks<depth*3||paper<depth)return false;
    let count=0,line=0,heavy=0,near=0,contact=0,area=0;
    const spans=[0,0,0,0];
    let gap=0,first=-1,longest=0;
    for(let i=0;i<ps.length;i++){
      const a=ps[i],b=ps[(i+1)%ps.length],dx=b.x-a.x,dy=b.y-a.y;
      if(Math.min(Math.abs(dx),Math.abs(dy))>.5)return false;
      area+=a.x*b.y-b.x*a.y;
      const length=Math.ceil(Math.hypot(dx,dy)/2);
      if((budget-=length)<0)return false;
      // The corrected boundary can follow the inner face of a thick
      // partition. Test fixed parallel offsets over the whole side, never
      // chase individual dark pixels along text or furniture.
      const offsets=correction&&depth>2&&length>=extent*.045?new Uint16Array(2*depth+1):undefined;
      for(let j=0;j<length;j++){
        const t=(j+.5)/length,step=Math.abs(dx)>Math.abs(dy)?w:1;
        const k=Math.floor(a.y+t*dy)*w+Math.floor(a.x+t*dx);
        let dark=0,pale=0,edge=false,touch=Infinity;
        for(let d=-distance;d<=distance;d++){
          const index=k+d*step;
          if(slab[index])touch=Math.min(touch,Math.abs(d));
          if(Math.abs(d)>depth)continue;
          const v=tone(index);
          if(v<220)pale++;
          if(v<195){
            dark++;
            if(Math.abs(d)<=2)edge=true;
            if(offsets)offsets[d+depth]++;
          }
        }
        count++;
        if(edge){if(first<0)first=count-1;gap=0;line++;}
        else longest=Math.max(longest,++gap);
        if(dark>=2||pale>=4)heavy++;
        if(touch<=distance)near++;
        if(touch<=1)contact++;
      }
      if(offsets?.some((hits,k)=>hits>=length*.55&&offsets[k+1]>=length*.55)){
        const side=Math.abs(dx)>Math.abs(dy)?(dx>0?0:1):(dy>0?2:3);
        spans[side]=Math.max(spans[side],length);
      }
    }
    // Four substantial sides with independent adjacent ink, close floor
    // support on most of the perimeter and direct contact are all required.
    if(correction&&spans.every(Boolean)&&spans.reduce((a,b)=>a+b,0)>=.9*count&&
       Math.abs(area)/2<n*.05&&heavy>=count*.8&&near>=count*.6&&contact>=count*.2&&line>=count*.5){
      const voidMark=/\b(?:void|opening|vide|trémie|tremie|vac[ií]o|hueco|patio)\b/i;
      if(voidMark.test(r.label)||analysis.lines?.some(l=>Array.isArray(l)&&typeof l[2]==='string'&&
         voidMark.test(l[2])&&insideRoom({x:l[0],y:l[1]},r.polygon!)))return false;
      return true;
    }
    // A server adjustment is not an extracted rim. Require paired or
    // heavy ink along most of its perimeter and never infer adjacent voids.
    return Math.abs(area)/2<n*.05&&count>=20&&line>=count*.75&&heavy>=count*(correction ? .8 : .5)&&
      Math.max(longest,gap+first)<count*.15&&
      near>=count*.15&&(contact>=count*.04||heavy>=count*.85&&near>=count*.25);
  });
  if(!verified.length)return false;
  const patch=supportMask(w,h,{...analysis,interiors:[]},verified,new Uint8Array(n),1);
  if(!patch)return false;
  // Several names in the same open room can describe only parts of
  // the floor. Keep the unmeasured remainder only if strong wall ink
  // independently encloses one compact face dominated by these rooms.
  if(verified.length>=2&&!correction){
    const border=walls.slice();
    for(let i=0;i<n;i++)if(slab[i])border[i]=1;
    filter(border,tmp,w,distance,true);
    filter(border,tmp,w,distance,false);
    components(border,w,queue,(size,outside,used)=>{
      if(outside||size<n*.012||size>n*.1)return;
      let hits=0,ink=0,l=w,r=0,t=h,b=0;
      for(let j=0;j<used;j+=2){
        const y=Math.floor(queue[j]/w);
        l=Math.min(l,queue[j]%w);r=Math.max(r,queue[j+1]%w);
        t=Math.min(t,y);b=Math.max(b,y+1);
        for(let i=queue[j];i<queue[j+1];i++){
          if(patch[i])hits++;
          else if(tone(i)<205)ink++;
        }
      }
      if(hits<size*.45||size<(r-l)*(b-t)*.8)return;
      const anchors=verified.filter(p=>p.x*w/100>l&&p.x*w/100<r&&p.y*h/100>t&&p.y*h/100<b);
      // One caption cannot justify a blank extension. Require a second
      // measured room or dense printed hatching throughout the remainder.
      if(!anchors.length||(anchors.length<2&&ink<(size-hits)*.25))return;
      for(let j=0;j<used;j+=2)patch.fill(1,queue[j],queue[j+1]);
    });
  }
  // Restore adjoining wall ink, then close only small seams in the
  // vicinity of the patch. Never rebuild a wall from the room polygon.
  const expanded=patch.slice(),adjacent=slab.slice();
  filter(expanded,tmp,w,depth,true);
  filter(adjacent,tmp,w,depth,true);
  for(let k=0;k<n;k++)if(slab[k]||expanded[k]&&(adjacent[k]||walls[k])&&tone(k)<220)patch[k]=1;
  const seam=Math.max(1,Math.round(extent*.0015));
  filter(patch,tmp,w,seam,true);
  filter(patch,tmp,w,seam,false);
  for(let i=0;i<n;i++)if(patch[i]&&expanded[i])slab[i]=1;

  return true;
}

export type FloorDetail=FineDetail & { corrections?:PlanFeature[];restored?:Point[][]; equipped?:Point[][] };

export function volumeFootprint(raster:SheetPixels | undefined,analysis:PlanAnalysis,rooms:PlanFeature[],bays:Bay[]=[],detail?:FloorDetail):Point[][] {
  return floorFromDrawing(raster,analysis,rooms,bays,detail,true);
}

function floorFromDrawing(raster:SheetPixels | undefined,analysis:PlanAnalysis,rooms:PlanFeature[],bays:Bay[],detail:FloorDetail|undefined,allowPairs:boolean):Point[][] {
  if(detail){delete detail.ink;delete detail.restored;delete detail.equipped;}
  if (!raster || !rooms.length || rooms.length>512 || (analysis.interiors?.length??0)>2048) return [];
  const {width:w,height:h,pixels}=raster, n=w*h, extent=Math.max(w,h);
  if (!validSize(w,h) || pixels.length!==n || !(analysis.width>0 && analysis.height>0) ||
    !(Math.abs(w*analysis.height/h/analysis.width-1)<.003)) return [];
  const support=supportMask(w,h,analysis,rooms);
  if (!support?.includes(2)) return [];
  const oblique = tilted(rooms,w,h);
  // At most ceil(w/2) disjoint runs per row, each with two endpoints.
  const queue=new Uint32Array(2*Math.ceil(w/2)*h);
  const walls=partitions(raster,oblique), slab=new Uint8Array(n);
  function paintRuns(used:number,value:0|1){
    for(let i=0;i<used;i+=2)slab.fill(value,queue[i],queue[i+1]);
  }
  const tmp=walls.slice();
  // A second pass can recover a service area with lighter partitions.
  // Only accept small closed faces with internal linework and structural
  // borders. Blank courtyards, the sheet frame and exterior remain empty.
  function serviceArea(size:number,used:number) {
    if (size>n*.012) return false;
    let ink=0, evidence=0, dark=0;
    for(let i=0;i<used;i+=2)for(let k=queue[i];k<queue[i+1];k++){
      const p=pixels[k];
      const intensity=(p&255)+((p>>>8)&255)+((p>>>16)&255);
      if (intensity<3*205) ink++;
      if (walls[k-1]||walls[k+1]||walls[k-w]||walls[k+w]) evidence++;
      if (intensity<3*155) dark++;
    }
    return ink>=size*.03 && evidence>=Math.sqrt(size)*.5 && dark<=size*.6;
  }
  components(tmp,w,queue,(size,border,used)=>{
    if (border || size<8 || size>n*.65) return;
    let rooms=0, terraces=0;
    for(let i=0;i<used;i+=2)for(let k=queue[i];k<queue[i+1];k++){
      const weight=support[k];
      if (weight===2) rooms++;
      else if (weight===1) terraces++;
    }
    if (rooms<size*.3 && terraces<size*.6 && !(oblique && serviceArea(size,used))) return;
    paintRuns(used,1);
  });
  if (!oblique) {
    for (let i=0;i<n;i++) {
      const p=pixels[i];
      tmp[i]=(p&255)+((p>>>8)&255)+((p>>>16)&255)<3*155 ? 1 : 0;
    }
    components(tmp,w,queue,(size,border,used)=>{
      if (border || size<8 || !serviceArea(size,used)) return;
      paintRuns(used,1);
    });
  } else {
    // In a slanted suite the detection pass on the undistorted sheet
    // may see walls that have subpixel gaps in the smaller JPEG.
    // Reuse a measured polygon only where the drawing supports its rim.
    // A rotated wing on the same page must not disqualify an upright
    // room. Test its measured contour against paired orthogonal strokes
    // as well, without filling unrelated components from a second mask.
    const near=walls.slice();
    const orthogonal=partitions(raster,false);
    for(let i=0;i<near.length;i++) if(orthogonal[i])near[i]=1;
    filter(near,tmp,w,Math.max(2,Math.round(extent*.003)),true);
    const verified=rooms.filter(room=>supportedRim(room.polygon,near,w,h,.65));
    supportMask(w,h,{...analysis,interiors:[]},verified,slab,1);
    // A furniture symbol can notch a door-derived outline. Recover the
    // floor only when a second closed outline on the same sheet agrees
    // with its extents and its own walls. Never modify a room or a metric.
    const interiors=analysis.interiors??[];
    const doors=new Set(interiors.filter(i=>i.clue==='door'&&!i.fragment&&!i.terrace&&!i.sharedFor).map(i=>i.polygon));
    const bounds=(ring:Point[])=>{
      const xs=ring.map(p=>p.x),ys=ring.map(p=>p.y);
      let area=0;
      for(let i=0;i<ring.length;i++){
        const a=ring[i],b=ring[(i+1)%ring.length];
        area+=a.x*b.y-b.x*a.y;
      }
      const x=Math.min(...xs),y=Math.min(...ys),right=Math.max(...xs),end=Math.max(...ys);
      return {x,y,right,end,area:Math.abs(area)/2};
    };
    const accepted=verified.filter(r=>!r.confirmed && r.polygon && doors.has(r.polygon)).map(r=>bounds(r.polygon!));
    const closed:PlanFeature[]=[];
    for(const i of interiors){
      if(!accepted.length||closed.length>96)break;
      if(i.clue!=='closed'||i.fragment||i.terrace||i.sharedFor||!i.polygon||i.polygon.length>512)continue;
      const b=bounds(i.polygon),dx=(b.right-b.x)*.14,dy=(b.end-b.y)*.14;
      if(!(b.area>0 && b.area>(b.end-b.y)*(b.right-b.x)*.82))continue;
      if(!accepted.some(a=>b.area>a.area && b.area<1.38*a.area &&
         Math.abs(a.x-b.x)<dx && Math.abs(a.right-b.right)<dx &&
         Math.abs(a.y-b.y)<dy && Math.abs(a.end-b.end)<dy))continue;
      if(!supportedRim(i.polygon,near,w,h,.86))continue;
      closed.push({id:'slab',label:'',x:i.x,y:i.y,kind:'room',polygon:i.polygon});
    }
    supportMask(w,h,{...analysis,interiors:[]},closed,slab,1);
  }
  if(!oblique && rooms.length>=2)
    restoreFineDrawing({w,h,n,extent,support,slab,tmp,queue,rooms},raster,analysis,walls,detail);
  const enclosures=measuredBays(raster,analysis,rooms);
  const pairs=allowPairs&&!enclosures.length?pairedBays(raster,analysis,rooms,slab):[];
  if(pairs.length)enclosures.push(...pairs);
  if(enclosures.length){
    const repairs:PlanFeature[]=enclosures.map(({outline})=>({
      id:'slab',label:'',kind:'room',x:outline[0].x,y:outline[0].y,polygon:outline,
    }));
    // Keep enclosed blank courtyards intact. The mask only restores
    // floor connected to a verified interior or containing drawing ink.
    tmp.fill(0);
    supportMask(w,h,{...analysis,interiors:[]},repairs,tmp,1);
    const outside=slab.slice();
    components(outside,w,queue,(size,border,used)=>{
      let touched=false;
      for(let i=0;i<used&&!touched;i+=2){
        for(let k=queue[i];k<queue[i+1];k++)if(tmp[k]){touched=true;break;}
      }
      if(!touched||(!border&&!serviceArea(size,used)))return;
      for(let i=0;i<used;i+=2)for(let k=queue[i];k<queue[i+1];k++)if(tmp[k])slab[k]=1;
    });
  }
  // Add only actual wall ink beside a verified cell. Closing is restricted
  // to enclosed sub-wall-width seams, never across open space between wings.
  const original=slab.slice();
  filter(slab,tmp,w,Math.max(3,Math.round(extent*.004)),true);
  for (let i=0;i<n;i++) {
    const p=pixels[i];
    const stroke=walls[i] || (!oblique && (p&255)+((p>>>8)&255)+((p>>>16)&255)<3*155);
    slab[i]=original[i] || (stroke && slab[i]) ? 1 : 0;
  }
  const gap=Math.round(extent*.0015);
  if (gap) {
    original.set(slab);
    filter(slab,tmp,w,gap,true);
    filter(slab,tmp,w,gap,false);
    components(original,w,queue,(_size,border,used)=>{
      if(border)paintRuns(used,0);
    });
  }
  // A diagonal support can have only a three-pixel core after projection.
  const radius=oblique ? 1 : Math.max(1,Math.round(extent*.002));
  filter(slab,tmp,w,radius,false);
  filter(slab,tmp,w,radius,true);
  // A terrace, a stamp or a detached run may not seed a second building.
  for (let i=0;i<n;i++) tmp[i]=1-slab[i];
  components(tmp,w,queue,(size,border,used)=>{
    let count=0;
    for(let i=0;i<used;i+=2)for(let k=queue[i];k<queue[i+1];k++)if(support[k]===2)count++;
    if (border || count<Math.max(8,size*.1)) paintRuns(used,0);
  });
  let rings=boundaries(slab,w,h);
  if(oblique&&rings.length){
    const candidate=slab.slice();
    if(restoreNotches(raster,candidate,rings)){
      const revised=boundaries(candidate,w,h);
      if(revised.length===rings.length){rings=revised;slab.set(candidate);}
    }
  }
  // If the extra contour exceeds the topology budget, retry once without
  // these optional bays. A failed repair must never remove the original floor.
  if(!rings.length&&pairs.length)return floorFromDrawing(raster,analysis,rooms,bays,detail,false);
  if(rings.length)bays.push(...enclosures);
  const walkway=restoreWalkway(raster,slab,rings);
  let result=rings;
  if(walkway||rings.length&&!oblique&&restoreMeasured({w,h,n,extent,support,slab,tmp,queue,rooms},raster,analysis,walls)){
    const recovered=boundaries(slab,w,h);
    if(!recovered.length)return rings;
    result=recovered;
  }
  const fixes=detail?.corrections;
  // Keep the accepted floor unchanged for every detector. The optional
  // patch is applied only after tracing, and only on an unmodified floor.
  if(result.length&&detail&&fixes?.length&&fixes.length<=128&&!oblique){
    const patch={w,h,n,extent,support,slab,tmp,queue,rooms:fixes};
    const restore=()=>restoreMeasured(patch,raster,{...analysis,features:fixes},walls,true);
    if(restore()){
      // One adjacent room may meet the contact test after this repair.
      restore();
      const corrected=boundaries(slab,w,h);
      if(!corrected.length)return result;
      detail.restored=corrected;
    }
  }
  // The measured reference remains the sole input to wall recovery.
  // Compute an additive display layer from that corrected slab, without
  // modifying any stored contour or opening a new registration path.
  if(detail&&!oblique&&result.length&&(fixes?.length??0)<=128&&analysis.lines?.length){
    const sample=serviceEquipment(raster,analysis.lines,()=>true);
    if(sample.racks.length>=6&&sample.equipment.length>=6){
      const adjusted=serviceFloor(raster,slab,analysis.lines,[...sample.racks,...sample.equipment]);
      if(adjusted){
        if(fixes?.length)detail.equipped=adjusted;
        else detail.restored=adjusted;
      }
    }
  }
  return result;
}

// Some service rooms are excluded from a floor when the perimeter trace
// follows an appliance. Only restore contiguous, inked cells bounded by the
// existing floor and heavy wall strokes, with independent equipment evidence.
// This runs after tracing so it cannot change the measured wall network.
export function serviceFloor(sheet:SheetPixels,slab:Uint8Array,lines:PlanAnalysis['lines'],units:Point[][]){
  const {width:w,height:h,pixels}=sheet,n=w*h;
  if(!validSize(w,h)||slab.length!==n||pixels.length!==n||units.length<12||units.length>200||
    !lines.length||lines.length>12000)return;
  const mask=new Uint8Array(n),tmp=mask.slice(),evidence=mask.slice();
  for(const quad of units){
    if(quad.length!==4||!quad.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))return;
    const x=Math.floor((quad[0].x+quad[2].x)*w/200),y=Math.floor((quad[0].y+quad[2].y)*h/200);
    evidence[y*w+x]=1;
  }
  for(const [x,y,t] of lines)if(/\b(?:VAC[IÍ]O|VOID|HUECO|PATIO|TERRAZA|TERRACE|ROOF|CUBIERTA|JARD[IÍ]N|SHAFT|ESCALERA|STAIR|OPEN TO|ASCENSOR|ELEVATOR|VIDE)\b/i.test(t)){
    evidence[Math.floor(y*h/100)*w+Math.floor(x*w/100)]=2;
  }
  for(let k=0;k<n;k++){
    const p=pixels[k];
    if((p&255)+(p>>>8&255)+(p>>>16&255)<252)mask[k]=1;
  }
  const frames=serviceFrames(sheet,slab,evidence,mask);
  const pen=Math.round(Math.max(w,h)*.003);
  filter(mask,tmp,w,pen,true);
  filter(mask,tmp,w,pen,false);
  for(let k=0;k<n;k++)if(slab[k])mask[k]=1;
  const result=slab.slice(),queue=new Uint32Array(2*Math.ceil(w/2)*h);
  let added=0;
  components(mask,w,queue,(size,border,used)=>{
    if(border||size<175||size>.016*n)return;
    let hits=0,ink=0,contact=0;
    for(let i=0;i<used;i+=2)for(let k=queue[i];k<queue[i+1];k++){
      if(evidence[k]===2)return;
      if(evidence[k])hits++;
      const p=pixels[k];
      if((p&255)+(p>>>8&255)+(p>>>16&255)<627)ink++;
      if(slab[k-1]||slab[k+1]||slab[k-w]||slab[k+w])contact++;
    }
    if(!hits||ink<.105*size||contact<.68*Math.sqrt(size)||size>4200*hits||ink>.65*size)return;
    for(let i=0;i<used;i+=2)result.fill(1,queue[i],queue[i+1]);
    added+=size;
  });
  for(const {left,right,top,bottom} of frames){
    for(let y=top;y<=bottom;y++)for(let k=y*w+left;k<=y*w+right;k++){
      if(!result[k]){result[k]=1;added++;}
    }
  }
  if(!added||added>n*.06)return;
  // Include thin, fully enclosed pen seams inside the newly restored area.
  const next=result.slice();
  components(next,w,queue,(size,border,used)=>{
    if(border||size<1||size>n*.002)return;
    let touches=0,ink=0;
    for(let i=0;i<used;i+=2)for(let k=queue[i];k<queue[i+1];k++){
      if(evidence[k]===2)return;
      if((pixels[k]&255)<145)ink++;
      if(result[k-1]!==slab[k-1]||result[k+1]!==slab[k+1]||result[k-w]!==slab[k-w]||result[k+w]!==slab[k+w])touches++;
    }
    if(touches>=Math.sqrt(size)&&ink>=size*.6)for(let i=0;i<used;i+=2)result.fill(1,queue[i],queue[i+1]);
  });
  const corrected=boundaries(result,w,h);
  if(corrected.length)return corrected;
  // A new cell can touch an existing corner at one pixel. Withdraw
  // only the new pixel, never extend the slab across that diagonal.
  const clipped=trimAddedCorners(result,slab,w);
  if(clipped){
    const checked=boundaries(clipped,w,h);
    if(checked.length)return checked;
  }
  // A diagonal contact with a previous correction can make the union
  // ambiguous. Retry only the independently verified frames on the
  // unchanged input, with the same strict topology check.
  if(frames.length){
    const framed=slab.slice();
    for(const {left,right,top,bottom} of frames){
      for(let y=top;y<=bottom;y++)framed.fill(1,y*w+left,y*w+right+1);
    }
    const clean=boundaries(framed,w,h);
    if(clean.length)return clean;
  }
}

// Confirm a room independently of the thin lines around machines. Two
// parallel wall bands must span the same height, with a matching cap and
// sill, several separate units, an existing floor and no marked opening
// to the level below. Only fill the measured interior of this frame.
function serviceFrames(sheet:SheetPixels,slab:Uint8Array,evidence:Uint8Array,mask:Uint8Array){
  const {width:w,height:h}=sheet;
  type Band={x:number;y:number;end:number};
  const bands:Band[]=[];
  for(let x=3;x<w-3;x++){
    let first=-1,last=-1,ink=0,paired=0;
    for(let y=1;y<h;y++){
      const i=y*w+x;
      if(mask[i]&&y<h-1){
        if(first<0)first=y;
        last=y;ink++;
        if(mask[i-1]||mask[i+1]||mask[i-2]||mask[i+2])paired++;
      }else if(first>=0&&(y-last>5||y===h-1)){
        const height=last-first+1;
        if(height>=96&&height<=440&&ink>=height*.89&&paired>=height*.74&&
          !bands.slice(-10).some(b=>x-b.x<=4&&Math.abs(first-b.y)<8&&Math.abs(last-b.end)<8)){
          bands.push({x,y:first,end:last});
          if(bands.length>160)return [];
        }
        first=-1;ink=paired=0;
      }
    }
  }
  const frames:{left:number;right:number;top:number;bottom:number}[]=[];
  const solid=(left:number,right:number,y:number)=>{
    if(y<3||y>=h-3)return false;
    let single=0,double=0,gap=0;
    for(let x=left;x<=right;x++){
      let weight=0;
      for(let j=y-3;j<=y+3;j++)weight+=mask[j*w+x];
      if(weight){single++;gap=0;}else if(++gap>18)return false;
      if(weight>=2)double++;
    }
    const width=right-left+1;
    return single>=width*.87&&double>=width*.79;
  };
  let budget=2*w*h;
  for(let i=0;i<bands.length;i++)for(let j=i+1;j<bands.length;j++){
    const a=bands[i],b=bands[j],left=a.x,right=b.x;
    if(right-left>320)break;
    if(right-left<70||Math.abs(a.y-b.y)>8||Math.abs(a.end-b.end)>8)continue;
    const top=Math.max(a.y,b.y),bottom=Math.min(a.end,b.end);
    if(!solid(left,right,top)||!solid(left,right,bottom))continue;
    const area=(right-left+1)*(bottom-top+1);
    if(area>w*h*.035||(budget-=area)<0)return [];
    let blocked=false,known=0,items=0,upper=0,lower=0;
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
      const i=y*w+x;
      if(evidence[i]===2)blocked=true;
      if(slab[i])known++;
      if(evidence[i]===1){items++;if(y<(top+bottom)/2)upper++;else lower++;}
    }
    if(!blocked&&known>=area*.22&&known<area*.99&&items>=7&&upper>=2&&lower>=2)
      frames.push({left,right,top,bottom});
  }
  return frames;
}

export function trimAddedCorners(result:Uint8Array,slab:Uint8Array,w:number){
  if(result.length!==slab.length||!Number.isInteger(w)||w<2||result.length%w)return;
  const copy=result.slice();
  let trimmed=0;
  for(let i=0;i<result.length-w-1;i++){
    if(i%w===w-1||result[i]===result[i+1]||result[i]!==result[i+w+1]||result[i+1]!==result[i+w])continue;
    for(const k of result[i]?[i,i+w+1]:[i+1,i+w]){
      if(slab[k])continue;
      if(++trimmed>8)return;
      copy[k]=0;
    }
  }
  return trimmed?copy:undefined;
}
