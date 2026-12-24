import { bowlScore } from './plan-bowl-weights';
import type { Point } from './plan-intelligence';
import { inside,type SheetPixels } from './plan-extract-raster';

export type Hit={a:number,b:number,size:number,dx:number,dy:number,score:number,samples:number[]};

// Look for the round end and parallel sides of a wall-mounted fixture.
// Sample in the frame of the wall, scaling with the drawing. Cheap probes
// reject strokes, blank areas and dimension boxes before classification.
export function bowlWindows({width:w,height:h,pixels}:SheetPixels,polygon:Point[]){
  const hits:Hit[]=[];
  if(polygon.length<3||polygon.length>32||w*h!==pixels.length||Math.max(w,h)>8192)return hits;
  const xy=polygon.map(p=>({x:p.x*w/100,y:p.y*h/100}));
  let area=0;
  for(let i=0;i<xy.length;i++){
    const a=xy[i],b=xy[(i+1)%xy.length];
    area+=a.x*b.y-a.y*b.x;
  }
  const sign=area>0?1:-1;
  area=Math.abs(area)/2;
  const scale=Math.max(w,h)/2000;
  const ink=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 0;
    const c=pixels[(x|0)+(y|0)*w];
    return c>>>24?1-((c&255)+(c>>>8&255)+(c>>>16&255))/765:0;
  };
  let limit=17000;
  for(let i=0;i<xy.length;i++){
    const p=xy[i],q=xy[(i+1)%xy.length];
    const length=Math.hypot(q.x-p.x,q.y-p.y);
    if(!(length>7*scale))continue;
    const ux=(q.x-p.x)/length,uy=(q.y-p.y)/length;
    const dx=-sign*uy,dy=sign*ux;
    for(let size=Math.max(9,8.4*scale);size<=46*scale&&size*size*1.35<area&&size<length*1.55;size*=1.108){
      if(area>96*size*size)continue;
      const n=Math.ceil(length/Math.max(1,size*.08));
      for(let j=0;j<n;j++){
        const a=p.x+(j+.5)/n*(q.x-p.x),b=p.y+(j+.5)/n*(q.y-p.y);
        if(--limit<0)return hits;
        const read=(x:number,y:number)=>ink(a+size*(ux*x+dx*y),b+size*(uy*x+dy*y));
        if(read(0,.35)+read(0,.55)+read(0,.7)>.45)continue;
        let left=0,right=0,mid=0;
        for(const z of [.3,.45,.6]){
          left+=Math.max(read(-.24,z),read(-.30,z),read(-.36,z));
          right+=Math.max(read(.24,z),read(.30,z),read(.36,z));
          mid+=read(-.13,z)+read(.13,z);
        }
        if(Math.min(left,right)<.40 || mid>(left+right)*.6)continue;
        const tip=Math.max(read(0,.78),read(0,.84),read(0,.91),read(0,.98),read(0,1.05),read(0,1.12));
        if(tip<.10)continue;
        let wings=0;
        for(const y of [.8,.9,1,1.1])
          wings+=read(-.33,y)+read(.33,y);
        const score=(left+right+tip*2-mid-wings*.32)/8;
        if(score<.19)continue;
        const x=a+dx*size*.5,y=b+dy*size*.5;
        if(!inside({x,y},xy))continue;
        hits.push({a:x,b:y,dx,dy,size,score,samples:[]});
      }
    }
  }
  const chosen:Hit[]=[];
  for(const r of hits.sort((a,b)=>b.score-a.score)){
    if(chosen.some(k=>Math.hypot(k.a-r.a,k.b-r.b)<r.size*.08&&Math.abs(k.size/r.size-1)<.09))continue;
    const {size,dx,dy,a,b}=r;
    for(let j=0;j<16;j++)for(let i=0;i<14;i++){
      const x=(i-6.5)*size/12,y=(j-7.5)*size/12;
      const xx=a+y*dx-x*dy-.5,yy=b+y*dy+x*dx-.5;
      const l=Math.floor(xx),t=Math.floor(yy),u=xx-l,v=yy-t;
      const value=(ink(l,t)*(1-u)+ink(l+1,t)*u)*(1-v)+(ink(l,t+1)*(1-u)+ink(l+1,t+1)*u)*v;
      r.samples.push(Math.round(255*value));
    }
    chosen.push(r);
    if(chosen.length>=24)break;
  }
  return chosen;
}

// A highly ranked silhouette is still an inference. Limit evidence to
// plausible room-to-fixture ratios, especially for tables and furniture.
export function visualSanitary(sheet:SheetPixels,polygon:Point[],threshold=.88){
  const area=Math.abs(polygon.reduce((s,p,i)=>{
    const q=polygon[(i+1)%polygon.length];
    return s+p.x*q.y-q.x*p.y;
  },0))*sheet.width*sheet.height/20000;
  if(!(area>100)||area>sheet.width*sheet.height*.025)return false;
  return bowlWindows(sheet,polygon).some(t=>area<50*t.size*t.size&&bowlScore(t.samples)>=Math.max(.88,threshold));
}
