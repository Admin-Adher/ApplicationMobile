import { bedsideOutline, insideRoom } from './volume-geometry';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { families,isVariant } from '../../../lib/volume-shape-kinds';
import { type ShapeKind, type ShapeSample } from './volume-shape-store';

type Example={sample:ShapeSample;quad:Point[]};
const mean=(v:number[])=>v.reduce((a,b)=>a+b,0)/v.length;
const deviation=(v:number[],m=mean(v))=>Math.sqrt(mean(v.map(n=>(n-m)**2)));
const pack=(n:number)=>Math.max(0,Math.min(248,8*Math.round(n/8)));
const steps=20;

// Pool strokes in the symbol's own coordinate system. The descriptor has
// no cells, corner coordinates, text, pixels or ordering of strokes.
export function shapeSignature(sheet:SheetPixels,quad:Point[]):number[]|undefined{
  const {pixels,width:w,height:h}=sheet;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<8||w*h!==pixels.length||
     quad?.length!==4||!quad.every(p=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))return;
  const [a,b,c,d]=quad.map(p=>({x:p.x*w/100,y:p.y*h/100}));
  const u={x:b.x-a.x,y:b.y-a.y},v={x:d.x-a.x,y:d.y-a.y};
  const l=Math.hypot(u.x,u.y),s=Math.hypot(v.x,v.y);
  if(Math.min(l,s)<3||Math.abs(u.x*v.y-u.y*v.x)<.85*l*s||
      Math.hypot(a.x+u.x+v.x-c.x,a.y+u.y+v.y-c.y)>Math.min(s,l)*.2)return;
  const n=steps,values:number[]=[],bands:number[][]=[[],[],[]];
  let max=0,min=255;
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const x=(i+.5)/n,y=(j+.5)/n;
    const px=Math.floor(a.x+u.x*x+v.x*y),py=Math.floor(a.y+u.y*x+v.y*y);
    if(px<0||px>=w||py<0||py>=h)return;
    const p=pixels[py*w+px];
    if((p>>>24)!==255)return;
    const ink=255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    values.push(ink);min=Math.min(min,ink);max=Math.max(max,ink);
  }
  if(max-min<48)return;
  for(let k=0;k<values.length;k++){
    values[k]=(values[k]-min)/(max-min);
    const i=Math.floor(k/n),j=k%n,r=Math.min(i,n-1-i,j,n-1-j);
    bands[r<2?0:r<6?1:2].push(values[k]);
  }
  const avg=mean(values);
  if(avg<.025||avg>.92||deviation(values,avg)<.08)return;
  const fraction=(v:number[],t:number)=>v.filter(x=>x>=t).length/v.length;
  const stats=[avg,deviation(values,avg)*2,fraction(values,.25),fraction(values,.65)];
  for(const band of bands)stats.push(mean(band),deviation(band)*2);
  // Pool reflection, transitions and projection contrast along each axis.
  function profile(transpose:boolean){
    // Accumulate in the same row order as the v1 descriptor. Avoid
    // building a row and two 400-value arrays for every observed symbol.
    const mass:number[]=[],turns:number[]=[];
    let delta=0,mirror=0,peak=0;
    for(let i=0;i<n;i++){
      const start=transpose?i:n*i,stride=transpose?n:1;
      let crossings=0,sum=0;
      for(let j=0;j<n;j++){
        const k=start+j*stride,v=values[k];
        sum+=v;
        mirror+=Math.abs(v-values[start+(n-1-j)*stride]);
        if(j>0){
          const previous=values[k-stride];
          delta+=Math.abs(v-previous);
          if((v>.4)!==(previous>.4))crossings++;
        }
      }
      mass.push(sum/n);
      peak=Math.max(peak,sum/n);
      turns.push(crossings/(n-1));
    }
    return [mirror/(n*n),delta/(n*(n-1))*2,deviation(mass)*2,peak,mean(turns)*2,deviation(turns)*2];
  }
  const first=profile(true),second=profile(false);
  for(let i=0;i<first.length;i++)stats.push(Math.min(first[i],second[i]),Math.max(first[i],second[i]));
  const size=(n:number)=>pack(40*Math.log(n*2000/Math.max(w,h)));
  return [size(Math.min(l,s)),size(Math.max(l,s)),...stats.map(r=>pack(r*248))];
}

