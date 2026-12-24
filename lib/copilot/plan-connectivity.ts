import type { PlanAnalysis,PlanFeature,Point } from './plan-intelligence';
import type { Junction,Port } from './plan-technical-contacts';
import type { Detection, Run } from './plan-technical-network';

// Relations are local reading aids. Keep each feature, its own measured
// polyline and its review history intact. No implied direction of flow.
export type Connection={type:'transition'|'branch'|'junction'|'equipment';from:string;to:string;path:Point[]};
type Page={width:number;height:number};
type Edge={a:Point;b:Point;id:string;layer:string;label:string};
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const cross=(a:Point,b:Point)=>a.x*b.y-a.y*b.x;
const sub=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const length=(p:Point)=>Math.hypot(p.x,p.y);
const unit=(p:Point)=>({x:p.x/length(p),y:p.y/length(p)});
const inside=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const tag=(p:Point)=>p.x+','+p.y;
const same=(a:Edge,b:{layer:string;label:string})=>a.label===b.label&&a.layer===b.layer;

// Fit on 140k synthetic pairs of printed dots and intersecting segments.
// Both errors are measured in units of dot radius. Parallel strokes, an
// unmarked crossing or a different service cannot reach this classifier.
function centered(a:Edge,b:Edge,mark:Point,radius:number){
  const u=sub(a.b,a.a),v=sub(b.b,b.a),w=sub(b.a,a.a);
  const det=cross(u,v),m=length(u),n=length(v);
  if(!det||Math.abs(det)<.26*m*n)return false;
  const s=cross(w,v)/det,t=cross(w,u)/det;
  const point={x:a.a.x+s*u.x,y:a.a.y+s*u.y};
  const gap=Math.max(0,-s*m,(s-1)*m,-t*n,(t-1)*n)/radius;
  const offset=dist(point,mark)/radius;
  return offset<.16&&gap<.05&&10.167677-58.606592*offset-106.679355*gap>4;
}

