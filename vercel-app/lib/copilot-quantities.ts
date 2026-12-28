import type { Input, Lang, Result, Source } from '../../lib/copilot/contracts';
import { comparisonFeatures, contains, type PlanFeature, type PlanMemory, type Point } from '../../lib/copilot/plan-intelligence';
import { fold } from '../../lib/copilot/retrieval';
import { say } from './copilot-evidence';

type Measurement = {
  room:string; shape:'rectangle'|'irregular'; longSpanM:number; shortSpanM:number;
  areaM2:number; perimeterM:number; reviewed:boolean;
};
type Output = {direct?:Result;facts?:Record<string,unknown>};
const equal=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y;
const cross=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const finite=(p:Point)=>Number.isFinite(p?.x)&&p.x>=0&&p.x<=100&&Number.isFinite(p?.y)&&p.y>=0&&p.y<=100;
const round=(n:number)=>Math.round(n*100)/100;

function intersect(a:Point,b:Point,c:Point,d:Point) {
  const overlap=(a:number,b:number,c:number,d:number)=>Math.max(Math.min(a,b),Math.min(c,d))<=Math.min(Math.max(a,b),Math.max(c,d));
  return overlap(a.x,b.x,c.x,d.x)&&overlap(a.y,b.y,c.y,d.y)&&
    cross(a,b,c)*cross(a,b,d)<=0&&cross(c,d,a)*cross(c,d,b)<=0;
}

// A simple closed ring may include a final copy of its first point, but
// never a spike, self-intersection, repeated corner or detached label.
function ring(f:PlanFeature) {
  const raw=f.polygon;
  if(!raw||raw.length<3||raw.length>128||!raw.every(finite)||!finite(f))return;
  const p=equal(raw[0],raw[raw.length-1])?raw.slice(0,-1):raw;
  const n=p.length;
  if(n<3||!contains(f,p))return;
  for(let i=0;i<n;i++){
    const a=p[i],b=p[(i+1)%n],c=p[(i+2)%n];
    if(equal(a,b)||(!cross(a,b,c)&&(a.x-b.x)*(c.x-b.x)+(a.y-b.y)*(c.y-b.y)>0))return;
    for(let j=i+2;j<n;j++){
      if(i===0&&j===n-1)continue;
      if(intersect(a,b,p[j],p[(j+1)%n]))return;
    }
  }
  return p;
}

