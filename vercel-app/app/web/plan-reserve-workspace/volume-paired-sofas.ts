import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { contours } from './volume-seat-dining';

type Ink=(x:number,y:number)=>boolean;
type Pad={x:number;y:number;w:number;h:number;split?:boolean};

// Some symbols only show the upholstered arms and two back cushions.
// Require a second perpendicular sofa at the same scale, with a complete
// seat outline on at least one of the two, before reading either one.
export function pairedCushionSofas(bounds:Parameters<typeof contours>[0],ink:Ink,
  point:(x:number,y:number)=>Point,onSlab:(p:Point)=>boolean,shapes=contours(bounds,ink)):Point[][] {
  if(shapes.length>3000)return [];
  const found:{x:number;y:number;span:number;turned:boolean;closed:boolean;box:Point[]}[]=[];
  let budget=180;
  for(const turned of [false,true]){
    const parts=shapes.filter(p=>p.fill>.59).map(p=>turned?
      {x:p.y,y:p.x,w:p.h,h:p.w,fill:p.fill}:p).sort((a,b)=>a.x-b.x);
    const arms=parts.filter(p=>p.fill>.84&&p.h>=11&&p.h<=34&&p.w>=5&&p.w>=p.h*.30&&p.w<=p.h*.55);
    if(arms.length>400)continue;
    for(let i=0;i<arms.length;i++)for(let j=i+1;j<arms.length;j++){
      const a=arms[i],b=arms[j],span=b.x-a.x;
      if(span>4*a.h)break;
      if(span<3.05*a.h||Math.abs(a.h-b.h)>1.5||Math.abs(a.w-b.w)>1.5||Math.abs(a.y-b.y)>1.5)continue;
      if(--budget<0)return [];
      const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
      const near=parts.filter(p=>Math.abs(p.x-x)<span*.48&&Math.abs(p.y-y)<span*.30);
      if(near.length<2||near.length>24)continue;
      const at=(u:number,v:number)=>turned?ink(Math.floor(v),Math.floor(u)):ink(Math.floor(u),Math.floor(v));
      const edge=(u:number,v:number,w:number,h:number)=>{
        let count=0;
        for(let k=0;k<20;k++){
          const t=(k+.5)/20;
          if([-.8,0,.8].some(d=>at(u+t*w+(w?0:d),v+t*h+(h?0:d))))count++;
        }
        return count>=18;
      };
      for(const sign of [-1,1]){
        const pads=near.filter(p=>p.fill>.77&&p.h>.12*span&&p.h<.20*span&&
          sign*(p.y-y)<-.08*span&&sign*(p.y-y)>-.18*span);
        const cushion=(side:number):Pad|undefined=>{
          const fits=(p:Pad)=>Math.abs((p.x-x)/span-.22*side)<.03&&p.w>.34*span&&p.w<.43*span;
          const items=pads.filter(p=>(p.x-x)*side>0);
          if(items.length===1&&fits(items[0]))return items[0];
          if(items.length!==2)return;
          // Reunite a pad only when a thin grid line continues beyond it.
          const [l,r]=items,lo=l.x-l.w/2,hi=r.x+r.w/2,axis=l.x+l.w/2;
          const gap=r.x-r.w/2-axis;
          if(gap<1||gap>3||Math.abs(l.h-r.h)>1||Math.abs(l.y-r.y)>.75||
            !edge(axis+gap/2,l.y-sign*(l.h/2+span*.12),0,sign*(l.h+span*.12)))return;
          const united={x:(lo+hi)/2,y:(l.y+r.y)/2,w:hi-lo,h:Math.max(l.h,r.h),split:true};
          if(fits(united))return united;
        };
        const l=cushion(-1),r=cushion(1);
        if(!l||!r||l.split&&r.split||Math.abs(l.h-r.h)>1||Math.abs(l.y-r.y)>1||
          Math.abs(l.w-r.w)>2||!([l,r].every(p=>edge(p.x-p.w/2,p.y-sign*(p.h/2+1),p.w,0))))continue;
        // A complete sofa has two independently enclosed seat panels
        // sharing a seam. The arms alone never give a deeper footprint.
        const panel=(side:number)=>near.find(p=>Math.abs((p.x-x)/span-side*.3)<.055&&
          p.w>.49*span&&p.w<.61*span&&p.h>.21*span&&p.h<.32*span&&
          sign*(p.y-y)>.055*span&&sign*(p.y-y)<.14*span&&p.fill<.89);
        const first=panel(-1),last=panel(1);
        if(!!first!==!!last)continue;
        const back=sign*((l.y+r.y)/2-y)-(l.h+r.h)/4-2;
        let front=(a.h+b.h)/4+1;
        if(first&&last){
          const end=sign*((first.y+last.y)/2-y)+(first.h+last.h)/4;
          if(end<front||Math.abs(first.h-last.h)>2||
            !edge(x-span*.55,y+sign*end,span*1.1,0)||!edge(x,y,0,sign*end))continue;
          front=end;
        }
        const pt=(s:number,z:number)=>turned?point(y+sign*z,x+s):point(x+s,y+sign*z);
        const half=span/2+(a.w+b.w)/4+1;
        if(![-1,-.5,0,.5,1].every(s=>[back,0,front].every(z=>onSlab(pt(s*half,z)))))continue;
        if(found.some(p=>Math.hypot(p.x-(turned?y:x),p.y-(turned?x:y))<.8*span))continue;
        const box=[pt(-half,back),pt(half,back),pt(half,front),pt(-half,front)];
        found.push({x:turned?y:x,y:turned?x:y,span,turned,closed:!!first,box});
      }
    }
  }
  return found.filter(a=>found.some(b=>{
    if(a.turned===b.turned||!a.closed&&!b.closed||Math.abs(a.span-b.span)>.09*Math.min(a.span,b.span))return false;
    const dx=b.x-a.x,dy=b.y-a.y,span=(a.span+b.span)/2;
    return Math.min(Math.abs(dx),Math.abs(dy))>.7*span&&Math.hypot(dx,dy)<3.2*span&&
      [.25,.5,.75].every(k=>onSlab(point(a.x+k*dx,a.y+k*dy)));
  })).map(a=>a.box);
}