export function layerConnections(view:Page,runs:Run[],ids:Map<Detection,string>,marks:Junction[],ports:Port[]){
  const out:Connection[]=[],extent=Math.max(view.width,view.height);
  if(!(extent>0)||!runs.length)return out;
  const local=(p:Point)=>({x:p.x*view.width/extent,y:p.y*view.height/extent});
  const edges:Edge[]=[],ends=new Map<string,Edge[]>();
  function end(p:Point,q:Point,e:Edge){
    const key=tag(p),list=ends.get(key)??[];
    list.push({...e,a:p,b:q});ends.set(key,list);
  }
  for(const run of runs){
    // A fitted centreline or dash pattern is not proof of a physical port.
    // Mixed-temperature layers cannot establish same-service junctions.
    if(run.derived||run.label==='Eau sanitaire')continue;
    const id=ids.get(run);
    if(!id)continue;
    const points=run.polygon;
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i],edge={a,b,id,label:run.label,layer:run.layer};
      edges.push({...edge,a:local(a),b:local(b)});
      if(i===1)end(a,b,edge);
      if(i===points.length-1)end(b,a,edge);
    }
  }
  const pairs=new Set<string>();
  function connect(type:Connection['type'],from:string,to:string,p:Point){
    const key=JSON.stringify([[from,to].sort(),tag(p)]);
    if(from===to||pairs.has(key)||out.length>=500)return;
    pairs.add(key);
    out.push({type,from,to,path:[{x:p.x,y:p.y}]});
  }
  // An equipment marker is a terminal, never a shortcut between ports.
  const occupied=new Set<string>();
  for(const port of ports.slice(0,1000)){
    const id=ids.get(port.equipment);
    if(!id)continue;
    const key=tag(port),matches=ends.get(key)?.filter(e=>same(e,port));
    if(matches?.length!==1)continue;
    connect('equipment',matches[0].id,id,port);
    occupied.add(key);
  }
  // Only an explicit filled mark may connect two through lines.
  // Keep the search bounded on dense architectural drawings.
  for(const mark of marks.slice(0,Math.min(600,2_000_000/Math.max(1,edges.length)))){
    const r=mark.radius;
    if(!(r>0&&r<1)||occupied.has(tag(mark)))continue;
    const p=local(mark),near:Edge[]=[];
    for(const e of edges){
      if(!same(e,mark))continue;
      const d=sub(e.b,e.a),l=dot(d,d);
      if(!l)continue;
      const s=Math.max(0,Math.min(1,dot(sub(p,e.a),d)/l));
      if(dist(p,{x:e.a.x+s*d.x,y:e.a.y+s*d.y})<.4*r)near.push(e);
      if(near.length>4)break;
    }
    const idsHere=new Set(near.map(e=>e.id));
    if(near.length<2||near.length>4||idsHere.size!==near.length)continue;
    if(!near.every(e=>near.some(v=>v!==e&&centered(e,v,p,r))))continue;
    for(let i=0;i<near.length;i++)for(let j=i+1;j<near.length;j++)
      connect('junction',near[i].id,near[j].id,mark);
    for(const e of near)for(const t of [e.a,e.b])if(dist(t,p)<r*.4)
      occupied.add(tag({x:Math.round(t.x*extent/view.width*1e5)/1e5,y:Math.round(t.y*extent/view.height*1e5)/1e5}));
  }
  // A tee without a dot needs exactly three coincident end points, a
  // straight-through pair and a transverse third leg. Never snap a gap.
  for(const [key,list] of ends){
    if(occupied.has(key)||list.length!==3||!list.every(e=>same(e,list[0]))||new Set(list.map(e=>e.id)).size!==3)continue;
    const dir=list.map(e=>unit(sub(local(e.b),local(e.a))));
    const straight=dir.findIndex((a,i)=>dot(a,dir[(i+1)%3])<-.99996&&Math.abs(dot(a,dir[(i+2)%3]))<.035);
    if(straight<0)continue;
    for(let i=0;i<3;i++)connect('branch',list[i].id,list[(i+1)%3].id,list[i].a);
  }
  return out;
}

export function retainConnections(sheet:PlanAnalysis,links:Connection[],remaining:number){
  if(!links.length||remaining<60)return;
  const index=new Map(sheet.features.map(t=>[t.id,t]));
  const encoder=new TextEncoder(),valid:Connection[]=[];
  for(const c of links){
    const a=index.get(c.from),b=index.get(c.to);
    if(a?.kind!=='network'||!a.polygon||a===b||!b||!c.path.length||c.path.length>32||
      !c.path.every(inside)||(c.type==='equipment'?b.kind!=='equipment':b.kind!=='network'||!b.polygon))continue;
    const n=encoder.encode(JSON.stringify(c)).length+1;
    if(n>remaining-45||valid.length>=300)break;
    remaining-=n;valid.push(c);
  }
  if(valid.length){sheet.zones??=[];sheet.connections=valid;}
}

