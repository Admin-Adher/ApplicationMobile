import {distance,middle,type Path,type View} from './plan-fire-ink-paths';
import {type Edge,type FireText,projection,gap,near,len,ring,seen,service} from './plan-fire-upright';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';

const samePen=(m:number,n:number)=>Math.abs(m-n)<.06*Math.max(m,n)+.005;
const axial=(a:Point,b:Point)=>Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<.25;
const touches=(a:Edge,b:Edge)=>near(a.a,b)<.28||near(a.b,b)<.28||
  (a.a.x===a.b.x)!==(b.a.x===b.b.x)&&[gap(a,b.a),gap(a,b.b),gap(b,a.a),gap(b,a.b)].some(d=>d<.22);

// An arrow pointing to a dry pipe does not qualify a nearby wet run.
// Follow printed leader shoulders from a service phrase to the first
// visible intersection. No nearest-neighbour propagation across a gap.
function arrowAnchor(code:FireText,leaders:Path[],pipes:Edge[]){
  const matches: {e:Edge;p:Point;score:number}[]=[];
  for(const l of leaders){
    const [tip,elbow,shoulder]=l.pts;
    const h=code.h,u=code.u,v=code.v;
    const dx=shoulder.x-code.x,dy=shoulder.y-code.y;
    const across=Math.abs(dx*v-dy*u)/h,along=Math.abs(dx*u+dy*v)/h;
    if(across>4.5||along<code.w/(2*h)||along>13||Math.abs((shoulder.x-elbow.x)*v-(shoulder.y-elbow.y)*u)>h*.11||
      distance(shoulder,elbow)>h*2.7||distance(shoulder,elbow)<h*.6)continue;
    if((dx*u+dy*v)*((elbow.x-shoulder.x)*u+(elbow.y-shoulder.y)*v)<0)continue;
    const d=distance(tip,elbow);
    if(d<h*3.5)continue;
    const ax=(tip.x-elbow.x)/d,ay=(tip.y-elbow.y)/d;
    const options:{e:Edge;p:Point;offset:number}[]=[];
    for(const e of pipes){
      if(gap(e,tip)>2.7*h||len(e)<4*h)continue;
      const ex=e.b.x-e.a.x,ey=e.b.y-e.a.y,det=ax*ey-ay*ex;
      if(Math.abs(det)<.24*len(e))continue;
      const offset=((e.a.x-tip.x)*ey-(e.a.y-tip.y)*ex)/det;
      if(offset<h*.35||offset>h*2.7)continue;
      const point={x:tip.x+ax*offset,y:tip.y+ay*offset};
      if(gap(e,point)>h*.22)continue;
      options.push({e,p:projection(e,point),offset});
    }
    options.sort((a,b)=>a.offset-b.offset);
    if(!options.length||options.length>1&&options[1].offset-options[0].offset<h*.3)continue;
    matches.push({...options[0],score:across+along*.22});
  }
  matches.sort((a,b)=>a.score-b.score);
  if(matches.length&&(!matches[1]||matches[1].score>matches[0].score+.6))return matches[0];
}

