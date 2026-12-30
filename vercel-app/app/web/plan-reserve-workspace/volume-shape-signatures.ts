import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { shapeKinds, type ShapeKind, type ShapeSample } from './volume-shape-store';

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
    const mass:number[]=[],delta:number[]=[],mirror:number[]=[],turns:number[]=[];
    for(let i=0;i<n;i++){
      const row=Array.from({length:n},(_,j)=>values[transpose?i+n*j:i*n+j]);
      mass.push(mean(row));
      let crossings=0;
      for(let j=0;j<n;j++){
        mirror.push(Math.abs(row[j]-row[n-1-j]));
        if(j>0){
          delta.push(Math.abs(row[j]-row[j-1]));
          if((row[j]>.4)!==(row[j-1]>.4))crossings++;
        }
      }
      turns.push(crossings/(n-1));
    }
    return [mean(mirror),mean(delta)*2,deviation(mass)*2,Math.max(...mass),mean(turns)*2,deviation(turns)*2];
  }
  const first=profile(true),second=profile(false);
  for(let i=0;i<first.length;i++)stats.push(Math.min(first[i],second[i]),Math.max(first[i],second[i]));
  const size=(n:number)=>pack(40*Math.log(n*2000/Math.max(w,h)));
  return [size(Math.min(l,s)),size(Math.max(l,s)),...stats.map(r=>pack(r*248))];
}

export function shapeExamples(sheet:SheetPixels,level:VolumeLevel):Example[]{
  const out:Example[]=[];
  for(const kind of shapeKinds)for(const quad of (level[kind]??[]).slice(0,100)){
    const values=shapeSignature(sheet,quad);
    if(values)out.push({sample:{kind,values},quad});
  }
  return out;
}

// A weak or ambiguous model cannot override the geometric detector.
export function shapeMatcher(training:ShapeSample[]){
  const enabled=new Set(training.map(x=>x.kind));
  function matches(kind:ShapeKind,values?:number[]){
    if(!values||!enabled.has(kind))return false;
    let best=Infinity,other=Infinity;
    for(const sample of training){
      const size=Math.max(Math.abs(values[0]-sample.values[0]),Math.abs(values[1]-sample.values[1]));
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
export function paintShape(sheet:SheetPixels,q:Point[],canvas:HTMLCanvasElement){
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('CANVAS');
  const {width:w,height:h,pixels}=sheet,tw=canvas.width,th=canvas.height;
  const xs=q.map(p=>p.x*w/100),ys=q.map(p=>p.y*h/100);
  const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  const scale=1.35*Math.max((x1-x0)/tw,(y1-y0)/th);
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
