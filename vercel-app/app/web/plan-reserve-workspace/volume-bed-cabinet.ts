import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

// A pale, hatched built-in opposite an independently identified bed.
// The inset panels do not establish the appliance or the unit's height.
export function footCabinet(sheet:SheetPixels,[a,b,,d]:Point[]){
  const {width:w,height:h,pixels}=sheet;
  const x=a.x*w/100,y=a.y*h/100,dx=(b.x-a.x)*w/100,dy=(b.y-a.y)*h/100;
  const run=Math.hypot(dx,dy),depth=Math.hypot((d.x-a.x)*w/100,(d.y-a.y)*h/100);
  if(!(run>28&&depth>30&&depth<200&&pixels.length===w*h))return;
  const ux=dx/run,uy=dy/run;
  const pt=(u:number,v:number)=>({x:(x+ux*u-uy*v)*100/w,y:(y+uy*u+ux*v)*100/h});
  const ink=(u:number,v:number)=>{
    const col=Math.floor(x+ux*u-uy*v),row=Math.floor(y+uy*u+ux*v);
    if(col<0||col>=w||row<0||row>=h)return 0;
    const c=pixels[col+row*w];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const count=(n:number,test:(i:number)=>boolean)=>{
    let sum=0;
    for(let i=0;i<n;i++)if(test(i))sum++;
    return sum;
  };
  // Look perpendicular to the foot. A floor joint continues through
  // open space, whereas the cabinet outline has two definite stops.
  for(let front=Math.round(1.3*depth);front<=2.25*depth;front++){
    const edge=(u:number)=>ink(u,front)>36&&ink(u,front+1)>30;
    if(count(25,j=>edge(Math.round(run*(.1+.8*j/24))))<22)continue;
    const end=(from:number,sign:number)=>{
      let k=from;
      while(Math.abs(k-run*.5)<1.9*run){
        if(count(4,i=>edge(k+i*sign))<1)return k-sign;
        k+=sign;
      }
    };
    const lo=end(Math.round(run*.25),-1),hi=end(Math.round(run*.75),1);
    if(lo===undefined||hi===undefined||hi-lo<run*1.1||hi-lo>run*2.7)continue;
    const sample=(i:number)=>Math.round(lo+(hi-lo)*(i+.5)/32);
    if(count(32,i=>ink(sample(i),front-3)<26)<22)continue;
    let back=front+Math.round(.16*depth);
    while(back-front<.46*depth&&count(32,i=>ink(sample(i),back)>112)<24)back++;
    if(back-front>=.46*depth)continue;
    const cap=(u:number)=>[-1,0,1].some(offset=>
      count(14,j=>ink(u+offset,front+Math.round((back-front)*(.08+.06*j)))>32)>=12);
    if(!cap(lo)||!cap(hi))continue;
    // Isolated hatch runs with the same slope, rather than a solid fill.
    const hatch=(sign:number)=>count(hi-lo-6,i=>{
      const u=lo+3+i,v=front+Math.round((back-front)*.55);
      return ink(u,v)>21&&ink(u-2,v-2*sign)>18&&ink(u+2,v+2*sign)>18&&
        ink(u-2,v)<20&&ink(u+2,v)<20;
    });
    if(Math.max(hatch(-1),hatch(1))<(hi-lo)*.036)continue;
    return [pt(hi,back-1),pt(lo,back-1),pt(lo,front),pt(hi,front)];
  }
}
