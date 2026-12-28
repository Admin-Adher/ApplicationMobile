import type { Input,Result,Source } from '../../lib/copilot/contracts';
import type { PlanMemory } from '../../lib/copilot/plan-intelligence';
import { fold } from '../../lib/copilot/retrieval';
import { say } from './copilot-evidence';

const technical=/\b(cctp|dpgf|doe|dtu|notice|specifications?|prescriptions?|normes?|conformite|execution|plans? d atelier|techniques?|structure|ferraillage|armatures?|poutres?|poteaux?|dalles?|portee|charges?|beton|cloisons?|reseaux?|gaines?|cvc|electricite|plomberie|etancheite|pentes?|accessibilite|pmr|ada|incendie|ventilation|tolerances?|interfaces?|coordination|conflits?|synthese|calepinage|quantites?|quantitatif|ouvrages?|technical|structural|tolerance|technical specs|tecnic[oa]s?|estructura|instalaciones)\b/;
export function isTechnical(question:string){
  const q=dimensionQuestion(question);
  return asksForMeasurement(q)||technical.test(q);
}

export const relatedDocuments=/\b(cctp|dpgf|doe|fiches? techniques?|cahier des charges|prescriptions?|specifications?|plans? d atelier|shop drawings?|technical sheet|pliego)\b/;
export const relatedOperations=/\b(comptes? rendus?|reunions?|decisions?|journal|opr|reception|controle[s]?|incidents?|checklists?|meetings?|reports?|inspections?|handover|diario|reuniones|actas?)\b/;

// A title block can contain several drawings at different scales. Even a
// single printed ratio is a clue, never an implicit change of calibration.
function printedScales(text:string){
  const normalized=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const matches=normalized.matchAll(/\b(?:echelle|scale|escala)\s*[:=]?\s*1\s*[:/]\s*(\d{1,5})\b(?![.,]\d)/g);
  return Array.from(new Set(Array.from(matches,m=>Number(m[1])).filter(n=>n>0))).slice(0,8);
}

