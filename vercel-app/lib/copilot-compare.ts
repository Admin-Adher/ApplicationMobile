import type { SupabaseClient } from '@supabase/supabase-js';
import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { fold,passages } from '../../lib/copilot/retrieval';
import { comparisonFeatures,type PlanMemory } from '../../lib/copilot/plan-intelligence';
import type { Snapshot } from './copilot-data';
import { clean,say } from './copilot-evidence';
import { planEvidence } from './copilot-plan';
import { planQuantities } from './copilot-quantities';
import { technicalReading } from './copilot-technical';
import { roomRegister } from './copilot-rooms';
import { ModelError, readBudget, runModel } from './copilot-model';
import { check } from './copilot-input';
import { comparisonOverviews } from './copilot-comparison-images';

export type Sheet={input:Input;memory:PlanMemory;source:Source};
export const compareWords=/\b(compar\w*|crois(?:e|er|ement|es|ons)|superpos\w*|difference[s]?|ecarts?|incoherences?|contradictions?|interferences?|conflits?|clash\w*|versus|vs|diferencias?|contrasta\w*|entre les deux)\b/;

// The two drawings have independent geometry, visibility, calibration and
// numbering. Raw page coordinates have no common construction origin.
export async function compareSheets(admin:SupabaseClient,question:Input,d:Snapshot,pair:[Sheet,Sheet]):Promise<Result>{
  const {lang}=question;
  const images:string[]=[];
  const sources=pair.map(s=>({...s.source,page:s.input.page}));
  check(sources[0].id!==sources[1].id&&pair.every(({input,source})=>source.kind==='plan'&&input.planId===source.id&&
    input.projectId===d.site.id&&d.plans.some(p=>p.id===source.id)),'FORBIDDEN');
  const sheets=pair.map(({input,memory,source},i)=>{
    const image=input.images?.[0];
    if(image&&!images.includes(image))images.push(image);
    const issues=planEvidence(d.reserves,input);
    const {analysis}=input;
    const features=analysis?comparisonFeatures(analysis,memory)
      .filter(f=>!f.axis&&!f.reference&&!f.inferred&&!f.learned&&!f.candidate&&['network','equipment','room'].includes(f.kind)):[];
    return {sheet:i?'B':'A',n:i+1,imageNumber:image?images.indexOf(image)+1:undefined,
      page:input.page,pageCount:input.pageCount,roomRegister:roomRegister(input,memory),
      technicalReading:technicalReading(input,memory,source).facts,
      quantities:planQuantities(input,memory,source).facts,
      planIssues:issues.planIssues,exampleIssues:issues.sources.slice(0,5).map(s=>({
        number:s.reserveNumber,label:clean(s.label,90),detail:clean(s.detail,160)})),
      excerpts:passages(input.pages||[],input.question||'',input.page||1).filter(p=>p.page===input.page),
      selectedLabels:features.slice(0,24).map(f=>clean(f.label,60)),partial:analysis?.partial||features.length>24};
  });
  const q=fold(question.question||'');
  const limitations=say(lang,'Comparaison des pages citées. Vérifier les axes, les cotes et les indices avant exécution.',
    'Comparison of the cited pages. Check grids, dimensions and revisions before work.',
    'Comparación de las páginas citadas. Verifica ejes, cotas y revisiones antes de ejecutar.');
  const summary=sheets.map((sheet,i)=>{
    const {label,detail,page}=sources[i];
    const {total,openIncludingVerification:active}=sheet.planIssues;
    const reg=sheet.roomRegister;
    const rooms=reg&&reg.numberedBedrooms===reg.numberedRooms?reg.numberedBedrooms:undefined;
    const numbers=reg?.identifiers||[];
    const list=numbers.length<=16&&numbers.length===rooms?' ('+numbers.join(', ')+')':'';
    const roomText=rooms===1?say(lang,'1 chambre numérotée','1 numbered bedroom','1 habitación numerada'):
      say(lang,rooms+' chambres numérotées',rooms+' numbered bedrooms',rooms+' habitaciones numeradas');
    return sheet.sheet+' · '+[label,detail,'p. '+page].filter(Boolean).join(' · ')+'\n'+
      (rooms?roomText+list+'. ':'')+
      say(lang,'Réserves du plan — '+total+' au total, '+active+' en cours ou à vérifier.',
        'Drawing issues — '+total+' total, '+active+' open or awaiting verification.',
        'Incidencias del plano — '+total+' en total, '+active+' abiertas o pendientes de verificación.');
  }).join('\n\n');
  const countOnly=/\b(nombre|combien|count|how many|cuantas|cantidad)\b/.test(q)&&
    /\b(chambres?|pieces?|rooms?|bedrooms?|habitaciones|reservas?|issues?|reserves?)\b/.test(q)&&
    !/\b(surfaces?|dimensions?|problemes?|ecarts?|techniques?|avec (?:des |une? |les? )?(?:reserves?|issues?|chambres?)|sans|seulement|retard|par|cloturees?|types?|pmr|ada|jointes?)\b/.test(q);
  if(countOnly&&sheets.every(s=>s.roomRegister&&!s.roomRegister.partial&&s.roomRegister.numberedBedrooms===s.roomRegister.numberedRooms)){
    return {text:summary,mode:'rules',sources,warning:limitations};
  }
  const context={site:clean(d.site.name),planComparison:true,sheets,
    history:question.history?.slice(-4).map(h=>({role:h.role,text:clean(h.text,420)})),
    sources:sources.map(({label,detail,page,kind},i)=>({n:i+1,label,detail,page,kind}))};
  const pack=()=>JSON.stringify(context);
  if(pack().length>34000)for(const sheet of sheets){
    sheet.selectedLabels=sheet.selectedLabels.slice(0,6);
    sheet.exampleIssues=sheet.exampleIssues.slice(0,2);
    sheet.partial=true;
  }
  // Keep the text, geometries, page numbers and user corrections from the
  // original sheets. Only the two visual overviews cross this size gate.
  // Two authorized sheets can reference the same raster. Never submit that
  // as two independent views, or a single unbounded image for both sheets.
  const views=images.length===1?undefined:await comparisonOverviews(images);
  if(!views)return {text:summary,sources,mode:'rules',warning:say(lang,
    'Comparaison visuelle indisponible. Seules les données relevées sur chaque feuille sont affichées.',
    'Visual comparison unavailable. Only the records for each sheet are shown.',
    'Comparación visual no disponible. Solo se muestran los datos de cada plano.')};
  const reduced=views!==images;
  const warning=!views.length?limitations+' '+say(lang,
    'Comparaison sur les relevés des deux feuilles, sans images.',
    'Compared the records on both sheets without images.',
    'Comparación de los datos de ambos planos, sin imágenes.'):reduced?limitations+' '+say(lang,
    'Vues réduites pour la comparaison. Contrôler les détails fins sur les originaux.',
    'Reduced comparison images. Check fine details on the originals.',
    'Vistas reducidas para comparar. Comprobar los detalles en los originales.'):limitations;
  try{
    const model=await runModel(admin,{lang,task:'plan',question:question.question||'',context:pack(),images:views});
    return {text:model.text,sources,mode:'model',remaining:model.remaining,limit:model.limit,warning};
  }catch(error){
    // Never retry a paid inference or show rejected content. Only a
    // validation failure can fall back to the already authorized records.
    if(!(error instanceof ModelError) || error.code!=='MODEL')throw error;
    return {text:summary,sources,mode:'rules',...await readBudget(admin),warning:say(lang,
      'Réponse IA rejetée au contrôle. Seuls les relevés des deux feuilles sont affichés. Aucun nouvel essai automatique.',
      'AI answer failed validation. Only the two sheet records are shown. No automatic retry.',
      'La respuesta de IA no superó la validación. Solo se muestran los datos de ambos planos. Sin reintento automático.')};
  }
}
