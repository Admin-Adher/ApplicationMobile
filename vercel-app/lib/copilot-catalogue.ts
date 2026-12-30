import type { SupabaseClient } from '@supabase/supabase-js';
import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { passages,relevance,terms } from '../../lib/copilot/retrieval';
import type { Snapshot } from './copilot-data';
import { clean,say } from './copilot-evidence';
import { runModel } from './copilot-model';
import { technicalReading,type Annotation } from './copilot-technical';
import { coverageLine,incomplete,surveyPlans,type SurveyLoader } from './copilot-survey';

type Hit={source:Source;score:number;excerpt:string;facts?:Record<string,unknown>;exact:boolean;partial:boolean;
  clipped:boolean;location?:{building:string;level:string}|null};
type Witness={hit:Hit;value:string};
type Group={building:string;level:string;room:string;kind:Annotation['kind'];values:Map<string,Witness>};

// Never fold away meaningful signs, punctuation or leading zeros. Missing
// locations provide evidence on that page only, never a shared grouping key.
function location(value:unknown){
  if(typeof value!=='string')return '';
  const name=value.normalize('NFC').trim().replace(/\s+/g,' ');
  return /^(?:[-–—?]+|n\/?a|unknown|inconnue?|non (?:renseign[eé]e?|affect[eé]e?)|unassigned|sin asignar|desconocid[oa])$/i.test(name)||
    /(?:[:][\/]{2}|www\.|@|[<>])/i.test(name)?'':name;
}

function record(groups:Map<string,Group>,building:string,level:string,hit:Hit,items:Annotation[]){
  for(const {room,kind,key,value} of items){
    const id=JSON.stringify([building.toLowerCase(),level.toLowerCase(),room,kind]);
    let group=groups.get(id);
    if(!group){
      group={building,level,room,kind,values:new Map()};
      groups.set(id,group);
    }
    const previous=group.values.get(key);
    if(!previous||previous.hit.partial&&!hit.partial)group.values.set(key,{hit,value});
  }
}

function excerptFor(hit:Hit,query:string[],budget:number){
  if(hit.exact||hit.excerpt.length<=budget)return hit.excerpt.slice(0,budget);
  let start=0,score=-1;
  for(let i=0;i<hit.excerpt.length;i+=Math.floor(budget/2)){
    const next=relevance(query,hit.excerpt.slice(i,i+budget));
    if(next>score){score=next;start=i;}
  }
  return hit.excerpt.slice(start,start+budget);
}

