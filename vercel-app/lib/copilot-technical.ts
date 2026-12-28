import type { Input,Result,Source } from '../../lib/copilot/contracts';
import type { PlanMemory } from '../../lib/copilot/plan-intelligence';
import { fold } from '../../lib/copilot/retrieval';
import { say } from './copilot-evidence';

const measures=/\b(cotes?|metres?|dimensions?|largeurs?|longueurs?|hauteurs?|surfaces?|superficies?|aires?|perimetres?|mesures?|tailles?|m2|length|width|height|area|perimeter|measurements?|dimensiones|medidas?|ancho|largo|altura|perimetro)\b/;
const technical=/\b(cctp|dpgf|doe|dtu|notice|specifications?|prescriptions?|normes?|conformite|execution|plans? d atelier|techniques?|structure|ferraillage|armatures?|poutres?|poteaux?|dalles?|portee|charges?|beton|cloisons?|reseaux?|gaines?|cvc|electricite|plomberie|etancheite|pentes?|accessibilite|pmr|ada|incendie|ventilation|tolerances?|interfaces?|coordination|conflits?|synthese|calepinage|quantites?|quantitatif|ouvrages?|technical|structural|tolerance|technical specs|tecnic[oa]s?|estructura|instalaciones)\b/;
export function isTechnical(question:string){
  const q=fold(question);
  return measures.test(q)||technical.test(q);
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

function explicitAnnotations(lines:string[]){
  const found=new Map<string,{room:string;value:string}>();
  // Only a dimension explicitly attached to a room label with units.
  // Never combine a room number with a detached dimension or an axis.
  const label=/^(?:chambre|piece|room|bedroom|guest room|habitacion|dormitorio)\s*(?:#|n[°º]|no\.?)?\s*(\d{1,5}[a-z]?)\s*[-–—:·,]?\s*(?:(?:dim(?:ensions?)?|surface|area|superficie)\s*[:=.]?\s*)?(\d{1,5}(?:[.,]\d{1,3})?\s*(?:m[m]?|cm)?\s*[x×]\s*\d{1,5}(?:[.,]\d{1,3})?\s*(?:mm|cm|m)|\d{1,5}(?:[.,]\d{1,3})?\s*m[²2])\s*$/i;
  for(const raw of lines){
    const match=raw.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().match(label);
    if(!match)continue;
    const room=match[1].toUpperCase(),value=match[2].replace(/\s+/g,' ');
    found.set(room+'|'+value,{room,value});
  }
  return [...found.values()];
}

export function technicalReading(input:Input,memory:PlanMemory,source:Source):{facts?:Record<string,unknown>;direct?:Result;warning?:string}{
  const question=input.question??'';
  const q=fold(question);
  if(!isTechnical(question)&&!/\b(echelle|scale|escala)\b/.test(q))return {};
  const page=input.page??1;
  const text=input.pages?.find(p=>p.page===page)?.text??'';
  const lines=input.analysis?.lines.map(l=>l[2])??[];
  const printed=printedScales(text+'\n'+lines.join(' '));
  const calibrated=!!input.analysis&&Number.isFinite(memory.metersPerWidth)&&Number(memory.metersPerWidth)>0;
  const refs=Array.from(q.matchAll(/\b(?:chambre|piece|room|bedroom|habitacion|dormitorio) (?:n |numero )?(\d{1,5}[a-z]?)\b/g),m=>m[1].toUpperCase());
  const annotations=explicitAnnotations([...lines,...text.split(/\r?\n/)]).filter(a=>!refs.length||refs.includes(a.room));
  const facts={page,calibrated,printedScales:printed.map(n=>'1:'+n),sameLineDimensions:annotations.slice(0,12)};
  const scale=printed.map(n=>'1:'+n).join(', ');
  const result=(text:string):Result=>({mode:'rules',text,sources:[{...source,page}]});
  if(printed.length&&/\b(echelle|scale|escala)\b/.test(q)&&!isTechnical(q)&&!/\b(et|and|y|calcul|dedui\w*|convert\w*|mesur\w*)\b/.test(q)){
    return {facts,direct:result(say(input.lang,
      'Échelle indiquée sur la page '+page+' — '+scale+'. Vérifier la vue concernée et l’étalonnage avant de mesurer.',
      'Printed scale on page '+page+' — '+scale+'. Check the view and calibration before measuring.',
      'Escala impresa en la página '+page+' — '+scale+'. Comprueba la vista y la calibración antes de medir.'))};
  }
  if(!measures.test(q))return {facts};
  const item=annotations[0];
  const dimensions=/\b(dimensions?|taille|mesures?|measurements?|dimensiones|medidas?)\b/.test(q);
  const surface=/\b(surfaces?|superficie|aire|area|m2)\b/.test(q);
  if(refs.length===1&&annotations.length===1&&(!input.analysis?.partial)&&
    (dimensions&&/[x×]/i.test(item.value)||surface&&/m[²2]$/i.test(item.value))&&
    !technical.test(q)&&!/\b(et|and|y|avec|sans|utile|nette|hors|perimetre|hauteur|minimum|maximum|compare|dedui\w*|calcul\w*)\b/.test(q)){
    return {facts,direct:result(say(input.lang,
      'Page '+page+', pièce '+item.room+'. L’annotation du plan indique '+item.value+'.',
      'Page '+page+', room '+item.room+'. The drawing is labelled '+item.value+'.',
      'Página '+page+', espacio '+item.room+'. La indicación del plano es '+item.value+'.'))};
  }
  const warning=!calibrated?say(input.lang,
    (scale?'Échelle lue '+scale+'. ':'')+'Sans étalonnage, seules les cotes écrites lisibles sont exploitables. Pour mesurer, étalonne le plan sur une longueur connue.',
    (scale?'Printed scale '+scale+'. ':'')+'Only explicit dimensions can be used until the drawing is calibrated with a known length.',
    (scale?'Escala impresa '+scale+'. ':'')+'Sin calibración solo se pueden usar cotas explícitas. Calibra el plano con una longitud conocida.'):undefined;
  return {facts,warning};
}
