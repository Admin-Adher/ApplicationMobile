import { traceVolumeOpenings } from './volume-openings';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';

export type WallTrace = { a:Point; b:Point };
type Run = {start:number;end:number;normal:number;score:number};
const length=(run:Run)=>run.end-run.start;

// Scan only the even-odd slab. Exclude thin gridlines, furniture outlines,
// dimension strings, plot borders and ink on other drawings of this page.
function structuralInk({width:w,height:h}:SheetPixels,rings:Point[][],ink:Uint8Array,fine=false) {
  const edges=rings.flatMap(ring=>ring.map((p,i)=>{
    const q=ring[(i+1)%ring.length];
    return {x:p.x*w/100,y:p.y*h/100,u:q.x*w/100,v:q.y*h/100};
  }));
  const coords:number[]=[];
  for(let y=1;y<h-1;y++) {
    const cuts:number[]=[];
    for(const e of edges) if((e.y>y+.5)!==(e.v>y+.5))
      cuts.push(Math.round(e.x+(y+.5-e.y)*(e.u-e.x)/(e.v-e.y)));
    cuts.sort((a,b)=>a-b);
    for(let i=1;i<cuts.length;i+=2) for(let x=Math.max(1,cuts[i-1]);x<Math.min(w-1,cuts[i]);x++) {
      const k=y*w+x;
      if(!ink[k])continue;
      const weight=ink[k-1]+ink[k+1]+ink[k-w]+ink[k+w]+ink[k-w-1]+ink[k-w+1]+ink[k+w-1]+ink[k+w+1];
      if(weight>=5 || (fine && weight===4 && (ink[k-1]+ink[k+1])*(ink[k-w]+ink[k+w])>0))coords.push(k);
      if(coords.length>140000)return [];
    }
  }
  return coords;
}

// These projections are finite and bounded by twice the sheet extent.
// Split the integer and fractional parts for exact ties towards +infinity.
// Adding .5 before flooring would move the double just below .5 to bin 1.
function nearestBin(value:number) {
  const lower=Math.floor(value);
  return lower+Number(value-lower>=.5);
}

// Vote for the sheet's own wall directions, including rotated wings.
// A peak is only a direction hypothesis. A continuous run of heavy
// ink must still be found at that angle before it becomes a wall.
function directions(xs:Int16Array,ys:Int16Array,extent:number) {
  const votes=new Uint32Array(4*extent+3);
  const confidence:number[]=[];
  for(let degree=0;degree<180;degree++) {
    const angle=Math.PI*degree/180,c=Math.cos(angle),s=Math.sin(angle);
    votes.fill(0);
    for(let i=0;i<xs.length;i++) votes[2*extent+nearestBin(ys[i]*c-xs[i]*s)]++;
    let score=0;
    for(let i=0;i<votes.length;i++)score+=votes[i]*votes[i];
    confidence.push(score);
  }
  const scores=confidence.slice(0,90).map((score,i)=>score+confidence[i+90]);
  const peaks=scores.map((score,i)=>({i,score})).filter(({i,score})=>i>=3&&i<=87&&
    score>scores[i-1]&&score>=scores[i+1]&&score>Math.min(scores[i-2],scores[i+2])*1.025);
  const best=peaks.sort((a,b)=>b.score-a.score).slice(0,5);
  return [0,...best.map(p=>p.i)].flatMap(i=>[i,i+90]);
}

function lines(points:ReturnType<typeof coordinates>,extent:number,degree:number,fine=false,near?:{a:Point;b:Point;degree:number;len:number}[]) {
  const angle=Math.PI*degree/180,c=Math.cos(angle),s=Math.sin(angle);
  // Within a quantized normal, the along-wall coordinate t increases
  // with the row: Δy = sin(angle) Δt + cos(angle) Δnormal, |Δnormal|<1.
  // Read each row in the direction of increasing t. This keeps every bin
  // ordered without allocating and sorting a projection for every pixel.
  const xs=c<0?points.reversed:points.xs,ys=points.ys;
  const origin=2*extent,stride=4*extent+3;
  const starts=new Int16Array(stride),last=new Int16Array(stride),counts=new Uint16Array(stride);
  const candidates: Run[]=[];
  const minimum=Math.max(14,extent*(fine ? .011 : degree%90 ? .014 : .012));
  const at=(d:number,n:number)=>({x:d*c-n*s+.5,y:d*s+n*c+.5});
  function finish(bin:number){
    const len=last[bin]-starts[bin];
    if(len>=minimum&&counts[bin]>=.9*len)
      candidates.push({normal:bin-origin,start:starts[bin]-origin,end:last[bin]-origin,score:counts[bin]});
    else if(near&&near.length<96&&degree%90&&len>extent*.034&&counts[bin]+1>=.9*len)
      near.push({a:at(starts[bin]-origin,bin-origin),b:at(last[bin]-origin,bin-origin),degree,len});
  }
  for(let i=0;i<xs.length;i++) {
    const bin=origin+nearestBin(ys[i]*c-xs[i]*s);
    const t=origin+nearestBin(xs[i]*c+ys[i]*s);
    if(last[bin]===t)continue;
    if(t-last[bin]>2){
      if(counts[bin])finish(bin);
      starts[bin]=t;
      counts[bin]=0;
    }
    last[bin]=t;
    counts[bin]++;
  }
  for(let i=0;i<stride;i++)finish(i);
  const kept:Run[]=[];
  // Reproduce the original normal/start order on tied scores.
  for(const candidate of candidates.sort((a,b)=>b.score-a.score||a.normal-b.normal||a.start-b.start)) {
    const duplicate=kept.some(line=>Math.abs(line.normal-candidate.normal)<Math.max(3,extent*.0055)&&
      Math.min(line.end,candidate.end)-Math.max(line.start,candidate.start)>=length(candidate)*.55);
    if(!duplicate)kept.push(candidate);
    if(kept.length>500)return [];
  }
  return kept.map(v=>({a:at(v.start,v.normal),b:at(v.end,v.normal),len:length(v),degree}));
}