// Capture a narrow strip in a segment's own frame. Keep the centre
// section clear of corners and omit lines without supporting strokes.
// A thin interior line is only a partition candidate for inspection;
// the signature says nothing about structural load or real thickness.
function architecturalExamples(sheet:SheetPixels,level:VolumeLevel) {
  const {width:w,height:h,pixels}=sheet;
  const wallFaces:Point[][]=[],partitionFaces:Point[][]=[],glazingFaces:Point[][]=[],doorFrames:Point[][]=[];
  const traces={
    postDetails:level.posts,railDetails:level.rails,thresholdDetails:level.thresholds,
    jambDetails:level.jambs,trackDetails:level.panelTracks,swingDetails:level.swingPairs,
    openingDetails:level.openings,passageDetails:level.passages,hallDetails:level.halls,
    sideEntries:level.sideAccess,suiteEntries:level.suiteAccess,sliderEntries:level.slidingAccess,
  };
  const extent=Math.max(w,h);
  const rings=level.footprints??[];
  const validRings=rings.length>0&&rings.length<=64&&rings.reduce((sum,r)=>sum+r.length,0)<=4096;
  function collect(lines:{a:Point;b:Point}[]|undefined,dest:Point[][],limit:number){
    for(const {a,b} of (lines??[]).slice(0,limit)){
      const dx=(b.x-a.x)*w/100,dy=(b.y-a.y)*h/100,len=Math.hypot(dx,dy);
      if(!Number.isFinite(len)||len<4)continue;
      const u=dx/len,v=dy/len,cx=(a.x+b.x)*w/200,cy=(a.y+b.y)*h/200;
      const point=(s:number,t:number)=>({x:100*(cx+u*s-v*t)/w,y:100*(cy+v*s+u*t)/h});
      const pad=Math.max(4,Math.min(11,extent*.0045));
      const half=Math.max(2,Math.min(.44*len,4*pad));
      let supported=0,narrow=0;
      for(let j=0;j<12;j++){
        const s=(j-5.5)*half/6;
        let hits=0;
        for(let i=-4;i<=4;i++){
          const x=Math.floor(cx+u*s-v*i),y=Math.floor(cy+v*s+u*i);
          if(x<0||x>=w||y<0||y>=h)continue;
          const c=pixels[y*w+x];
          if((c&255)+(c>>>8&255)+(c>>>16&255)<3*202)hits++;
        }
        if(hits>0)supported++;
        if(hits>0&&hits<=Math.max(2,extent*.0015))narrow++;
      }
      // Openings are blank by nature. Include the two printed ends and
      // retain the usual contrast check on the whole candidate below.
      const gap=dest!==wallFaces&&dest!==glazingFaces;
      if(!gap&&supported<8)continue;
      const span=gap&&len<=6*pad?len*.5+2:half;
      const inner=dest===wallFaces&&len>=10&&narrow>=9&&validRings&&[-1,1].every(d=>
        rings.reduce((inside,r)=>inside!==insideRoom(point(0,d*pad),r),false));
      (inner?partitionFaces:dest).push([point(-span,-pad),point(span,-pad),point(span,pad),point(-span,pad)]);
    }
  }
  collect(level.structuralWalls,wallFaces,512);
  collect(level.sliders,glazingFaces,160);
  collect(level.doors,doorFrames,128);
  const detail={} as Record<keyof typeof traces,Point[][]>;
  for(const key of Object.keys(traces) as (keyof typeof traces)[]){
    const strips:Point[][]=[];
    collect(traces[key],strips,100);
    detail[key]=strips;
  }
  const coverEdges:Point[][]=[],slabEdges:Point[][]=[];
  const edges=(q:Point[])=>q.map((a,i)=>({a,b:q[(i+1)%q.length]}));
  if(level.cover?.outer?.length&&level.cover.outer.length<=128)collect(edges(level.cover.outer),coverEdges,100);
  if(validRings){
    const long=rings.flatMap(edges).filter(({a,b})=>Math.hypot((b.x-a.x)*w,(b.y-a.y)*h)>extent*2);
    collect(long,slabEdges,100);
  }
  const tapDetails:Point[][]=[];
  for(const [i,tap] of (level.bathTaps??[]).slice(0,100).entries()){
    const q=level.baths?.[i];
    if(!tap||!q||q.length!==4||!(tap.u>=0&&tap.u<=1&&tap.v>=0&&tap.v<=1))continue;
    const [a,b,,d]=q;
    const x=a.x+(b.x-a.x)*tap.u+(d.x-a.x)*tap.v;
    const y=a.y+(b.y-a.y)*tap.u+(d.y-a.y)*tap.v;
    const dx=Math.max(4,extent*.004)*100/w,dy=dx*w/h;
    tapDetails.push([{x:x-dx,y:y-dy},{x:x+dx,y:y-dy},{x:x+dx,y:y+dy},{x:x-dx,y:y+dy}]);
  }
  const basinBacks=(level.basinFaces??[]).slice(0,100).filter((q):q is Point[]=>!!q);
  return {...detail,wallFaces,partitionFaces,glazingFaces,doorFrames,coverEdges,slabEdges,tapDetails,basinBacks};
}

