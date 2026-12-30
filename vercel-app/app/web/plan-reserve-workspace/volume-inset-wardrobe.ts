import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// Sample in the door's frame, where positive t runs into the room and
// positive s runs away from the clear opening, on either hand of a door.
function recess(ink:(s:number,t:number)=>number,offset:number){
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

// A short built-in case in a wall recess. A diagonal hatch on its own
// also occurs in shafts, worktops and cladding. Require the returns,
// the cabinet details and the adjacent clear entry independently.
export function insetWardrobes(sheet:SheetPixels,level:VolumeLevel):
  {walls:WallTrace[];wardrobes:Point[][]}|undefined{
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
  const changes=new Map<WallTrace,WallTrace[]>(),wardrobes:Point[][]=[];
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
    const returns=[near,far].map(s=>({a:at(s,0),b:at(s,offset)}));
    if(!q.every(valid)||returns.some(l=>!valid(l.a)||!valid(l.b)))continue;
    changes.set(lip.line,[{a:returns[1].b,b:lip.q},...returns]);
    wardrobes.push(q);
  }
  if(wardrobes.length&&walls.length+2*changes.size<=512&&wardrobes.length+(level.wardrobes?.length??0)<=100)
    return {walls:walls.flatMap(l=>changes.get(l)??l),wardrobes};
}
