import type { Point } from './plan-intelligence';
import { inside,type SheetPixels } from './plan-extract-raster';

// Conservative veto for additional unlabelled candidates only. A printed
// room, a user correction or a fixture-supported interior takes precedence.
export function nonRoomSymbol(sheet:SheetPixels,polygon:Point[],lines:[number,number,string][]=[]):boolean {
  const {width:w,height:h,pixels}=sheet;
  if(polygon.length<3||polygon.length>32||pixels.length!==w*h)return false;
  const xy=polygon.map(p=>({x:p.x*w/100,y:p.y*h/100}));
  let area=0,along=0,across=0;
  for(let i=0;i<xy.length;i++){
    const a=xy[i],b=xy[(i+1)%xy.length],dx=b.x-a.x,dy=b.y-a.y;
    const theta=4*Math.atan2(dy,dx),len=Math.hypot(dx,dy);
    area+=a.x*b.y-b.x*a.y;
    along+=len*Math.cos(theta);
    across+=len*Math.sin(theta);
  }
  area=Math.abs(area)/2;
  const texts=lines.filter(([x,y])=>inside({x,y},polygon)).map(t=>t[2].trim()).filter(Boolean);
  if(texts.some(s=>/^(?:LEGEND|LEYENDA|LÉGENDE|NOTES?|NOTAS?|REVISION|DESSIN|ÉCHELLE|ESCALA|DATE|PROJECT|PROYECTO|DRAWING|TITRE)\b/i.test(s)))return true;
  if(area<w*h*.00045 && texts.some(s=>/\d[.,]\d/.test(s)) &&
     texts.every(s=>/^(?:(?:\d+[.,]\d+\s*(?:mm|cm|m)?\s*)?(?:RESULT(?:ADO)?\.?)?)$/i.test(s)))return true;
  const angle=Math.atan2(across,along)/4,u=Math.cos(angle),v=Math.sin(angle);
  const ax=xy.map(p=>u*p.x+v*p.y),ay=xy.map(p=>u*p.y-v*p.x);
  const left=Math.min(...ax),top=Math.min(...ay);
  const width=Math.max(...ax)-left,height=Math.max(...ay)-top;
  if(!(Math.min(width,height)>12 && Math.max(width,height)<1.45*Math.min(width,height) &&
       area>width*height*.88))return false;
  const dark=(a:number,b:number,r=0)=>{
    const x=left+a*width,y=top+b*height;
    const px=Math.floor(u*x-v*y),py=Math.floor(v*x+u*y);
    for(let i=px-r;i<=px+r;i++)for(let j=py-r;j<=py+r;j++){
      if(i<0||i>=w||j<0||j>=h)continue;
      const p=pixels[i+j*w];
      if(p>>>24 && ((p&255)+(p>>>8&255)+(p>>>16&255))<540)return true;
    }
    return false;
  };
  // Look for both diagonals of an otherwise empty shaft. Section
  // markers, shower symbols and drainage dimensions can also have an X.
  const sides=[0,1];
  const test=(x:number,y:number,a:number,b:number)=>{
    let count=0;
    for(let i=0;i<20;i++){
      const t=.1+.8*(i+.5)/20;
      if(dark(x+(a-x)*t,y+(b-y)*t,2))count++;
    }
    return count;
  };
  let noise=0;
  for(const x of sides)for(const y of sides){
    for(let i=0;i<8;i++){
      const a=.1+i*.025,b=.48;
      if(dark(x?a:1-a,y?b:1-b,1))noise++;
      if(dark(x?b:1-b,y?a:1-a,1))noise++;
    }
  }
  if(noise<=6 && !texts.length){
    // Jambs can displace the centre of a dashed cross by a few pixels.
    for(const dy of [0,-.08,.08])for(const dx of [0,-.08,.08]){
      if(!dark(.5+dx,.5+dy,1))continue;
      let arms=0;
      for(const x of sides)for(const y of sides){
        if(test(.10+.8*x+dx,.10+.8*y+dy,.5+dx,.5+dy)>=10)arms++;
      }
      if(arms===4)return true;
    }
  }
  // A lift often has a second rectangle inside the shaft with four
  // short corner connectors. Require all sides of that inner frame.
  const inset=(vertical:boolean,far:boolean)=>{
    const n=vertical?width:height,limit=Math.min(48,Math.floor(n*.28));
    for(let i=Math.max(2,Math.floor(n*.07));i<=limit;i++){
      const d=(i+.5)/n;
      let hits=0;
      for(let j=0;j<20;j++){
        const s=.24+.52*(j+.5)/20,f=far?1-d:d;
        if(vertical?dark(f,s):dark(s,f))hits++;
      }
      if(hits>=16)return d;
    }
    return 0;
  };
  const xs=sides.map(x=>inset(true,!!x)),ys=sides.map(y=>inset(false,!!y));
  if(!xs.every(Boolean)||!ys.every(Boolean)||Math.abs(xs[0]-xs[1])>.10||Math.abs(ys[0]-ys[1])>.10)return false;
  for(const x of sides)for(const y of sides){
    if(test(x,y,x?1-xs[x]:xs[x],y?1-ys[y]:ys[y])<13)return false;
  }
  return true;
}
