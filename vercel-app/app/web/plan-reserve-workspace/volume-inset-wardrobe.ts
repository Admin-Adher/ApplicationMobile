import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(s:number,t:number)=>number;
type Pier=WallTrace & {square:true};
const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// Sample in the door's frame, where positive t runs into the room and
// positive s runs away from the clear opening, on either hand of a door.
function recess(ink:Ink,offset:number){
  const ridge=(lo:number,hi:number,sample:(pos:number,f:number)=>number)=>{
    let best=0,pos=0;
    for(let i=lo;i<=hi;i+=.25){
      let total=0,marks=0;
      for(let j=0;j<20;j++){
        const signal=sample(i,(j+.5)/20);
        total+=signal;
        if(signal>108)marks++;
      }
      if(marks>=16&&total>best){best=total;pos=i;}
    }
    return best>=20*150?pos:undefined;
  };
  const side=(s:number,f:number)=>ink(s,2+(offset-4)*f);
  const near=ridge(3,10,side),far=ridge(27,41,side);
  if(near===undefined||far===undefined||far-near<23||far-near>34)return;
  const across=(t:number,f:number)=>ink(near+3+(far-near-6)*f,t);
  if(ridge(-1,1,across)===undefined)return;
  const front=ridge(offset-1.75,offset+1.75,across),back=ridge(3.5,8,across);
  if(front===undefined||back===undefined||front-back<10||front-back>17)return;
  const mid=ridge(back+.35*(front-back),back+.7*(front-back),across);
  if(mid===undefined)return;
  // Reject solids, vertical slats and plain rectangular frames. At least
  // three separated strokes must continue diagonally, with the same slope
  // in both parts of the hatch, across the internal horizontal line.
  const hatch=(t:number)=>{
    let runs=0,light=0,last=false,cross=0,xx=0,yy=0;
    for(let s=near+4;s<=far-4;s++){
      const tone=ink(s,t),dark=tone>103;
      if(dark&&!last)runs++;
      if(tone<70)light++;
      last=dark;
      // Gradient correlation survives antialiasing and fractional rotation.
      for(const z of [t-.5,t+.5]){
        const ds=ink(s+1,z)-ink(s-1,z),dt=ink(s,z+1)-ink(s,z-1);
        cross+=ds*dt;
        xx+=ds*ds;
        yy+=dt*dt;
      }
    }
    return runs>=3&&runs<=7&&light>=7&&Math.abs(cross)>.35*Math.sqrt(xx*yy)?Math.sign(cross):0;
  };
  const slope=hatch(mid-2.8);
  if(!slope||slope!==hatch(mid+2.8))return;
  let clear=0;
  for(let k=1;k<=15;k++)if(across(front+3.5,k/16)<90&&ink(far+4,3+(front-7)*k/16)<90)clear++;
  if(clear>=12)return {near,far,front,back};
}

// A return against a sofa can be shorter than the wall to which it
// belongs. Find both printed faces of the lining and follow their own
// bearing, independently of the door. Exclude interrupted runs.
function lining(ink:Ink,seat:number,from:number,to:number){
  let best=0,start=0,end=0;
  for(let s=seat+2.25;s<=seat+5.75;s+=.25)for(let drift=-3;drift<=3;drift+=.5){
    let score=0,marked=0,gap=0;
    for(let i=0;i<80;i++){
      const f=(i+.5)/80,t=from+(to-from)*f,x=s+drift*f;
      const mark=(ink(x-1,t)+ink(x+1,t))/2;
      if(mark>110){marked++;gap=0;}else if(++gap>2)break;
      score+=mark;
    }
    if(marked<70||score<80*135)continue;
    score-=80*(Math.abs(s-seat-3.75)*3+Math.abs(drift));
    if(score>best){best=score;start=s;end=Math.abs(drift)<.75?s:s+drift;}
  }
  if(best)return {start,end};
}

// A heavy bedroom-side face can bias the initial trace toward the sofa.
// Measure the two outside edges across the uninterrupted shoulder only.
function shoulderAxis(ink:Ink,left:number,right:number,offset:number){
  let first=Infinity,last=-Infinity;
  for(let y=offset-4;y<=offset+1.5;y+=.25){
    let marked=0,sum=0;
    for(let i=0;i<24;i++){
      const tone=ink(left+(right-left)*(i+.5)/24,y);
      if(tone>115)marked++;
      sum+=tone;
    }
    if(marked>=21&&sum>=24*160){first=Math.min(first,y);last=y;}
  }
  const axis=(first+last)/2;
  return last-first>=2&&last-first<=4.25&&Math.abs(axis-offset)<=2.5?axis:offset;
}

