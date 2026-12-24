import {ductTails,flexAxis,serviceGeometry} from './plan-service-geometry';
import type { PlanFeature, Point } from './plan-intelligence';

type Stroke = {pairedOnly?:boolean;duct?:boolean;strip?:boolean;a:Point;b:Point;layer:string;label:string};
type Size = {width:number;height:number};
export type Run = {derived?:boolean;layer:string;kind:'network';label:string;polygon:Point[]}&Point;
const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const fixed=(x:number)=>Math.round(x*1e5)/1e5;
const vertex=(p:Point)=>fixed(p.x)+','+fixed(p.y);

// Fit on 120,000 synthetic pairs of rounded elbows and unrelated ends.
// The logit is a rejection test for near-coincident PDF coordinates, not
// evidence of a physical connection. Exact endpoints need no extrapolation.
function join(gap:number,short:number,cosine:number){
  if(gap===0)return true;
  const fraction=100*gap/short;
  if(gap>.0025||fraction>=1.5)return false;
  const angle=Math.acos(Math.min(1,Math.abs(cosine)))*180/Math.PI;
  const error=Math.abs(angle-45*Math.round(angle/45));
  return 4.800111-2.148359*500*gap+.000067*fraction-4.889751*error>4.0;
}

// Reconstruct runs, never a connection across a crossing or another layer.
// Each stroke has two ports. A degree-three junction ends all incoming runs.
export function technicalRuns(view:Size,strokes:Stroke[]):Run[]{
  const extent=Math.max(view.width,view.height);
  if(!(extent>0&&Number.isFinite(extent))||!strokes.length)return [];
  const sx=view.width/extent,sy=view.height/extent;
  const len=(a:Point,b:Point)=>Math.hypot((a.x-b.x)*sx,(a.y-b.y)*sy);
  const runs:Run[]=[];
  const outlined=new Map<string,Stroke[]>();
  const layers=new Map<string,Stroke[]>();
  for(const s of strokes.slice(0,20000)){
    if(!s.layer||!s.label||!valid(s.a)||!valid(s.b)||len(s.a,s.b)<.008)continue;
    if(s.duct){
      if(!outlined.has(s.layer))outlined.set(s.layer,[]);
      outlined.get(s.layer)!.push(s);
    }
    const key=JSON.stringify([s.layer,s.label,!!s.strip,!!s.duct]);
    if(!layers.has(key))layers.set(key,[]);
    layers.get(key)!.push(s);
  }
  for(const group of layers.values()){
    const {lines,paths}=group[0].strip||group[0].duct?{lines:group,paths:[]}:serviceGeometry(group,sx,sy);
    function emit(route:Point[],derived:boolean){
      for(let offset=0;offset<route.length-1;offset+=127){
        const polygon=route.slice(offset,offset+128).map(p=>({x:fixed(p.x),y:fixed(p.y)}));
        const mid=Math.floor(polygon.length/2),a=polygon[mid-1],b=polygon[mid];
        runs.push({...(derived?{derived:true}:{}),layer:group[0].layer,kind:'network',label:group[0].label,x:fixed((a.x+b.x)/2),y:fixed((a.y+b.y)/2),polygon});
      }
    }
    if(group[0].duct){
      for(const row of group)emit([row.a,row.b],true);
      continue;
    }
    const ends=new Set<string>();
    for(const path of paths){
      emit(path,true);
      if(group[0].label!=='Gaine de ventilation'){
        ends.add(vertex(path[0]));ends.add(vertex(path[path.length-1]));
      }
    }
    if(group[0].pairedOnly)continue;
    const faces=outlined.get(group[0].layer)??[];
    const tails=!group[0].strip&&faces.length>=3&&group[0].label==='Gaine de ventilation'
      ? ductTails(lines,faces,sx,sy) : undefined;
    const points:Point[]=[],seen=new Set<string>(),supported=new Set<Point>();
    for(const line of lines){
      const {a,b}=line;
      if(tails?.has(line)){supported.add(a);supported.add(b);}
      const id=[vertex(a),vertex(b)].sort().join('/');
      if(seen.has(id))continue;
      seen.add(id);
      points.push(a,b);
    }
    const grid=new Map<string,number[]>(),next=new Int32Array(points.length).fill(-1);
    const cell=(x:number,y:number)=>x+','+y;
    const gx=(p:Point)=>Math.floor(p.x*sx/.003),gy=(p:Point)=>Math.floor(p.y*sy/.003);
    points.forEach((p,i)=>{
      const key=cell(gx(p),gy(p));
      if(!grid.has(key))grid.set(key,[]);
      grid.get(key)!.push(i);
    });
    for(let i=0;i<points.length;i++){
      const p=points[i],x=gx(p),y=gy(p);
      let candidate=-1;
      search:for(let u=x-1;u<=x+1;u++)for(let v=y-1;v<=y+1;v++){
        const entries=grid.get(cell(u,v));
        if(!entries)continue;
        if(entries.length>16){candidate=-1;break search;}
        for(const j of entries){
          if(j===i||len(p,points[j])>.0025)continue;
          if(candidate!==-1){candidate=-1;break search;}
          candidate=j;
        }
      }
      if(candidate<0)continue;
      const q=points[candidate],a=points[i^1],b=points[candidate^1];
      const l=len(a,p),r=len(b,q);
      const cosine=((a.x-p.x)*(b.x-q.x)*sx*sx+(a.y-p.y)*(b.y-q.y)*sy*sy)/(l*r);
      if(cosine<.82&&join(len(p,q),Math.min(l,r),cosine))next[i]=candidate;
    }
    const used=new Uint8Array(points.length);
    const connected=(i:number)=>next[i]>=0&&next[next[i]]===i;
    for(let start=0;start<points.length;start++){
      if(connected(start)||used[start])continue;
      const route=[points[start]];
      let total=0,i=start;
      while(!used[i]){
        used[i]=used[i^1]=1;
        const to=points[i^1];
        total+=len(points[i],to);
        route.push(to);
        if(!connected(i^1))break;
        i=next[i^1];
      }
      // A verified filled strip has its own aspect ratio constraint.
      // A repeated dash sequence can have a short printed elbow at
      // either end. Keep the elbow even when the dashes were grouped.
      const attached=ends.has(vertex(route[0]))||ends.has(vertex(route[route.length-1]));
      const minimum=group[0].strip||attached ? .18 : group[0].label==='Eau sanitaire' ? .3 : .65;
      if(total<minimum||len(route[0],route[route.length-1])<.07)continue;
      const flex=group[0].label==='Gaine de ventilation'&&flexAxis(route,sx,sy);
      // On an outline-based sheet the isolated lines tend to be
      // diagonals of symbols or airflow arrows, not duct centre lines.
      if(tails&&!flex&&!(route.length===2&&supported.has(route[0])&&supported.has(route[1])))continue;
      emit(flex||route,!!flex);
    }
  }
  return runs;
}