// A small rotated wing can be outvoted by the main facade. Let each
// substantial ring nominate an orientation, never an edge or a room.
// The same dark run and termination tests still apply at this angle.
function localDirections(rings:Point[][],w:number,h:number) {
  const hints:{area:number;degree:number}[]=[];
  for(const path of rings){
    const pts=path.map(({x,y})=>({x:x*w/100,y:y*h/100}));
    let area=0;
    for(let i=0;i<pts.length;i++){
      const p=pts[i],q=pts[(i+1)%pts.length];
      area+=(p.x*q.y-q.x*p.y)*.5;
    }
    area=Math.abs(area);
    if(area<w*h*.0016)continue;
    let size=Infinity,degree=0;
    for(let d=0;d<90;d++){
      const radians=d*Math.PI/180,c=Math.cos(radians),s=Math.sin(radians);
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
      for(const p of pts){
        const x=p.x*c+p.y*s,y=p.y*c-p.x*s;
        left=Math.min(x,left);right=Math.max(x,right);top=Math.min(y,top);bottom=Math.max(y,bottom);
      }
      const box=(right-left)*(bottom-top);
      if(box<size){size=box;degree=d;}
    }
    if(area>.60*size && degree>=2 && degree<=88)hints.push({area,degree});
  }
  return [...new Set(hints.sort((a,b)=>b.area-a.area).map(h=>h.degree))].slice(0,6);
}

export function traceVolumeWalls(raster:SheetPixels, footprints:Point[][], fineInk?:Uint8Array):WallTrace[] {
  const {width:w,height:h,pixels}=raster,edge=Math.max(w,h);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<32||h<32||edge>2400||
    w*h>4_000_000||w*h!==pixels.length||!footprints.length||footprints.length>1365||
    footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||r.some(p=>!(p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))))return [];
  // Window frames also consist of two fine strokes. Protect apertures
  // independently established from the original heavy jambs before
  // introducing any fine wall cores. Do not edit the caller's mask.
  let extra=fineInk?.length===w*h?fineInk:undefined;
  if(extra){
    const jambs=traceNetwork(raster,footprints);
    // A possible frame should not become a filled wall, even when
    // the evidence is too weak to display it as a glazed opening.
    const openings=traceVolumeOpenings(raster,jambs,footprints,'protect');
    if(openings.length){
      extra=extra.slice();
      const reach=Math.max(5,Math.round(edge*.006));
      for(const {a,b} of openings){
        const x1=a.x*w/100,y1=a.y*h/100,x2=b.x*w/100,y2=b.y*h/100;
        const steps=Math.max(1,Math.ceil(Math.hypot(x2-x1,y2-y1)));
        for(let i=0;i<=steps;i++){
          const x=Math.floor(x1+(x2-x1)*i/steps),y=Math.floor(y1+(y2-y1)*i/steps);
          for(let row=Math.max(0,y-reach);row<=Math.min(h-1,y+reach);row++)
            extra.fill(0,row*w+Math.max(0,x-reach),row*w+Math.min(w,x+reach+1));
        }
      }
    }
  }
  return traceNetwork(raster,footprints,extra);
}