// Require a filled square with four dark borders. A window frame, a
// crossing grid or a continuation of the two faces alone is insufficient.
function pillar(ink:Ink,x:number,start:number,stop:number){
  let best=0,hit:{left:number;top:number;size:number}|undefined;
  for(let size=9;size<=12;size+=.5)for(let left=x-2;left<=x+2;left+=.5)
    for(let top=start;top<=stop;top+=.5){
      if(ink(left+size*.25,top)<175||ink(left+size*.75,top)<175)continue;
      let total=0,weak=0;
      for(let j=1;j<=7;j++){
        const d=size*j/8;
        const edges=[ink(left+d,top),ink(left+d,top+size),ink(left,top+d),ink(left+size,top+d)];
        total+=edges.reduce((a,b)=>a+b,0);
        if(Math.min(...edges)<150)weak++;
      }
      if(weak>2||total<28*194||total<=best)continue;
      let gray=0,empty=0;
      for(let i=1;i<=5;i++)for(let j=1;j<=5;j++){
        const mark=ink(left+size*i/6,top+size*j/6);
        if(mark>=100&&mark<=170)gray++;
        if(mark<84)empty++;
      }
      if(gray<10||empty>1)continue;
      best=total;hit={left,top,size};
    }
  return hit;
}

// A short built-in case in a wall recess. A diagonal hatch on its own
// also occurs in shafts, worktops and cladding. Require the returns,
// the cabinet details and the adjacent clear entry independently.
export function insetWardrobes(sheet:SheetPixels,level:VolumeLevel):
  {walls:WallTrace[];wardrobes:Point[][];posts?:Pier[]}|undefined{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],doors=level.doors??[];
  const lines=[level.sliders,doors,level.passages,level.halls,level.openings,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.thresholds,level.posts,level.rails,level.panelTracks,level.jambs,level.swingPairs];
  const items=[level.wardrobes,level.baths,level.basins,level.toilets,level.bidets,level.stairs,level.armchairs,
    level.beds,level.sofas,level.chairs,level.tables,level.serviceCounters,level.insetCounters,level.serviceSinks,
    level.serviceCabinets,level.loungers,level.coffeeTables,level.lowTables,level.sideTables,level.decks,level.rugs];
  if(lines.some(g=>g&&g.length>200)||items.some(g=>g&&g.length>100))return;
  const fixed=lines.flatMap(a=>a??[]),occupied=items.flatMap(a=>a??[]);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h!==pixels?.length||
     w*h>4e6||scale<.75||scale>1.2||!walls.length||walls.length>512||!doors.length||doors.length>150||
     fixed.length>640||occupied.length>512||[...fixed,...walls].some(l=>!valid(l?.a)||!valid(l.b))||
     occupied.some(q=>q?.length!==4||!q.every(valid)))return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const anchors=walls.map(l=>[px(l.a),px(l.b)]).filter(([a,b])=>dist(a,b)>=39);
  const changes=new Map<WallTrace,WallTrace[]>(),wardrobes:Point[][]=[],posts:Pier[]=[];
  for(const door of doors)for(const [origin,end] of [[door.a,door.b],[door.b,door.a]]){
    const a=px(origin),b=px(end),len=dist(a,b);
    if(len<15||len>26||!anchors.some(([p,q])=>dist(p,a)<1.5||dist(q,a)<1.5))continue;
    if(doors.some(d=>d!==door&&(dist(px(d.a),a)<1.5||dist(px(d.b),a)<1.5)))continue;
    const u=(a.x-b.x)/len,v=(a.y-b.y)/len;
    const along=(p:Point)=>(p.x*w/100/scale-a.x)*u+(p.y*h/100/scale-a.y)*v;
    const across=(p:Point)=>(p.y*h/100/scale-a.y)*u-(p.x*w/100/scale-a.x)*v;
    const project=(line:WallTrace)=>{
      const [p,q]=along(line.a)<along(line.b)?[line.a,line.b]:[line.b,line.a];
      return {line,lo:along(p),hi:along(q),start:across(p),stop:across(q),q};
    };
    const traces=walls.map(project);
    const support=traces.filter(l=>Math.abs(l.lo)<1&&l.hi>=40&&Math.max(Math.abs(l.start),Math.abs(l.stop))<1);
    if(support.length!==1)continue;
    const candidates=traces.filter(l=>l.lo>1&&l.lo<42&&l.hi>42&&l.hi<90&&
      Math.abs(l.start-l.stop)<2.5&&Math.abs(l.stop)>14&&Math.abs(l.stop)<24);
    if(candidates.length!==1)continue;
    const lip=candidates[0],sign=Math.sign(lip.stop),offset=Math.abs(lip.stop);
    if(changes.has(lip.line))continue;
    const at=(s:number,t:number)=>({x:(a.x+u*s-v*t*sign)*100*scale/w,y:(a.y+v*s+u*t*sign)*100*scale/h});
    const ink=(s:number,t:number)=>{
      const x=Math.floor((a.x+u*s-v*t*sign)*scale),y=Math.floor((a.y+v*s+u*t*sign)*scale);
      if(x<0||x>=w||y<0||y>=h)return 0;
      const c=pixels[y*w+x];
      return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const fit=recess(ink,offset);
    if(!fit)continue;
    const {near,far,front,back}=fit;
    // The short wall beside the cabinet can stop at the reveal or run
    // across the entire front. Never trim a crossing or ambiguous trace.
    if(Math.abs(lip.lo-near)>3&&Math.abs(lip.lo-far)>6||far>support[0].hi-2)continue;
    const depth=Math.max(front,offset);
    const hits=(l:ReturnType<typeof project>)=>l.hi>near-1&&l.lo<far+1&&
      Math.max(sign*l.start,sign*l.stop)>-1&&Math.min(sign*l.start,sign*l.stop)<depth+1;
    if(traces.some(l=>l!==support[0]&&l!==lip&&hits(l))||fixed.some(l=>hits(project(l))))continue;
    if([...occupied,...wardrobes].some(q=>{
      const s=q.map(along),t=q.map(p=>sign*across(p));
      return Math.max(...s)>near&&Math.min(...s)<far&&Math.max(...t)>0&&Math.min(...t)<depth+1;
    }))continue;
    const q=[at(near+1,front),at(far-1,front),at(far-1,back),at(near+1,back)];
    const returns=[near,far].map(s=>{
      let blank=0;
      for(let t=1.5;t<back;t+=.5)if(ink(s,t)<112)blank++;
      return {a:at(s,blank>=2?back:0),b:at(s,offset)};
    });
    if(!q.every(valid)||returns.some(l=>!valid(l.a)||!valid(l.b)))continue;
    const shoulder={a:returns[1].b,b:lip.q};
    const replacement=[shoulder,...returns];
    const t=(p:Point)=>sign*across(p);
    const low=(l:WallTrace)=>Math.min(t(l.a),t(l.b));
    const high=(l:WallTrace)=>Math.max(t(l.a),t(l.b));
    const piers=[...level.posts??[],...posts];
    const addPier=({left,top,size}:{left:number;top:number;size:number})=>{
      const y=top+size/2;
      posts.push({a:at(left,y),b:at(left+size,y),square:true});
    };
    const align=()=>{
      const seats=(level.sofas??[]).filter(r=>Math.min(...r.map(t))>offset+3&&Math.min(...r.map(t))<offset+24&&
        Math.abs(Math.max(...r.map(along))-lip.hi)<10&&Math.abs(along(r[0])-along(r[1]))<2);
      if(seats.length!==1)return;
      const seat=Math.max(...seats[0].map(along));
      const bays=(level.sliders??[]).map(project).filter(l=>Math.abs(l.hi-seat)<14&&l.hi-l.lo>55&&
        low(l.line)>offset+125&&high(l.line)<offset+215&&Math.abs(l.start-l.stop)<3);
      if(bays.length!==1)return;
      const bay=low(bays[0].line);
      const side=lining(ink,seat,offset,bay-25);
      if(!side||Math.abs(side.start-lip.hi)>10)return;
      const {start,end}=side;
      const nearby=traces.filter(l=>l.hi>Math.min(start,end)-3&&l.lo<Math.max(start,end)+3&&
        low(l.line)<bay-26&&high(l.line)>offset+2);
      if(nearby.length>1)return;
      const prior=nearby[0];
      if(prior&&(changes.has(prior.line)||prior.hi-prior.lo>3||low(prior.line)>1||
        Math.abs(high(prior.line)-bay)>3))return;
      const column=pillar(ink,end,bay-32,bay-16);
      if(!column||Math.abs(end-column.left)>2)return;
      const {left,top,size}=column;
      const existing=piers.filter(l=>high(l)>top-2&&low(l)<top+size+2&&Math.abs(project(l).lo-left)<5);
      if(existing.length>1||existing.some(l=>!l.square||Math.abs(dist(px(l.a),px(l.b))-size)>2))return;
      const protectedSpan=(l:WallTrace)=>{
        const span=project(l);
        return span.hi>Math.min(start,end)-2&&span.lo<Math.max(start,end)+2&&
          high(l)>offset-1&&low(l)<top+1;
      };
      if(fixed.some(l=>!existing.includes(l)&&(protectedSpan(l)||
          high(l)>top-1&&low(l)<top+size+1&&project(l).hi>left-1&&project(l).lo<left+size+1)))return;
      if(occupied.some(r=>Math.max(...r.map(along))>Math.min(start,end)-.3&&
        Math.min(...r.map(along))<Math.max(start,end)+1&&Math.min(...r.map(t))<top&&Math.max(...r.map(t))>offset))return;
      // Check the whole short run, including any length missed by the
      // initial wall detector. Snap an overshoot only to a proven corner.
      const corner=prior?(prior.hi+prior.lo)/2:start;
      if([...fixed,...walls].some(l=>l!==lip.line&&l!==prior?.line&&high(l)>offset-2&&low(l)<offset+2&&
        project(l).lo<corner+1&&project(l).hi>far+1))return;
      for(let s=far+1;s<corner-1;s+=.5)
        if(Math.max(ink(s,offset-1),ink(s,offset),ink(s,offset+1))<110)return;
      const bottom=existing.length?low(existing[0])-dist(px(existing[0].a),px(existing[0].b))/2:top;
      const axis=shoulderAxis(ink,far+3,corner-2,offset);
      shoulder.a=returns[1].b=at(far,axis);
      shoulder.b=at(corner,axis);
      if(!existing.length)addPier(column);
      if(prior){
        // The long trace already exists. Split it at the junction, and
        // stop at the column face instead of running through the balcony.
        const p=t(prior.line.a)<t(prior.line.b)?prior.line.a:prior.line.b;
        const wall=at(corner,0);
        changes.set(prior.line,[{a:p,b:wall},{a:wall,b:shoulder.b},{a:shoulder.b,b:at(end,bottom)}]);
        const rear=support[0];
        if(rear.hi>corner+3&&!changes.has(rear.line)){
          const entry=rear.q===rear.line.a?rear.line.b:rear.line.a;
          changes.set(rear.line,[{a:entry,b:wall},{a:wall,b:rear.q}]);
        }
      }else{
        replacement.push({a:shoulder.b,b:at(end,bottom)});
        // Behind a setback the corridor wall can turn away from the
        // bedroom. Never close the open strip between these two lines.
        const rear=support[0],x=rear.hi;
        if(Math.abs(x-start)>3||traces.some(l=>l!==rear&&l.hi>x-2&&l.lo<x+2&&
            low(l.line)<-2&&high(l.line)>-35))return;
        const cap=pillar(ink,x,-41,-27);
        if(!cap||Math.abs(x-cap.left)>1.5||piers.some(l=>Math.abs(project(l).lo-x)<6&&low(l)<0))return;
        const stop=cap.top+cap.size;
        for(let y=-1;y>stop;y-=1)if(ink(x,y)<105)return;
        if(fixed.some(l=>project(l).hi>x-1&&project(l).lo<x+1&&high(l)>stop&&low(l)<0))return;
        addPier(cap);
        replacement.push({a:rear.q,b:at(x,stop)});
      }
    };
    align();
    // A recessed return can stop at the cabinet backing instead of the
    // corridor wall. Only follow the separate, continuous printed line.
    // Do not fill the setback between it and the corridor.
    if(back>=5 && returns.some(r=>t(r.a)>back-.1)){
      let hits=0;
      for(let j=0;j<24;j++){
        const s=near+1+(far-near-2)*(j+.5)/24;
        if(Math.max(ink(s,back-.5),ink(s,back),ink(s,back+.5))>125)hits++;
      }
      if(hits>=22)replacement.push({a:at(near,back),b:at(far,back)});
    }
    changes.set(lip.line,replacement);
    wardrobes.push(q);
  }
  if(!wardrobes.length||wardrobes.length+(level.wardrobes?.length??0)>100||posts.length+(level.posts?.length??0)>200)return;
  const result=walls.flatMap(l=>changes.get(l)??l);
  if(result.length<=512&&[...result,...posts].every(l=>valid(l.a)&&valid(l.b)&&dist(l.a,l.b)>0))
    return {walls:result,wardrobes,...(posts.length?{posts}:{})};
}