export type Adjacent={item:PlanFeature;link:Connection;caption:string;via?:Point[][]};
export function neighbours(sheet:PlanAnalysis|undefined,current:PlanFeature[],selected:PlanFeature|undefined,lang:string):Adjacent[]{
  if(!selected||!sheet?.connections?.length||!['equipment','network'].includes(selected.kind))return [];
  // A corrected location or name invalidates the geometric interpretation.
  const alive=new Map(current.map(t=>[t.id,t]));
  const unchanged=new Map<string,PlanFeature>();
  for(const f of sheet.features){
    const t=alive.get(f.id);
    if(t&&!t.reference&&!t.candidate&&t.kind===f.kind&&t.label===f.label&&t.x===f.x&&t.y===f.y&&
      (t.polygon===f.polygon||JSON.stringify(t.polygon)===JSON.stringify(f.polygon)))unchanged.set(f.id,t);
  }
  if(!unchanged.has(selected.id))return [];
  const labels={
    transition:['Changement de section','Size change','Cambio de sección'],
    equipment:['Raccord','Connection','Conexión'],
    branch:['Dérivation probable','Possible branch','Posible derivación'],
    junction:['Jonction marquée','Marked junction','Unión marcada'],
  };
  const out:Adjacent[]=[];
  for(const link of sheet.connections){
    const id=link.from===selected.id?link.to:link.to===selected.id?link.from:undefined;
    const item=id&&unchanged.get(id);
    if(!item||out.some(t=>t.item.id===id))continue;
    const text=labels[link.type][lang==='en'?1:lang==='es'?2:0];
    const label=sheet.ink&&link.type==='junction'
      ? ['Continuité probable','Possible continuation','Continuidad probable'][lang==='en'?1:lang==='es'?2:0] : text;
    out.push({item,link,caption:label+' · '+item.label});
  }
  if(sheet.ink?.length&&selected.kind==='network'){
    for(const result of terminalPaths(sheet,unchanged,selected.id,lang)){
      if(!out.some(t=>t.item.id===result.item.id))out.push(result);
    }
  }
  for(const row of out)if(out.some(other=>other!==row&&other.item.label===row.item.label))
    row.caption+=' · '+row.item.x.toFixed(1)+' %, '+row.item.y.toFixed(1)+' %';
  return out;
}

// A printed callout anchors a run, not the direction of flow. A route
// terminates at the first device. It cannot enter another service through
// the second port of a shared fixture, even if both use the same symbol.
function terminalPaths(sheet:PlanAnalysis,active:Map<string,PlanFeature>,start:string,lang:string):Adjacent[]{
  const results:Adjacent[]=[];
  const edges=new Map<string,Connection[]>();
  for(const link of sheet.connections??[]){
    if(!active.has(link.from)||!active.has(link.to)||!link.path.length)continue;
    for(const id of [link.from,link.to]){
      if(!edges.has(id))edges.set(id,[]);
      edges.get(id)!.push(link);
    }
  }
  const queue=[start],seen=new Map<string,Point[][]>([[start,[]]]);
  const entry=new Map<string,Point>();
  for(const id of queue){
    const from=entry.get(id),legs=seen.get(id)!;
    if(legs.length>=40)continue;
    for(const link of edges.get(id)??[]){
      const forward=link.from===id,other=forward?link.to:link.from;
      if(seen.has(other))continue;
      const item=active.get(other);
      if(!item)continue;
      const points=forward?link.path:[...link.path].reverse();
      const next=[...legs];
      // Clip an intermediate straight pipe to its two actual ports.
      // Never replace an elbow with a diagonal across the drawing.
      if(from){
        const poly=active.get(id)?.polygon;
        if(!poly||poly.length!==2)continue;
        if(dist(from,points[0])>1e-6)next.push([from,points[0]]);
      }
      if(points.length>1)next.push(points);
      if(item.kind==='equipment'&&link.type==='equipment'&&forward){
        if(!from||!next.length||results.some(t=>t.item.id===item.id))continue;
        const caption=['Parcours possible vers','Possible path to','Posible recorrido hacia'][lang==='en'?1:lang==='es'?2:0]+' '+item.label;
        results.push({item,caption,link,via:next});
      }else if(item.kind==='network'&&link.type!=='equipment'){
        seen.set(other,next);entry.set(other,points[points.length-1]);queue.push(other);
      }
    }
  }
  return results;
}

// The connection graph is bounded at intake. Draw a shared leg once, while
// keeping the full itinerary and every accessible terminal in the list.
export function distinctLegs(connections:Adjacent[]){
  const seen=new Set<string>();
  return connections.map(row=>!row.via?row:{...row,via:row.via.filter(leg=>{
    const key=leg.map(p=>p.x+','+p.y).join(' ');
    if(seen.has(key))return false;
    seen.add(key);return true;
  })});
}
