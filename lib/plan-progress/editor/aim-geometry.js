import {distance,orientedRectangle,polygonArea} from './geometry.js';

// Coordinates and tolerances are in the SVG viewBox. Only preview values use
// the sheet's calibration. Never round a vertex to the displayed precision.
const EPS=1e-8;
const clamp=(v,max)=>Math.min(max,Math.max(0,v));
const bound=(p,b)=>({x:clamp(p.x,b.width),y:clamp(p.y,b.height)});
const inside=(p,b)=>p.x>=-EPS&&p.y>=-EPS&&p.x<=b.width+EPS&&p.y<=b.height+EPS;

function axis(a,b){
  const d=distance(a,b);
  return d>EPS?{x:(b.x-a.x)/d,y:(b.y-a.y)/d}:null;
}

// Limit the distance along the chosen guide, not each screen coordinate.
// This keeps a rotated square orthogonal all the way to the sheet edge.
function project(origin,target,u,bounds){
  const length=(target.x-origin.x)*u.x+(target.y-origin.y)*u.y;
  const dx=length*u.x,dy=length*u.y;
  const factor=Math.min(1,
    dx===0?1:((dx>0?bounds.width:0)-origin.x)/dx,
    dy===0?1:((dy>0?bounds.height:0)-origin.y)/dy);
  return bound({x:origin.x+dx*factor,y:origin.y+dy*factor},bounds);
}

/** points contains the existing vertices up to, but excluding, the target. */
export function snapAim(points,point,alignment,tolerance,bounds){
  const origin=points.at(-1),target=bound(point,bounds),free={point:target,guide:''};
  if(!origin||!['auto','square'].includes(alignment)||distance(origin,target)<EPS)return free;
  const square=alignment==='square';
  const first=square&&points.length>=2?axis(points[0],points[1]):null;
  const u=first||{x:1,y:0};
  const guides=[u,{x:-u.y,y:u.x}];
  if(!square&&points.length>=2){
    const previous=axis(points.at(-2),origin);
    if(previous)guides.push({x:-previous.y,y:previous.x});
  }
  let best=free,minimum=Infinity;
  for(const [i,direction] of guides.entries()){
    const p=project(origin,target,direction,bounds),gap=distance(target,p);
    if(gap>=minimum||(!square&&gap>tolerance)||distance(p,origin)<EPS)continue;
    const guide=Math.abs(direction.y)<EPS?'Horizontal':Math.abs(direction.x)<EPS?'Vertical':i===0?'Parallèle':'90°';
    best={point:p,guide};
    minimum=gap;
  }
  return best;
}

/** An exact dimension must never be silently shortened at the paper edge. */
export function exactAim(points,point,length,bounds){
  const origin=points.at(-1);
  if(!origin||!Number.isFinite(length)||length<=0||!Number.isFinite(point.x)||!Number.isFinite(point.y))return null;
  const u=axis(origin,point)||{x:1,y:0};
  const p={x:origin.x+u.x*length,y:origin.y+u.y*length};
  return inside(p,bounds)?bound(p,bounds):null;
}

/** points includes the current target. shape is the outline actually drawn. */
export function aimPreview(mode,variant,points,scale){
  const area=mode==='area',n=points.length;
  let shape=points;
  if(area&&variant==='rectangle'&&n>=2){
    const a=points[0],b=points.at(-1);
    shape=[a,{x:b.x,y:a.y},b,{x:a.x,y:b.y}];
  }else if(area&&variant==='rotated'&&n>=3){
    shape=orientedRectangle(points);
  }
  if(n<2||!Number.isFinite(scale)||scale<=0)return {segment:null,total:null,shape};
  const segment=(area&&variant==='rotated'&&n===3
    ?distance(shape[1],shape[2])
    :distance(points.at(-2),points.at(-1)))*scale;
  const total=area
    ?(shape.length<3?null:polygonArea(shape)*scale*scale)
    :points.slice(1).reduce((sum,p,i)=>sum+distance(points[i],p),0)*scale;
  return {segment,total,shape};
}
