import type { SupabaseClient } from '@supabase/supabase-js';
import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { passages,relevance,terms } from '../../lib/copilot/retrieval';
import type { Snapshot } from './copilot-data';
import { clean,say } from './copilot-evidence';
import { runModel } from './copilot-model';
import { technicalReading } from './copilot-technical';
import { coverageLine,incomplete,surveyPlans,type SurveyLoader } from './copilot-survey';

type Hit={source:Source;score:number;excerpt:string;facts?:Record<string,unknown>};

// Score the whole collection before selecting material for the language
// model. Its context window is a presentation budget, not a file filter.
export async function compareCatalogue(admin:SupabaseClient,input:Input,d:Snapshot,load:SurveyLoader,
    signal:AbortSignal):Promise<Result>{
  const {lang}=input;
  const question=input.question||'';
  const query=terms(question).filter(x=>!(/^(plans?|drawings?|projet|site|batiments?|tous|all|buildings?|planos?|edificios?)$/).test(x));
  const hits:Hit[]=[];
  const coverage=await surveyPlans(input,d.plans,load,signal,(_row,sheet)=>{
    const {source,memory,input:file}=sheet;
    const raw=file.pages?.[0]?.text||file.analysis?.lines.map(l=>l[2]).join(' ')||'';
    const excerpt=passages([{page:file.page!,text:raw}],query.join(' '),file.page!)[0]?.text;
    if(!excerpt)return;
    const score=relevance(query,excerpt)+relevance(query,source.label+' '+source.detail);
    const facts=technicalReading(file,memory,source).facts;
    hits.push({source,score,excerpt:clean(excerpt,1600),facts});
  });
  const line=coverageLine(coverage,lang);
  if(!hits.length)return {mode:'rules',sources:[],text:line+' '+say(lang,
    'Aucun texte exploitable pour ce rapprochement.','No readable text for this comparison.','Sin texto legible para esta comparación.')};
  hits.sort((a,b)=>b.score-a.score);
  const context={site:clean(d.site.name),coverage,matchingPages:hits.filter(h=>h.score>0).length,
    partial:incomplete(coverage)||hits.length<coverage.pages,projectWide:true,excerptsOnly:true,
    history:input.history?.slice(-4).map(h=>({role:h.role,text:clean(h.text,400)})),
    sources:[] as Record<string,unknown>[]};
  const sources:Source[]=[];
  const budget=Math.min(1600,Math.max(180,Math.floor(26000/hits.length)-230));
  for(const hit of hits){
    const {kind,label,detail,page}=hit.source;
    const excerpt=hit.excerpt;
    let start=0,score=-1;
    for(let i=0;i<excerpt.length;i+=Math.max(1,Math.floor(budget/2))){
      const next=relevance(query,excerpt.slice(i,i+budget));
      if(next>score){score=next;start=i;}
    }
    context.sources.push({n:sources.length+1,kind,label,detail,page,excerpt:excerpt.slice(start,start+budget),technicalReading:hit.facts});
    if(JSON.stringify(context).length>34500){context.sources.pop();context.partial=true;break;}
    sources.push(hit.source);
  }
  const model=await runModel(admin,{lang,task:'chat',question,context:JSON.stringify(context),images:[]});
  const cited=model.citations.map(n=>sources[n-1]).filter(Boolean);
  return {mode:'model',text:model.text,sources:(cited.length?cited:sources).slice(0,12),remaining:model.remaining,limit:model.limit,
    warning:line+' '+say(lang,
      'Comparaison des extraits de texte et des cotes lisibles. Vérifier les vues et les indices avant exécution.',
      'Comparison of excerpts and legible dimensions. Check views and revisions before work.',
      'Comparación de extractos y cotas legibles. Verifica las vistas y revisiones antes de ejecutar.')+
      (context.partial?' '+say(lang,'Synthèse partielle.','Partial summary.','Síntesis parcial.'):'')};
}
