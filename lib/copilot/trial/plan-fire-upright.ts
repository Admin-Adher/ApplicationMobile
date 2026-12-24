import {distance,middle,type Path,type View} from './plan-fire-ink-paths';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence,InkRun} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';

export type FireText=Point&{text:string;h:number;w:number;u:number;v:number};
export type Edge=InkRun&{pen:number};
export const service='Réseau incendie';
export const len=(e:Edge)=>distance(e.a,e.b);
export const near=(p:Point,e:InkRun)=>Math.min(distance(e.a,p),distance(e.b,p));
export function projection(e:Edge,p:Point){
  const u=e.b.x-e.a.x,v=e.b.y-e.a.y;
  const f=Math.min(1,Math.max(0,((p.x-e.a.x)*u+(p.y-e.a.y)*v)/(u*u+v*v)));
  return {x:e.a.x+f*u,y:e.a.y+f*v};
}
export const gap=(e:Edge,p:Point)=>distance(p,projection(e,p));
export function seen(view:View,s:SheetPixels,t:Point){
  const x=Math.floor(t.x*s.width/view.width),y=Math.floor(t.y*s.height/view.height);
  for(let j=Math.max(0,y-1);j<=Math.min(y+1,s.height-1);j++){
    for(let i=Math.max(0,x-1);i<=Math.min(x+1,s.width-1);i++){
      const c=s.pixels[j*s.width+i];
      if(c>>>24&&(c&255)+(c>>>8&255)+(c>>>16&255)<3*181)return true;
    }
  }
  return false;
}
export function ring(p:Path){
  if(!p.oval||p.elbow)return;
  const at=middle(p.pts[0],p.pts[2]),r=distance(at,p.pts[0]);
  if(r<.6||r>20||Math.abs(distance(at,p.pts[1])-r)>r*.08)return;
  return {at,r,pen:p.width};
}
const upright=(e:Edge)=>Math.abs(e.b.x-e.a.x)<.15;

// A pair of concentric rings on a branch is an outlet. A separate, numbered
// circle does not become an outlet, even if it is close to the same branch.
export function uprightSprinklers(view:View,paths:Path[],sheet:SheetPixels,tags:FireText[],budget:number):InkEvidence|undefined {
  const hints=tags.filter(t=>/^S(?:P|PR|K)\.?$/i.test(t.text)&&t.h>2&&t.h<30);
  if(hints.length<3||hints.length>350||!sheet.width||!sheet.height)return;
  const h=hints.map(t=>t.h).sort((a,b)=>a-b)[Math.floor(hints.length/2)];
  const circles=paths.flatMap(p=>ring(p)??[]).filter(o=>o.r<h*1.35);
  if(circles.length<6||circles.length>1800)return;
  const heads=circles.filter(o=>o.r>h*.25&&o.r<h*.75&&circles.some(i=>i.r/o.r>.18&&i.r/o.r<.52&&
    distance(o.at,i.at)<o.r*.12&&Math.abs(o.pen-i.pen)<.09)&&seen(view,sheet,o.at));
  if(heads.length<3||heads.length>280)return;
  const pipes:Edge[]=[];
  for(const p of paths){
    if(p.oval||p.pts.length>10||p.width>h*.4)continue;
    for(let j=1;j<p.pts.length;j++){
      const a=p.pts[j-1],b=p.pts[j];
      if(distance(a,b)<h*.7||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>.12)continue;
      pipes.push({a,b,service,group:'upright',pen:p.width});
    }
    if(pipes.length>2600)return;
  }
  for(const t of hints){
    const hits=pipes.filter(e=>gap(e,t)<t.h*.2&&near(t,e)>t.h*.6&&
      Math.abs((e.a.x-e.b.x)*t.v-(e.a.y-e.b.y)*t.u)<len(e)*.02);
    if(hits.length!==1)continue;
    (hits[0].tags??=[]).push({x:t.x,y:t.y,code:t.text.toUpperCase().replace(/\./g,'')});
  }
  const main=pipes.filter(e=>e.tags?.length).sort((a,b)=>len(b)-len(a))[0];
  if(!main)return;
  const runs=pipes.filter(e=>Math.abs(e.pen-main.pen)<.065);
  if(runs.length>500||runs.filter(e=>e.tags?.length).length<3)return;
  const devices:InkEvidence['devices']=[];
  const selected=new Set(runs.filter(e=>e.tags?.length));
  for(const o of heads){
    const hits=runs.filter(e=>gap(e,o.at)<o.r*.13||Math.abs(near(o.at,e)-o.r)<o.r*.13&&
      Math.abs((e.a.x-e.b.x)*(e.a.y-o.at.y)-(e.a.y-e.b.y)*(e.a.x-o.at.x))<o.r*len(e)*.2);
    if(hits.length!==1)continue;
    selected.add(hits[0]);
    devices.push({at:o.at,radius:o.r,port:projection(hits[0],o.at),group:'upright',label:'Sprinkler'});
  }
  if(devices.length<3)return;
  // Include short elbows between observed segments, without walking into
  // open, unmarked dimensions beyond an outlet.
  for(const e of runs)if(!selected.has(e)&&[e.a,e.b].every(p=>[...selected].some(a=>gap(a,p)<.36)))selected.add(e);
  const numbers=tags.filter(t=>/^\d{1,4}$/.test(t.text));
  if(numbers.length>900)return;
  const nodes=circles.filter(o=>o.r>h*.45&&Math.abs(o.pen-main.pen)<.065&&
    numbers.some(t=>distance(o.at,t)<o.r*.44)&&!heads.includes(o));
  // Infer a takeoff only at a recurring hydraulic reference, never from
  // overlapping strokes alone. Split a labelled feed at the reference.
  const cuts=new Map<Edge,Point[]>();
  if(nodes.length>=3)for(const e of selected){
    if(!e.tags?.length)continue;
    for(const f of selected){
      if(upright(e)===upright(f)||!f.tags?.length)continue;
      const p=upright(e)?{x:e.a.x,y:f.a.y}:{x:f.a.x,y:e.a.y};
      if(gap(e,p)>.15||gap(f,p)>.15||near(p,e)<.6||near(p,f)<.6)continue;
      const refs=nodes.filter(t=>distance(p,t.at)<2.4*t.r&&distance(p,t.at)>t.r);
      if(refs.length!==1||heads.some(t=>distance(t.at,p)<2*t.r))continue;
      const target=near(p,e)<h*2?e:near(p,f)<h*2?f:upright(e)?e:f;
      if(e!==target)continue;
      if(!cuts.has(e))cuts.set(e,[]);
      cuts.get(e)!.push(p);
    }
  }
  const result:InkRun[]=[];
  for(const e of selected){
    const split=cuts.get(e);
    if(!split?.length){result.push(e);continue;}
    const points=[e.a,...split.sort((a,b)=>distance(a,e.a)-distance(b,e.a)),e.b];
    const parts=points.slice(1).map((b,j)=>({...e,a:points[j],b}));
    for(const p of parts)p.tags=e.tags?.filter(t=>gap(p,t)<h*.2);
    if(parts.some(p=>!p.tags?.length&&len(p)>h*2)){result.push(e);continue;}
    for(const p of parts)if(p.tags?.length||heads.some(o=>gap(p,o.at)<o.r))result.push(p);
  }
  return result.length*400+devices.length*230<budget?{runs:result,devices}:undefined;
}
