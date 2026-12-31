import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Case = { back:number; front:number; start:number; end:number };
type Ink = (x:number,y:number)=>number;
const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// Work in the door frame, with y pointing to the glazing. A built-in case
// has two long rails and end caps. Do not treat a uniform fill or a grille
// as furniture. Its strokes must cross several cuts at a common inclination.
export function hatch(ink:Ink,box:Case,rail?:number){
  const {back,front,start,end}=box;
  let xx=0,yy=0,xy=0,good=0,cuts=0;
  for(let i=0;i<12;i++){
    const x=back+2+(front-back-4)*(i+.5)/12;
    if(rail!==undefined&&Math.abs(x-rail)<1.9)continue;
    cuts++;
    let last=false,marks=0,light=0;
    for(let j=0;j<26;j++){
      const y=start+2+(end-start-4)*(j+.5)/26,tone=ink(x,y);
      if(tone>100&&!last)marks++;
      last=tone>100;
      if(tone<70)light++;
      const dx=ink(x+.75,y)-ink(x-.75,y),dy=ink(x,y+.75)-ink(x,y-.75);
      xx+=dx*dx;yy+=dy*dy;xy+=dx*dy;
    }
    if(marks>=3&&marks<=10&&light>=8)good++;
  }
  return cuts>=4&&good>=cuts*.55&&Math.abs(xy)>.28*Math.sqrt(xx*yy)?Math.sign(xy):0;
}

export function ridge(lo:number,hi:number,sample:(pos:number,f:number)=>number){
  let best=0,pos:number|undefined;
  for(let i=lo;i<=hi;i+=.25){
    let score=0,marks=0;
    for(let j=0;j<20;j++){
      const signal=sample(i,(j+.5)/20);
      score+=signal;
      if(signal>95)marks++;
    }
    if(marks>=16&&score>best){best=score;pos=i;}
  }
  return best>20*140?pos:undefined;
}

