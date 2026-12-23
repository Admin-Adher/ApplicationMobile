import type { PlanAnalysis, PlanFeature, FeatureKind } from './plan-intelligence';
import { traceFeatures, type SheetPixels, type Anchor } from './plan-extract-raster';
import { calloutCircles, compose, type Operators } from './plan-extract-vector';

type TextItem = {str:string; width:number; height:number; transform:number[]; dir?:string};
type View = {width:number; height:number; transform:number[]; scale:number};
type Label = {text:string; x:number; y:number; w:number; h:number; u:number; v:number};
type Line = PlanAnalysis['lines'][number];

const fold = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
const room = /^(?:BEDROOM|BATHROOM|SHOWER|KITCHEN|CLOSET|ROOM|LIVING|RECEPTION|CORRIDOR|TERRACE|STORE|HALL|LOBBY|IT ROOM|OFFICE|BAR|DINING|STORAGE|UTILITY|TOILET|WC|BAÑO|BANO|HABITACION|SAUNA|VESTIDOR|SERVICIO SANITARIO|EMPLEADOS|TOCADOR|DUCHAS|JARDIN|ESPACIO|CASILLEROS|PARQUEO|CONTENEDORES|SSHH|S[.]S[.]?|DORMITORIO|CUARTO|GUARDAROPA|DUCHA|VESTIBULO|TERRAZA|CONECTOR|CONEXION|INODORO|COCINA|COCINETA|RECEPCION(?:\/TIENDA)?|BODEGA|ENTRADA|OFICINA|PISCINA|ABASTECIMIENTO|PASILLO|ALMACEN|ALMACENAMIENTO|AREA DE|SALA|MUJERES|HOMBRES|CABINA|COMEDOR|LAVANDERIA|PATIO|BALCON|ESTAR|CAMERINO|ESCALERA|CHAMBRE|SALLE|SEJOUR|CUISINE|CELLIER|ENTREE|SALON|DEGAGEMENT|COULOIR|BUREAU|TERRASSE|DOUCHE|LOCAL|BUANDERIE|PALIER|GARAGE|SDB|SDE|T[1-9]|QUEEN|KING|STANDARD|SUITE|SPA)(?:\s|$)/;
const code = /^(?:[A-Z]{0,2}\d{1,4}(?:[-.]\d{1,3})?[A-Z]?)$/;
const equipment = /^(?:(?:FCU|VAV|AHU|RTU|DHU|EF|EXF|CU|SF|RF|HP|FAN|AC|PAC|CTA|VMC|TGBT|VRV|ACU|UPS|VFD|MAU|FAHU|WH|ERV)[- .]?\d+[A-Z]?|BDD|FD|BD[- ]+\d+\s*L\/S|O\.E\.D\.?|ACCESS PANEL|SPRINKLER|SMOKE DETECTOR|ROCIADOR|DETECTOR DE HUMO|DETECTEUR DE FUMEE|LUMINARIA|DIFFUSER)$/;
const network = /^(?:[Ø⌀]?\s*\d{2,4}\s*(?:[X×]\s*\d{2,4}|[Ø⌀])?\s*(?:MM\s*)?(?:[SREOFT]\/?A|ECS|EFS|EU|EV|EP|SUPPLY|EXHAUST|RETURN|VMC|SOUFFLAGE|REPRISE)|(?:DN|[Ø⌀])\s*\d{2,4}\s*(?:MM)?|(?:GAINE|DUCT|CONDUCTO|TUBERIA)\s+\d{2,4}(?:[X×]\d{2,4})?)$/;
const ignore = /(?:autodesk docs:|:\/\/|\S@\S|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)/i;
const round = (n:number) => Math.round(n*1000)/1000;
const bytes = (value:unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// PDF text origins are baseline starts. Project half the advance and the
// centre of the printed capitals, even for vertical or upside-down labels.
function position(item:TextItem,view:View,text:string): Label | undefined {
  const [a,b,c,d,x0,y0] = compose(view.transform,item.transform);
  const vertical = item.dir==='ttb';
  const w = (vertical?item.height:item.width)*view.scale;
  const h = Math.hypot(c,d);
  const norm = Math.hypot(a,b);
  if (!(h>0 && norm>0 && w>=0)) return;
  const u = vertical?-c/h:a/norm, v = vertical?-d/h:b/norm;
  const x = x0+u*w/2+(vertical?a:c)*.36, y = y0+v*w/2+(vertical?b:d)*.36;
  if (!(x>=0 && y>=0 && x<=view.width && y<=view.height)) return;
  return {x,y,text,w,h,u,v};
}

function stacked(a:Label,b:Label) {
  const dx=b.x-a.x,dy=b.y-a.y;
  const gap = (dy*a.u-dx*a.v)/a.h;
  return a.u*b.u+a.v*b.v>.98 && b.h/a.h>.6 && b.h/a.h<1.6 &&
    gap>.7 && gap<2.6 && Math.abs(dx*a.u+dy*a.v)<a.h*1.1;
}

const printedArea = /^\d+(?:[.,]\d+)?\s*m[²2]$/i;
function roomLabel(labels:Label[],i:number) {
  const name=[labels[i].text];
  let j=i;
  // Multi-line room tags use either a code above or a code below the name.
  for (;j+1<labels.length && j<i+4 && stacked(labels[j],labels[j+1]);j++) {
    const part=labels[j+1].text;
    if (code.test(part)) return {label:[...name,part].join(' '),end:j+1,numbered:true};
    if (part.length>30 || !/^[\p{L}0-9 &/.'()-]+$/u.test(part)) break;
    name.push(part);
  }
  if (i>0 && code.test(labels[i-1].text) && (stacked(labels[i-1],labels[i]) || stacked(labels[j],labels[i-1]))) {
    name.push(labels[i-1].text);
    return {label:name.join(' '),end:j,numbered:true};
  }
  return {label:name.join(' '),end:j,numbered:false};
}

// Do not turn a clipped phrase in a note or the name of the building in
// the title block into a room. Both still belong in the searchable text.
function prose(labels:Label[],i:number,name:string) {
  const prev=i>0?fold(labels[i-1].text):'';
  return /\s(?:DE|DEL|TIPO|TYPE|OF|DU|DES|LA|AND|Y)$/.test(fold(name)) ||
    (/\b(?:DE|DEL|OF|DU|DES|LA)$/.test(prev) && stacked(labels[i-1],labels[i])) ||
    /^(?:PLANTA DE |PLANO DE |PLAN DE |[0-9]{2,}(?:[.][0-9]{2,}){2,}$)/.test(prev);
}

export function extractPlan(view:View, items:TextItem[], operators?:Operators, raster?:SheetPixels): PlanAnalysis {
  const {width,height}=view;
  const lines:Line[]=[], features:PlanFeature[]=[], labels:Label[]=[];
  let lineBytes=2, partial=!operators;
  const coords = (x:number,y:number) => ({x:round(x*100/width),y:round(y*100/height)});
  const seen=new Set<string>();
  for (const item of items) {
    if (!item.str || !item.transform) continue;
    const text=item.str.replace(/[\x00-\x1f\s]+/g,' ').trim();
    if (!text || ignore.test(text)) continue;
    const label=position(item,view,text);
    if (!label) continue;
    const {x,y}=coords(label.x,label.y);
    const line:Line=[x,y,text.slice(0,360)];
    const key=JSON.stringify(line);
    if (seen.has(key)) continue;
    if (text.length>360) partial=true;
    if (lines.length>=3500 || (lineBytes+=bytes(line)+1)>90000) { partial=true; break; }
    seen.add(key);
    lines.push(line);
    labels.push(label);
  }

  const used = new Set<string>(), anchors:Anchor[]=[];
  function add(kind:FeatureKind,label:string,p:{x:number;y:number}) {
    const {x,y}=coords(p.x,p.y);
    if (!(x>=0 && y>=0 && x<=100 && y<=100)) return;
    if (features.length>=600) { partial=true; return; }
    const id=kind[0]+Math.round(x*1000).toString(36)+'-'+Math.round(y*1000).toString(36);
    if (used.has(id)) return;
    used.add(id);
    const feature = {id,x,y,kind,label:label.slice(0,140)};
    features.push(feature);
    if (raster && (kind==='room' || kind==='network')) {
      const {u,v,w,h}=p as Label;
      const scale=raster.width/view.width;
      anchors.push({feature,u,v,w:w*scale,h:h*scale});
    }
  }

  if (operators && labels.some(l=>/^\d{1,4}$/.test(l.text))) {
    const geometry=calloutCircles(view.transform,operators);
    partial ||= geometry.partial;
    const numbers=labels.filter(l=>/^\d{1,4}$/.test(l.text));
    let comparisons=0;
    for (const c of geometry.circles) {
      if ((comparisons+=numbers.length)>5_000_000) {partial=true;break;}
      const num=numbers.find(l=>Math.abs(l.x-c.x)<c.radius*.32 && Math.hypot(l.x-c.x,l.y-c.y)<c.radius*.32 &&
        Math.max(l.w,l.h)<c.radius*2.1 && l.h>c.radius*.4);
      if (num) add('symbol',num.text,c);
    }
  }
  for(let i=0;i<labels.length;i++){
    const p=labels[i],text=fold(p.text);
    if (equipment.test(text)) add('equipment',p.text,p);
    else if (network.test(text)) add('network',p.text,p);
    else if (text.length<=35 && (room.test(text) || (i>0 && printedArea.test(labels[i-1].text)))) {
      const tag=roomLabel(labels,i);
      if ((room.test(text) && (tag.numbered || !prose(labels,i,tag.label))) ||
          (tag.numbered && i>0 && printedArea.test(labels[i-1].text) && stacked(labels[tag.end],labels[i-1]))) {
        add('room',tag.label,p);
        i=tag.end;
      }
    }
    else if (/^(?:NOTES?|NOTAS?|LEYENDA|LEGEND|LEGENDE)(?:\s|$)/.test(text)) add('note',p.text,p);
  }
  if (raster && anchors.length) traceFeatures(raster,anchors);
  const result:PlanAnalysis={width,height,lines,features};
  let size=bytes({width,height,lines,features:[],partial:true});
  for(let i=0;i<features.length;i++) {
    size+=bytes(features[i])+1;
    if(size>220000) {features.length=i;partial=true;break;}
  }
  if (partial || !labels.length) result.partial=true;
  return result;
}