// Keep punctuation while matching room codes. In particular A-12, A12,
// 12 and 12-B can designate four different rooms on the same page.
const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[‐‑]/g,'-').trim();
const roomWord=/\b(?:chambres?|pieces?|rooms?|(?:(?:master|primary) )?bedrooms?|guest\s*rooms?|habitacion(?:es)?|dormitorios?|recamaras?|cuartos?|estancias?)(?: principale?| parentale)?\b/;
const roomCode=/(?!\d+\.\d+\b)(?:[a-z]{1,3}-?)?\d{1,5}[a-z]?(?:[-.](?:[a-z]?\d{1,5}[a-z]?|[a-z]))?/;
const reference=roomWord.source+/\s*:?\s*(?:#|n\.?[°º]|no\.?|num(?:ero)?\.?|number)?\s*/.source+
  '('+roomCode.source+')'+/\b(?![-./][a-z0-9]|,\d)/.source;
const start=new RegExp('^'+reference+/(?:\s*[:=–—·•|]\s*|\s+-\s+|,\s+|\s+)(.+)$/.source,'i');
const askFor=new RegExp(reference,'ig');
const dimensionQuestion=(text:string)=>fold(text.replace(/²|\^2/g,'2').replace(/³/g,'3'));
const direction={
  width:/\b(?:largeurs?|widths?|how wide|ancho|anchura)\b/,
  length:/\b(?:longueurs?|lengths?|how long|largo|longitud)\b/,
  height:/\b(?:hauteurs?|heights?|how tall|alturas?|alto)\b/,
  perimeter:/\b(?:perimetres?|perimeters?|perimetros?)\b/,
};
type Direction=keyof typeof direction;
const axes=Object.keys(direction) as Direction[];
type Kind=Direction|'area'|'dimensions';
type Annotation={room:string;kind:Kind;value:string;key:string};
const number=/\d{1,6}(?:[.,]\d{1,3})?/;
const unit=/mm|cm|m|metres?|meters?|metros?|ft|feet|foot|in(?:ch(?:es)?)?/;
const length='('+number.source+')\\s*('+unit.source+')';
const pair=new RegExp(/^(?:(?:dim(?:ensions?|ensiones)?|medidas?|cotes?)\s*[:=.]?\s*)?/.source+
  '('+length+'?'+/\s*(?:x|×|by|par|por)\s*/.source+length+')$','i');
const area=new RegExp(/^(?:(?:surface|area|superficie|aire|sup\.?|s)\s*[:=]?\s*)?/.source+
  '('+number.source+')'+/\s*((?:m|ft)\s*(?:²|\^?2)|sq\.?\s*(?:m|ft)|square (?:metres?|meters?|feet|foot)|metres? carres?|metros? cuadrados?)$/.source,'i');
const named=new RegExp(/^([a-z]+)\s*[:=]?\s*/.source+length+'$','i');
const amount=(raw:string)=>Number(raw.replace(',','.'));
// Normalize only to compare repeated annotations. Display the printed
// dimensions and units, never dimensions inferred from aspect or area.
function dimensionKey(raw:string,unit:string){
  const factor=/^mm$/i.test(unit)?1:/^cm$/i.test(unit)?10:/^(ft|feet|foot)$/i.test(unit)?304.8:
    /^in/i.test(unit)?25.4:1000;
  return Math.round(amount(raw)*factor*10000);
}
function measurement(room:string,value:string):Annotation|undefined{
  const side=value.match(pair);
  if(side&&amount(side[2])>0&&amount(side[4])>0){
    const lengths=[dimensionKey(side[2],side[3]||side[5]),dimensionKey(side[4],side[5])];
    return {room,kind:'dimensions',key:lengths.sort().join('/'),value:side[1]};
  }
  const floor=value.match(area);
  if(floor&&amount(floor[1])>0){
    const imperial=/ft|feet|foot/i.test(floor[2]);
    return {room,kind:'area',key:amount(floor[1])+(imperial?'ft2':'m2'),value:floor[1]+' '+floor[2]};
  }
  const single=value.match(named);
  if(!single||!(amount(single[2])>0))return;
  const kind=axes.find(axis=>direction[axis].test(single[1].toLowerCase()));
  if(kind)return {room,kind,key:String(dimensionKey(single[2],single[3])),value};
}

function explicitAnnotations(lines:string[],refs:Set<string>){
  const found=new Map<string,Annotation>();
  // Each line stands alone. Joining neighbouring fragments can splice a
  // room number, a grid reference and a detached dimension into one size.
  for(const raw of lines){
    if(raw.length>320||/[\r\n]/.test(raw))continue;
    const match=normalize(raw).replace(/\s+/g,' ').match(start);
    if(!match)continue;
    const room=match[1].toUpperCase();
    if(refs.size&&!refs.has(room))continue;
    const items=match[2].split(/\s*(?:[;|·•]|,\s+|[×x](?=\s*[a-z]))\s*/i).map(s=>measurement(room,s));
    if(items.some(item=>!item))continue;
    for(const item of items)if(item){
      const key=room+'|'+item.kind+'|'+item.key;
      if(!found.has(key))found.set(key,item);
    }
  }
  return [...found.values()];
}

const areaQuestion=/\b(surfaces?|superficies?|aires?|areas?|m2|ft2|sq (?:m|ft)|square (?:feet|metres?|meters?)|metres? carres?|metros? cuadrados?)\b/;
const sizeQuestion=/\b(dimensions?|cotes?|tailles?|mesure(?:s|nt)?|sizes?|measurements?|measure|how (?:big|large)|dimensiones|medidas?|cuanto miden?|tamano)\b/;
function asksForMeasurement(q:string){
  return areaQuestion.test(q)||sizeQuestion.test(q)||axes.some(axis=>direction[axis].test(q))||/\bmetres?\b/.test(q);
}
const composite=/\b(et|and|y|ou|or|avec|sans|utile|nette?s?|hors|minimum|maximum|compar\w*|dedui\w*|calcul\w*|convert\w*|total\w*|prix|devis|cout|cost|price|precio|volume|m3|portes?|doors?|puertas?|murs?|walls?|muros?|paredes?|fenetres?|windows?|ventanas?|plafonds?|ceilings?|techos?|carrelages?|tiles?|baldosas?|douches?|showers?|duchas?|normes?|echelle|scale|escala|axes?|axis|grid|ejes?|entraxes?|service|cold|froides?|mecanico|mechanical|reserves?|issues?|incidencias?|somme|sum|average|moyenne|promedio|habitables?|compliance|approved|certif\w*|clear|util|libre|net|gross)\b/;

export function technicalReading(input:Input,memory:PlanMemory,source:Source):{facts?:Record<string,unknown>;direct?:Result;warning?:string}{
  const question=input.question??'';
  const page=input.page??1;
  if(input.task!=='plan'||source.kind!=='plan'||input.planId!==source.id||(source.page!=null&&source.page!==page))return {};
  const refs=new Set<string>();
  let list=false;
  // Strip recognized codes before testing intent, e.g. room M2 is not
  // a request for square metres. Reject an unlabeled second room in a list.
  const body=normalize(question).replace(/\s+/g,' ').replace(askFor,(match,code:string,index:number,text:string)=>{
    const tail=text.slice(index+match.length);
    if(/^\s*(?:m[²³]|(?:mm|cm|m|m2|ft|sq|metres?|meters?|metros?)\b|[×x]\s*\d|%|€|\$)/i.test(tail))return match;
    refs.add(code.toUpperCase());
    if(/^\s*(?:[,;/&+]|\b(?:a|to|hasta)\b)\s*(?:[a-z]{1,3}-?)?\d/i.test(tail))list=true;
    return ' room ';
  });
  const q=dimensionQuestion(body);
  const asks=asksForMeasurement(q);
  if(!asks&&!technical.test(q)&&!/\b(echelle|scale|escala)\b/.test(q))return {};
  const text=input.pages?.find(p=>p.page===page)?.text??'';
  const lines=input.analysis?.lines.map(l=>l[2])??[];
  const printed=printedScales(text+'\n'+lines.join('\n'));
  const calibrated=!!input.analysis&&Number.isFinite(memory.metersPerWidth)&&Number(memory.metersPerWidth)>0;
  const annotations=explicitAnnotations([...lines,...text.split(/[\r\n]/)],refs);
  const partial=!!input.analysis?.partial||text.length>=120000;
  const facts={page,calibrated,printedScales:printed.map(n=>'1:'+n),
    sameLineDimensions:annotations.slice(0,12).map(({room,value})=>({room,value})),
    ...(partial||annotations.length>12?{partial:true}:{})};
  const scale=printed.map(n=>'1:'+n).join(', ');
  const result=(text:string):Result=>({mode:'rules',text,sources:[{...source,page}]});
  if(printed.length&&/\b(echelle|scale|escala)\b/.test(q)&&!isTechnical(q)&&!/\b(et|and|y|calcul|dedui\w*|convert\w*|mesur\w*)\b/.test(q)){
    return {facts,direct:result(say(input.lang,
      'Échelle indiquée sur la page '+page+' — '+scale+'. Vérifier la vue concernée et l’étalonnage avant de mesurer.',
      'Printed scale on page '+page+' — '+scale+'. Check the view and calibration before measuring.',
      'Escala impresa en la página '+page+' — '+scale+'. Comprueba la vista y la calibración antes de medir.'))};
  }
  if(!asks)return {facts};
  const wanted:Kind[]=axes.filter(axis=>direction[axis].test(q));
  if(areaQuestion.test(q))wanted.push('area');
  if(!wanted.length&&sizeQuestion.test(q))wanted.push('dimensions');
  const selected=annotations.filter(a=>wanted.includes(a.kind));
  const pair=annotations.find(a=>a.kind==='dimensions');
  const specific=refs.size===1&&!list&&wanted.length===1;
  const spans=annotations.filter(a=>a.kind==='dimensions'||a.kind==='width'||a.kind==='length');
  const disputed=specific&&(selected.length>1||
    !!pair&&['dimensions','width','length'].includes(wanted[0])&&
      spans.some(a=>a.kind==='dimensions'?a.key!==pair.key:!pair.key.split('/').includes(a.key)));
  const unspecified=specific&&!!pair&&!selected.length&&(wanted[0]==='width'||wanted[0]==='length');
  const caution=disputed?say(input.lang,
    'Plusieurs cotes sont incompatibles pour cette pièce. Vérifie la vue et l’indice du plan avant de retenir une valeur.',
    'The printed dimensions conflict for this room. Check the view and revision before selecting a value.',
    'Las cotas de esta estancia son incompatibles. Comprueba la vista y la revisión antes de elegir un valor.'):
    unspecified?say(input.lang,
    'Les deux cotes ne précisent pas laquelle correspond à la largeur ou à la longueur.',
    'The drawing does not identify which dimension is the width or the length.',
    'El plano no especifica qué cota corresponde al ancho o al largo.'):undefined;
  const simple=specific&&!partial&&!technical.test(q)&&!composite.test(q)&&!relatedOperations.test(q)&&!relatedDocuments.test(q);
  if(simple&&caution){
    const notes=selected.length>1?selected:spans;
    const room=notes[0].room;
    const values=notes.slice(0,3).map(a=>a.value).join(' / ');
    const detail=say(input.lang,
      'Page '+page+', pièce '+room+'. Cotes lues sur le plan — '+values+'.',
      'Page '+page+', room '+room+'. Printed dimensions — '+values+'.',
      'Página '+page+', estancia '+room+'. Cotas impresas — '+values+'.');
    const direct={...result(detail+' '+caution),reliability:'ambiguous' as const};
    return {facts,direct,warning:caution};
  }
  if(simple&&selected.length===1){
    const item=selected[0];
    return {facts,direct:result(say(input.lang,
      'Page '+page+', pièce '+item.room+'. L’annotation du plan indique '+item.value+'.',
      'Page '+page+', room '+item.room+'. The drawing is labelled '+item.value+'.',
      'Página '+page+', espacio '+item.room+'. La indicación del plano es '+item.value+'.'))};
  }
  const warning=caution??(!calibrated?say(input.lang,
    (scale?'Échelle lue '+scale+'. ':'')+'Sans étalonnage, seules les cotes écrites lisibles sont exploitables. Pour mesurer, étalonne le plan sur une longueur connue.',
    (scale?'Printed scale '+scale+'. ':'')+'Only explicit dimensions can be used until the drawing is calibrated with a known length.',
    (scale?'Escala impresa '+scale+'. ':'')+'Sin calibración solo se pueden usar cotas explícitas. Calibra el plano con una longitud conocida.'):undefined);
  return {facts,warning};
}
