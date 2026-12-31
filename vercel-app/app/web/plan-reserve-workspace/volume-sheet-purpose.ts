import type { Lang } from '../../../../lib/copilot/contracts';
import type { PlanAnalysis, PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';

export type SheetPurpose='ceiling'|'furniture'|'fixedFurniture';
type Sheet=Pick<PlanAnalysis,'lines'|'partial'>;
const ceiling=/^(?:MEP CEILING(?: PLAN)?|(?:REFLECTED |MEP )?CEILING PLAN|PLAN (?:DE |DES )?(?:FAUX )?PLAFONDS?|(?:PLANTA|PLANO) DE (?:CIELOS? RASOS?|FALSO TECHO|PLAFONES))$/;
const furniture=/^(?:(?:FIXED )?FURNITURE(?: LAYOUT)? PLAN|PLAN (?:D AMENAGEMENT|DE MOBILIER(?: FIXE)?)|(?:PLANTA|PLANO) DE (?:CONJUNTO DE )?MOBILIARIO(?: FIJO)?(?: DE CONJUNTO)?)(?: (?:NIVEL|LEVEL|NIVEAU) [A-Z0-9]+)?$/;
const normalize=(text:string)=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim()
  .toUpperCase().replace(/[-’':\s]+/g,' ').trim();

// A note about a ceiling, a room name or a legend is not a sheet title.
// Require a stand-alone title in a margin and separate title-block evidence.
// Mixed views are intentionally left unclassified.
export function sheetPurpose(sheet?:Sheet):SheetPurpose|undefined {
  if(!sheet || sheet.partial || !Array.isArray(sheet.lines) || sheet.lines.length>3500)return;
  const titles:{x:number;y:number;kind:SheetPurpose}[]=[],anchors:Point[]=[];
  for(const row of sheet.lines){
    if(!Array.isArray(row))return;
    const [x,y,text]=row;
    if(!Number.isFinite(x+y)||x<0||x>100||y<0||y>100||typeof text!=='string'||text.length>360)return;
    const value=normalize(text);
    if(ceiling.test(value)||furniture.test(value)){
      const kind=ceiling.test(value)?'ceiling':/\b(?:FIXED|FIXE|FIJO)\b/.test(value)?'fixedFurniture':'furniture';
      if(titles.length>12||titles.some(t=>t.kind!==kind))return;
      titles.push({x,y,kind});
    }else if(/^(?:SCALE|ESCALA|ECHELLE)(?: 1 *[:/ ] *\d{1,5})?$|^(?:DRAWING TITLE|SHEET TITLE|CONTENIDO|TITRE DU PLAN|TRADE)$/.test(value)){
      anchors.push({x,y});
    }
  }
  return titles.find(t=>(t.y>=85||t.x>=85)&&anchors.some(p=>
    Math.abs(p.x-t.x)<=24&&Math.abs(p.y-t.y)<=6))?.kind;
}

const notes={
  ceiling:['Plan de plafond. Consultez le plan d’aménagement pour vérifier le mobilier.',
    'Ceiling plan. Check the furniture plan for the room layout.',
    'Plano de techo. Consulta el plano de mobiliario para comprobar la distribución.'],
  furniture:['Plan d’aménagement','Furniture layout','Plano de mobiliario'],
  fixedFurniture:['Plan du mobilier fixe','Fixed furniture plan','Plano de mobiliario fijo'],
} as const;
const index=(lang:Lang)=>lang==='fr'?0:lang==='es'?2:1;
export function sheetPurposeNote(purpose:SheetPurpose|undefined,lang:Lang){
  return purpose?notes[purpose][index(lang)]:undefined;
}

const devices={
  fan:['Ventilateur de plafond','Ceiling fan','Ventilador de techo'],
  light:['Luminaire','Light fixture','Luminaria'],
  pendant:['Luminaire suspendu','Pendant light','Luminaria colgante'],
  sprinkler:['Sprinkler','Fire sprinkler','Rociador'],
  hatch:['Trappe de visite','Access panel','Registro de acceso'],
  returnAir:['Grille de reprise CVC','Return air grille','Rejilla de retorno'],
  occupancy:['Capteur de présence','Occupancy sensor','Sensor de presencia'],
  sensor:['Module de capteurs','Sensor module','Módulo de sensores'],
  fireAlarm:['Détecteur de fumée ou alarme incendie','Smoke detector or fire alarm','Detector de humo o alarma de incendios'],
} as const;
export type CeilingKind=keyof typeof devices;
export type CeilingMark=Point & {kind:CeilingKind};
export function ceilingMarkLabel(kind:CeilingKind,lang:Lang){return devices[kind][index(lang)];}
const labels=new Map<string,CeilingKind>((Object.keys(devices) as CeilingKind[]).map(k=>[devices[k][0],k]));

// Use only symbols actually extracted from the PDF's visible CAD layers
// and still present after the current reader's reviews. Never retain text,
// IDs, room names, off-sheet overlays or an assumed physical size/height.
export function ceilingSymbols(source:PlanFeature[],reviewed:PlanFeature[]):CeilingMark[]{
  if(source.length>600||reviewed.length>1200)return [];
  const originals=new Map(source.filter(f=>f.kind==='equipment'&&f.id.startsWith('tech-e')).map(f=>[f.id,f]));
  const marks:CeilingMark[]=[];
  for(const f of reviewed){
    const original=originals.get(f.id),kind=labels.get(f.label);
    if(!original||!kind||f.kind!=='equipment'||f.reference||f.candidate||f.axis||f.inferred||f.learned||
       f.label!==original.label||f.x!==original.x||f.y!==original.y||!(f.x>0&&f.x<100&&f.y>0&&f.y<100))continue;
    if(marks.some(p=>p.kind===kind&&Math.hypot(p.x-f.x,p.y-f.y)<.018))continue;
    if(marks.length>=256)return [];
    marks.push({kind,x:f.x,y:f.y});
  }
  return marks;
}