// Score the whole collection before selecting material for the language
// model. Its context window is a presentation budget, not a file filter.
export async function compareCatalogue(admin:SupabaseClient,input:Input,d:Snapshot,load:SurveyLoader,
    signal:AbortSignal):Promise<Result>{
  const {lang}=input;
  const question=input.question||'';
  const query=terms(question).filter(x=>!(/^(plans?|drawings?|projet|site|batiments?|tous|all|buildings?|planos?|edificios?)$/).test(x));
  const hits:Hit[]=[];
  const groups=new Map<string,Group>();
  let unlocated=0;
  const coverage=await surveyPlans(input,d.plans,load,signal,(row,sheet)=>{
    const {source,memory,input:file}=sheet;
    const {facts,dimensions}=technicalReading({...file,question},memory,source);
    const raw=file.pages?.[0]?.text?.trim()||file.analysis?.lines.map(l=>l[2]).join('\n')||'';
    const passage=passages([{page:file.page!,text:raw}],query.join(' '),file.page!)[0]?.text||'';
    // The highest scoring passage can be a repeated title or distant note.
    // Keep an exact, unit-bearing room annotation even if it is only in OCR.
    const line=dimensions?.targeted?dimensions.line:undefined;
    const text=line&&!passage.startsWith(line)?line+'\n'+passage:passage;
    const excerpt=clean(text,1600);
    if(!excerpt)return;
    const score=relevance(query,excerpt)+relevance(query,source.label+' '+source.detail);
    const hit:Hit={source,score,excerpt,facts,exact:!!line,partial:!!facts?.partial||raw.length>=120000||!!file.analysis?.partial,
      clipped:text.length>1600||raw.replace(/\s+/g,' ').trim().length>passage.length};
    hits.push(hit);
    if(!dimensions?.observations.length)return;
    const building=location(row.building),level=location(row.level);
    hit.location=building&&level?{building:clean(building,80),level:clean(level,50)}:null;
    if(!building||!level){unlocated++;return;}
    record(groups,building,level,hit,dimensions.observations);
  });
  const line=coverageLine(coverage,lang);
  if(!hits.length)return {mode:'rules',sources:[],text:line+' '+say(lang,
    'Aucun texte exploitable pour ce rapprochement.','No readable text for this comparison.','Sin texto legible para esta comparación.')};
  hits.sort((a,b)=>Number(b.exact)-Number(a.exact)||b.score-a.score);
  const disputes=[...groups.values()].filter(g=>g.values.size>1);
  // Put both sides of each discrepancy in front of ordinary search hits.
  // Reserve room for the structured cross-check with valid source numbers.
  const examples=disputes.slice(0,4).map(group=>({group,witnesses:[...group.values.values()].slice(0,2)}));
  const priority=new Set(examples.flatMap(e=>e.witnesses.map(w=>w.hit)));
  const context={site:clean(d.site.name),coverage,matchingPages:hits.filter(h=>h.exact||h.score>0).length,
    partial:incomplete(coverage)||hits.length<coverage.pages||disputes.length>examples.length||unlocated>0,
    projectWide:true,excerptsOnly:true,unlocatedDimensionPages:unlocated,dimensionConflictCount:disputes.length,
    dimensionConflicts:[] as Record<string,unknown>[],
    history:input.history?.slice(-4).map(h=>({role:h.role,text:clean(h.text,400)})),
    sources:[] as Record<string,unknown>[]};
  const sources:Source[]=[];
  const indices=new Map<Hit,number>();
  const budget=Math.min(1600,Math.max(180,Math.floor(26000/hits.length)-230));
  for(const hit of [...priority,...hits]){
    if(indices.has(hit))continue;
    const {kind,label,detail,page}=hit.source;
    const excerpt=excerptFor(hit,query,budget);
    const n=sources.length+1;
    const excerptClipped=hit.clipped||hit.excerpt.length>budget;
    context.sources.push({n,kind,label:clean(label,220),detail:clean(detail,520),page,excerpt,
      location:hit.location,partial:hit.partial,excerptClipped,technicalReading:hit.facts});
    if(JSON.stringify(context).length>(disputes.length?30000:34500)){
      context.sources.pop();context.partial=true;break;
    }
    if(hit.partial||excerptClipped)context.partial=true;
    indices.set(hit,n);
    sources.push(hit.source);
  }
  const alerts:string[]=[];
  const evidence:Source[]=[];
  for(const {group,witnesses} of examples){
    if(witnesses.some(w=>!indices.has(w.hit))){context.partial=true;continue;}
    const {room,kind}=group;
    const building=clean(group.building,80),level=clean(group.level,50);
    const readings=witnesses.map(({hit,value})=>({n:indices.get(hit),page:hit.source.page,value,partial:hit.partial}));
    context.dimensionConflicts.push({building,level,room,kind,readings,distinctValues:group.values.size});
    if(JSON.stringify(context).length>34500){context.dimensionConflicts.pop();context.partial=true;break;}
    if(group.values.size>readings.length)context.partial=true;
    evidence.push(...witnesses.map(w=>w.hit.source));
    const values=readings.map((r,i)=>{
      const label=clean(witnesses[i].hit.source.label,36);
      const name=label&&!/[:@<>]|www\./i.test(label)?label+', ':'';
      return r.value+' ('+name+'p. '+r.page+')';
    }).join(' / ');
    alerts.push([building,level,room,values].join(' · '));
  }
  const model=await runModel(admin,{lang,task:'chat',question,context:JSON.stringify(context),images:[]});
  const cited=model.citations.map(n=>sources[n-1]).filter(Boolean);
  if(!evidence.length&&hits[0].exact&&indices.has(hits[0]))evidence.push(hits[0].source);
  const references=[...new Set([...evidence,...(cited.length?cited:sources)])].slice(0,12);
  const warning=[line];
  if(disputes.length){
    const fraction=alerts.length<disputes.length?' ('+alerts.length+'/'+disputes.length+')':'';
    warning.push(say(lang,
      'Cotes contradictoires'+fraction+'. Vérifier les vues et les indices avant de choisir une valeur.',
      'Conflicting dimensions'+fraction+'. Check the views and revisions before choosing a value.',
      'Cotas contradictorias'+fraction+'. Comprueba las vistas y revisiones antes de elegir un valor.'),...alerts);
  }
  if(unlocated)warning.push(say(lang,
    'Bâtiment ou niveau non renseigné pour certaines cotes. Elles restent séparées.',
    'Some dimensions lack a building or level and were kept separate.',
    'Falta el edificio o nivel de algunas cotas. Se han mantenido separadas.'));
  if(!disputes.length)warning.push(say(lang,
    'Comparaison des extraits de texte et des cotes lisibles. Vérifier les vues et les indices avant exécution.',
    'Comparison of excerpts and legible dimensions. Check views and revisions before work.',
    'Comparación de extractos y cotas legibles. Verifica las vistas y revisiones antes de ejecutar.'));
  if(context.partial)warning.push(say(lang,'Synthèse partielle.','Partial summary.','Síntesis parcial.'));
  return {mode:'model',text:model.text,sources:references,remaining:model.remaining,limit:model.limit,
    warning:warning.join('\n'),...(disputes.length?{reliability:'ambiguous' as const}:{})};
}
