import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';

// A diagonal spout starts at a corner, crosses the rim and stops inside.
// Measure all four corners in the axes of the bath. Return the tip in
// local a→b, a→d coordinates only when there is a unique clear stroke.
export function bathTap(sheet:SheetPixels,bath:Point[]):{u:number;v:number}|undefined {
  const {width:w,height:h,pixels}=sheet;
  if(bath.length!==4||pixels.length!==w*h)return;
  const [a,b,c,d]=bath.map(p=>({x:p.x*w/100,y:p.y*h/100}));
  const ux=b.x-a.x,uy=b.y-a.y,vx=d.x-a.x,vy=d.y-a.y;
  const U=Math.hypot(ux,uy),V=Math.hypot(vx,vy),unit=Math.min(U,V)/16;
  if(!(unit>=.75&&Math.max(U,V)/unit>=24&&Math.max(U,V)/unit<=52&&
      Math.abs(ux*vx+uy*vy)<.05*U*V&&Math.hypot(c.x-b.x-vx,c.y-b.y-vy)<unit))return;
  // Resolve any ties from symmetric antialiasing in a consistent axis order.
  if(U>V){
    const tip=bathTap(sheet,[bath[0],bath[3],bath[2],bath[1]]);
    return tip?{u:tip.v,v:tip.u}:undefined;
  }
  const ink=(x:number,y:number)=>{
    const i=Math.floor(x-.5),j=Math.floor(y-.5),dx=x-.5-i,dy=y-.5-j;
    if(i<0||i+1>=w||j<0||j+1>=h)return 0;
    const k=j*w+i;
    return 255-((1-dx)*((1-dy)*(pixels[k]&255)+dy*(pixels[k+w]&255))+
      dx*((1-dy)*(pixels[k+1]&255)+dy*(pixels[k+w+1]&255)));
  };
  const corners:{u:number;v:number}[]=[];
  for(const u of [0,1])for(const v of [0,1]){
    const du=(1-2*u)*unit/U,dv=(1-2*v)*unit/V;
    const read=(t:number,s:number)=>{
      const x=u+du*(t+s),y=v+dv*(t-s);
      return ink(a.x+ux*x+vx*y,a.y+uy*x+vy*y);
    };
    let best:{score:number;s:number}|undefined;
    for(let s=-1.25;s<=1.25;s+=.25){
      const line=[0,.75,1.5,2.25,3,3.75].map(t=>read(t,s));
      const mean=line.reduce((p,n)=>p+n)/line.length;
      const left=(read(.75,s-1.6)+read(1.5,s-1.6)+read(2.25,s-1.6))/3;
      const right=(read(.75,s+1.6)+read(1.5,s+1.6)+read(2.25,s+1.6))/3;
      const end=(read(5,s)+read(5.75,s))/2;
      // Ignore the curved rim alone, solid jambs and uninterrupted hatching.
      const weak=Math.min(...line);
      if(weak<125||mean<195||Math.max(left,right)>180||end>125)continue;
      const score=mean-.3*(left+right+end)+weak*.5-s*s;
      if(score>=210&&(!best||best.score<score))best={score,s};
    }
    if(!best)continue;
    const {s}=best;
    let t=3.25;
    while(t<5.5&&read(t+.25,s)>=195)t+=.25;
    if(t<5.5)corners.push({u:u+du*(t+s),v:v+dv*(t-s)});
  }
  return corners.length===1?corners[0]:undefined;
}
