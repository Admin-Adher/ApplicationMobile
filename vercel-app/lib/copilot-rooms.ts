import type { Input, Result, Source } from '../../lib/copilot/contracts';
import { mergeFeatures, type PlanMemory } from '../../lib/copilot/plan-intelligence';
import { fold } from '../../lib/copilot/retrieval';
import { say } from './copilot-evidence';

// These are identifiers on the drawing. A reserve number, an inferred
// polygon or a reference overlay cannot establish the existence of a room.
function identifiers(text:string) {
  const normalized=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
  const labels=/\b(CHAMBRE|HABITACION|DORMITORIO|BEDROOM|GUEST\s*ROOM|ROOM|PIECE)\s*(?:#|N[°º]|NO\.?|NUMERO|NUMBER|NUM\.?)?\s*(\d{1,5}[A-Z]?)\b(?![.,/-]\d|\s*(?:M[²2]?\b|SQ\b|FT\b|CM\b|%))/g;
  return Array.from(normalized.matchAll(labels),m=>({id:m[2],generic:/^(ROOM|PIECE)$/.test(m[1])}));
}

export function roomRegister(input:Input,memory:PlanMemory,allIdentifiers=false) {
  const page=input.page??1;
  const analysis=input.analysis;
  const labels=identifiers(input.pages?.find(p=>p.page===page)?.text??'');
  const excluded=new Set<string>();
  const verified=new Set<string>();
  if(analysis){
    for(const [, ,line] of analysis.lines)labels.push(...identifiers(line));
    const features=mergeFeatures(analysis.features,memory.revisions);
    const current=new Map(features.map(f=>[f.id,f]));
    for(const f of analysis.features){
      if(f.kind!=='room'||current.get(f.id)===f)continue;
      for(const row of identifiers(f.label))excluded.add(row.id);
    }
    for(const f of features){
      if(f.kind!=='room'||f.reference||(!f.confirmed&&(f.learned||f.inferred||f.candidate)))continue;
      for(const row of identifiers(f.label)){
        labels.push(row);
        if(f.confirmed)verified.add(row.id);
      }
    }
  }
  const numbers=new Map<string,boolean>();
  for(const {id,generic} of labels){
    if(!excluded.has(id)||verified.has(id))numbers.set(id,(numbers.get(id)??true)&&generic);
  }
  if(!numbers.size)return;
  const sorted=[...numbers.keys()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  return {page,numberedRooms:sorted.length,numberedBedrooms:[...numbers.values()].filter(g=>!g).length,
    identifiers:allIdentifiers?sorted:sorted.slice(0,100), partial:!!analysis?.partial||input.pages?.some(p=>p.page===page&&p.text.length>=120000)===true,
    reviewed:verified.size>0};
}

export function roomCount(input:Input,register:ReturnType<typeof roomRegister>,source:Source):Result|undefined {
  if(!register)return;
  const q=fold(input.question??'');
  if(/\b(mesur\w*|dimension\w*|hauteur\w*|largeur\w*|longueur\w*|cote\w*|perimet\w*|superfici\w*|surface\w*|aire|cout\w*|carre\w*|metre\w*|area|size|width|length|height|how big|altura|medidas?|cuanto mide|cuanto miden)\b/.test(q))return;
  if(!/\b(combien|nombre|compte|compter|denombre|how many|count|number of|cuant[ao]s|cantidad|numero de)\b/.test(q)||
    !/\b(pieces?|chambres?|rooms?|bedrooms?|habitacion(?:es)?|dormitorios?|cuartos?)\b/.test(q)||
    /\b(jointes?|froides?|reserves?|defauts?|sanitaires?|portes?|surface|et|and|avec|sans|with|without|con|sin|issues?|incidencias?|cada|par|per|type|ada|king|queen|m2|fermees?|libres?|occupees?|accessibles?|pmr|suites?|bains?|bathrooms?|y tambien)\b/.test(q)||
    /\b(?:chambre|piece|room|bedroom|habitacion|dormitorio) \d/.test(q))return;
  const {numberedRooms:n,numberedBedrooms:bedrooms,identifiers:ids,page}=register;
  if(bedrooms!==n && (bedrooms>0||/\b(chambres?|bedrooms?|dormitorios?)\b/.test(q)))return;
  const many=n!==1;
  const label=bedrooms?say(input.lang,many?'chambres numérotées':'chambre numérotée',many?'numbered bedrooms':'numbered bedroom',
    many?'habitaciones numeradas':'habitación numerada'):say(input.lang,many?'pièces numérotées':'pièce numérotée',
      many?'numbered rooms':'numbered room',many?'espacios numerados':'espacio numerado');
  const consecutive=n>2&&n===ids.length&&ids.every((id,i)=>/^\d+$/.test(id)&&id.length===ids[0].length&&Number(id)===Number(ids[0])+i);
  const list=consecutive?ids[0]+' '+say(input.lang,'à','to','a')+' '+ids[n-1]:ids.slice(0,30).join(', ')+(n>30?'…':'');
  const count=n+' '+label+' ('+list+')';
  const text=say(input.lang,
    'Sur la page '+page+', je relève '+count+'. '+(bedrooms?'Les sanitaires et les locaux annexes sont exclus de ce décompte.':'Les espaces sans numéro ne sont pas inclus.'),
    'On page '+page+', I found '+count+'. '+(bedrooms?'Bathrooms and service spaces are excluded.':'Unnumbered spaces are excluded.'),
    'En la página '+page+' identifico '+count+'. '+(bedrooms?'No se incluyen los baños ni los locales anexos.':'No se incluyen espacios sin número.'));
  return {mode:'rules',text,sources:[{...source,page}],warning:register.partial?say(input.lang,
    'Lecture partielle. D’autres pièces peuvent exister.','Partial reading. There may be more rooms.','Lectura parcial. Puede haber más espacios.'):undefined};
}
