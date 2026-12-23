import {distance} from './geometry.js';

// Close a measured path by adding one real segment. A polygon already
// carries an implicit last side, so its vertex list remains unchanged.
export function isLoop(points){
  return points.length>=4&&distance(points[0],points.at(-1))<1e-7;
}
export function canClose(variant,pts){
  if(!['path','polygon'].includes(variant)||pts.length<3||isLoop(pts)||
      variant==='path'&&pts.length>=1000)return false;
  const a=pts[0],b=pts[1];
  return distance(a,b)>1e-7&&pts.some(p=>distance(p,a)>1e-7&&distance(p,b)>1e-7);
}
export function closedShape(variant,pts){
  return canClose(variant,pts)&&variant==='path'?[...pts,{...pts[0]}]:pts.slice();
}
export function linkEnds(points,index){
  if(index===0)points[points.length-1]={...points[0]};
  else if(index===points.length-1)points[0]={...points[index]};
}

// Use both paper axes and the local frame of the first edge. Retain one
// guide per direction, even when many vertices share the same alignment.
export function guidesFor(points,p,tolerance){
  const axes=[{x:1,y:0},{x:0,y:1}];
  if(points.length>=2){
    const [a,b]=points,len=distance(a,b);
    if(len>1e-7){
      const x=(b.x-a.x)/len,y=(b.y-a.y)/len;
      if(Math.abs(x*y)>.001)axes.push({x,y},{x:-y,y:x});
    }
  }
  const lines=[];
  for(const u of axes){
    let best=null,margin=tolerance;
    for(const a of points){
      const dx=p.x-a.x,dy=p.y-a.y;
      const offset=dx*u.y-dy*u.x;
      if(Math.abs(offset)>margin||Math.hypot(dx,dy)<2*tolerance)continue;
      margin=Math.abs(offset);
      best={a,b:{x:p.x-offset*u.y,y:p.y+offset*u.x},gap:margin};
    }
    if(best)lines.push(best);
  }
  return lines.sort((a,b)=>a.gap-b.gap);
}
