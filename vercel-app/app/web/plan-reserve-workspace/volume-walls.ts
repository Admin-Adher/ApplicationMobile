import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';

export type WallTrace = { a:Point; b:Point };
type Run = {start:number;end:number;normal:number;score:number};
const length=(run:Run)=>run.end-run.start;

// Scan only the even-odd slab. Exclude thin gridlines, furniture outlines,
// dimension strings, plot borders and ink on other drawings of this page.
function structuralInk({width:w,height:h,pixels}:SheetPixels,rings:Point[][],fine=false) {
  const edges=rings.flatMap(ring=>ring.map((p,i)=>{
    const q=ring[(i+1)%ring.length];
    return {x:p.x*w/100,y:p.y*h/100,u:q.x*w/100,v:q.y*h/100};
  }));
  const ink=new Uint8Array(w*h),coords:number[]=[];
  for(let i=0;i<ink.length;i++) {
    const p=pixels[i];
    ink[i]=Number((p&255)+(p>>>8&255)+(p>>>16&255)<3*138);
  }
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

// Vote for the sheet's own wall directions, including rotated wings.
// A peak is only a direction hypothesis. A continuous run of heavy
// ink must still be found at that angle before it becomes a wall.
function directions(xs:Int16Array,ys:Int16Array,extent:number) {
  const votes=new Uint32Array(4*extent+3);
  const confidence:number[]=[];
  for(let degree=0;degree<180;degree++) {
    const angle=Math.PI*degree/180,c=Math.cos(angle),s=Math.sin(angle);
    votes.fill(0);
    for(let i=0;i<xs.length;i++) votes[2*extent+Math.round(ys[i]*c-xs[i]*s)]++;
    let score=0;
    for(const v of votes) score+=v*v;
    confidence.push(score);
  }
  const scores=confidence.slice(0,90).map((score,i)=>score+confidence[i+90]);
  const peaks=scores.map((score,i)=>({i,score})).filter(({i,score})=>i>=3&&i<=87&&
    score>scores[i-1]&&score>=scores[i+1]&&score>Math.min(scores[i-2],scores[i+2])*1.025);
  const best=peaks.sort((a,b)=>b.score-a.score).slice(0,5);
  return [0,...best.map(p=>p.i)].flatMap(i=>[i,i+90]);
}

function lines(xs:Int16Array,ys:Int16Array,extent:number,degree:number,fine=false) {
  const angle=Math.PI*degree/180,c=Math.cos(angle),s=Math.sin(angle);
  const sorted=new Uint32Array(xs.length),origin=2*extent,stride=4*extent+3;
  for(let i=0;i<xs.length;i++) {
    const normal=origin+Math.round(ys[i]*c-xs[i]*s);
    sorted[i]=normal*stride+origin+Math.round(xs[i]*c+ys[i]*s);
  }
  sorted.sort();
  const candidates: Run[]=[];
  const minimum=Math.max(14,extent*(fine ? .011 : degree%90 ? .014 : .012));
  let start=0,prev=-10,count=0;
  for(let i=0;i<=sorted.length;i++) {
    const v=i<sorted.length ? sorted[i] : Infinity;
    if(v===prev)continue;
    if(v-prev>2||Math.floor(prev/stride)!==Math.floor(v/stride)) {
      if(prev-start>=minimum && count>=.9*(prev-start)) {
        const normal=Math.floor(prev/stride)-origin;
        candidates.push({normal,start:start%stride-origin,end:prev%stride-origin,score:count});
      }
      start=v;count=0;
    }
    prev=v;count++;
  }
  const kept:Run[]=[];
  for(const candidate of candidates.sort((a,b)=>b.score-a.score)) {
    const duplicate=kept.some(line=>Math.abs(line.normal-candidate.normal)<Math.max(3,extent*.0055)&&
      Math.min(line.end,candidate.end)-Math.max(line.start,candidate.start)>=length(candidate)*.55);
    if(!duplicate)kept.push(candidate);
    if(kept.length>500)return [];
  }
  const at=(d:number,n:number)=>({x:d*c-n*s+.5,y:d*s+n*c+.5});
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

export function traceVolumeWalls(raster:SheetPixels, footprints:Point[][]):WallTrace[] {
  const {width:w,height:h,pixels}=raster,edge=Math.max(w,h);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<32||h<32||edge>2400||
    w*h>4_000_000||w*h!==pixels.length||!footprints.length||footprints.length>1365||
    footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||r.some(p=>!(p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))))return [];
  const ink=structuralInk(raster,footprints);
  if(!ink.length)return [];
  const xs=Int16Array.from(ink,k=>k%w),ys=Int16Array.from(ink,k=>Math.floor(k/w));
  const dominant=directions(xs,ys,edge);
  const local=localDirections(footprints,w,h).filter(d=>dominant.every(a=>Math.abs(a-d)>1));
  // Recover fine diagonal strokes separately. Never let a weak edge
  // displace the long structural lines used to register the other storey.
  const candidates=dominant.flatMap(d=>lines(xs,ys,edge,d)).sort((a,b)=>b.len-a.len);
  if(local.length){
    const faint=structuralInk(raster,footprints,true);
    const fx=Int16Array.from(faint,k=>k%w),fy=Int16Array.from(faint,k=>Math.floor(k/w));
    const extra=local.flatMap(d=>[d,d+90]).flatMap(d=>lines(fx,fy,edge,d,true)).sort((a,b)=>b.len-a.len);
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
  return kept.filter((l,i)=>l.len>edge*.034||(sustained.has(l.degree%90)&&kept.some((k,j)=>i!==j&&
    Math.abs(k.degree-l.degree)%90<3&&Math.abs(k.degree-l.degree)>80&&
    Math.min(distance(l.a,k),distance(l.b,k))<edge*.007)))
    .map(l=>({a:toPct(l.a),b:toPct(l.b)}));
}
