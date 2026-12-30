import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type VolumeLevel } from './volume-geometry';

type Pairs={loungers:Point[][];tables:Point[][]};
type Ink=(s:number,t:number)=>number;
const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const rays=Array.from({length:24},(_,i)=>({c:Math.cos(i*Math.PI/12),s:Math.sin(i*Math.PI/12)}));

// An axis crossing a small round table splits its white patch into two.
// Mask only a narrow line proven continuous well outside the circle.
// Require the curved outline and clear floor on both sides of the ink.
function interruptedDisc(ink:Ink,right:number,top:number,bottom:number,width:number){
  const length=bottom-top,lo=right+width*.24,hi=right+width*.98;
  const marks:number[]=[];
  for(let x=right+3;x<hi+width*.4;x++){
    let hits=0;
    for(let y=top;y<=bottom;y++)if(ink(x,y)>55)hits++;
    if(hits>=length*.86)marks.push(x);
  }
  if(!marks.length||marks.length>2||marks[marks.length-1]-marks[0]>1)return;
  const masked=(x:number)=>x>=marks[0]-.5&&x<=marks[marks.length-1]+.5;
  const rim=(x:number,y:number,dx:number,dy:number)=>
    Math.max(ink(x-dx,y-dy),ink(x,y),ink(x+dx,y+dy))>=25;
  let best=0,result:{x:number;y:number;r:number}|undefined;
  for(let x=lo;x<=hi;x+=.5)for(let y=top+length*.6;y<=bottom-length*.1;y+=.5){
    for(let r=width*.235;r<=width*.36;r+=.25){
      if(Math.abs(x-(marks[0]+marks[marks.length-1])/2)>r-.6||x-r<right+1)continue;
      // Check the two diameters before sampling the full circumference.
      if(!masked(x)&&(!rim(x,y-r,0,.3)||!rim(x,y+r,0,.3)))continue;
      if((!masked(x+r)&&!rim(x+r,y,.3,0))||(!masked(x-r)&&!rim(x-r,y,.3,0)))continue;
      let hits=0,score=0,samples=0,clear=0,diagonals=0;
      for(const [i,{c,s}] of rays.entries()){
        if(masked(x+r*c))continue;
        samples++;
        const value=(d:number)=>ink(x+(r+d)*c,y+(r+d)*s);
        const edge=Math.max(value(-.3),value(0),value(.3));
        if(edge<25)continue;
        hits++;
        score+=Math.min(85,edge);
        const clean=(d:number)=>masked(x+(r+d)*c)||value(d)<26;
        if(clean(-1.5)&&clean(1.5)){
          clear++;
          if(i%6===3)diagonals++;
        }
      }
      if(samples<15||hits<samples*.82||clear<samples*.72||diagonals<2||score<=best)continue;
      // On a very small square, rounding can put several diagonal samples
      // on its sides. A circle must leave the outer corners empty.
      let corners=0;
      for(const dx of [-1,1])for(const dy of [-1,1]){
        let filled=false;
        for(let i=.84;i<=1.17;i+=.1)for(let j=.84;j<=1.17;j+=.1){
          const sx=x+r*i*dx;
          if(!masked(sx)&&ink(sx,y+r*j*dy)>=30)filled=true;
        }
        if(filled)corners++;
      }
      if(corners>1)continue;
      let fill=0;
      for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++){
        if(!masked(x+i)&&ink(x+i,y+j)>25)fill++;
      }
      if(fill>1)continue;
      best=score;result={x,y,r};
    }
  }
  return result;
}

// A wide pier can put the whole seat beyond the glazing's end. Measure
// the cushion and its three separate outer rails in that pier's frame.
function framedSeat(ink:Ink,span:number,depth:number){
  const mid=Math.round(depth*.53);
  let left=-Math.ceil(span);
  while(left<-8){
    if(ink(left,mid)>=26){left++;continue;}
    const start=left;
    while(left<1&&ink(left,mid)<26)left++;
    const right=left-1,width=right-start+1;
    if(width<11||width>23||right>-3||start<-span+2)continue;
    const support=(axis:number,across:boolean,from:number,to:number)=>{
      let hits=0;
      for(let k=from;k<=to;k++)if((across?ink(k,axis):ink(axis,k))>=26)hits++;
      return hits/(to-from+1);
    };
    let top=mid,bottom=mid;
    while(top>1&&support(top-1,true,start,right)<.74)top--;
    while(bottom<depth-1&&support(bottom+1,true,start,right)<.74)bottom++;
    const len=bottom-top+1;
    if(len<width*1.95||len>width*2.7||top<5||bottom>depth-4)continue;
    const rail=(edge:number,step:number,across:boolean,from:number,to:number)=>{
      for(let n=2;n<=Math.ceil(width*.38);n++){
        if(support(edge+step*n,across,from,to)>=.76&&
           support(edge+step*Math.floor(n/2),across,from,to)<.45)return true;
      }
      return false;
    };
    if(support(start-1,false,top,bottom)<.85||support(right+1,false,top,bottom)<.85||
       !rail(start-1,-1,false,top,bottom)||!rail(top-1,-1,true,start,right)||
       !rail(bottom+1,1,true,start,right))continue;
    let clear=0;
    for(let t=top;t<=bottom;t++)for(let s=start;s<=right;s++)if(ink(s,t)<26)clear++;
    if(clear>=len*width*.92)return {left:start,right,top,bottom,width};
  }
}