// The minimum-area enclosing rectangle is parallel to an edge of the
// convex hull. Rotate in metric space, not in the page's percentage grid.
function envelope(points:Point[]) {
  const sorted=[...points].sort((a,b)=>a.x-b.x||a.y-b.y);
  const half=(rows:Point[])=>{
    const out:Point[]=[];
    for(const p of rows){
      while(out.length>1&&cross(out[out.length-2],out[out.length-1],p)<=0)out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const hull=[...half(sorted),...half(sorted.reverse())];
  let area=Infinity,long=0,short=0;
  for(let i=0;i<hull.length;i++){
    const a=hull[i],b=hull[(i+1)%hull.length];
    const x=b.x-a.x,y=b.y-a.y,len=Math.hypot(x,y);
    const span=(dx:number,dy:number)=>{
      const projected=hull.map(p=>(p.x*dx+p.y*dy)/len);
      return Math.max(...projected)-Math.min(...projected);
    };
    const u=span(x,y),v=span(-y,x);
    if(u*v<area){area=u*v;long=Math.max(u,v);short=Math.min(u,v);}
  }
  return {area,long,short};
}

function measure(f:PlanFeature,sx:number,sy:number) {
  const polygon=ring(f);
  if(!polygon)return;
  const p=polygon.map(v=>({x:(v.x-polygon[0].x)*sx,y:(v.y-polygon[0].y)*sy}));
  let doubleArea=0,perimeter=0;
  for(let i=0;i<p.length;i++){
    const a=p[i],b=p[(i+1)%p.length];
    doubleArea+=a.x*b.y-a.y*b.x;
    perimeter+=Math.hypot(a.x-b.x,a.y-b.y);
  }
  const area=Math.abs(doubleArea)/2;
  const box=envelope(p);
  if(![area,perimeter,box.long,box.short].every(v=>v>0&&Number.isSafeInteger(Math.round(v*100))&&round(v)>0))return;
  const rectangular=Math.abs(box.area-area)<=area*1e-8;
  return {shape:rectangular?'rectangle' as const:'irregular' as const,longSpanM:round(box.long),
    shortSpanM:round(box.short),areaM2:round(area),perimeterM:round(perimeter)};
}

// Send only recognized architectural labels and their printed code. A
// number from a reserve, a sheet reference or a free-form note is not a room.
function identify(f:PlanFeature,lang:Lang){
  if(f.kind!=='room'||f.reference||(!f.confirmed&&(f.inferred||f.candidate||f.learned)))return;
  const text=f.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
  const match=text.match(/^(CHAMBRE|BEDROOM|GUEST\s*ROOM|HABITACION|DORMITORIO|CUARTO|ROOM|PIECE|ESTANCIA)\b\s*(?:N[°º]|NO\.?|#|NUMERO|NUMBER)?\s*((?:[A-Z]-?)?\d{1,5}[A-Z]?(?:[-.]\d{1,4}[A-Z]?)?)?$/);
  if(!match)return;
  const generic=['ROOM','PIECE','ESTANCIA'].includes(match[1]);
  const name=generic?say(lang,'Pièce','Room','Estancia'):say(lang,'Chambre','Bedroom','Habitación');
  const code=match[2]||'';
  return {code,generic,room:code?name+' '+code:name};
}

// Parse only a number attached to a room word (or its explicit list).
// Page indexes, scale ratios, material sizes, prices and issue IDs are not
// room identifiers, even when they are also valid labels on the drawing.
function requestedRooms(question:string){
  const text=question.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
    .replace(/\b(?:PAGES?|PAGINAS?|SHEETS?|P\.)\s*(?:N[°º]|#)?\s*\d+(?:\s*(?:SUR|OF|DE|\/)\s*\d+)?\b/g,' ')
    .replace(/\b1\s*[:/]\s*\d+\b/g,' ');
  const ids=new Set<string>();
  const anchor=/\b(?:CHAMBRES?|BEDROOMS?|GUEST\s*ROOMS?|HABITACION(?:ES)?|DORMITORIOS?|CUARTOS?|ROOMS?|PIECES?|ESTANCIAS?)\b/g;
  for(const word of text.matchAll(anchor)){
    let tail=text.slice(word.index!+word[0].length);
    for(let i=0;i<32;i++){
      const code=tail.match(/^\s*[:#]?\s*(?:N[°º]|NOS?\.?|NUMEROS?|NUMBERS?|#)?\s*((?:[A-Z]-?)?\d{1,5}[A-Z]?(?:[-.]\d{1,4}[A-Z]?)?)\b(?!\s*(?:M[²³23]?\b|MM\b|CM\b|METRES?\b|FT\b|SQ\b|[×X]\s*\d|%|€|\$))/);
      if(!code)break;
      ids.add(code[1]);
      tail=tail.slice(code[0].length);
      const next=tail.match(/^\s*(?:[,;\/&]|\b(?:ET|AND|Y)\b)\s*(?:(?:LA|LE|THE)\s+)?/);
      if(!next)break;
      tail=tail.slice(next[0].length);
    }
  }
  return ids;
}

const roomWords=/\b(chambres?|bedrooms?|guest rooms?|habitacion(?:es)?|dormitorios?|cuartos?|rooms?|pieces?|estancias?)\b/;
const measures=/\b(dimensions?|longueurs?|largeurs?|aires?|superficies?|surfaces?|perimetres?|mesures?|mesurent?|cotes?|tailles?|metres carres|m2|sizes?|areas?|widths?|lengths?|perimeters?|measurements?|how (?:big|large|wide|long)|dimensiones|dimension|medidas?|largo|ancho|perimetros?|cuanto miden?)\b/;
// A measurement is useful evidence for a trade question, but it does not
// answer a request for a quote, wall finish, opening, volume or compliance.
const composite=/\b(murs?|parois?|cloisons?|hauteurs?|plafonds?|portes?|fenetres?|salles?|bains?|douches?|terrasses?|wc|materiaux|materiels?|quantites?|isolants?|isolation|enduits?|revetements?|parquets?|papier peint|beton|dalles?|carreaux|materia(?:ls?|les)|coatings?|flooring|baldosas?|azulejos?|peintures?|plinthes?|carrelages?|devis|prix|cout|budget|volume|m3|normes?|conformite|habitable|utile|nettes?|totale?s?|cumulee?s?|cumul|somme|moyenne|plus (?:grande?|petite?)|difference|comparer|walls?|height|doors?|windows?|bathrooms?|tiles?|paint|cost|average|sum|biggest|smallest|paredes?|muros?|alturas?|puertas?|ventanas?|banos?|pintura|precio|promedio|total|reserves?|issues?|incidencias?|echelle|scale|escala)\b/;

function response(rooms:Measurement[],source:Source,page:number,lang:Lang):Result {
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  const fmt=(n:number)=>n.toLocaleString(lang,{minimumFractionDigits:2,maximumFractionDigits:2});
  const lines=rooms.map(r=>{
    const span=r.shape==='rectangle'?'':t('encombrement ','bounding box ','envolvente ');
    return r.room+' · '+span+fmt(r.longSpanM)+' × '+fmt(r.shortSpanM)+' m · '+fmt(r.areaM2)+' m² · '+
      t('périmètre ','perimeter ','perímetro ')+fmt(r.perimeterM)+' m';
  });
  const title=t('Estimations sur les contours étalonnés de la page ','Estimates from calibrated outlines on page ',
    'Estimaciones a partir de los contornos calibrados de la página ')+page;
  if(rooms.some(r=>r.shape==='irregular'))lines.push(t(
    'Pour les pièces irrégulières, l’encombrement correspond au rectangle qui entoure le contour. Les longueurs utiles peuvent être plus courtes.',
    'For irregular rooms the bounding box encloses the outline. Usable lengths can be shorter.',
    'En espacios irregulares, la envolvente rodea el contorno. Las longitudes útiles pueden ser menores.'));
  const warning=t('Vérifier les cotes sur place avant exécution.','Check dimensions on site before work.','Verificar las medidas en obra antes de ejecutar.');
  return {mode:'rules',reliability:'review',sources:[{...source,page}],text:[title,...lines].join('\n'),warning};
}

export function planQuantities(input:Input,memory:PlanMemory,source:Source):Output {
  const {analysis:a,lang}=input,scale=memory.metersPerWidth,page=input.page??1;
  if(input.task!=='plan'||source.kind!=='plan'||input.planId!==source.id||(source.page!=null&&source.page!==page)||
     !a||!Number.isFinite(a.width)||!Number.isFinite(a.height)||a.width<=0||a.height<=0||
     !scale||!Number.isFinite(scale)||scale<=0)return {};
  const q=fold((input.question??'').replace(/²/g,'2').replace(/³/g,'3'));
  const bedrooms=/\b(chambres?|bedrooms?|guest rooms?|habitacion(?:es)?|dormitorios?|cuartos?)\b/.test(q);
  const codes=requestedRooms(input.question??'');
  const overlays=new Set(memory.references?.filter(f=>!f.originalPolygon).map(f=>f.id));
  const candidates=comparisonFeatures(a,memory).flatMap(f=>{
    if(overlays.has(f.id))return [];
    const key=identify(f,lang);
    if(!key||(bedrooms&&key.generic)||(codes.size&&!codes.has(key.code)))return [];
    return [{f,...key}];
  });
  if(!candidates.length)return {};
  const rooms:Measurement[]=[];
  const sx=scale/100,sy=sx*(a.height/a.width);
  // Repeated extraction of the same ring and label counts once. Where
  // labels or outlines conflict, omit both instead of choosing arbitrarily.
  const byCode=new Map<string,string>(),byRing=new Map<string,string>();
  const disputed=new Set<string>();
  const entries=candidates.map(({f,code,room})=>{
    const key=code||room;
    const points=f.polygon??[];
    const outline=points.length?Array.from(new Set(points.map(p=>p.x+','+p.y))).sort().join(';'):'';
    if(byCode.has(key)&&byCode.get(key)!==outline)disputed.add(key);
    const previous=outline&&byRing.get(outline);
    if(previous&&previous!==key){disputed.add(previous);disputed.add(key);}
    byCode.set(key,outline);
    if(outline)byRing.set(outline,key);
    return {f,room,key};
  });
  const labels=new Set<string>();
  let partial=!!a.partial||!!disputed.size||[...codes].some(code=>!byCode.has(code));
  for(const {f,room,key} of entries){
    if(disputed.has(key)||labels.has(key))continue;
    if(rooms.length>=12){partial=true;break;}
    labels.add(key);
    const values=measure(f,sx,sy);
    if(!values){partial=true;continue;}
    const reviewed=!!f.confirmed||!!memory.references?.some(r=>r.originalPolygon&&r.id===f.id&&r.polygon===f.polygon);
    rooms.push({room,...values,reviewed});
  }
  if(!rooms.length)return {};
  const facts={page,method:'calibratedContours',partial,rooms};
  const plural=/\b(chambres|bedrooms|rooms|habitaciones|dormitorios|cuartos|pieces|estancias|chaque|each|cada)\b/.test(q);
  const simple=!partial&&roomWords.test(q)&&measures.test(q)&&!composite.test(q)&&
    (rooms.length===1||plural||codes.size>1)&&!(/\d+ (?:a|to|hasta) \d+/.test(q));
  return simple?{facts,direct:response(rooms,source,page,lang)}:{facts};
}
