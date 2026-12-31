import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Bounds={l:number;r:number;t:number;b:number};
type Stroke=Point&{points:Point[];w:number;h:number};
type Shower=['shower',number[][]];
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
function ink(s:SheetPixels,x:number,y:number){
  const p=s.pixels[y*s.width+x];
  return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
}

// Small isolated strokes, including diagonal joins. Never modify the raster.
function strokes(sheet:SheetPixels,{l,r,t,b}:Bounds){
  const w=r-l,h=b-t,mask=new Uint8Array(w*h),found:Stroke[]=[];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)
    if(ink(sheet,x+l,y+t)<190)mask[y*w+x]=1;
  for(let i=0;i<mask.length;i++){
    if(!mask[i])continue;
    const queue=[i],points:Point[]=[];
    mask[i]=0;
    for(let n=0;n<queue.length;n++){
      const x=queue[n]%w,y=Math.floor(queue[n]/w);
      if(n<17)points.push({x:l+x+.5,y:t+y+.5});
      for(let u=Math.max(x-1,0);u<=Math.min(w-1,x+1);u++)
        for(let v=Math.max(y-1,0);v<=Math.min(h-1,y+1);v++){
          const index=v*w+u;
          if(mask[index]){mask[index]=0;queue.push(index);}
        }
    }
    if(queue.length<4||queue.length>16)continue;
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
    found.push({points,w:Math.max(...xs)-Math.min(...xs),h:Math.max(...ys)-Math.min(...ys),
      x:xs.reduce((a,b)=>a+b)/points.length,y:ys.reduce((a,b)=>a+b)/points.length});
  }
  return found;
}

// A small inner mark is surrounded by two opposed, separated circular arcs.
// These dimensions apply only at the reader's 2,000-pixel rendering size.
function marks(sheet:SheetPixels,box:Bounds){
  const parts=strokes(sheet,box),result:Point[]=[];
  const arcs=parts.filter(p=>p.points.length>=7&&Math.min(p.w,p.h)>=3&&
    Math.max(p.w,p.h)<=7&&p.w+p.h>=8);
  for(const tip of parts){
    if(tip.w+tip.h<3||Math.max(tip.w,tip.h)>3||tip.points.length>10)continue;
    const near=arcs.filter(p=>distance(p,tip)<6);
    if(near.length!==2)continue;
    const [a,b]=near,points=a.points.concat(b.points);
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
    const c={x:(Math.min(...xs)+Math.max(...xs))/2,y:(Math.min(...ys)+Math.max(...ys))/2};
    if(distance(tip,c)>1||distance(a,b)<6.5||
      Math.hypot(a.x+b.x-2*c.x,a.y+b.y-2*c.y)>1.6||
      tip.points.some(p=>distance(c,p)>2)||
      points.some(p=>distance(c,p)<3.25||distance(c,p)>5.7))continue;
    let count=0;
    for(let y=Math.floor(c.y)-6;y<=c.y+6;y++)
      for(let x=Math.floor(c.x)-6;x<=c.x+6;x++)
        if(Math.hypot(x+.5-c.x,y+.5-c.y)<6.3&&ink(sheet,x,y)<190)count++;
    if(count===points.length+tip.points.length)result.push(c);
  }
  return result;
}

// Independent evidence at the wall. A narrow valve projects beyond a
// connected hose. A straight wall, text frame or slider alone is insufficient.
function controls(s:SheetPixels,c:Point,nx:number,ny:number,depth:number){
  const dark=(u:number,v:number,limit=165)=>ink(s,
    Math.floor(c.x+nx*(depth+v+.5)+ny*(u+.5)),
    Math.floor(c.y+ny*(depth+v+.5)-nx*(u+.5)))<limit;
  let wall=0,isolated=0,tip=0;
  for(let u=-8;u<8;u++){
    if(dark(u,2))wall++;
    if(dark(u,-5,190))tip++;
    for(let v=-8;v<=-6;v++)if(dark(u,v,190))isolated++;
  }
  if(wall<14||isolated>1||tip<1||tip>4)return false;
  return [-1,1].filter(side=>{
    let head=0,stem=0,foot=0,link=0;
    for(let i=-7;i<=4;i++){
      const u=side===1?i:-i-1;
      if(i<=3&&(dark(u,-1)||dark(u,-2)))link++;
      if(i<1)continue;
      if(dark(u,-5,175))head++;
      if(dark(u,-4,145))stem++;
      if(dark(u,-2,140))foot++;
    }
    return head>=1&&stem>=2&&foot>=2&&link>=10;
  }).length===1;
}

export function liveShowerSymbols(sheet:SheetPixels,level:VolumeLevel):Shower[]{
  const {width:w,height:h}=sheet;
  if(level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length||
    Math.max(w,h)!==2000||sheet.pixels.length!==w*h||
    !(Math.abs(w*level.height/(h*level.width)-1)<.01))return [];
  const found:Shower[]=[];
  for(const room of level.rooms){
    const q=room.polygon;
    if(room.kind!=='room'||room.axis||room.candidate||room.reference||room.learned||
      room.inferred||room.confirmed||!q||q.length!==4||
      !/\b(DUCHA|DOUCHE|SHOWER)\b/i.test(room.label)||
      /\b(EXTERN[AE]?|OUTDOOR|EXTERIOR|TERRAZA|TERRACE|TERRASSE|WC|TOILET|INODORO)\b/i.test(room.label)||
      q.some((p,i)=>p.x!==q[(i+1)%4].x&&p.y!==q[(i+1)%4].y))continue;
    const xs=q.map(p=>Math.round(p.x*w/100)),ys=q.map(p=>Math.round(p.y*h/100));
    const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    if(!(l>=5&&t>=5&&r<=w-5&&b<=h-5&&Math.min(r-l,b-t)>=32&&Math.max(r-l,b-t)<=112))continue;
    const centers=marks(sheet,{l,r,t,b});
    if(centers.length!==1)continue;
    const c=centers[0],choices:Shower[]=[];
    for(const [nx,ny,d] of [[1,0,r-c.x],[-1,0,c.x-l],[0,1,b-c.y],[0,-1,c.y-t]]){
      const opposite=nx?r-l-d:b-t-d;
      const clearance=nx?Math.min(c.y-t,b-c.y):Math.min(c.x-l,r-c.x);
      if(d<17||d>30||opposite<d-2||clearance<11||!controls(sheet,c,nx,ny,d))continue;
      const radius=Math.min(d,opposite)-.5,half=10;
      const ring=[[-half,radius],[half,radius],[half,-radius],[-half,-radius]]
        .map(([u,v])=>[(c.x+nx*v-ny*u)*100/w,(c.y+ny*v+nx*u)*100/h]);
      choices.push(['shower',ring]);
    }
    if(choices.length===1)found.push(choices[0]);
  }
  return found;
}
