import {fold} from '../retrieval';

type Entry={kind:string;label:string};
type Term=[string,string,string];
const air:Record<string,Term>={
  SA:['Soufflage','Supply air','Impulsión'],
  RA:['Reprise','Return air','Retorno de aire'],
  EA:['Extraction','Exhaust air','Extracción'],
  OA:['Air neuf','Outside air','Aire exterior'],
};
const unit:Record<string,Term>={
  FCU:['Ventilo-convecteur','Fan coil unit','Ventiloconvector'],
  ERV:['Ventilation avec récupération d’énergie','Energy recovery ventilator','Ventilación con recuperación de energía'],
  EF:['Ventilateur d’extraction','Exhaust fan','Ventilador de extracción'],
  DHU:['Déshumidificateur probable','Possible dehumidifier','Posible deshumidificador'],
  AHU:['Centrale de traitement d’air','Air handling unit','Unidad de tratamiento de aire'],
  CTA:['Centrale de traitement d’air','Air handling unit','Unidad de tratamiento de aire'],
  VAV:['Boîte à débit d’air variable','Variable air volume box','Caja de volumen de aire variable'],
  FD:['Clapet coupe-feu probable','Possible fire damper','Posible compuerta cortafuegos'],
  BDD:['Clapet antiretour probable','Possible backdraft damper','Posible compuerta antirretorno'],
  OED:['Extrémité de gaine ouverte','Open duct end','Extremo de conducto abierto'],
};
const pipes:Record<string,Term>={
  ERSA:['Alimentation secondaire probable','Possible secondary supply','Posible impulsión secundaria'],
  ERSR:['Retour secondaire probable','Possible secondary return','Posible retorno secundario'],
  EFS:['Eau froide sanitaire','Domestic cold water','Agua fría sanitaria'],
  ECS:['Eau chaude sanitaire','Domestic hot water','Agua caliente sanitaria'],
  RECS:['Bouclage d’eau chaude sanitaire','Hot water return','Retorno de agua caliente sanitaria'],
  CHWS:['Eau glacée départ','Chilled water supply','Impulsión de agua helada'],
  CHWR:['Eau glacée retour','Chilled water return','Retorno de agua helada'],
  EU:['Eaux usées','Wastewater','Aguas residuales'],
  EV:['Eaux vannes','Blackwater','Aguas negras'],
  EP:['Eaux pluviales','Stormwater','Aguas pluviales'],
  SPK:['Réseau de sprinklers','Sprinkler piping','Red de rociadores'],
};
const duct=/^(\d{2,4}\s*(?:X\s*\d{2,4}|Ø))\s*([SREO])\/?A$/;
const normalize=(s:string)=>s.toUpperCase().replace(/×/g,'X').replace(/[∅⌀]/g,'Ø').trim();
export function airDrawing(items:Entry[]){
  return items.filter(f=>f.kind==='network'&&duct.test(normalize(f.label))).length>=2;
}

// Keep the printed code, quantity and unit unchanged. The gloss is not a
// new asset, an edit to the source name or a basis for joining two runs.
export function serviceDescription(f:Entry,lang:string,hvac:boolean){
  if(f.kind!=='network'&&f.kind!=='equipment')return '';
  const i=lang==='fr'?0:lang==='es'?2:1;
  const text=normalize(f.label);
  if(f.kind==='network'){
    const match=text.match(duct);
    if(match)return air[match[2]+'A'][i];
    if(text.includes(' · '))return '';
    const code=text.match(/\b(ERSA|ERSR|EFS|DCW|ECS|DHW|RECS|BECS|DHWR|CHWS|CHWR|EGD|EGR|EU|EV|EP|SPK|SPRK)\b/)?.[1];
    if(code==='EGD'||code==='EGR')return ['Sens à confirmer dans la légende','Check direction in legend','Consultar el sentido en la leyenda'][i];
    if(/\bCW\/HW\b/.test(text))return ['Eau froide et eau chaude','Cold and hot water','Agua fría y caliente'][i];
    const water=text.match(/(?:["″]|'')\s*Ø?\s*(CW|HW|HWR)$/)?.[1];
    if(water)return pipes[water==='CW'?'EFS':water==='HW'?'ECS':'RECS'][i];
    if(code){
      const key=({DCW:'EFS',DHW:'ECS',BECS:'RECS',DHWR:'RECS',SPRK:'SPK'} as Record<string,string>)[code]??code;
      return pipes[key]?.[i]??'';
    }
    return '';
  }
  if(/^\d{2,4}\s*X\s*\d{2,4} ACCESS PANEL$/.test(text))return ['Trappe de visite','Access panel','Trampilla de acceso'][i];
  if(!hvac)return '';
  if(/^BD[- ]+\d+\s*L\/S$/.test(text))return ['Registre d’équilibrage','Balancing damper','Compuerta de equilibrado'][i];
  if(/^[A-Z]{1,2}\s*-\s*\d{2,4}\s*(?:Ø|X\s*\d{2,4})\s*-\s*\d{1,4}$/.test(text))
    return ['Terminal de ventilation','Air terminal','Terminal de ventilación'][i];
  const kind=text.replace(/\./g,'').match(/^(?:(FCU|ERV|EF|DHU|AHU|CTA|VAV)[- ]?\d+[A-Z]?|(FD|BDD|OED))$/);
  return kind?unit[kind[1]||kind[2]][i]:'';
}

export function airSelection<T extends Entry>(q:string,items:T[]){
  if(!airDrawing(items))return;
  const demand=q.match(/\b(?:ventilo ?convecteurs?|fan coil units?|ventiloconvectores?|ventilateurs? d extraction|exhaust fans?|ventiladores? de extraccion|ventilation avec recuperation d energie|energy recovery ventilators?|registres? d equilibrage|balancing dampers?|extremites? de gaine ouverte|open duct ends?)\b(?: (?:numero |n |no )?(\d{1,4}[a-z]?))?/);
  if(!demand)return;
  const words=demand[0];
  const code=/^(ventilo|fan coil)/.test(words)?'FCU':/^(ventilateur|exhaust|ventilador)/.test(words)?'EF':
    /^(ventilation|energy)/.test(words)?'ERV':/^(registre|balancing)/.test(words)?'BD':'OED';
  return items.filter(f=>{
    if(f.kind!=='equipment'||!serviceDescription(f,'fr',true))return false;
    const label=fold(f.label.replace(/\./g,''));
    return label.match(/^[a-z]+/)?.[0]===code.toLowerCase()&&(!demand[1]||label.match(/\d+[a-z]?/)?.[0]===demand[1]);
  });
}
