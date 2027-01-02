import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

const {abs,round,min,max}=Math;
function gray(sheet:SheetPixels,x:number,y:number){
  const k=sheet.pixels[y*sheet.width+x];
  return ((k&255)+(k>>8&255)+(k>>16&255))/3;
}

// The first acceptable window can be offset by a pixel where a square
// pier crosses a sloping lining. Score all four rims and the grey core.
export function fitPier<T extends {a:Point;b:Point;square:true}>(sheet:SheetPixels,post:T):T{
  const {width:w,height:h}=sheet;
  const r=round((post.b.x-post.a.x)*w/200);
  const x=round((post.a.x+post.b.x)*w/200-.5),y=round(post.a.y*h/100-.5);
  if(post.a.y!==post.b.y||!(r>=4&&r<=8&&x>=r+2&&y>=r+2&&x+r+2<w&&y+r+2<h)||
    sheet.pixels.length!==w*h)return post;
  let best=-1,cx=x,cy=y;
  const n=2*r-3;
  for(let j=y-2;j<=y+2;j++)for(let i=x-2;i<=x+2;i++){
    let core=0,light=0;
    for(let v=2-r;v<=r-2;v++)for(let u=2-r;u<=r-2;u++){
      const g=gray(sheet,i+u,j+v);
      if(g>175)light++;
      if(g>=85&&g<=157)core++;
    }
    if(light>1||core<n*n*.54)continue;
    const sides=[0,0,0,0];
    for(let d=2-r;d<=r-2;d++){
      if(gray(sheet,i-r,j+d)<90)sides[0]++;
      if(gray(sheet,i+r,j+d)<90)sides[1]++;
      if(gray(sheet,i+d,j-r)<90)sides[2]++;
      if(gray(sheet,i+d,j+r)<90)sides[3]++;
    }
    if(min(...sides)<n*.6)continue;
    const score=sides.reduce((a,b)=>a+b,0)*n+core;
    if(score>best){best=score;cx=i;cy=j;}
  }
  if(best<0||cx===x&&cy===y)return post;
  const point=(i:number)=>({x:(i+.5)*100/w,y:(cy+.5)*100/h});
  return {...post,a:point(cx-r),b:point(cx+r)};
}

// A clipped arrival may begin a pixel early when the dashed continuation
// was inferred from a compressed sheet. Check the surviving tread rhythm
// against the fixed far edge. Do not rotate or rescale the flight.
export function fitArrival(sheet:SheetPixels,q:Point[],steps:number){
  if(q.length!==4||!Number.isInteger(steps)||steps<10||steps>32)return q;
  const [a,b,c,d]=q,{width:w,height:h}=sheet;
  if(a.x!==d.x||b.x!==c.x||a.y!==b.y||c.y!==d.y||sheet.pixels.length!==w*h)return q;
  const l=Math.ceil(a.x*w/100)+2,r=Math.floor(b.x*w/100)-2;
  const start=a.y*h/100,end=c.y*h/100,pitch=(end-start)/steps;
  if(!(pitch>=5&&pitch<=9&&l>=2&&r-l>=13&&r-l<=50&&r<w-2&&start>3&&end<h))return q;
  const strength=(y:number)=>{
    let ink=0;
    for(let x=l;x<=r;x++)ink+=255-gray(sheet,x,y);
    return ink/(r-l+1);
  };
  let best=0,first=start;
  for(let y=Math.floor(start)-2;y<=Math.floor(start)+2;y++){
    if(abs(y+.5-start)>1.5||strength(y)<110)continue;
    const step=(end-y-.5)/steps;
    let hits=0,score=0;
    for(let k=1;k<=7;k++){
      const line=strength(round(y+k*step));
      const gap=strength(round(y+(k-.5)*step));
      if(line>100&&gap<85)hits++;
      score+=max(0,line-gap);
    }
    if(hits>=5&&score>best){best=score;first=y+.5;}
  }
  if(!best||first===start)return q;
  const y=first*100/h;
  return [{...a,y},{...b,y},c,d];
}
