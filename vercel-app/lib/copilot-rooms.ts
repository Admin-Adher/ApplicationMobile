import type { Input, Result, Source } from '../../lib/copilot/contracts';
import type { PlanMemory } from '../../lib/copilot/plan-intelligence';
import { fold } from '../../lib/copilot/retrieval';
import { say } from './copilot-evidence';
import { restrictedCount } from './copilot-room-intent';
import { drawingRooms } from './copilot-room-codes';
import { bedroomSuggestions } from './copilot-bedrooms';

const asksBedrooms=(q:string)=>/\b(chambres?|bedrooms?|habitacion(?:es)?|dormitorios?|recamaras?|guest rooms?)\b/.test(q);
function simpleCount(q:string){
  if(restrictedCount(q))return false;
  if(/\b(mesur\w*|dimension\w*|hauteur\w*|largeur\w*|longueur\w*|cote\w*|perimet\w*|superfici\w*|surface\w*|aire|cout\w*|carre\w*|metre\w*|area|size|width|length|height|how big|altura|medidas?|cuanto mide|cuanto miden)\b/.test(q))return false;
  return /\b(combien|nombre|compte|compter|denombr\w*|how many|count|number of|cuant[ao]s|cantidad|numero de)\b/.test(q) &&
    (asksBedrooms(q)||/\b(pieces?|rooms?|cuartos?)\b/.test(q)) &&
    !/\b(jointes?|froides?|cold|fri[oa]s?|techniques?|technical|tecnic[oa]s?|reserves?|reservas?|defauts?|defects?|sanitaires?|portes?|et|and|avec|sans|with|without|con|sin|issues?|incidencias?|cada|par|per|type|ada|king|queen|m2|fermees?|libres?|occupees?|accessibles?|pmr|suites?|bains?|bathrooms?|y tambien)\b/.test(q) &&
    !/\b(?:chambre|piece|room|bedroom|habitacion|dormitorio|recamara) (?:n |no )?(?:[a-z]{1,3} ?)?\d/.test(q);
}

export function roomRegister(input:Input,memory:PlanMemory,allIdentifiers=false) {
  const page=input.page??1;
  const rooms=drawingRooms(input,memory);
  const q=fold(input.question??'');
  const estimate=!allIdentifiers && asksBedrooms(q) && simpleCount(q) &&
    !/\b(numerote\w*|numbered|numerad\w*|compar\w*|versus)\b/.test(q);
  const suggested=estimate?bedroomSuggestions({input,memory},rooms):0;
  if(!rooms.ids.length&&!suggested)return;
  return {page,numberedRooms:rooms.ids.length,numberedBedrooms:rooms.bedrooms.length,
    identifiers:allIdentifiers?rooms.ids:rooms.ids.slice(0,100),...(suggested?{suggested}:{}),
    partial:!!input.analysis?.partial||input.pages?.some(p=>p.page===page&&p.text.length>=120000)===true,
    reviewed:rooms.reviewed};
}

export function roomCount(input:Input,register:ReturnType<typeof roomRegister>,source:Source):Result|undefined {
  const q=fold(input.question??'');
  if(!register||!simpleCount(q))return;
  const {numberedRooms,numberedBedrooms:bedrooms,page,suggested=0}=register;
  if(suggested&&asksBedrooms(q)){
    const total=bedrooms+suggested;
    const text=say(input.lang,
      'Page '+page+', environ '+total+(total===1?' chambre':' chambres')+(bedrooms?', dont '+bedrooms+' avec un numéro':'')+'.',
      'Page '+page+' shows approximately '+total+(total===1?' bedroom':' bedrooms')+(bedrooms?', including '+bedrooms+' with a number':'')+'.',
      'Página '+page+', aproximadamente '+total+(total===1?' habitación':' habitaciones')+(bedrooms?', de las cuales '+bedrooms+' con número':'')+'.');
    return {mode:'rules',text,sources:[{...source,page}],warning:say(input.lang,
      (register.partial?'Lecture partielle. ':'')+'Estimation à vérifier selon les libellés sans numéro ou les espaces avec lits.',
      (register.partial?'Partial reading. ':'')+'Check the estimate against the unnumbered labels or spaces with beds.',
      (register.partial?'Lectura parcial. ':'')+'Verifica la estimación con los rótulos sin número o los espacios con camas.')};
  }
  if(asksBedrooms(q)&&!bedrooms)return;
  if(bedrooms&&bedrooms!==numberedRooms&&!asksBedrooms(q))return;
  const n=bedrooms||numberedRooms;
  const ids=n===numberedRooms?register.identifiers:[];
  const many=n!==1;
  const label=bedrooms?say(input.lang,many?'chambres numérotées':'chambre numérotée',many?'numbered bedrooms':'numbered bedroom',
    many?'habitaciones numeradas':'habitación numerada'):say(input.lang,many?'pièces numérotées':'pièce numérotée',
      many?'numbered rooms':'numbered room',many?'espacios numerados':'espacio numerado');
  const consecutive=n>2&&n===ids.length&&ids.every((id,i)=>/^\d+$/.test(id)&&id.length===ids[0].length&&Number(id)===Number(ids[0])+i);
  const list=consecutive?ids[0]+' '+say(input.lang,'à','to','a')+' '+ids[n-1]:ids.slice(0,30).join(', ')+(ids.length>30?'…':'');
  const count=n+' '+label+(list?' ('+list+')':'');
  const text=say(input.lang,
    'Sur la page '+page+', je relève '+count+'. '+(bedrooms?'Les sanitaires et les locaux annexes sont exclus de ce décompte.':'Les espaces sans numéro ne sont pas inclus.'),
    'On page '+page+', I found '+count+'. '+(bedrooms?'Bathrooms and service spaces are excluded.':'Unnumbered spaces are excluded.'),
    'En la página '+page+' identifico '+count+'. '+(bedrooms?'No se incluyen los baños ni los locales anexos.':'No se incluyen espacios sin número.'));
  return {mode:'rules',text,sources:[{...source,page}],warning:register.partial?say(input.lang,
    'Lecture partielle. D’autres pièces peuvent exister.','Partial reading. There may be more rooms.','Lectura parcial. Puede haber más espacios.'):undefined};
}
