import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom,type VolumeLevel } from './volume-geometry';

const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const distance=(a:Point,b:Point)=>Math.hypot(b.x-a.x,b.y-a.y);
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// Fit the outer edge facing clear floor. The two wells and taps interrupt
// the other edges. Ignore isolated hatch strokes crossing the front lip.
function lip(ink:(s:number,t:number)=>number){
  const marks:Point[]=[];
  for(let x=-16;x<=16;x++)for(let y=7.5;y>=4;y-=.25){
    if(ink(x,y)<170&&ink(x,y+.25)>=170&&ink(x,y+1)>185&&ink(x,y+2)>185){
      marks.push({x,y:y+.125});break;
    }
  }
  let points=marks,slope=0;
  for(let pass=0;pass<2;pass++){
    if(points.length<26)return;
    const n=points.length,x=points.reduce((s,p)=>s+p.x,0)/n,y=points.reduce((s,p)=>s+p.y,0)/n;
    slope=points.reduce((s,p)=>s+(p.x-x)*(p.y-y),0)/points.reduce((s,p)=>s+(p.x-x)**2,0);
    points=marks.filter(p=>Math.abs(p.y-y-(p.x-x)*slope)<.75);
  }
  if(points.length>=26&&Math.abs(slope)<.055)return slope;
}

export function alignBasinPairs(sheet:SheetPixels,level:VolumeLevel):Point[][]{
  const {pixels,width:w,height:h}=sheet;
  const sinks=level.basins??[],walls=level.structuralWalls??[],tops=level.insetCounters??[];
  const doors=[level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,
    level.sideAccess,level.openings,level.sliders].flatMap(a=>a??[]);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||Math.max(w,h)>2400||
     w*h>4e6||pixels.length!==w*h||sinks.length<2||sinks.length>96||!walls.length||walls.length>512||
     doors.length>512||tops.length>48||[...sinks,...tops].some(q=>q.length!==4||!q.every(valid))||
     [...walls,...doors].some(l=>!valid(l.a)||!valid(l.b)))return sinks;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const frames=sinks.map((q,i)=>{
    if(tops.some(top=>insideRoom(mid(q[0],q[2]),top)))return;
    const [a,b,c,d]=q.map(px),width=distance(a,b),depth=distance(a,d);
    if(width<10||width>14||depth<6||depth>10)return;
    return {i,width,depth,center:mid(a,c),u:(d.x-a.x)/depth,v:(d.y-a.y)/depth};
  }).filter(f=>!!f);
  const mates=frames.map(p=>frames.filter(q=>{
    const dx=q.center.x-p.center.x,dy=q.center.y-p.center.y;
    const gap=Math.abs(dy*p.u-dx*p.v);
    return gap>16&&gap<24&&Math.abs(dx*p.u+dy*p.v)<1.55&&p.u*q.u+p.v*q.v>.999;
  }));
  const lines=[...walls,...doors].map(l=>({a:px(l.a),b:px(l.b)}));
  const result=sinks.slice();
  for(const [i,p] of frames.entries()){
    const [q]=mates[i];
    if(mates[i].length!==1||q.i<p.i)continue;
    const other=mates[frames.indexOf(q)];
    if(other.length!==1||other[0]!==p)continue;
    const m=mid(p.center,q.center),{u,v}=p;
    const x=(r:Point)=>(r.y-m.y)*u-(r.x-m.x)*v;
    const y=(r:Point)=>(r.x-m.x)*u+(r.y-m.y)*v;
    // A repeat audit must not refit an already shared axis on a different
    // pixel sampling phase and accumulate a new subpixel displacement.
    if(Math.abs(y(p.center))<1e-6&&Math.abs(q.u*v-q.v*u)<1e-6)continue;
    const half=Math.abs(x(p.center))+4;
    if(lines.some(({a,b})=>Math.min(x(a),x(b))<half&&Math.max(x(a),x(b))> -half&&
       Math.min(y(a),y(b))<4.6&&Math.max(y(a),y(b))> -4.6))continue;
    const back=lines.slice(0,walls.length).filter(({a,b})=>{
      if(Math.min(x(a),x(b))>1-half||Math.max(x(a),x(b))<half-1)return false;
      const k=(y(b)-y(a))/(x(b)-x(a)),offset=y(a)-k*x(a);
      return Math.abs(k)<.06&&offset<=-6&&offset>=-17;
    });
    if(back.length!==1)continue;
    const {a,b}=back[0],wall=(y(b)-y(a))/(x(b)-x(a));
    const slope=lip((s,t)=>{
      const x=Math.floor(m.x-s*v+t*u),y=Math.floor(m.y+s*u+t*v);
      if(x<0||y<0||x>=w||y>=h)return 255;
      const c=pixels[y*w+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    });
    if(slope===undefined||Math.abs(slope-wall)>.06)continue;
    // At subpixel differences prefer the long wall. A locally rotated
    // counter can have a better measured angle than the global wall vote.
    const axial=Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<.1;
    const k=axial&&Math.abs(wall)<.014&&Math.abs(slope-wall)<.014?wall:slope;
    const norm=Math.hypot(1,k),nx=(u+k*v)/norm,ny=(v-k*u)/norm;
    // Move both centres equally and oppositely, by at most half a pixel
    // plus the quantisation tolerance. Do not straighten staggered basins.
    const delta=(p.center.x-m.x)*nx+(p.center.y-m.y)*ny;
    if(Math.abs(delta)>.55||Math.abs(delta)+Math.abs(k)<1e-6)continue;
    const pair=[p,q].map((r,index)=>{
      const shift=index?delta:-delta;
      const at=(s:number,t:number)=>({
        x:(r.center.x+nx*(shift+t*r.depth/2)-ny*s*r.width/2)*100/w,
        y:(r.center.y+ny*(shift+t*r.depth/2)+nx*s*r.width/2)*100/h,
      });
      return [at(-1,-1),at(1,-1),at(1,1),at(-1,1)];
    });
    if(pair.some(r=>!r.every(valid)))continue;
    result[p.i]=pair[0];result[q.i]=pair[1];
  }
  return result.every((q,i)=>q===sinks[i])?sinks:result;
}
