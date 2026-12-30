import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

const rays=Array.from({length:12},(_,k)=>{
  const a=.14+.102*k;
  return {c:Math.cos(a),s:Math.sin(a)};
});

// A narrow bank behind four opposing door swings can be read as a solid
// partition. Work in the local axes of the nearby pan. A hatched strip
// alone can equally well be a shaft, so require the circulation and fittings.
export function singleWardrobes(sheet:SheetPixels,level:VolumeLevel){
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],pans=level.toilets??[],basins=level.basins??[];
  const doors=level.doors??[],sliding=level.slidingAccess??[];
  if(!walls.length||walls.length>512||!doors.length||doors.length>150||!sliding.length||sliding.length>100||
     !pans.length||pans.length>64||basins.length<3||basins.length>100||scale<.75||scale>1.2||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h>4e6||pixels.length!==w*h)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const fixed=[...level.openings??[],...level.sliders??[],...level.passages??[],...level.thresholds??[],
    ...level.suiteAccess??[],...level.sideAccess??[],...level.halls??[]];
  if(fixed.length>600||[...fixed,...doors,...sliding,...walls].some(l=>!valid(l?.a)||!valid(l.b))||
     [...pans,...basins].some(q=>q?.length!==4||!q.every(valid)))return;
  const existing=level.wardrobes??[];
  if(existing.length>=100||existing.some(q=>q?.length!==4||!q.every(valid)))return;
  const removed=new Set<WallTrace>(),wardrobes:Point[][]=[];
  for(const pan of pans){
    const [a,b,,d]=pan.map(px),size=Math.hypot(d.x-a.x,d.y-a.y);
    if(!(size>=9&&size<=17))continue;
    const u=(d.x-a.x)/size,v=(d.y-a.y)/size,ox=(a.x+b.x)/2,oy=(a.y+b.y)/2;
    const x=(p:Point)=>(px(p).x-ox)*u+(px(p).y-oy)*v;
    const across=(p:Point)=>(px(p).y-oy)*u-(px(p).x-ox)*v;
    const facing=basins.filter(([p,,,q])=>x(p)>33&&x(p)<50&&Math.abs(across(p))<9&&x(q)<x(p)-5);
    if(facing.length!==1)continue;
    const entry=doors.filter(l=>Math.abs(across(l.a)-across(l.b))<2&&Math.abs(across(l.a))>11&&
      Math.abs(across(l.a))<22&&Math.min(x(l.a),x(l.b))>12&&Math.min(x(l.a),x(l.b))<20&&
      Math.abs(x(l.a)-x(l.b))>14&&Math.abs(x(l.a)-x(l.b))<24);
    if(entry.length!==1)continue;
    const sign=Math.sign(across(entry[0].a));
    const y=(p:Point)=>across(p)*sign;
    const at=(s:number,t:number)=>({x:(ox+u*s-v*t*sign)*100*scale/w,y:(oy+v*s+u*t*sign)*100*scale/h});
    const frame=(line:WallTrace)=>({line,lo:Math.min(x(line.a),x(line.b)),hi:Math.max(x(line.a),x(line.b)),
      start:Math.min(y(line.a),y(line.b)),end:Math.max(y(line.a),y(line.b))});
    const start=frame(entry[0]);
    const exit=[...doors,...sliding].map(frame).filter(l=>l.start-start.start>51&&l.end-start.end<72&&
      l.end-l.start<2&&l.lo>start.lo+2&&l.lo<start.lo+13&&l.hi-l.lo>14&&l.hi-l.lo<25);
    if(exit.length!==1)continue;
    const stop=exit[0];
    const side=sliding.map(frame).filter(l=>l.lo>36&&l.hi<56&&l.hi-l.lo<2&&l.start>start.start+1&&
      l.end<stop.end-1&&l.end-l.start>15&&l.end-l.start<27);
    if(side.length!==1)continue;
    const pair=basins.filter(([p])=>x(p)>-4&&x(p)<55&&y(p)>stop.end+3&&y(p)<stop.end+49);
    if(pair.length!==2)continue;
    const sep=Math.hypot(x(pair[0][0])-x(pair[1][0]),y(pair[0][0])-y(pair[1][0]));
    if(sep<16||sep>26)continue;
    const ink=(s:number,t:number)=>{
      const i=Math.floor((ox+u*s-v*t*sign)*scale),j=Math.floor((oy+v*s+u*t*sign)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const p=pixels[j*w+i];
      return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    const lo=start.start+1,hi=stop.start-1;
    const longitudinal=(center:number)=>{
      let best=0,pos=center;
      for(let j=-6;j<=6;j++){
        const s=center+j*.25;
        let score=-Math.abs(j)*50;
        for(let k=0;k<48;k++)score+=Math.min(190,ink(s,lo+(hi-lo)*(k+.5)/48));
        if(score>best){best=score;pos=s;}
      }
      return best>48*151?pos:undefined;
    };
    const front=longitudinal(start.lo);
    if(front===undefined)continue;
    const back=longitudinal(front-14.5);
    if(back===undefined)continue;
    // The thin central leaf fixes the meeting point of four independent
    // arcs. Test each arc against the blank space on both sides.
    let best=0,middle=0,radius=0;
    for(let d=-10;d<=10;d++){
      const m=(lo+hi)/2+d*.5;
      for(let r=12;r<=16.5;r+=.25){
        if(m-2*r<lo-2||m+2*r>hi+3||4*r<hi-lo-8)continue;
        let leaf=0;
        for(let j=1;j<=12;j++)if(ink(front+j*r/13,m)>125)leaf++;
        if(leaf<10)continue;
        let total=0,min=12;
        for(const dir of [-1,1])for(const offset of [0,2]){
          let count=0;
          for(const {c,s} of rays){
            const value=(dr:number)=>ink(front+(r+dr)*c,m+dir*(offset*r+(1-offset)*(r+dr)*s));
            const signal=Math.max(value(-.65),value(0),value(.65));
            if(signal>82&&Math.max(value(-2.2),value(2.2))<115){count++;total+=signal;}
          }
          min=Math.min(min,count);
        }
        if(min>=7&&total>best){best=total;middle=m;radius=r;}
      }
    }
    if(!best)continue;
    // Both ends must have transverse ink. Count separate hatch strokes
    // on two different cuts through the case, never solid or empty fill.
    const begin=lo-.2;
    const end=sliding.includes(stop.line)?hi-1:Math.max(hi,Math.min(hi+2,middle+2*radius));
    const cap=(t:number)=>{
      for(let j=-2;j<=2;j++){
        let marks=0;
        for(let k=1;k<=12;k++)if(ink(back+(front-back)*k/13,t+j*.5)>104)marks++;
        if(marks>=10)return true;
      }
      return false;
    };
    if(!cap(begin)||!cap(end))continue;
    const stripes=(s:number)=>{
      let strokes=0,light=0,last=false;
      for(let k=2;k<end-begin-2;k++){
        const value=ink(s,begin+k),dark=value>107;
        if(!last&&dark)strokes++;
        if(value<65)light++;
        last=dark;
      }
      return strokes>=5&&strokes<=18&&light>(end-begin)*.24;
    };
    if(!stripes(front-5)||!stripes(front-9))continue;
    const crosses=(l:ReturnType<typeof frame>)=>l.end>begin+2&&l.start<end-2&&l.hi>back+2&&l.lo<front+2;
    if([...fixed,...sliding,...doors].map(frame).some(crosses))continue;
    const inner=walls.map(frame).filter(crosses);
    if(inner.length>1||inner.some(l=>l.lo<front-2||l.hi>front+2||l.start<begin-5.5||l.end>end+4||
       l.end-l.start<.55*(end-begin)||removed.has(l.line)))continue;
    if([...existing,...wardrobes].some(q=>{
      const s=q.map(x),t=q.map(y);
      return Math.max(...s)>back+1&&Math.min(...s)<front-1&&Math.max(...t)>begin+1&&Math.min(...t)<end-1;
    }))continue;
    if(existing.length+wardrobes.length>=100)return;
    if(inner.length)removed.add(inner[0].line);
    wardrobes.push([at(front,begin),at(front,end),at(back,end),at(back,begin)]);
  }
  if(wardrobes.length)return {walls:walls.filter(wall=>!removed.has(wall)),wardrobes};
}
