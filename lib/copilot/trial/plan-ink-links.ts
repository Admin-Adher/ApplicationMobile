import {addTechnicalFeatures,type Detection} from './plan-technical-network';
import type {Connection} from '../plan-connectivity';
import type {InkEvidence,InkMark,InkRun} from '../plan-ink-types';
import type {PlanAnalysis,PlanFeature,Point} from '../plan-intelligence';

type Entry=InkRun&{id:string};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const centre=(p:Point,q:Point)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
const round=(v:number)=>Math.round(v*1e5)/1e5;
const bytes=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v)).length;
const epsilon=.6;
function foot(p:Point,{a,b}:InkRun){
  const u=b.x-a.x,v=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*u+(p.y-a.y)*v)/(u*u+v*v)));
  return {x:a.x+t*u,y:a.y+t*v};
}
function endpoints(s:InkRun,p:Point){
  return Math.min(distance(s.a,p),distance(s.b,p))<=epsilon;
}
function cosine(a:InkRun,b:InkRun){
  return ((a.b.x-a.a.x)*(b.b.x-b.a.x)+(a.b.y-a.a.y)*(b.b.y-b.a.y))/
    (distance(a.a,a.b)*distance(b.a,b.b));
}
const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
export function attachInk(sheet:PlanAnalysis,e:InkEvidence,links:Connection[],remaining:number){
  const {width:w,height:h}=sheet;
  if(!w||!h||!e.runs.length||e.runs.length>500||e.devices.length>300||remaining<400)return;
  const pct=(p:Point)=>({x:round(100*p.x/w),y:round(100*p.y/h)});
  const toPDF=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const candidates:Detection[]=[],assigned=new Map<Detection,string>();
  const network=new Map<InkRun,Detection>(),records=new Map<InkRun,InkMark[]>();
  const upgrades=new Map<Detection,PlanFeature>();
  for(const s of e.runs){
    if(!s.group||!s.service||distance(s.a,s.b)<1.3||!valid(pct(s.a))||!valid(pct(s.b)))continue;
    const marks:InkMark[]=[];
    for(const t of s.tags??(s.code&&s.tag?[{...s.tag,code:s.code}]:[])){
      if(!/^[A-Z]{2,8}$/.test(t.code)||!valid(pct(t))||marks.length>=12)continue;
      const at=foot(t.target??t,s);
      if(t.target&&distance(t.target,at)>1)continue;
      marks.push({id:'',code:t.code,service:s.service,...pct(t),target:pct(at)});
    }
    const candidate:Detection={kind:'network',label:s.service,...pct(centre(s.a,s.b)),polygon:[pct(s.a),pct(s.b)]};
    const former=sheet.features.filter(f=>f.kind==='network'&&marks.some(m=>distance(toPDF(m),toPDF(f))<.2));
    if(former.some(f=>f.reference||f.confirmed||f.polygon))continue;
    // Several separate size notes can refer to the same uninterrupted run.
    // Preserve all printed sizes; the run carries only the common service.
    if(former.length>1&&marks.length<2)continue;
    if(former.length===1)upgrades.set(candidate,former[0]);
    else candidates.push(candidate);
    network.set(s,candidate);records.set(s,marks);
  }
  // Compute one fixture with distinct service ports when two leaders point
  // to the same annotated sink. A fixture is never a graph shortcut.
  const devices=new Map<InkEvidence['devices'][number],Detection>();
  for(const t of e.devices){
    if(!valid(pct(t.at)))continue;
    const group=t.fixture?e.devices.filter(d=>d.fixture===t.fixture&&d.label===t.label&&distance(d.at,t.at)<35):[t];
    const found=group.map(d=>devices.get(d)).find(Boolean);
    if(found){devices.set(t,found);continue}
    const at=group.length===2&&group[0].group!==group[1].group?centre(group[0].at,group[1].at):t.at;
    const d:Detection={kind:'equipment',label:t.label,...pct(at)};
    devices.set(t,d);candidates.push(d);
  }
  // Do not partially attach a dense sheet or create links with missing endpoints.
  const staged=sheet.features.slice();
  if(addTechnicalFeatures(staged,candidates,remaining,assigned))return;
  for(const [d,f]of upgrades)assigned.set(d,f.id);
  const added=staged.slice(sheet.features.length);
  const marks:InkMark[]=[],active:Entry[]=[];
  for(const [s,d]of network){
    const id=assigned.get(d);if(!id)continue;
    active.push({...s,id});
    for(const m of records.get(s)??[])marks.push({...m,id});
  }
  if(!active.length||!marks.length||bytes(added)+bytes(marks)+100+
    [...upgrades.keys()].reduce((sum,d)=>sum+bytes(d.polygon)+16,0)>remaining)return;
  const seen=new Set<string>(),stagedLinks:Connection[]=[];
  function link(type:Connection['type'],a:string,b:string,p:Point){
    const key=[a,b].sort().join('|');if(a===b||seen.has(key))return;
    seen.add(key);stagedLinks.push({type,from:a,to:b,path:[pct(p)]});
  }
  const byGroup=new Map<string,Entry[]>();
  for(const a of active){
    if(!byGroup.has(a.group))byGroup.set(a.group,[]);
    byGroup.get(a.group)!.push(a);
  }
  for(const group of byGroup.values())for(const s of group){
    for(const p of [s.a,s.b]){
      const matches=group.filter(t=>t!==s&&distance(p,foot(p,t))<=epsilon);
      if(!matches.length||matches.length>2||matches.some(t=>t.service!==s.service))continue;
      if(matches.length===1){
        const t=matches[0];
        const atEnd=endpoints(t,p);
        if(!atEnd&&Math.abs(cosine(s,t))>.045)continue;
        if(atEnd&&Math.abs(cosine(s,t))>.999){
          const a=distance(s.a,p)>epsilon?s.a:s.b,b=distance(t.a,p)>epsilon?t.a:t.b;
          if(distance(a,b)<distance(a,p)+distance(b,p)-epsilon)continue;
        }
        link(atEnd?'junction':'branch',s.id,t.id,foot(p,t));
      }else if(!endpoints(matches[0],p)||!endpoints(matches[1],p)){
        // Two separate, explicitly labelled branches on opposing sides
        // of a continuous riser, or an explicitly marked four-port fitting.
        // An ordinary crossing never creates a connection.
        const through=matches.filter(t=>!endpoints(t,p));
        const other=matches.find(t=>endpoints(t,p));
        if(through.length===1&&other&&(s.tags?.length&&other.tags?.length&&through[0].tags?.length||
          through[0].fittings?.some(q=>distance(q,p)<.08))&&
          Math.abs(cosine(s,other))>.999&&Math.abs(cosine(s,through[0]))<.02&&
          distance(p,foot(p,through[0]))<.09&&distance(p,foot(p,other))<.09)
          link('branch',s.id,through[0].id,p);
      }else if(matches.every(t=>endpoints(t,p))){
        const angles=[cosine(s,matches[0]),cosine(s,matches[1]),cosine(matches[0],matches[1])].map(Math.abs).sort((a,b)=>a-b);
        const common=matches.every(t=>Math.min(distance(t.a,p),distance(t.b,p))<.055);
        if(angles[1]<(common ? .2 : .04)&&angles[2]>(common ? .98 : .999))for(const t of matches)link('branch',s.id,t.id,p);
      }
    }
  }
  for(const [t,d]of devices){
    const id=assigned.get(d);if(!id)continue;
    const port=t.port??t.at;
    if(distance(t.at,port)>(t.radius&&t.radius>0&&t.radius<=12 ? t.radius*1.12 : 1))continue;
    const near=(byGroup.get(t.group)??[]).filter(s=>distance(port,foot(port,s))<=epsilon);
    if(near.length===1){
      const s=near[0];
      if(t.radius&&distance(t.at,port)>1){
        const d=distance(s.a,s.b);
        const offset=Math.abs((s.b.x-s.a.x)*(t.at.y-port.y)-(s.b.y-s.a.y)*(t.at.x-port.x))/d;
        if(!endpoints(s,port)||offset>t.radius*.3)continue;
      }
      link('equipment',s.id,id,port);
    }
    else if(near.length===2&&near.every(s=>endpoints(s,port))&&seen.has(near.map(n=>n.id).sort().join('|')))
      link('equipment',near[0].id,id,port);
  }
  for(const [d,f]of upgrades)f.polygon=d.polygon;
  sheet.features.push(...added);
  sheet.zones??=[];
  (sheet.ink??=[]).push(...marks);
  links.push(...stagedLinks);
}

export function codeFor(sheet:PlanAnalysis|undefined,item:PlanFeature){
  if(!sheet?.ink?.length||item.confirmed||item.reference||item.candidate)return '';
  return [...new Set(sheet.ink.filter(m=>m.id===item.id).map(m=>m.code))].join(' / ');
}
export function findCode<T extends PlanFeature>(sheet:PlanAnalysis|undefined,items:T[],query:string){
  const token=query.trim().toUpperCase().replace(/\./g,'');
  if(!sheet?.ink?.some(t=>t.code===token))return;
  return items.filter(t=>codeFor(sheet,t).split(' / ').includes(token)||t.label.toUpperCase().split(/[ ,]+/)[0]===token);
}
