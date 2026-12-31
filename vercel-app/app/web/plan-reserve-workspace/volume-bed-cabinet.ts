import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

type Ink=(u:number,v:number)=>number;
const count=(n:number,test:(i:number)=>boolean)=>{
  let sum=0;
  for(let i=0;i<n;i++)if(test(i))sum++;
  return sum;
};

// Long fitted runs can carry a dimension line on their front. Use the
// physical returns and hatch terminations, not the length of that line.
// The reference can be a single bed or the outer corners of a paired set.
function fittedRun(ink:Ink,run:number,depth:number){
  const mid=Math.round(run/2);
  const across=(v:number,threshold:number)=>count(32,i=>
    ink(mid+Math.round(run*(i-15.5)/36),v)>threshold);
  const matches:{lo:number;hi:number;front:number;back:number}[]=[];
  for(let front=Math.round(1.3*depth);front<2*depth;front++){
    if(across(front,50)<30||across(front-1,15)<25||across(front-2,30)>10||
       across(front+1,60)>12)continue;
    let wall=front+Math.round(.17*depth);
    while(wall-front<.31*depth&&(across(wall,77)<28||across(wall+1,96)<28))wall++;
    if(wall-front>=.31*depth)continue;
    const width=wall-front-3;
    const row=(u:number,threshold:number)=>count(width,i=>ink(u,front+2+i)>threshold)/width;
    const stop=(sign:number)=>{
      for(let d=Math.round(.65*depth);d<1.6*depth;d++){
        const u=mid+d*sign;
        if(row(u,50)<.86||row(u-sign,50)>.5)continue;
        let n=1;
        while(n<=4&&row(u+n*sign,50)>.86)n++;
        const beyond=u+n*sign;
        if(n<2||n>4||row(beyond,25)>.17||row(beyond+sign,25)>.32)continue;
        // A dimension crossing has the same hatch on its far side.
        const pale=(c:number)=>c>=16&&c<60;
        if(count(width,i=>{
          const v=front+2+i;
          return pale(ink(beyond,v))&&(pale(ink(beyond+sign,v-1))||pale(ink(beyond+sign,v+1)));
        })>1)continue;
        // A heavy wall at the outer edge stops the cabinet at its face.
        if(row(u,145)>.68||row(u+sign,145)>.68)return u-(n===2?sign:0);
        return u+sign;
      }
    };
    const lo=stop(-1),hi=stop(1);
    if(lo===undefined||hi===undefined||hi-lo<1.85*depth||hi-lo>2.6*depth||hi-lo<run)continue;
    const span=hi-lo-3;
    if(count(span,i=>ink(lo+2+i,front)>50)<.92*span||
       count(span,i=>ink(lo+2+i,wall)>70&&ink(lo+2+i,wall+1)>90)<.90*span)continue;
    // Both halves of the run have to carry the same light diagonal
    // hatching over the depth. Reject a dimension string beside a unit.
    const supported=(start:number,end:number,slope:number)=>count(width,i=>{
      const v=front+2+i;
      return count(end-start,j=>{
        const u=start+j,c=ink(u,v);
        if(c<18||c>54||ink(u-2,v)>18||ink(u+2,v)>18)return false;
        const a=ink(u-1,v-slope),b=ink(u+1,v+slope);
        return a>15&&a<62&&b>15&&b<62;
      })>.06*(end-start);
    })>.6*width;
    if(![-1,1].some(k=>supported(lo+3,mid,k)&&supported(mid,hi-3,k)))continue;
    matches.push({lo,hi,front,back:wall-1});
  }
  return matches.length>1?null:matches[0];
}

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
  const fitted=fittedRun(ink,run,depth);
  if(fitted===null)return;
  if(fitted){
    const {lo,hi,front,back}=fitted;
    return [pt(hi,back),pt(lo,back),pt(lo,front),pt(hi,front)];
  }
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
    // A second continuous border inside the supposed top indicates that
    // the initial stroke was a dimension, not the face of this cabinet.
    if(count(back-front-5,j=>count(32,i=>ink(sample(i),front+3+j)>145)>27))continue;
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
