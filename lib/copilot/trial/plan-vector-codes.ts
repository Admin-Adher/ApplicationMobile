import {distance,type Path} from './plan-fine-vectors';
import type {Point} from '../plan-intelligence';
export type Callout=Point&{code:string;h:number;tip:Point};
// Use W's four alternating strokes as the writing frame. Compare the geometry
// of its neighbours in that frame, never the number of segments in an arc.
function frame(p:Point[]){
  if(p.length!==5)return;
  const x=p[4].x-p[0].x,y=p[4].y-p[0].y,w=Math.hypot(x,y);
  if(w<1.6||w>30)return;
  const u=x/w,v=y/w,origin=p[0];
  const X=(q:Point)=>(q.x-origin.x)*u+(q.y-origin.y)*v;
  const Y=(q:Point)=>(q.y-origin.y)*u-(q.x-origin.x)*v;
  const h=(Y(p[1])+Y(p[3]))*.5;
  if(h<2||h>29||w<h*.5||w>h*1.52||Math.abs(Y(p[1])-h)>.1*h||Math.abs(Y(p[2]))>.25*h||
     p.some((q,i)=>Math.abs(X(q)-i*w/4)>.12*w))return;
  const point=(a:number,b:number)=>({x:origin.x+u*a-v*b,y:origin.y+v*a+u*b});
  return {x:(q:Point)=>X(q)/h,y:(q:Point)=>Y(q)/h,h,w:w/h,point:(a:number,b:number)=>point(a*h,b*h)};
}
type Frame=NonNullable<ReturnType<typeof frame>>;
function token(paths:Path[],i:number,f:Frame){
  const {x,y,w}=f;
  const a=paths[i-3]?.p,b=paths[i-2]?.p,c=paths[i-1]?.p;
  if(!a||!b||!c)return;
  const stem=(p:Point[])=>p.length===2&&Math.abs(x(p[0])-x(p[1]))<.06&&Math.abs(y(p[0])+y(p[1])-1)<.15&&
    Math.abs(Math.abs(y(p[0])-y(p[1]))-1)<.12;
  let code='',start=i,end=i;
  if(stem(a)&&stem(b)&&c.length===2&&x(b[0])<0&&x(b[0])>-.6&&x(b[0])-x(a[0])>.28&&
    x(b[0])-x(a[0])<1.1&&c.every(p=>Math.abs(y(p)-.5)<.15)&&
    Math.abs(Math.min(...c.map(x))-x(a[0]))<.1&&Math.abs(Math.max(...c.map(x))-x(b[0]))<.1){
    code='HW';start=i-3;
    const r=paths[i+1]?.p,leg=paths[i+2]?.p;
    if(r?.length>5&&leg?.length===2&&x(r[0])>w&&x(r[0])<w+.52&&Math.abs(y(r[0])-1)<.12&&
      Math.abs(y(r[1]))<.12&&Math.abs(x(r[1])-x(r[0]))<.07&&Math.abs(y(r[r.length-1])-.5)<.16&&
      leg.some(p=>Math.abs(y(p)-1)<.15)&&leg.some(p=>Math.abs(y(p)-.5)<.14)&&leg.every(p=>x(p)>w&&x(p)<w+1.6)){
      code='HWR';end=i+2;
    }
  }else if(c.length>=5){
    const l=Math.min(...c.map(x)),r=Math.max(...c.map(x));
    if(r>=0||r<-.62||r-l<.32||r-l>1.16||Math.abs(Math.min(...c.map(y)))>.14||Math.abs(Math.max(...c.map(y))-1)>.14||
       [c[0],c[c.length-1]].some(q=>r-x(q)>.23)||Math.abs(y(c[0])-y(c[c.length-1]))<.34||
       !c.some(q=>x(q)<l+.13&&Math.abs(y(q)-.5)<.2))return;
    code='CW';start=i-1;
  }
  if(!code)return;
  const left=Math.min(...paths[start].p.map(x)),right=Math.max(...paths[end].p.map(x),w);
  let min=left;
  // Include a contiguous size prefix only if it includes paired inch ticks.
  const ticks=paths.slice(start-2,start);
  if(ticks.length===2&&ticks.every(t=>t.p.every(q=>x(q)>left-2.2&&x(q)<left&&y(q)<.36&&y(q)>-.48))){
    for(let n=start-1;n>=0&&n>=start-16;n--){
      const p=paths[n].p,lo=Math.min(...p.map(x)),hi=Math.max(...p.map(x));
      if(lo>min+.1||min-hi>1.58||lo<left-10||hi>left||!p.every(q=>y(q)>-.45&&y(q)<1.55))break;
      min=Math.min(min,lo);
    }
  }
  return {code,min,right};
}

export function vectorWaterCodes(paths:Path[]):Callout[]{
  const out:Callout[]=[],curves=paths.filter(t=>t.curves>0&&t.curves<=2);
  if(curves.length>12500)return out;
  let work=0;
  for(let i=3;i<paths.length;i++){
    const f=frame(paths[i].p);
    if(!f)continue;
    const found=token(paths,i,f);if(!found)continue;
    const {code,min,right}=found,{h,point}=f;
    if((work+=curves.length)>500000)break;
    const position=point((min+right)*.5,.5);
    const tips:Point[]=[];
    for(const c of curves){
      if(c.ink!==paths[i].ink||Math.abs(c.pen-paths[i].pen)>.15)continue;
      for(const reverse of [false,true]){
        const a=c.p[reverse?c.p.length-1:0],b=c.p[reverse?0:c.p.length-1];
        const from=f.x(a)<min?min:right;
        if(Math.abs(f.x(a)-from)>1.24||Math.abs(f.y(a)-.5)>.49||
           (f.x(b)-from)*(from===min?-1:1)<.76||distance(a,b)>h*18)continue;
        // A looped leader ends in a chain of small arcs returning near its tip.
        let tail=b,count=0;
        for(let j=c.id+1;j<Math.min(c.id+8,paths.length);j++){
          const p=paths[j];
          if(!p.curves||p.ink!==c.ink||!p.p.every(q=>distance(q,b)<h*1.7))break;
          if(distance(tail,p.p[0])<h*.05)tail=p.p[p.p.length-1];
          else if(distance(tail,p.p[p.p.length-1])<h*.05)tail=p.p[0];else break;
          count++;
        }
        if(count>=3&&distance(tail,b)<h*1.3)tips.push(b);
      }
    }
    if(tips.length===1)out.push({...position,code,h,tip:tips[0]});
    if(out.length>240)return [];
  }
  return out;
}

// An interrupted line may carry a bare tag, without a leader or a diameter.
// Return the writing axis as well as the box for matching the two stubs.
export function inlineWaterCodes(paths:Path[]){
  const result=[];
  for(let i=3;i<paths.length;i++){
    const f=frame(paths[i].p);
    if(!f)continue;
    const t=token(paths,i,f);if(!t)continue;
    const p=f.point((t.min+t.right)/2,.5),a=f.point(0,0),b=f.point(1,0);
    result.push({...p,text:t.code,code:t.code,h:f.h,w:(t.right-t.min)*f.h,u:(b.x-a.x)/f.h,v:(b.y-a.y)/f.h});
    if(result.length>240)return [];
  }
  return result;
}
