import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { SheetGeometry } from './volume-source';
import type { VolumeLevel } from './volume-geometry';

type Mark=Point & {value:number};
type Axis=Point & {label:string};
type Grid={x:Axis[];y:Axis[]};
type Registration={scale:number;offset:Point};

// Only numeric controls and an explicit enlargement caption survive extraction.
// No metric calibration is inferred or persisted from printed dimensions.
export function detailFrame(analysis:PlanAnalysis){
  if(analysis.partial||!Array.isArray(analysis.lines)||analysis.lines.length>3500)return;
  const scales:Mark[]=[],dimensions:Mark[]=[],titles:Point[]=[];
  for(const [x,y,text] of analysis.lines){
    if(!(x>=0&&x<=100&&y>=0&&y<=100)||typeof text!=='string'||text.length>360)return;
    const t=text.trim().toUpperCase();
    if(/^(?:NOT TO SCALE|N\.?T\.?S\.?|SIN ESCALA|SANS [ÉE]CHELLE|HORS [ÉE]CHELLE)$/.test(t))return;
    if(/^(?:VISTA AMPLIADA|PLANTA AMPLIADA|ENLARGED PLAN|VUE AGRANDIE)\b/.test(t))titles.push({x,y});
    const scale=/^(?:ESC(?:ALA)?|[ÉE]CHELLE|SCALE)\s*:?\s*1\s*[:/]\s*([1-9]\d{1,2})$/.exec(t);
    if(scale)scales.push({x,y,value:Number(scale[1])});
    if(/^\d{1,2}[.,]\d{2}$/.test(t))dimensions.push({x,y,value:Number(t.replace(',','.'))});
  }
  if(scales.length!==titles.length+1||scales.length>2||dimensions.length<4||dimensions.length>256)return;
  scales.sort((a,b)=>b.value-a.value);
  const title=titles[0];
  if(title&&(scales[0].value<=scales[1].value||Math.abs(title.x-scales[1].x)>12||
      Math.abs(title.y-scales[1].y)>3))return;
  return {scales,dimensions};
}

