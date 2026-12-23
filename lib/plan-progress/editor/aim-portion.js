import {distance} from './geometry.js';
import {projectOnPath,splitPathRanges} from './mep-calculations.js';

/**
 * Touch aiming uses distance along the installed route, including elbows.
 * The ordinary tap handler's endpoint magnet would swallow small adjustments.
 * Keep each precise point's station so an exact length can cross the same
 * coordinates twice without jumping back to the first branch of the path.
 */
export function createAimPortion({points,scale,getHits,setHits,hint,canFinish,finish,cancel}){
  const offsets=[0],stations=new WeakMap();
  for(let i=1;i<points.length;i++)offsets.push(offsets[i-1]+distance(points[i-1],points[i]));
  const length=offsets.at(-1),total=Number.isFinite(scale)&&scale>0&&length>0?length*scale:null;
  function remember(hit){
    stations.set(hit.point,hit);
    return hit;
  }
  function hitAt(point){
    return stations.get(point)||remember(projectOnPath(points,point));
  }
  function at(fraction){
    if(!Number.isFinite(fraction)||fraction< -1e-10||fraction>1+1e-10||!length)return null;
    fraction=Math.max(0,Math.min(1,fraction));
    const d=fraction*length;
    let i=1;
    while(i<points.length-1&&offsets[i]<d)i++;
    const a=points[i-1],b=points[i],t=(d-offsets[i-1])/(offsets[i]-offsets[i-1]||1);
    const point={x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
    return remember({point,fraction,distance:0}).point;
  }
  function preview(point,index=-1){
    const hits=getHits().slice();
    if(index>=0&&index<hits.length)hits[index]=hitAt(point);
    else if(hits.length<2)hits.push(hitAt(point));
    if(hits.length<2)return {segment:null,total,shape:[hits[0].point]};
    const [a,b]=hits,span=b.fraction-a.fraction;
    const section=splitPathRanges(points,[[a.fraction,b.fraction]]).find(r=>r.executed);
    const shape=section?.points||[a.point,b.point];
    if(span<0&&section)shape.reverse();
    return {shape,segment:total===null?null:Math.abs(span)*total,total};
  }
  function exact(point,meters,index=-1){
    const hits=getHits(),origin=hits[index===0?1:0];
    if(!origin||!total||!Number.isFinite(meters)||meters<=0)return null;
    const delta=hitAt(point).fraction-origin.fraction;
    const sign=Math.sign(delta)||(origin.fraction===1?-1:1);
    return at(origin.fraction+sign*meters/total);
  }
  return {
    points:()=>getHits().map(hit=>remember(hit).point),
    start:()=>at(0),
    project:point=>hitAt(point).point,
    preview,exact,
    step:(point,meters)=>total&&Number.isFinite(meters)?at(hitAt(point).fraction+meters/total):null,
    place(point,index=-1){
      const hits=getHits().slice(),next=hitAt(point);
      if(!length||!Number.isFinite(next.distance))return false;
      if(index>=0&&index<hits.length)hits[index]=next;
      else if(index===-1&&hits.length<2)hits.push(next);
      else return false;
      return setHits(hits);
    },
    undo:()=>setHits(getHits().slice(0,-1)),
    hint,canFinish,finish,cancel,
  };
}
