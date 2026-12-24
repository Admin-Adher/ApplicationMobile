import type { Point } from './plan-intelligence';
import type { SheetPixels } from './plan-extract-raster';
import { inside } from './plan-extract-raster';
import type { Fixture } from './plan-fixtures';

const clamp=(v:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,v));
const avg=(vs:number[])=>vs.reduce((a,b)=>a+b,0)/Math.max(vs.length,1);
const deviation=(vs:number[],m=avg(vs))=>Math.sqrt(avg(vs.map(n=>(n-m)**2)));
const ink=(c:number)=>c>>>24?1-((c&255)+(c>>>8&255)+(c>>>16&255))/765:0;

// A translation-independent profile of the visible ink, measured against
// the sides of the actual contour. All measurements are dimensionless.
export function enclosureProfile(sheet:SheetPixels,polygon:Point[],fixtures:Fixture[]=[]){
  const {width:w,height:h,pixels}=sheet,n=polygon.length;
  if(n<3||n>40||w<32||h<32||w*h!==pixels.length)return;
  const xy=polygon.map(p=>({x:p.x*w/100,y:p.y*h/100}));
  let area=0,perimeter=0,along=0,across=0;
  const unit=Math.max(w,h)/2000;
  const edges=xy.map((a,i)=>{
    const b=xy[(i+1)%n],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    perimeter+=len;
    area+=a.x*b.y-b.x*a.y;
    const angle=Math.atan2(dy,dx);
    along+=len*Math.cos(4*angle);
    across+=len*Math.sin(4*angle);
    return {a,dx,dy,len};
  });
  const sign=area>0?1:-1;
  area=Math.abs(area)/2;
  if(!Number.isFinite(area+perimeter)||area<w*h*.00008||area>w*h*.18||perimeter===0)return;
  const angle=Math.atan2(across,along)/4,u=Math.cos(angle),v=Math.sin(angle);
  const ax=xy.map(p=>u*p.x+v*p.y),ay=xy.map(p=>u*p.y-v*p.x);
  const left=Math.min(...ax),top=Math.min(...ay);
  const width=Math.max(...ax)-left,height=Math.max(...ay)-top;
  const minor=Math.min(width,height),major=Math.max(width,height);
  if(minor<unit*10||major>minor*8)return;
  const radius=Math.sqrt(area);
  const x0=Math.min(...xy.map(p=>p.x)),x1=Math.max(...xy.map(p=>p.x));
  const y0=Math.min(...xy.map(p=>p.y)),y1=Math.max(...xy.map(p=>p.y));
  const margin=Math.min(x0,w-x1,y0,h-y1);
  if(margin<unit*8)return;
  const sorted=edges.map(e=>e.len).sort((a,b)=>b-a);
  const out=[Math.log(radius/unit),Math.log(minor/unit),Math.log(major/unit),minor/major,
    area/(width*height),radius/perimeter,n,sorted.slice(0,4).reduce((a,b)=>a+b,0)/perimeter,
    sorted[0]/perimeter,Math.hypot(along,across)/perimeter,
    clamp(margin/Math.min(w,h),0,.15)];
  const read=(x:number,y:number)=>x>=0&&y>=0&&x<w&&y<h?ink(pixels[(y|0)*w+(x|0)]):0;
  // Look perpendicular to walls. A single dimension line, a bold wall
  // and a double partition produce different responses across this strip.
  const metrics:number[][]=Array.from({length:11},()=>[]);
  const sides:number[][]=Array.from({length:4},()=>[]);
  const sample=new Float32Array(24);
  for(const {a,len,dx,dy} of edges){
    if(len<unit)continue;
    const nx=sign*dy/len,ny=-sign*dx/len;
    const side=Math.round((Math.atan2(ny,nx)-angle)*2/Math.PI+4)%4;
    const count=Math.ceil(len/Math.max(2*unit,perimeter/240));
    for(let i=0;i<count;i++){
      const x=a.x+dx*(i+.5)/count,y=a.y+dy*(i+.5)/count;
      let edge=0,interior=0,outer=0,bands=0,thick=0,first=24,last=0;
      for(let j=0;j<24;j++){
        const d=(j-8+.5)*unit;
        const p=sample[j]=read(x+nx*d,y+ny*d);
        if(j>=6&&j<13)edge=Math.max(edge,p);
        if(j<6)interior+=p;
        if(j>=12)outer+=p;
        if(j>=7&&j<18&&p>.23){
          if(j===7||sample[j-1]<=.23)bands++;
          first=Math.min(first,j);last=j;thick++;
        }
      }
      const m=[edge,Number(edge>.2),Number(edge>.58),thick/11,Number(last-first>=2),Number(bands>=2),
        interior/6,outer/12,Math.min(first-7,7),Math.max(last-first,0),Number(edge>.2&&interior<.45)];
      sides[side].push(edge);
      for(let k=0;k<m.length;k++)metrics[k].push(m[k]);
    }
  }
  for(const values of metrics)out.push(avg(values),deviation(values));
  const strength=sides.map(avg);
  out.push(Math.min(...strength),Math.max(...strength),deviation(strength));
  // Ink distribution in the room and in a narrow exterior collar.
  const zone:number[][]=[[],[],[]],axis=Array<number>(16).fill(0),cross=axis.slice();
  let horizontal=0,vertical=0;
  for(let j=-2;j<18;j++)for(let i=-2;i<18;i++){
    const a=left+(i+.5)*width/16,b=top+(j+.5)*height/16,x=a*u-b*v,y=a*v+b*u;
    const k=!inside({x,y},xy)?2:i>=3&&i<13&&j>=3&&j<13?0:1;
    const d=read(x,y);
    zone[k].push(d);
    if(k!==2&&i>=0&&i<16&&j>=0&&j<16){
      axis[i]+=d/16;cross[j]+=d/16;
      const right=read(x+3*u*unit,y+3*v*unit),below=read(x-3*v*unit,y+3*u*unit);
      horizontal+=Math.abs(d-right);vertical+=Math.abs(d-below);
    }
  }
  for(const ds of zone)out.push(avg(ds),deviation(ds),ds.filter(d=>d>.25).length/Math.max(1,ds.length));
  out.push(Math.min(deviation(axis),deviation(cross)),Math.max(deviation(axis),deviation(cross)),
    Math.min(horizontal,vertical)/256,Math.max(horizontal,vertical)/256,
    avg(zone[2])-avg(zone[0]),avg(metrics[0])-avg(zone[0]));
  let doors=0,equipment=0,ratio=0;
  for(const f of fixtures){
    if(f.kind!=='door' && inside(f,polygon)){
      equipment++;ratio=Math.max(ratio,f.size*w*.01/radius);
    }else if(f.kind==='door' && edges.some(({a,dx,dy,len})=>{
      const x=f.x*w*.01-a.x,y=f.y*h*.01-a.y;
      const d=clamp((x*dx+y*dy)/(len*len||1),0,1);
      return Math.hypot(x-d*dx,y-d*dy)<f.size*w*.003;
    }))doors++;
  }
  out.push(Math.min(doors,3),Math.min(equipment,3),Math.min(2,ratio));
  return out.map(v=>Math.round(v*10000)/10000);
}