function grids(axes:Axis[],count:number):Grid[]|undefined {
  if(axes.length>96)return;
  const groups=new Map<string,Axis[]>();
  for(const a of axes){
    const key=a.label.trim().toUpperCase();
    if(!/^(?:[A-Z]{1,2}['′]?|\d{1,3})$/.test(key)||!(a.x>=0&&a.x<=100&&a.y>=0&&a.y<=100))return;
    const row=groups.get(key)??[];
    // Coincident text painted twice is a single control, not a second view.
    if(!row.some(p=>Math.hypot(p.x-a.x,p.y-a.y)<.008))row.push({...a,label:key});
    groups.set(key,row);
  }
  const views:Grid[]=Array.from({length:count},()=>({x:[],y:[]}));
  for(const [label,row] of groups){
    if(row.length!==count)return;
    row.sort((a,b)=>a.x-b.x);
    row.forEach((p,i)=>views[i][/^\d/.test(label)?'x':'y'].push(p));
  }
  for(const g of views)for(const d of ['x','y'] as const){
    const k=d==='x'?'y':'x',points=g[d].sort((a,b)=>a[d]-b[d]);
    if(points.length<3||points.some((p,i)=>Math.abs(p[k]-points[0][k])>.08||
      (i&&p[d]-points[i-1][d]<.5)))return;
  }
  return views;
}

// All three views must show the same printed dimension string between
// each successive pair. Check the full distance in both directions as well.
function dimensionChain(row:Axis[],d:'x'|'y',marks:Mark[]){
  const k=d==='x'?'y':'x',out:number[]=[];
  for(let i=1;i<row.length;i++){
    const a=row[i-1],b=row[i];
    const found=marks.filter(q=>Math.abs(q[k]-a[k])<5&&
      Math.abs(q[d]-(a[d]+b[d])/2)<Math.min(.5,.2*(b[d]-a[d])));
    if(found.length!==1||found[0].value<=0)return;
    out.push(found[0].value);
  }
  return out;
}

function align(low:Grid,view:Grid,first:Mark[],second:Mark[],aspect:number,strict:boolean):Registration|undefined {
  let total=0,misses=0;
  const ratios={x:0,y:0};
  for(const d of ['x','y'] as const){
    const b=view[d],a=low[d].filter(p=>b.some(q=>p.label===q.label));
    if(a.length!==b.length||a.some((p,i)=>p.label!==b[i].label))return;
    const n=b.length-1,span=a[n][d]-a[0][d],run=b[n][d]-b[0][d];
    const u=dimensionChain(a,d,first),v=dimensionChain(b,d,second);
    if(!u||!v||u.some((x,i)=>x!==v[i])||Math.min(span,run)<10)return;
    const lengths=u.reduce((s,x)=>s+x,0),density=run*(d==='x'?1:aspect)/lengths;
    const scale=span/run;
    if(d==='x')total=density;
    else if(Math.abs(density/total-1)>.006)return;
    let distance=0;
    for(let i=0;i<=n;i++){
      const expected=distance/lengths;
      if(Math.abs((b[i][d]-b[0][d])/run-expected)>.004)return;
      const residual=Math.abs((a[i][d]-a[0][d])-expected*span);
      if(residual>.08&&(strict||residual>.05*span||++misses>1))return;
      distance+=u[i]??0;
    }
    ratios[d]=scale;
  }
  if(Math.abs(ratios.x/ratios.y-1)>.0015)return;
  const scale=(ratios.x+ratios.y)/2,offset={x:0,y:0};
  for(const d of ['x','y'] as const){
    const row=view[d],anchor=low[d].find(p=>p.label===row[0].label)!;
    offset[d]=anchor[d]/scale-row[0][d];
  }
  return {scale,offset};
}

function commonWalls(first:SheetGeometry['registrationWalls'],second:SheetGeometry['registrationWalls'],t:Registration){
  if(!first?.length||!second?.length||first.length>480||second.length>480)return false;
  for(const d of ['x','y'] as const){
    const k=d==='x'?'y':'x';
    const runs=(walls:NonNullable<typeof first>,scale:number,shift:Point)=>walls
      .filter(w=>Math.abs(w.a[d]-w.b[d])<.05)
      .map(w=>({c:((w.a[d]+w.b[d])/2+shift[d])*scale,
        lo:(Math.min(w.a[k],w.b[k])+shift[k])*scale,hi:(Math.max(w.a[k],w.b[k])+shift[k])*scale}));
    const target=runs(second,t.scale,t.offset),seen:number[]=[];
    for(const w of runs(first,1,{x:0,y:0})){
      if(seen.some(c=>Math.abs(c-w.c)<1))continue;
      if(target.some(v=>Math.abs(v.c-w.c)<.225&&Math.min(v.hi,w.hi)-Math.max(v.lo,w.lo)>=6))seen.push(w.c);
    }
    if(seen.length<(d==='x'?3:1))return false;
  }
  return true;
}

export function detailRegistration(lower:SheetGeometry,upper:SheetGeometry):VolumeLevel|undefined{
  const a=lower.level,b=upper.level,l=lower.detail,h=upper.detail;
  if(l?.scales.length!==1||h?.scales.length!==2||l.scales[0].value!==h.scales[0].value||
    a.width!==b.width||a.height!==b.height||!(a.width>0&&a.height>0)||a.metersPerWidth||b.metersPerWidth||
    a.purpose==='ceiling'||b.purpose==='ceiling'||a.footprints?.length!==1||b.footprints?.length!==2||
    !a.structuralWalls?.length||!b.structuralWalls?.length||b.cover||b.bedroomOwners||b.roofPatches?.length)return;
  const primary=grids(lower.axes,1),copies=grids(upper.axes,2);
  if(!primary||!copies)return;
  const [main,zoom]=copies;
  const aspect=a.height/a.width,ref=align(primary[0],main,l.dimensions,h.dimensions,aspect,false);
  const local=align(main,zoom,h.dimensions,h.dimensions,aspect,true);
  if(!ref||!local||Math.abs(ref.scale-1)>.12||local.scale<.45||local.scale>.9||
    Math.abs(local.scale*h.scales[0].value/h.scales[1].value-1)>.002)return;
  const edge=(g:Grid)=>g.x[g.x.length-1].x;
  if(zoom.x[0].x-edge(main)<6)return;
  const mid=(edge(main)+zoom.x[0].x)/2;
  const right=(p:Point)=>p.x>mid;
  const source=upper.registrationWalls;
  if(!source?.length||source.length>480)return;
  const overview=source.filter(w=>!right(w.a)&&!right(w.b));
  const detail=source.filter(w=>right(w.a)&&right(w.b));
  if(!commonWalls(lower.registrationWalls,overview,ref)||!commonWalls(overview,detail,local))return;
  const rings=b.footprints.filter(q=>q.every(right));
  if(rings.length!==1||b.footprints.some(q=>!q.length||q.length>2048||q.some(p=>right(p)!==right(q[0]))))return;
  for(const [i,g] of copies.entries()){
    const mark=h.scales[i],q=b.footprints.find(v=>right(v[0])===!!i)!;
    if(right(mark)!==!!i||Math.abs(mark.x-g.x[0].x)>5||mark.y<g.y[g.y.length-1].y||
      Math.abs(Math.min(...q.map(p=>p.x))-g.x[0].x)>1||
      Math.abs(Math.max(...q.map(p=>p.x))-edge(g))>1||
      Math.abs(Math.min(...q.map(p=>p.y))-g.y[0].y)>2||
      Math.abs(Math.max(...q.map(p=>p.y))-g.y[g.y.length-1].y)>2)return;
  }
  // Restrict only this paired view. Leave all PDF coordinates, edits,
  // annotation targets and the single-sheet geometry untouched.
  if(b.pins.some(p=>!right(p))||b.rooms.some(r=>!right(r)&&(!r.candidate||r.confirmed||r.reference))||
    b.rooms.some(r=>r.polygon?.some(p=>right(p)!==right(r))))return;
  const rooms=b.rooms.filter(right);
  if(!rooms.length||[b.structuralWalls,b.openings,b.doors,b.passages].some(v=>
    v?.some(w=>right(w.a)!==right(w.b))))return;
  const lines=<T extends {a:Point;b:Point}>(v?:T[])=>v?.filter(w=>right(w.a)&&right(w.b));
  if(b.stairRuns?.length&&(b.stairRuns.length!==1||!b.stairRuns[0].arrival||!b.stairRuns[0].fold||
    b.stairs?.length!==1||!b.stairRuns[0].landing?.every(right)||!b.stairRuns[0].fold.lower.every(right)))return;
  const fields=new Set(['footprints','structuralWalls','rooms','doors','passages','openings','pins','heightWarnings','stairRuns']);
  for(const [key,items] of Object.entries(b)){
    if(!Array.isArray(items)||!items.length||fields.has(key))continue;
    if(items.some(item=>{
      const ring=Array.isArray(item)?item:item&&typeof item==='object'&&'ring' in item?item.ring:undefined;
      return !Array.isArray(ring)||!ring.length||!ring.every(right);
    }))return;
  }
  const scale=ref.scale*local.scale;
  const offset={x:ref.offset.x/local.scale+local.offset.x,y:ref.offset.y/local.scale+local.offset.y};
  const walls=lines(b.structuralWalls);
  if(!walls?.length)return;
  return {...b,rooms,structuralWalls:walls,footprints:rings,doors:lines(b.doors),
    passages:lines(b.passages),openings:lines(b.openings),viewScale:scale,offset};
}