function traceNetwork(raster:SheetPixels,footprints:Point[][],fineInk?:Uint8Array):WallTrace[] {
  const {width:w,height:h,pixels}=raster,edge=Math.max(w,h);
  const ink=new Uint8Array(w*h);
  for(let i=0;i<ink.length;i++) {
    const p=pixels[i],r=p&255,g=p>>>8&255,b=p>>>16&255;
    // Ignore coloured markup and faint leaders inside verified frames.
    const threshold=fineInk?.[i]===2?92:138;
    ink[i]=Number(fineInk?.[i]===1 || (r+g+b<3*threshold && (!fineInk||Math.max(r,g,b)-Math.min(r,g,b)<52)));
  }
  // Separate detached wings before voting on their wall directions. An
  // extra stretch of ink in one wing must not suppress a parallel line
  // elsewhere. Retain every hole with its containing ring. Overlapping
  // extents stay in the same group, including nested courtyards.
  if(footprints.length>1&&footprints.length<=16){
    const boxes=footprints.map(r=>{
      const xs=r.map(p=>p.x),ys=r.map(p=>p.y);
      return {ring:r,l:Math.min(...xs),r:Math.max(...xs),t:Math.min(...ys),b:Math.max(...ys)};
    });
    const groups:(typeof boxes)[]=[];
    for(const box of boxes){
      const group=[box];
      for(let j=groups.length-1;j>=0;j--){
        if(groups[j].some(b=>box.l<=b.r&&box.r>=b.l&&box.t<=b.b&&box.b>=b.t)){
          group.push(...groups[j]);
          groups.splice(j,1);
        }
      }
      groups.push(group);
    }
    if(groups.length>1&&groups.length<=8){
      const result=wallRuns(raster,footprints,ink);
      // Preserve high-confidence strokes on the combined sheet and add
      // independent orientations only where the global vote missed them.
      const close=(p:Point,line:WallTrace)=>{
        const x=(p.x-line.a.x)*w,y=(p.y-line.a.y)*h;
        const u=(line.b.x-line.a.x)*w,v=(line.b.y-line.a.y)*h;
        const t=Math.max(0,Math.min(1,(x*u+y*v)/(u*u+v*v||1)));
        return Math.hypot(x-u*t,y-v*t)<edge*.5;
      };
      for(const group of groups){
        for(const line of wallRuns(raster,group.map(b=>b.ring),ink)){
          if(result.length>=480)break;
          if(!result.some(k=>close(line.a,k)&&close(line.b,k)))result.push(line);
        }
      }
      return result;
    }
  }
  return wallRuns(raster,footprints,ink);
}

function coordinates(indices:number[],width:number){
  const xs=new Int16Array(indices.length),ys=new Int16Array(indices.length);
  for(let i=0;i<indices.length;i++){
    xs[i]=indices[i]%width;
    ys[i]=Math.floor(indices[i]/width);
  }
  const reversed=new Int16Array(indices.length);
  for(let start=0;start<xs.length;){
    let end=start+1;
    while(end<xs.length&&ys[end]===ys[start])end++;
    for(let i=start;i<end;i++)reversed[i]=xs[end-1-(i-start)];
    start=end;
  }
  return {xs,ys,reversed};
}

