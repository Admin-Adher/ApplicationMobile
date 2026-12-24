import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence,InkRun} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';
import {type Path,type View,distance,middle} from './plan-fire-ink-paths';

type Tag=Point&{text:string;h:number;w:number;u:number;v:number};
type Pipe=InkRun&{width:number};
const project=(s:Pipe,p:Point)=>{
  const x=s.b.x-s.a.x,y=s.b.y-s.a.y;
  const t=Math.max(0,Math.min(1,((p.x-s.a.x)*x+(p.y-s.a.y)*y)/(x*x+y*y)));
  return {x:s.a.x+t*x,y:s.a.y+t*y};
};
const gap=(s:Pipe,p:Point)=>distance(p,project(s,p));
const touches=(a:Pipe,b:Pipe)=>gap(a,b.a)<.5||gap(a,b.b)<.5||gap(b,a.a)<.5||gap(b,a.b)<.5;
const last=(s:Path)=>s.pts[s.pts.length-1];

// On some layerless drawings heads are filled discs. Distinguish these
// from hydraulic references, open elbows and the ring of a pipe leader.
// All coordinates refer to the displayed page, including rotated exports.
export function discSprinklers(view:View,paths:Path[],sheet:SheetPixels,tags:Tag[]):InkEvidence|undefined {
  const hints=tags.filter(t=>/^(?:(?:RELOCATED|NEW)\s+)?\d+(?:-\d+\/\d+)?\s*["″]\s*SPR?\.?(?:\s+(?:DN|UP)\.?)?$/i.test(t.text));
  if(hints.length<2||hints.length>220||!paths.length||!sheet.width||!sheet.height||
    sheet.width*sheet.height!==sheet.pixels.length)return;
  const h=hints.map(x=>x.h).sort((a,b)=>a-b)[Math.floor(hints.length/2)];
  if(!(h>1&&h<50))return;
  const sx=sheet.width/view.width,sy=sheet.height/view.height;
  function ink(p:Point,r:number){
    const x=p.x*sx,y=p.y*sy,rx=r*sx,ry=r*sy;
    let dark=0,n=0;
    for(let i=Math.floor(x-rx);i<=x+rx;i++){
      for(let j=Math.floor(y-ry);j<=y+ry;j++){
        if(i<0||i>=sheet.width||j<0||j>=sheet.height||((i+.5-x)/rx)**2+((j+.5-y)/ry)**2>1)continue;
        const c=sheet.pixels[i+j*sheet.width];n++;
        if(c>>>24&&(c&255)+(c>>>8&255)+(c>>>16&255)<3*156)dark++;
      }
    }
    return n?dark/n:0;
  }
  const rings:{at:Point;r:number;pen:number;elbow:boolean}[]=[];
  for(const p of paths){
    if(!p.oval)continue;
    const at=middle(p.pts[0],p.pts[2]),r=distance(p.pts[0],at);
    if(r<h*.20||r>h*.55||Math.abs(distance(p.pts[1],at)-r)>.06*r)continue;
    if(p.elbow&&distance(middle(p.pts[1],p.pts[3]),at)>.05*r)continue;
    rings.push({at,r,pen:p.width,elbow:!!p.elbow});
  }
  if(rings.length>1200)return;
  const discs=rings.filter(o=>!o.elbow&&o.pen>=.20*o.r&&o.pen<.7*o.r&&
    o.r*Math.min(sx,sy)>1.35&&ink(o.at,o.r*.8)>.80);
  if(discs.length<3||discs.length>350)return;
  const pen=discs.map(o=>o.pen).sort((a,b)=>a-b)[Math.floor(discs.length/2)];
  const pipes:Pipe[]=[],leaders:Path[]=[];
  for(const p of paths){
    if(p.oval)continue;
    if(p.pts.length>=3&&p.pts.length<=4&&p.width<pen*.8)leaders.push(p);
    if(p.width<pen*1.35||p.width>pen*2.15||p.pts.length>5)continue;
    for(let i=1;i<p.pts.length;i++){
      const a=p.pts[i-1],b=p.pts[i];
      if(distance(a,b)<.45*h||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>.08*h)continue;
      if(ink(middle(a,b),Math.max(p.width,1.3/sx))<.14)continue;
      pipes.push({a,b,width:p.width,group:'sprinkler',service:'Réseau incendie'});
    }
  }
  if(pipes.length>800||leaders.length>4500)return;
  for(const t of hints){
    // A leader must terminate at the text baseline. Its other end either
    // touches a ring on the pipe or points to a three-quarter-turn elbow.
    const candidates=leaders.filter(l=>{
      const dx=last(l).x-t.x,dy=last(l).y-t.y;
      return Math.abs(dx*t.v-dy*t.u)<.75*t.h&&Math.abs(Math.abs(dx*t.u+dy*t.v)-t.w/2)<.82*t.h;
    });
    if(candidates.length!==1)continue;
    const [a,b]=candidates[0].pts,elbow=/\b(?:UP|DN)\b/i.test(t.text);
    const match=rings.filter(o=>{
      if(elbow!==o.elbow)return false;
      if(!elbow)return o.pen<pen*.8&&Math.abs(distance(o.at,a)-o.r)<o.r*.22;
      const len=distance(a,b),dx=(a.x-b.x)/len,dy=(a.y-b.y)/len;
      const u=o.at.x-a.x,v=o.at.y-a.y;
      return u*dx+v*dy>o.r&&u*dx+v*dy<4*o.r&&Math.abs(u*dy-v*dx)<.95*o.r;
    });
    if(match.length!==1)continue;
    const ring=match[0],edges=pipes.filter(e=>gap(e,ring.at)<.24*ring.r&&
      (!elbow||Math.min(distance(e.a,ring.at),distance(e.b,ring.at))<.24*ring.r));
    if(edges.length!==1)continue;
    const pipe=edges[0],offset=t.w*t.text.search(/\d/)/(2*t.text.length);
    const mark={x:t.x+t.u*offset,y:t.y+t.v*offset,code:/SPR/i.test(t.text)?'SPR':'SP',target:project(pipe,ring.at)};
    (pipe.tags??=[]).push(mark);
  }
  const result:InkEvidence={runs:[],devices:[]},seen=new Set<Pipe>();
  for(const e of pipes){
    if(seen.has(e))continue;
    const set=[e];seen.add(e);
    for(const s of set)for(const other of pipes)if(!seen.has(other)&&touches(s,other)){
      seen.add(other);set.push(other);
    }
    if(!set.some(p=>p.tags?.length))continue;
    const heads:InkEvidence['devices']=[];
    for(const o of discs){
      const on=set.filter(p=>gap(p,o.at)<1.12*o.r);
      if(on.length!==1)continue;
      const s=on[0],port=project(s,o.at);
      const u=s.a.x-s.b.x,v=s.a.y-s.b.y;
      if(Math.abs((o.at.x-port.x)*v-(o.at.y-port.y)*u)>o.r*.27*distance(s.a,s.b))continue;
      heads.push({at:o.at,port,radius:o.r,label:'Sprinkler',group:s.group});
    }
    if(heads.length<2||set.length<3)continue;
    result.runs.push(...set.map(({width,...s})=>s));
    result.devices.push(...heads);
  }
  return result.runs.length?result:undefined;
}
