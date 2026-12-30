import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

type Ink=(x:number,y:number)=>number;
type Box={back:number;front:number;start:number;end:number};
const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
function average(n:number,fn:(t:number)=>number){
  let sum=0;
  for(let i=0;i<n;i++)sum+=fn((i+.5)/n);
  return sum/n;
}
const line=(ink:Ink,x:number,y:number)=>Math.max(ink(x-.65,y),ink(x,y),ink(x+.65,y));
const cap=(ink:Ink,x:number,y:number)=>Math.max(ink(x,y-.8),ink(x,y),ink(x,y+.8));

// Search independently on each side. The two tables can have very
// different lengths. In a twin room there may be just one shared table.
function table(ink:Ink,half:number,room:number){
  let best=0,box:Box|undefined;
  const max=Math.min(half+39,room);
  if(max<half+9)return;
  for(let x=6;x<=11;x+=.5){
    const edge=(y:number)=>Math.min(1,line(ink,x,y)/45);
    if(average(8,t=>Number(ink(x,half+5+6*t)>28))<.63||average(7,t=>edge(half+5+6*t))<.7)continue;
    const across=(y:number)=>average(9,t=>Math.min(1,cap(ink,1+(x-2)*t,y)/54));
    const continuation=(y:number)=>average(6,t=>Math.min(1,cap(ink,x+1.6+4*t,y)/62));
    let start=0,first=0;
    for(let d=.75;d<=6;d+=.5){
      const y=half+d,value=across(y)-.34*continuation(y)-d*.026;
      if(value>first){first=value;start=y;}
    }
    if(first<.43)continue;
    const ends=[];
    for(let y=start+8.5;y<=max;y+=.5){
      if(average(6,t=>Number(ink(x+2.6,start+1+(y-start-2)*t)<40))<.5)continue;
      const last=across(y);
      if(last<.6)continue;
      const stop=average(4,t=>edge(y+1.3+2*t));
      if(y>room-1.6&&stop>.9)continue;
      const guide=average(6,t=>Number(cap(ink,x+5+12*t,y)>90));
      const center=average(6,t=>Math.min(1,ink(1+t*(x-2),y)/84));
      const score=last-.24*continuation(y)-.34*stop+(y-start)*.014-.5*guide+.31*center;
      ends.push({y,score});
    }
    for(const {y,score} of ends.sort((a,b)=>b.score-a.score).slice(0,5)){
      const at=(t:number)=>start+1.4+(y-start-2.8)*t;
      const strength=average(18,t=>edge(at(t)));
      const clear=average(16,t=>Number(ink(x+2.6,at(t))<32));
      if(strength<.8||clear<.67||average(4,t=>edge(y-1-3*t))<.66)continue;
      let marked=0,white=0,inside=0;
      for(let j=start+2;j<=y-2;j++)for(let i=1.5;i<x-1.6;i++){
        const c=ink(i,j);
        if(c>=34){marked++;if(j>=start+3&&j<=y-3)inside++;}
        if(c<25)white++;
      }
      if(marked<5||inside<3||white<4||average(11,t=>Number(line(ink,-1,at(t))>35))<.63)continue;
      const total=first+score+strength+clear+average(14,t=>Math.min(1,ink(x,at(t))/85));
      if(total>best){best=total;box={start,end:y,back:0,front:x};}
    }
  }
  return box;
}

// A media unit needs a continuous edge facing the foot of the bed,
// a separate backing line, both end caps and repeated diagonal hatching.
// Do not extrude a desk, a rug edge or an unbroken wall as a cabinet.
function opposite(ink:Ink,length:number){
  let best=0,box:Box|undefined;
  for(let x=Math.round(length*1.43);x<length*2.35;x+=.5){
    const edge=(y:number)=>Math.min(1,line(ink,x,y)/120);
    const clear=(y:number)=>Number(ink(x-2.6,y)<35);
    if(average(18,t=>clear(t*30-15))<.78||
       average(28,t=>edge(t*30-15))<.8)continue;
    if(average(32,t=>Number(ink(x+4,t*36-18)>65))<.1)continue;
    const ends=[-1,1].map(sign=>{
      let sc=0,end=0,run=0,space=0,missing=0;
      for(let y=1;y<106;y++){
        const support=edge(sign*y);
        missing=support<.39?missing+1:0;
        if(missing>=3)break;
        run+=support;space+=clear(sign*y);
        if(y<16||run<.8*y||space<.72*y)continue;
        const across=average(9,t=>Math.min(1,cap(ink,x+1+7*t,sign*y)/130));
        if(across<.73)continue;
        const stop=average(6,t=>edge(sign*(y+1+6*t)));
        const crossing=average(5,t=>Math.min(1,cap(ink,x-2-4*t,sign*y)/140));
        const score=across-stop*.65-crossing*.48;
        if(score>sc){sc=score;end=y*sign;}
      }
      return end;
    });
    const [start,end]=ends;
    if(!start||!end||end-start<46||end-start>135)continue;
    const at=(t:number)=>start+(end-start)*t;
    let back=0,max=0;
    for(let i=x+8;i<=x+13;i+=.5){
      const strength=average(60,t=>Math.min(1,ink(i,at(t))/154));
      if(strength>max+.06){max=strength;back=i;}
    }
    if(max<.57)continue;
    let diagonals=0;
    for(let y=start+3;y<end-3;y++){
      if(ink(x+4,y)<76)continue;
      if([-1,1].some(s=>ink(x+2,y-s*2)>60&&ink(x+6,y+s*2)>60&&
        ink(x+4,y+2)<58&&ink(x+4,y-2)<58))diagonals++;
    }
    if(diagonals<Math.max(3,(end-start)*.04))continue;
    const score=average(55,t=>Math.min(1,ink(x,at(t))/140))+max*.25;
    if(score>best){best=score;box={front:x,back,start,end};}
  }
  return box;
}