function wallRuns(raster:SheetPixels, footprints:Point[][],mask:Uint8Array):WallTrace[] {
  const {width:w,height:h,pixels}=raster,edge=Math.max(w,h);
  const ink=structuralInk(raster,footprints,mask);
  if(!ink.length)return [];
  const points=coordinates(ink,w);
  const dominant=directions(points.xs,points.ys,edge);
  const local=localDirections(footprints,w,h).filter(d=>dominant.every(a=>Math.abs(a-d)>1));
  // Recover fine diagonal strokes separately. Never let a weak edge
  // displace the long structural lines used to register the other storey.
  const near:{a:Point;b:Point;degree:number;len:number}[]=[];
  const candidates=dominant.flatMap(d=>lines(points,edge,d,false,near)).sort((a,b)=>b.len-a.len);
  if(local.length){
    const faint=structuralInk(raster,footprints,mask,true);
    const fine=coordinates(faint,w);
    const extra=local.flatMap(d=>[d,d+90]).flatMap(d=>lines(fine,edge,d,true)).sort((a,b)=>b.len-a.len);
    if(extra.length<600)candidates.push(...extra);
  }
  if(candidates.length>1200)return [];
  // A double contour or a slightly different angle can vote twice.
  // Never connect endpoints by extending a detected segment.
  function distance(p:Point,line:typeof candidates[number]){
    const {a,b,len}=line;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*(b.x-a.x)+(p.y-a.y)*(b.y-a.y))/(len*len)));
    return Math.hypot(p.x-a.x-t*(b.x-a.x),p.y-a.y-t*(b.y-a.y));
  }
  // A resampled diagonal can miss the coverage threshold by one pixel.
  // Only accept it at a measured T junction in the wing's own axes.
  // Use original runs for support so inferred lines cannot validate each other.
  if(near.length&&near.length<96&&footprints.length>1){
    const axes=localDirections(footprints,w,h);
    const backed=near.filter(l=>axes.includes(l.degree%90)&&
      candidates.some(k=>k.degree===l.degree&&k.len>=edge*.018&&Math.min(distance(k.a,l),distance(k.b,l))<edge*.003&&Math.max(distance(k.a,l),distance(k.b,l))>edge*.008)&&
      !candidates.some(k=>k.degree===l.degree&&k.len>=edge*.034&&distance(k.a,l)<edge*.005&&distance(k.b,l)<edge*.005)&&
      candidates.some(k=>Math.abs(k.degree-l.degree)===90&&k.len>edge*.022&&[k.a,k.b].some(p=>
        distance(p,l)<=1.5&&Math.min(Math.hypot(p.x-l.a.x,p.y-l.a.y),Math.hypot(p.x-l.b.x,p.y-l.b.y))>l.len*.25)));
    if(backed.length<=8&&candidates.length+backed.length<=1200)candidates.push(...backed);
  }
  const kept:typeof candidates=[];
  for(const l of candidates) {
    if(kept.some(k=>Math.max(distance(l.a,k),distance(l.b,k))<edge*.005))continue;
    kept.push(l);
    if(kept.length>480)return [];
  }
  const toPct=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  // A set of short crossed hatch strokes (cupboards, showers) must
  // not lift into an X-shaped partition. Require an independent span
  // in the same orientation family before keeping a small return.
  const sustained=new Set(kept.filter(k=>k.len>edge*.034).map(k=>k.degree%90));
  const solid=kept.filter((l,i)=>l.len>edge*.034||(sustained.has(l.degree%90)&&kept.some((k,j)=>i!==j&&
    Math.abs(k.degree-l.degree)%90<3&&Math.abs(k.degree-l.degree)>80&&
    Math.min(distance(l.a,k),distance(l.b,k))<edge*.007)));
  // A continuous thin wall in a rotated suite may be weaker than the
  // main wall mask. Only probe perpendicular returns grounded on two
  // independently detected runs. Require uninterrupted printed evidence
  // all the way between them, including the middle of the return.
  const recovered:WallTrace[]=[];
  let probes=0;
  for(const a of solid){
    if(a.degree%90<3||a.degree%90>87||a.len<edge*.017)continue;
    const c=(a.b.x-a.a.x)/a.len, s=(a.b.y-a.a.y)/a.len;
    for(const start of [a.a,a.b])for(const b of solid){
      if(a===b||a.degree!==b.degree||b.len<edge*.017||probes>540)continue;
      const dx=start.x-b.a.x,dy=start.y-b.a.y;
      const d=dx*s-dy*c,along=dx*c+dy*s;
      if(Math.abs(d)<Math.max(24,edge*.021)||Math.abs(d)>edge*.25||
         along< -edge*.003||along>b.len+edge*.003)continue;
      const end={x:start.x-d*s,y:start.y+d*c};
      const mid={x:(start.x+end.x)/2,y:(start.y+end.y)/2};
      if(solid.some(line=>Math.abs(Math.abs(line.degree-a.degree)-90)<4&&
        distance(mid,line)<edge*.005))continue;
      probes++;
      const n=Math.floor(Math.abs(d));
      let best=0,shift=0;
      for(let offset=-2;offset<=2;offset++){
        let dense=0,covered=0,blank=0;
        for(let i=0;i<n;i++){
          const x=start.x-d*s*i/n,y=start.y+d*c*i/n;
          let dark=0;
          for(let t=offset-2;t<=offset+2;t++){
            const u=Math.floor(x+c*t),v=Math.floor(y+s*t);
            if(u<0||u>=w||v<0||v>=h)continue;
            const p=pixels[v*w+u];
            if((p&255)+(p>>>8&255)+(p>>>16&255)<3*166)dark++;
          }
          if(dark>=2){covered++;blank=0;}
          else if(++blank>=4)break;
          if(dark>=3)dense++;
        }
        if(covered>=n*.955 && dense>=n*.74 && dense>best){best=dense;shift=offset;}
      }
      if(!best)continue;
      const point=(p:Point)=>({x:p.x+c*shift,y:p.y+s*shift});
      const near=recovered.some(line=>{
        const span={...line,len:Math.hypot(line.b.x-line.a.x,line.b.y-line.a.y),degree:0};
        return distance(mid,span)<edge*.004;
      });
      if(!near && recovered.length<48 && solid.length+recovered.length<480)
        recovered.push({a:point(start),b:point(end)});
    }
  }
  return [...solid,...recovered].map(l=>({a:toPct(l.a),b:toPct(l.b)}));
}