// Additional pairs only. No replication between neighbouring terraces.
export function deckPairs(sheet:SheetPixels,level:VolumeLevel):Pairs{
  const empty=():Pairs=>({loungers:[],tables:[]}),out=empty();
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],bays=level.sliders??[],rails=level.rails??[],slabs=level.footprints??[];
  const items=[level.loungers,level.tables,level.chairs,level.coffeeTables,level.stairs,level.beds,level.wardrobes];
  const lines=[walls,bays,rails,level.doors,level.openings,level.posts,level.passages,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.halls,level.thresholds];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h>4e6||
     scale<.75||scale>1.2||pixels?.length!==w*h||!walls.length||walls.length>512||
     !bays.length||bays.length>100||!rails.length||rails.length>120||!slabs.length||slabs.length>48||
     items.some(g=>g&&g.length>100)||lines.some(g=>g&&g.length>512)||
     slabs.some(q=>!q||q.length<3||q.length>256||!q.every(valid)))return empty();
  const fixed=lines.flatMap(g=>g??[]),occupied=items.flatMap(g=>g??[]);
  if(fixed.length>1100||occupied.length>512||fixed.some(l=>!valid(l?.a)||!valid(l.b))||
     occupied.some(q=>q?.length!==4||!q.every(valid)))return empty();
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const onSlab=(p:Point)=>valid(p)&&slabs.reduce((hit,q)=>hit!==insideRoom(p,q),false);
  let budget=24;
  for(const bay of bays)for(const [from,to] of [[bay.a,bay.b],[bay.b,bay.a]]){
    const a=px(from),b=px(to),span=Math.hypot(b.x-a.x,b.y-a.y);
    if(span<60||span>200)continue;
    const u=(b.x-a.x)/span,v=(b.y-a.y)/span;
    const x=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const y=(p:Point)=>(px(p).y-a.y)*u-(px(p).x-a.x)*v;
    const pier=walls.filter(l=>Math.max(Math.abs(y(l.a)),Math.abs(y(l.b)))<1.5&&
      Math.abs(Math.max(x(l.a),x(l.b)))<1.5&&Math.min(x(l.a),x(l.b))<-25&&Math.min(x(l.a),x(l.b))>-60);
    if(pier.length!==1)continue;
    const length=-Math.min(x(pier[0].a),x(pier[0].b));
    const edges=rails.filter(l=>Math.abs(y(l.a)-y(l.b))<2&&Math.min(x(l.a),x(l.b))<-1&&
      Math.max(x(l.a),x(l.b))>12&&Math.abs(y(l.a))>=43&&Math.abs(y(l.a))<=82);
    if(!edges.length||edges.some(l=>Math.sign(y(l.a))!==Math.sign(y(edges[0].a))))continue;
    if(--budget<0)return empty();
    const sign=Math.sign(y(edges[0].a)),depth=Math.min(...edges.map(l=>Math.abs(y(l.a))));
    const at=(s:number,t:number)=>({x:(a.x+u*s-v*t*sign)*100*scale/w,y:(a.y+v*s+u*t*sign)*100*scale/h});
    const ink:Ink=(s,t)=>{
      const i=Math.floor((a.x+u*s-v*t*sign)*scale),j=Math.floor((a.y+v*s+u*t*sign)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const p=pixels[j*w+i];
      return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    const seat=framedSeat(ink,length,depth);
    if(!seat)continue;
    const disc=interruptedDisc(ink,seat.right,seat.top,seat.bottom,seat.width);
    if(!disc)continue;
    const {left,right,top,bottom}=seat,{x:s,y:t,r}=disc;
    const bench=[at(left-.5,bottom+.5),at(right+.5,bottom+.5),at(right+.5,top-.5),at(left-.5,top-.5)];
    const table=[at(s-r,t-r),at(s+r,t-r),at(s+r,t+r),at(s-r,t+r)];
    if(![...bench,...table,at(s,t),at((left+right)/2,(top+bottom)/2)].every(onSlab))continue;
    const conflict=(q:Point[])=>{
      const xs=q.map(x),ys=q.map(p=>sign*y(p));
      return Math.max(...xs)>left-1&&Math.min(...xs)<s+r+1&&Math.max(...ys)>top-1&&Math.min(...ys)<bottom+1;
    };
    if(fixed.some(l=>conflict([l.a,l.b]))||[...occupied,...out.loungers,...out.tables].some(conflict))continue;
    out.loungers.push(bench);out.tables.push(table);
    if(out.tables.length+Math.max(level.tables?.length??0,level.loungers?.length??0)>100)return empty();
  }
  return out;
}