export function bedsideFurniture(sheet:SheetPixels,level:VolumeLevel){
  const result={nightstands:[] as Point[][],consoles:[] as Point[][]};
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const {beds=[],structuralWalls:walls=[]}=level;
  const obstacles=[beds,level.sofas,level.sideTables,level.wardrobes,level.armchairs,level.lowTables,level.stairs];
  const access=[level.openings,level.sliders,level.doors,level.passages,level.suiteAccess,level.slidingAccess,
    level.sideAccess,level.halls,level.thresholds];
  if(obstacles.some(g=>g&&g.length>128)||access.some(g=>g&&g.length>180))return result;
  const occupied=obstacles.flatMap(group=>group??[]);
  const spans=access.flatMap(group=>group??[]);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h!==pixels?.length||
    w*h>4e6||scale<.75||scale>1.2||!beds.length||beds.length>64||occupied.length>256||
    walls.length>512||walls.some(l=>!valid(l?.a)||!valid(l.b))||
    spans.length>512||spans.some(l=>!valid(l?.a)||!valid(l.b))||
    occupied.some(q=>q?.length!==4||!q.every(valid)))return result;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  for(const bed of beds){
    const [a,b,c,d]=bed.map(px);
    const width=Math.hypot(a.x-b.x,a.y-b.y),length=Math.hypot(a.x-d.x,a.y-d.y);
    if(width<25||width>56||length<35||length>54)continue;
    const u=(d.x-a.x)/length,v=(d.y-a.y)/length,s=(b.x-a.x)/width,t=(b.y-a.y)/width;
    if(Math.abs(u*s+v*t)>.02||Math.hypot(c.x-b.x-d.x+a.x,c.y-b.y-d.y+a.y)>1)continue;
    const X=(x:number,y:number)=>(a.x+b.x)/2+x*u+y*s,Y=(x:number,y:number)=>(a.y+b.y)/2+x*v+y*t;
    const point=(x:number,y:number)=>({x:X(x,y)*scale*100/w,y:Y(x,y)*scale*100/h});
    const ink=(x:number,y:number)=>{
      const i=Math.floor(X(x,y)*scale),j=Math.floor(Y(x,y)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const rgb=pixels[j*w+i];
      return 255-((rgb&255)+(rgb>>>8&255)+(rgb>>>16&255))/3;
    };
    const barriers=spans.map(l=>[l.a,l.b]);
    const bounds=occupied.filter(q=>q!==bed).concat(barriers).map(item=>{
      const xx=[],yy=[];
      for(const p of item){
        const {x,y}=px(p);
        xx.push((x-X(0,0))*u+(y-Y(0,0))*v);
        yy.push((x-X(0,0))*s+(y-Y(0,0))*t);
      }
      const pad=item.length===2?1.5:0;
      return {x0:Math.min(...xx)-pad,x1:Math.max(...xx)+pad,y0:Math.min(...yy)-pad,y1:Math.max(...yy)+pad};
    });
    function add(box:Box,group:Point[][]){
      const {start,end,front}=box;
      // The room-facing outline is measured. A traced wall axis or jamb
      // can sit just inside the rear outline. Clip only the back, and
      // reject the item if any wall actually crosses the usable depth.
      let back=box.back;
      const direction=Math.sign(front-back);
      for(const wall of walls){
        const p=px(wall.a),q=px(wall.b);
        const x=(p.x-X(0,0))*u+(p.y-Y(0,0))*v,y=(p.x-X(0,0))*s+(p.y-Y(0,0))*t;
        const dx=(q.x-p.x)*u+(q.y-p.y)*v,dy=(q.x-p.x)*s+(q.y-p.y)*t;
        const low=Math.min(start,end),high=Math.max(start,end);
        if(Math.max(y,y+dy)<=low||Math.min(y,y+dy)>=high)continue;
        const clamp=(val:number)=>Math.max(0,Math.min(1,val));
        const l=x+dx*(dy?clamp((low-y)/dy):0),r=x+dx*(dy?clamp((high-y)/dy):1);
        if(Math.min(l*direction,r*direction)>front*direction)continue;
        const stop=Math.max(l*direction,r*direction)+1.4;
        if(stop>back*direction)back=direction*stop;
        if((front-back)*direction<5.5)return;
      }
      const q=[point(back,start),point(back,end),point(front,end),point(front,start)];
      if(!q.every(valid))return;
      if(bounds.some(({x0,x1,y0,y1})=>x1>Math.min(back,front)+.5&&x0<Math.max(back,front)-.5&&
           y1>Math.min(start,end)+.5&&y0<Math.max(start,end)-.5))return;
      occupied.push(q);group.push(q);
    }
    for(const sign of [-1,1]){
      const near=bounds.filter(b=>b.x1>1&&b.x0<7);
      const max=Math.min(Infinity,...near.map(b=>sign>0?b.y0:-b.y1).filter(y=>y>width/2));
      const tableBox=table((x,y)=>ink(x,y*sign),width/2,max);
      if(tableBox)add({...tableBox,start:tableBox.start*sign,end:tableBox.end*sign},result.nightstands);
    }
    const cabinet=opposite(ink,length);
    if(cabinet)add(cabinet,result.consoles);
  }
  return result;
}