export function shapeExamples(sheet:SheetPixels,level:VolumeLevel):Example[]{
  const out:Example[]=[];
  if(!Number.isSafeInteger(sheet.width)||!Number.isSafeInteger(sheet.height)||
     Math.min(sheet.width,sheet.height)<8||sheet.width*sheet.height!==sheet.pixels.length)return out;
  const units=(level.kitchens??[]).slice(0,24);
  // A solid black cooktop needs its rim for contrast. Retain the small
  // context margin only in the preview and numeric measurement.
  const cooktops=units.flatMap(k=>{
    if(k.hob?.length!==4)return [];
    const [a,,c]=k.hob;
    return [k.hob.map(p=>({x:p.x+.28*(p.x-(a.x+c.x)/2),y:p.y+.28*(p.y-(a.y+c.y)/2)}))];
  });
  // Learn the same footprint the renderer uses, not just the short
  // drawer bank. One shared/ambiguous top must not train two examples.
  const bases=(level.nightstands??[]).slice(0,100);
  const tops=(level.bedsideShelves??[]).slice(0,100);
  const outlines=bases.map(q=>bedsideOutline(q,tops));
  const nightstands=outlines.map((q,i)=>outlines.indexOf(q)===outlines.lastIndexOf(q)?q:bases[i]);
  const groups={...level,...architecturalExamples(sheet,level),cooktops,nightstands,
    islands:units.map(k=>k.top),singleSinks:units.filter(k=>k.single).map(k=>k.sink),
    doubleSinks:units.filter(k=>!k.single).map(k=>k.sink),counterSeats:units.flatMap(k=>k.seats.slice(0,4))};
  for(const kind of families){
    const limit=kind==='wallFaces'||kind==='partitionFaces'?512:
      kind==='chairs'||kind==='glazingFaces'?160:kind==='doorFrames'?128:100;
    for(const quad of (groups[kind]??[]).slice(0,limit)){
      let values=shapeSignature(sheet,quad),region=quad;
      // A thin lining or the clear centre of a cushion may not contain
      // its own outline. Include at most two drawing pixels on each side.
      if(!values&&quad?.length===4&&['caseworkLinings','basinBacks','headboardBackings','loungers'].includes(kind)){
        const [a,b,,d]=quad;
        const outward=(p:Point)=>{
          const dx=p.x-a.x,dy=p.y-a.y,len=Math.hypot(dx*sheet.width,dy*sheet.height)/100;
          const margin=len>1?Math.min(.6,2/len):0;
          return {x:dx*margin,y:dy*margin};
        };
        const u=outward(b),v=outward(d);
        region=quad.map((p,i)=>({x:p.x+(i===0||i===3?-u.x:u.x)+(i<2?-v.x:v.x),
          y:p.y+(i===0||i===3?-u.y:u.y)+(i<2?-v.y:v.y)}));
        values=shapeSignature(sheet,region);
      }
      if(values)out.push({sample:{kind,values},quad:region});
    }
  }
  return out;
}

// A weak or ambiguous model cannot override the geometric detector.
export function shapeMatcher(training:ShapeSample[]){
  const enabled=new Set(training.map(x=>x.kind));
  // Compete within the same level. A window and its mechanism may
  // legitimately have the exact same measured signature.
  const broad=training.filter(s=>!isVariant(s.kind)),fine=training.filter(s=>isVariant(s.kind));
  function matches(kind:ShapeKind,values?:number[]){
    if(!values||!enabled.has(kind))return false;
    let best=Infinity,other=Infinity;
    for(const sample of isVariant(kind)?fine:broad){
      const depth=Math.abs(values[0]-sample.values[0]),length=Math.abs(values[1]-sample.values[1]);
      // Long runs vary with the available wall. Compare depth and texture
      // more strongly than length, only for two elongated bedside profiles.
      // Keep the original competition and error limit for all other classes.
      const extended=kind==='nightstands'&&sample.kind===kind&&values[1]-values[0]>=32&&
        sample.values[1]-sample.values[0]>=32&&depth<=16&&length<=40;
      const size=extended ? .6*depth+.1*length : Math.max(depth,length);
      if(size>24)continue;
      let error=0;
      for(let i=2;i<24;i++)error+=Math.abs(values[i]-sample.values[i]);
      const distance=error/22+size*.25;
      if(sample.kind===kind)best=Math.min(distance,best);
      else other=Math.min(distance,other);
    }
    return best<=22&&best+4<other;
  }
  return {enabled,matches};
}

// The thumbnail is drawn only into the active inspector. It is never encoded.
export function paintShape(sheet:SheetPixels,q:Point[],canvas:HTMLCanvasElement,margin=1.35){
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('CANVAS');
  const {width:w,height:h,pixels}=sheet,tw=canvas.width,th=canvas.height;
  const xs=q.map(p=>p.x*w/100),ys=q.map(p=>p.y*h/100);
  const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  const scale=margin*Math.max((x1-x0)/tw,(y1-y0)/th);
  const left=(x1+x0-scale*tw)/2,top=(y1+y0-scale*th)/2;
  const image=ctx.createImageData(tw,th);
  const data=new Uint32Array(image.data.buffer);
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
    const i=Math.floor(left+(x+.5)*scale),j=Math.floor(top+(y+.5)*scale);
    data[y*tw+x]=i>=0&&j>=0&&i<w&&j<h?pixels[i+w*j]:0xffffffff;
  }
  ctx.putImageData(image,0,0);
  ctx.strokeStyle='#165ace';ctx.lineWidth=1;
  ctx.beginPath();
  q.forEach((_,i)=>ctx.lineTo((xs[i]-left)/scale,(ys[i]-top)/scale));
  ctx.closePath();ctx.stroke();
}