export function preaction(view:View,paths:Path[],sheet:SheetPixels,tags:FireText[],budget:number):InkEvidence|undefined {
  const outlets=tags.filter(t=>t.text==='PA');
  const phrases=tags.filter(t=>t.text==='SPRINKLER'||t.text==='PIPE');
  const services=tags.filter(t=>/^(DRY|WET)$/.test(t.text)&&phrases.some(p=>
    distance(t,p)<t.h*10&&Math.abs((p.x-t.x)*t.v-(p.y-t.y)*t.u)<t.h*.42));
  if(!services.length||services.length>80||outlets.length>300||!sheet.width||!sheet.height)return;
  const h=services.map(t=>t.h).sort((a,b)=>a-b)[Math.floor(services.length/2)];
  if(h<2||h>30)return;
  const discs:{at:Point;r:number;pen:number;label?:FireText}[]=[],leaders:Path[]=[],lines:Edge[]=[];
  for(const p of paths){
    const pts=p.pts;
    if(p.oval){
      const o=ring(p);
      if(!o||o.r<h*.18||o.r>h*.87||!seen(view,sheet,o.at))continue;
      discs.push(o);
    }else if(pts.length<=6){
      if(pts.length===3&&p.width<h*.08&&distance(pts[0],pts[1])>h*3.5)leaders.push(p);
      for(let j=1;j<pts.length;j++){
        const a=pts[j-1],b=pts[j],size=distance(a,b);
        if(size<h*1.1||p.width>h*.25||p.width>0&&p.width<h*.05)continue;
        if(!seen(view,sheet,middle(a,b))&&!seen(view,sheet,a))continue;
        lines.push({a,b,service,group:'',pen:p.width});
      }
    }
    if(discs.length>1200||leaders.length>2400||lines.length>8500)return;
  }
  if(discs.length<2||leaders.length*services.length>120000)return;
  // Establish the drawing's head diameter and pen from repeats in the
  // vicinity of PA. Exclude open rings that do not touch any pipe.
  for(const t of outlets){
    const nearby=discs.filter(o=>distance(o.at,t)<2.1*t.h).sort((a,b)=>distance(t,a.at)-distance(t,b.at));
    if(nearby.length&&(!nearby[1]||distance(t,nearby[1].at)-distance(t,nearby[0].at)>.4*t.h))nearby[0].label=t;
  }
  const voted=new Map<number,number>();
  for(const o of discs)if(o.label)for(const e of lines){
    if(near(o.at,e)>o.r*1.15||len(e)<h*2||e.pen>o.pen*1.2)continue;
    const key=Math.round(e.pen*100);
    voted.set(key,(voted.get(key)??0)+1);
  }
  const vote=[...voted].sort((a,b)=>b[1]-a[1])[0];
  if(!vote||vote[1]<2)return;
  const pipePen=vote[0]/100;
  const supported=(pen:number)=>[...voted].some(([k,n])=>n>=2&&samePen(k/100,pen));
  const pipes=lines.filter(e=>supported(e.pen)||e.pen>pipePen*.55&&e.pen<pipePen*.98&&axial(e.a,e.b));
  if(!pipes.length||pipes.length>1100)return;
  const groups=new Map<Edge,Set<'WET'|'DRY'>>();
  function mark(e:Edge,code:string,t:FireText,point:Point){
    (e.tags??=[]).push({x:t.x,y:t.y,code,target:projection(e,point)});
    if(!groups.has(e))groups.set(e,new Set());
    groups.get(e)!.add(code==='WET'?'WET':'DRY');
  }
  for(const t of services){
    const hit=arrowAnchor(t,leaders,pipes);
    if(hit)mark(hit.e,t.text,t,hit.p);
  }
  const endsAt=new Map<Edge,{at:Point;r:number;port:Point}[]>();
  for(const o of discs){
    const match=pipes.filter(e=>supported(e.pen)&&near(o.at,e)<o.r*1.17);
    if(match.length!==1||!samePen(o.pen,pipePen)&&o.pen<pipePen*.75)continue;
    const e=match[0],port=projection(e,o.at);
    const bend=Math.abs((port.x-o.at.x)*(e.b.y-e.a.y)-(port.y-o.at.y)*(e.b.x-e.a.x))/len(e);
    // A leader can point to a stub meeting the very edge of a symbol.
    // Keep that annotation even when the pipe is too oblique to prove
    // a centreline connection to the symbol.
    if(o.label&&(bend<=.27*o.r||bend<.45*o.r&&Math.abs(near(o.at,e)-o.r)<o.r*.1))mark(e,'PA',o.label,port);
    if(bend>.27*o.r)continue;
    if(!endsAt.has(e))endsAt.set(e,[]);
    endsAt.get(e)!.push({at:o.at,r:o.r,port});
  }
  const result:InkEvidence={runs:[],devices:[]},visited=new Set<Edge>();
  for(const e of groups.keys()){
    if(visited.has(e))continue;
    const set=[e];visited.add(e);
    const labels=new Set<string>();
    for(const a of set){
      for(const tag of groups.get(a)??[])labels.add(tag);
      for(const b of pipes)if(!visited.has(b)&&touches(a,b)){
        visited.add(b);set.push(b);
      }
    }
    if(labels.size!==1||!set.some(a=>endsAt.has(a)||a.tags?.some(t=>t.code==='PA')))continue;
    const group='sprinkler/'+[...labels][0]+'/'+result.runs.length;
    for(const a of set){
      result.runs.push({...a,group});
      for(const d of endsAt.get(a)??[])result.devices.push({at:d.at,radius:d.r,port:d.port,label:'Sprinkler',group});
    }
  }
  if(result.devices.length<2||!result.runs.some(s=>s.tags?.some(t=>t.code==='WET'||t.code==='DRY')))return;
  // A crossed-out ring sits at the old end of a displaced sprinkler.
  // Keep the observed, collinear existing pipes as separate runs when
  // they actually reach its rim. Never claim through-flow at the cross.
  const relocated=discs.filter(o=>result.runs.some(e=>near(o.at,e)<o.r*.16));
  for(const o of relocated){
    const slashes=lines.filter(e=>distance(middle(e.a,e.b),o.at)<o.r*.14&&
      len(e)>o.r*3&&len(e)<o.r*6&&!axial(e.a,e.b));
    if(slashes.length!==2)continue;
    const [a,b]=slashes;
    if(Math.abs((a.a.x-a.b.x)*(b.a.x-b.b.x)+(a.a.y-a.b.y)*(b.a.y-b.b.y))>.15*len(a)*len(b))continue;
    for(const e of pipes){
      if(visited.has(e)||!axial(e.a,e.b)||len(e)<h*2||Math.abs(near(o.at,e)-o.r)>o.r*.11||
        Math.min(Math.abs(e.a.x-o.at.x),Math.abs(e.a.y-o.at.y))>.16*o.r)continue;
      visited.add(e);
      result.runs.push({...e,group:'former/'+result.runs.length});
    }
  }
  if(result.runs.length*410+result.devices.length*230>budget)return;
  return result;
}