// An entry next to a wide glazed bay can have a shallow case on the outer
// wall and another on the room side of the opposite return. Require both,
// including the divider in the second case, before shortening any wall.
export function bayCabinets(sheet:SheetPixels,level:VolumeLevel):
  {walls:WallTrace[];cabinets:Point[][]}|undefined{
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],doors=level.doors??[],bays=level.sliders??[];
  const items=[level.wardrobes,level.serviceCabinets,level.serviceCounters,level.insetCounters,level.serviceSinks,
    level.beds,level.sofas,level.tables,level.armchairs,level.chairs,level.sideTables,level.lowTables,level.rugs,
    level.toilets,level.basins,level.baths,level.bidets,level.decks,level.stairs,level.loungers,level.coffeeTables];
  const lines=[doors,bays,level.suiteAccess,level.slidingAccess,level.openings,level.thresholds,level.panelTracks,
    level.halls,level.jambs,level.sideAccess,level.rails,level.swingPairs,level.passages,level.posts];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h>4e6||
     scale<.75||scale>1.2||pixels?.length!==w*h||!walls.length||walls.length>512||
     !doors.length||doors.length>150||!bays.length||bays.length>100||
     items.some(g=>g&&g.length>100)||lines.some(g=>g&&g.length>200))return;
  const fixed=lines.flatMap(g=>g??[]),occupied=items.flatMap(g=>g??[]);
  if(fixed.length>640||occupied.length>512||[...fixed,...walls].some(l=>!valid(l?.a)||!valid(l.b))||
     occupied.some(q=>q?.length!==4||!q.every(valid)))return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const changes=new Map<WallTrace,WallTrace>(),cabinets:Point[][]=[];
  for(const door of doors)for(const [from,to] of [[door.a,door.b],[door.b,door.a]]){
    const a=px(from),b=px(to),span=Math.hypot(b.x-a.x,b.y-a.y);
    if(span<17||span>30)continue;
    const u=(b.x-a.x)/span,v=(b.y-a.y)/span;
    const x=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const y=(p:Point)=>(px(p).y-a.y)*u-(px(p).x-a.x)*v;
    const near=bays.filter(l=>{
      const s=Math.min(x(l.a),x(l.b)),t=Math.max(x(l.a),x(l.b));
      return s>=-19&&s<=-3&&t-s>75&&Math.abs(y(l.a)-y(l.b))<2&&Math.abs(y(l.a))>41&&Math.abs(y(l.a))<84;
    });
    if(near.length!==1)continue;
    const sign=Math.sign(y(near[0].a)),depth=Math.abs(y(near[0].a));
    const at=(s:number,t:number)=>({x:(a.x+u*s-v*t*sign)*100*scale/w,y:(a.y+v*s+u*t*sign)*100*scale/h});
    const frame=(line:WallTrace)=>{
      const s=x(line.a),t=x(line.b),m=y(line.a)*sign,n=y(line.b)*sign;
      return {line,lo:Math.min(s,t),hi:Math.max(s,t),start:Math.min(m,n),end:Math.max(m,n)};
    };
    const traces=walls.map(frame);
    const jambs=traces.filter(l=>Math.max(Math.abs(l.start),Math.abs(l.end))<1.25);
    const left=jambs.filter(l=>Math.abs(l.hi)<1&&l.lo<-11&&l.lo>-22);
    const right=jambs.filter(l=>Math.abs(l.lo-span)<1&&l.hi-span>11&&l.hi-span<23);
    if(left.length!==1||right.length!==1)continue;
    const outer=left[0].lo,front=right[0].hi;
    const sides=traces.filter(l=>l.hi-l.lo<1.5);
    const facade=sides.filter(l=>l.lo<outer-1&&l.lo>outer-6&&l.start<2&&l.end>depth-3);
    const covers=sides.filter(l=>Math.abs(l.hi-front)<1&&l.start<-9&&l.end>21&&l.end<37);
    if(facade.length!==1||covers.length!==1||changes.has(covers[0].line))continue;
    const cover=covers[0],end=cover.end;
    const caps=traces.filter(l=>Math.abs(l.start-end)<1&&Math.abs(l.end-end)<1&&
      Math.abs(l.hi-front)<1&&l.lo>=span+1&&l.lo<=span+8&&l.hi-l.lo>10&&l.hi-l.lo<18);
    if(caps.length!==1)continue;
    const back=caps[0].lo;
    const rear=sides.filter(l=>Math.abs(l.lo-back)<1&&l.start<-9&&Math.abs(l.end-end)<1);
    if(rear.length!==1)continue;
    const ink:Ink=(s,t)=>{
      const i=Math.floor((a.x+u*s-v*t*sign)*scale),j=Math.floor((a.y+v*s+u*t*sign)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const p=pixels[j*w+i];
      return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    const side=(s:number,f:number)=>ink(s,end*(.16+.68*f));
    const facing=ridge(-5,-1,(s,f)=>ink(s,end*(.62+.58*f)));
    if(facing===undefined||facing-outer<10||facing-outer>17)continue;
    const cross=(t:number,f:number)=>ink(outer+1.5+(facing-outer-3)*f,t);
    // Measure the first return from inside the cabinet. A post directly
    // behind it can be much darker than the actual limit of the hatching.
    const edge=(from:number,step:number,limit:number)=>{
      for(let t=from;step*(limit-t)>=0;t+=step){
        if(ridge(t,t,cross)!==undefined)return t;
      }
    };
    const start=edge(end*.60,-.25,end*.32),stop=edge(end*1.17,.25,Math.min(end*1.52,depth-7));
    if(start===undefined||stop===undefined||stop-start<end*.72||stop-start>end*1.07)continue;
    const rail=ridge(back+.43*(front-back),front-2.5,side);
    if(rail===undefined||ridge(front-1,front+1.5,side)===undefined||ridge(back-1,back+1,side)===undefined||
       ridge(outer-1,outer+1,(s,f)=>ink(s,start+2+(stop-start-4)*f))===undefined)continue;
    const cap=(t:number,f:number)=>ink(back+2+(front-back-3)*f,t);
    if(ridge(-1,1.5,cap)===undefined||ridge(end-2,end+1,cap)===undefined)continue;
    const one={back:outer,front:facing,start,end:stop};
    const two={back:back+1.4,front,start:1.4,end:end-1.6};
    const slope=hatch(ink,one);
    if(!slope||hatch(ink,two,rail)!==slope)continue;
    // Keep an unobstructed face on the room side. A crossing wall, door,
    // service fixture or a previously placed cabinet vetoes the entire pair.
    let clear=0;
    for(let i=1;i<=20;i++)if(ink(front+3,end*i/21)<85)clear++;
    if(clear<16)continue;
    const boxes=[one,two];
    const overlaps=(l:ReturnType<typeof frame>)=>boxes.some(q=>
      l.hi>q.back+1&&l.lo<q.front+1&&l.end>q.start+1&&l.start<q.end-1);
    if(traces.some(l=>l!==cover&&overlaps(l))||fixed.some(l=>overlaps(frame(l))))continue;
    if([...occupied,...cabinets].some(q=>{
      const s=q.map(x),t=q.map(p=>sign*y(p));
      return boxes.some(r=>Math.max(...s)>r.back+.5&&Math.min(...s)<r.front-.5&&
        Math.max(...t)>r.start+.5&&Math.min(...t)<r.end-.5);
    }))continue;
    const pair=boxes.map(r=>[at(r.back,r.start),at(r.back,r.end),at(r.front,r.end),at(r.front,r.start)]);
    if(pair.some(q=>!q.every(valid)))continue;
    // The part on the far side of the entry is a real partition. Terminate
    // it at the existing jamb, preserving its original direction and joint.
    const tip=x(right[0].line.a)>x(right[0].line.b)?right[0].line.a:right[0].line.b;
    const l=cover.line;
    changes.set(l,y(l.a)*sign<0?{a:l.a,b:tip}:{a:tip,b:l.b});
    cabinets.push(...pair);
    if(cabinets.length+(level.wardrobes?.length??0)>100)return;
  }
  if(cabinets.length)return {walls:walls.map(l=>changes.get(l)??l),cabinets};
}
