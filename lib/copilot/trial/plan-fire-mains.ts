import {distance,middle,type Path,type View} from './plan-fire-ink-paths';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence,InkRun} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';

type Text=Point&{text:string;h:number;w:number;u:number;v:number};
type Pipe=InkRun&{pen:number};
const length=(p:Pipe)=>distance(p.a,p.b);
function project(p:Pipe,t:Point){
  const u=p.b.x-p.a.x,v=p.b.y-p.a.y;
  const s=Math.max(0,Math.min(1,((t.x-p.a.x)*u+(t.y-p.a.y)*v)/(u*u+v*v)));
  return {x:p.a.x+u*s,y:p.a.y+v*s};
}
const gap=(p:Pipe,t:Point)=>distance(project(p,t),t);
function sample(p:Pipe,f:number){return {x:p.a.x+(p.b.x-p.a.x)*f,y:p.a.y+(p.b.y-p.a.y)*f};}
const same=(a:number,b:number)=>Math.abs(a-b)<.04*a;
const service='Réseau incendie';

// Offset captions may name a main that continues underneath all the text
// masks. A parallel baseline and a unique projection are required. A
// shoulder and leader can also refer to an existing section of the main.
export function sprinklerMains(view:View,paths:Path[],sheet:SheetPixels,tags:Text[],budget:number):InkEvidence|undefined {
  const hints=tags.flatMap(t=>{
    const m=t.text.trim().match(/^(?:(?:NEW|EX|EXISTING|EXIST|RELOCATED)\.?\s+)?(?:[Ø⌀\d"″\s/-]+)?(SPR?|SK|SPRINKLER)\.?(\s+MAIN)?$/i);
    return m&&t.h>2&&t.h<38?[{...t,code:m[1].toUpperCase(),main:!!m[2]}]:[];
  });
  if(hints.length<2||hints.length>100||!paths.length||!sheet.width||!sheet.height)return;
  const h=hints.map(t=>t.h).sort((a,b)=>a-b)[Math.floor(hints.length/2)];
  const sx=sheet.width/view.width,sy=sheet.height/view.height;
  const dark=(x:number,y:number)=>{
    if(x<0||y<0||x>=sheet.width||y>=sheet.height)return false;
    const c=sheet.pixels[y*sheet.width+x];
    return !!(c>>>24)&&(c&255)+(c>>>8&255)+(c>>>16&255)<3*202;
  };
  function visible(p:Point){
    const x=Math.floor(p.x*sx),y=Math.floor(p.y*sy);
    return dark(x,y)||dark(x-1,y)||dark(x+1,y)||dark(x,y-1)||dark(x,y+1);
  }
  function filled(p:Point,r:number){
    const x=p.x*sx,y=p.y*sy;
    let n=0,ink=0;
    for(let i=Math.floor(x-r*sx);i<=x+r*sx;i++)for(let j=Math.floor(y-r*sy);j<=y+r*sy;j++){
      if(((i+.5-x)/sx)**2+((j+.5-y)/sy)**2>r*r*.6)continue;
      n++;if(dark(i,j))ink++;
    }
    return n>1&&ink/n>.74;
  }
  const discs:{at:Point;r:number}[]=[],tees:Point[]=[],pipes:Pipe[]=[],leaders:Path[]=[];
  for(const p of paths){
    const pts=p.pts;
    if(p.oval){
      if(p.elbow){
        // Three cubic arcs around the end of the perpendicular branch.
        // Match their common circumcentre, not the box of a partial arc.
        const [a,b,c,d]=pts,u=b.x-a.x,v=b.y-a.y,x=c.x-a.x,y=c.y-a.y;
        const det=2*(u*y-v*x);
        if(Math.abs(det)<.01)continue;
        const at={x:a.x+((u*u+v*v)*y-(x*x+y*y)*v)/det,y:a.y+((x*x+y*y)*u-(u*u+v*v)*x)/det};
        const r=distance(at,a);
        if(r>h*.1&&r<h*.6&&Math.abs(distance(at,d)-r)<r*.13&&visible(at))tees.push(at);
      }else{
        const at=middle(pts[0],pts[2]),r=distance(at,pts[0]);
        if(r<h*.13||r>h*.62||Math.abs(r-distance(pts[1],at))>r*.14||!filled(at,r))continue;
        if(!discs.some(q=>distance(q.at,at)<r*.2))discs.push({at,r});
      }
      continue;
    }
    if(pts.length===3&&p.width<h*.08)leaders.push(p);
    if(p.width<h*.02||p.width>h*.25||pts.length>5)continue;
    for(let j=1;j<pts.length;j++){
      const a=pts[j-1],b=pts[j];
      if(distance(a,b)<h*.38||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>h*.035)continue;
      const e:Pipe={a,b,service,pen:p.width,group:''};
      if([.1,.28,.5,.72,.90].filter(f=>visible(sample(e,f))).length<3)continue;
      pipes.push(e);
    }
    if(pipes.length>3000||discs.length>650||tees.length>600)return;
  }
  if(discs.length<3||discs.length>650||tees.length>600)return;
  for(const t of hints){
    const aligned=pipes.filter(p=>length(p)>t.h*3&&gap(p,t)<t.h*(t.main?1.05:.24)&&
      Math.abs((p.a.x-p.b.x)*t.v-(p.a.y-p.b.y)*t.u)<length(p)*.02&&
      Math.min(distance(p.a,t),distance(p.b,t))>t.h*.75);
    let at:Point=t,options=aligned;
    if(!options.length&&t.main){
      const leader=leaders.filter(({pts:[a,b,c]})=>Math.abs(c.x-t.x)<t.w/2+t.h*.6&&
        Math.abs(c.y-t.y)<t.h*1.45&&Math.abs(b.x-c.x)>t.h*.3&&Math.abs(b.y-c.y)<t.h*.1&&
        Math.abs(a.x-b.x)<t.h*.1&&Math.abs(a.y-b.y)>t.h);
      if(leader.length===1){
        const [a,b]=leader[0].pts;
        at=a;
        options=pipes.filter(p=>p.pen>leader[0].width*1.2&&gap(p,a)<t.h*.85&&
          Math.abs(project(p,a).x-a.x)<.1*t.h&&(project(p,a).y-a.y)*(b.y-a.y)<0);
      }
    }
    if(options.length!==1)continue;
    const p=options[0];
    (p.tags??=[]).push({x:t.x,y:t.y,code:t.code,target:project(p,at)});
  }
  const trunk=pipes.filter(p=>p.tags?.length).sort((a,b)=>b.tags!.length-a.tags!.length||length(b)-length(a))[0];
  if(!trunk||!trunk.tags||trunk.tags.length<2)return;
  const core=pipes.filter(p=>same(p.pen,trunk.pen));
  if(core.length>850)return;
  for(const t of tees){
    const near=core.filter(p=>Math.min(distance(p.a,t),distance(p.b,t))<h*.34);
    if(near.length!==3||!near.some(p=>gap(p,t)<h*.05))continue;
    if(!near.every(p=>Math.min(Math.abs(p.a.x-t.x),Math.abs(p.a.y-t.y))<h*.04))continue;
    const pivot=near.reduce((a,b)=>gap(a,t)<gap(b,t)?a:b);
    const node=distance(pivot.a,t)<distance(pivot.b,t)?pivot.a:pivot.b;
    if(distance(node,t)>h*.05)continue;
    for(const e of near)if(distance(e.a,node)<distance(e.b,node))e.a=node;else e.b=node;
  }
  const selected=new Set<Pipe>(pipes.filter(p=>p.tags?.length));
  const devices:InkEvidence['devices']=[];
  for(const d of discs){
    const near=core.filter(e=>{
      const port=project(e,d.at),dist=distance(port,d.at);
      if(Math.min(distance(e.a,d.at),distance(e.b,d.at))>=1.15*d.r)return false;
      if(Math.abs((e.a.x-e.b.x)*(port.y-d.at.y)-(e.a.y-e.b.y)*(port.x-d.at.x))>.22*d.r*length(e))return false;
      return dist<.17*d.r||Math.abs(dist-d.r)<.17*d.r;
    });
    const direct=near.filter(e=>gap(e,d.at)<d.r*.17);
    if(direct.length!==1&&near.length!==1)continue;
    const e=direct[0]??near[0];
    const port=project(e,d.at);
    selected.add(e);devices.push({at:d.at,radius:d.r,port,group:'main',label:'Sprinkler'});
  }
  if(devices.length<3)return;
  // A run reaches another only at a physical endpoint, never an X.
  // Keep the feeders of confirmed outlets, not dimension extensions.
  const touch=(a:Pipe,b:Pipe)=>gap(a,b.a)<.39||gap(a,b.b)<.39||gap(b,a.a)<.39||gap(b,a.b)<.39;
  const parent=new Map<Pipe,Pipe>(),queue=[trunk];parent.set(trunk,trunk);
  for(const a of queue)for(const b of core)if(!parent.has(b)&&touch(a,b)){parent.set(b,a);queue.push(b);}
  // Disconnected islands may still connect several directly observed heads.
  // Retain long feeder segments only at physical intersections with a
  // selected drop or a repeated tee. Interior crossings are never joined.
  const seeded=[...selected].filter(e=>same(e.pen,trunk.pen));
  for(const e of core){
    if(length(e)<h*2.5||selected.has(e))continue;
    if(seeded.some(a=>touch(a,e)))selected.add(e);
  }
  for(const p of selected)if(parent.has(p))selected.add(parent.get(p)!);
  if(!devices.some(d=>queue.some(e=>gap(e,d.port!)<.1)))return;
  const runs=[...selected].map(({pen,...p})=>({...p,group:same(pen,trunk.pen)?'main':'existing/'+pen}));
  if(runs.length*330+devices.length*240>budget)return;
  return {runs,devices};
}