export type Detection=Pick<PlanFeature,'x'|'y'|'label'|'kind'|'polygon'>;
export function addTechnicalFeatures(features:PlanFeature[],candidates:Detection[],available:number,assigned?:Map<Detection,string>){
  const ids=new Set(features.map(f=>f.id));
  const encoder=new TextEncoder();
  for(const candidate of candidates){
    if(features.length>=600||available<48)return true;
    const {x,y,label,kind}=candidate;
    if(!valid(candidate)||!label||label.length>140||/[\x00-\x1f]/.test(label))continue;
    if(kind!=='network'&&kind!=='equipment')continue;
    const nearby=features.filter(f=>f.kind===kind&&f.label===label&&Math.hypot(f.x-x,f.y-y)<.018);
    // Two perpendicular runs can have the same midpoint and service.
    // Preserve each path without turning that coincidence into a link.
    if(nearby.length&&(!candidate.polygon||nearby.some(f=>!f.polygon||
        JSON.stringify(f.polygon)===JSON.stringify(candidate.polygon))))continue;
    const polygon=kind==='network'?candidate.polygon:undefined;
    if(polygon&&(!(polygon.length>=2&&polygon.length<=128)||!polygon.every(valid)))continue;
    // Different services can share the same midpoint on a composite plan.
    let key=0;
    for(const c of label)key=(Math.imul(31,key)+c.charCodeAt(0))>>>0;
    let id='tech-'+kind[0]+Math.round(x*10000).toString(36)+'-'+Math.round(y*10000).toString(36)+'-'+key.toString(36);
    if(ids.has(id)&&polygon){
      let suffix=0;
      for(const c of JSON.stringify(polygon))suffix=(Math.imul(31,suffix)+c.charCodeAt(0))>>>0;
      id+='-'+suffix.toString(36);
    }
    if(ids.has(id))continue;
    const f:PlanFeature={id,x,y,label,kind,...(polygon?{polygon}:{})};
    const bytes=encoder.encode(JSON.stringify(f)).length+1;
    if(bytes>available)return true;
    ids.add(id);features.push(f);assigned?.set(candidate,id);available-=bytes;
  }
  return false;
}

export function technicalHint(feature:PlanFeature,lang:string){
  if(feature.candidate||feature.reference||feature.confirmed)return;
  const text=(fr:string,en:string,es:string)=>lang==='en'?en:lang==='es'?es:fr;
  if(feature.kind==='network'){
    return feature.polygon?.length
      ? text('Tronçon repéré. Vérifiez les raccordements et la suite du tracé sur le plan.',
        'Segment located. Check its connections and continuation on the plan.',
        'Tramo localizado. Compruebe sus conexiones y su continuidad en el plano.')
      : text('Repère seul. Le parcours du réseau reste à vérifier.',
        'Label only. The network route still needs verification.',
        'Solo referencia. Falta comprobar el recorrido de la red.');
  }
  if(feature.kind==='equipment'&&feature.id.startsWith('tech-')){
    return text('Symbole repéré sur un calque du PDF. Vérifiez sa fonction dans la légende.',
      'Symbol found on a PDF layer. Check its function in the legend.',
      'Símbolo localizado en una capa del PDF. Compruebe su función en la leyenda.');
  }
}
