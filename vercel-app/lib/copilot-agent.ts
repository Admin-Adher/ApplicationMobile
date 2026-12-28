import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { fold,passages } from '../../lib/copilot/retrieval';
import { initialReviews } from '../../lib/copilot/plan-initial-reviews';
import { openPlanBundle } from './copilot-opening';
import { planMediaType } from '../../lib/copilot/plan-wire';
import { preparedPart } from '../../lib/copilot/prepared-plan';
import type { Row,Snapshot } from './copilot-data';
import { check } from './copilot-input';
import { evidence, find, say } from './copilot-evidence';
import { answer,type SupportingEvidence } from './copilot-engine';
import { planMemory } from './copilot-memory';
import { resolveFile } from './copilot-scope';
import { compareSheets,compareWords } from './copilot-compare';
import type { SurveySheet } from './copilot-survey';
import { buildingInventory,wholeSite } from './copilot-building';
import { createSurvey,type Survey } from './copilot-batch';
import { compareCatalogue } from './copilot-catalogue';
import { runModel } from './copilot-model';
import { relatedDocuments,relatedOperations,isTechnical } from './copilot-technical';
import { siteContext,withSiteTools } from './copilot-site-context';

type Auth=Parameters<typeof resolveFile>[0];
type Scope=Parameters<typeof resolveFile>[1];
type FileRef={kind:'document'|'plan';row:Row};
const roomWords=/\b(pieces?|chambres?|rooms?|bedrooms?|habitacion(?:es)?|dormitorios?|cuartos?)\b/;
const drawingWords=/\b(plans?|drawings?|floorplans?|sheets?|planos?|pdfs?)\b/;
const siteWords=/\b(tout le chantier|ensemble du chantier|tous les batiments|tous les plans|chantier entier|tout le projet|ensemble du projet|whole site|entire project|all buildings|toda la obra|todo el proyecto)\b/;
const issueWords=/\b(reserves?|observations?|defauts?|incidencias?|reservas?|issues?|defects?|pins?)\b/;
const fileWords=/\b(pdf|documents?|dossier|cctp|documentos?|file)\b/;
const mentions=(q:string,value:unknown,min=3)=>{
  const key=typeof value==='string'?fold(value):'';
  return key.length>=min&&(' '+q+' ').includes(' '+key+' ');
};

// A title is not a primary key. Search only records in this freshly
// authorized snapshot, then ask for clarification instead of guessing.
function choices(d:Snapshot,input:Input):FileRef[] {
  const q=fold(input.question||'');
  const plans=d.plans.map(row=>({kind:'plan' as const,row}));
  const docs=d.documents.map(row=>({kind:'document' as const,row}));
  const previous=input.history?.filter(h=>h.role==='user').at(-1)?.text;
  const prior=fold(previous??'');
  const named=[...plans,...docs].filter(({row})=>mentions(q,row.name));
  const buildings=plans.filter(({row})=>mentions(q,row.building));
  const roomQuestion=roomWords.test(q)&&!/\b(jointes?|froides?)\b/.test(q)&&!issueWords.test(q)&&
    (isTechnical(q)||/\b(combien|nombre|compter|count|cuantas|how many)\b/.test(q));
  const planQuestion=drawingWords.test(q)||roomQuestion;
  const clarification=buildings.length>0&&(drawingWords.test(prior)||roomWords.test(prior));
  if(!named.length&&!planQuestion&&!clarification&&!fileWords.test(q))return [];
  if(!named.length&&!clarification&&!roomQuestion&&!relatedDocuments.test(q)&&
    !/\b(ce|cet|le plan|la feuille|ceci|lire|lis|this|read|este|lee)\b/.test(q))return [];
  if(!named.length&&!planQuestion&&relatedDocuments.test(q)){
    return documentChoices(d,q);
  }
  let matches=named.length?named:planQuestion||clarification?plans:docs;
  if(clarification&&!named.length){
    const same=matches.filter(({row})=>mentions(prior,row.name));
    if(same.length)matches=same;
  }
  if(buildings.length&&matches.every(m=>m.kind==='plan')){
    matches=matches.filter(m=>buildings.includes(m));
  }
  const exact=matches.filter(({row})=>mentions(q,row.level,2));
  return exact.length?exact:matches;
}

function clarify(input:Input,options:FileRef[]):Result{
  const sources=options.slice(0,8).map(({kind,row})=>evidence(kind,row,input.lang));
  const list=sources.map(s=>'• '+[s.label,s.detail].filter(Boolean).join(' · ')).join('\n');
  return {mode:'rules',sources,text:say(input.lang,
    'Quel fichier dois-je lire ? Précise le bâtiment et le niveau ou ouvre le plan voulu.',
    'Which file should I read? Specify the building and floor or open the plan.',
    '¿Qué archivo debo leer? Indica el edificio y la planta o abre el plano.')+'\n'+list};
}

function documentChoices(d:Snapshot,q:string):FileRef[]{
  const named=d.documents.filter(row=>mentions(q,row.name));
  const term=q.match(relatedDocuments)?.[0];
  return (named.length?named:term?d.documents.filter(row=>mentions(fold([row.name,row.category].join(' ')),term)):[])
    .map(row=>({kind:'document',row}));
}

function selectedPage(input:Input){
  const messages=[input.question,...(input.history||[]).filter(h=>h.role==='user').reverse().map(h=>h.text)];
  for(const value of messages){
    const number=fold(value||'').match(/\b(?:page|pagina|sheet|feuille) (\d{1,4})\b/)?.[1];
    if(number)return Number(number);
  }
  return 1;
}

async function loadSheet(request:Request,auth:Auth,scope:Scope,input:Input,ref:FileRef,page=selectedPage(input),survey?:Survey):Promise<SurveySheet|Result>{
  const {kind,row}=ref;
  const {lang,projectId,question}=input;

  check(page>=1);
  const file:Input=kind==='plan'?{projectId,lang,task:'plan',planId:row.id}:{projectId,lang,task:'search',documentId:row.id};
  let opened:Row|undefined,surveyIdentity:string|undefined;
  const imageFile=kind==='plan'?row.file_type==='image':row.type==='photo'||/\.(?:png|jpe?g|webp)$/i.test(row.name||'');
  if(kind==='plan'&&page===1&&!imageFile){
    const headers=new Headers(request.headers);
    headers.delete('x-buildtrack-compare');
    headers.delete('x-buildtrack-plan-catalog');
    headers.set('x-buildtrack-prepared','1');
    headers.set('accept',planMediaType);
    const bundle=await openPlanBundle(new Request(request.url,{headers,signal:request.signal}),file,page,survey);
    opened=bundle?.data;
    surveyIdentity=bundle?.surveyIdentity;
  }
  check(!request.signal.aborted,'NETWORK');
  const resolved=opened??await resolveFile(auth,scope,file);
  const assetId=resolved.assetId;
  check(typeof assetId==='string'&&assetId,'FORBIDDEN');
  const prepared=kind==='plan'?preparedPart(opened?.prepared,row.id,assetId,page):undefined;
  const source:Source=evidence(kind,row,lang);
  const raw=async()=>{
    if(typeof resolved.url!=='string'||!resolved.url)return;
    const reader=await import('./copilot-file-reader');
    if(!imageFile&&survey)return reader.readPrivatePdf(resolved.url,question??'',request.signal,page,true,true);
    if(!imageFile)return reader.readPrivatePdf(resolved.url,question??'',request.signal,page,kind==='plan');
    const image=page===1?await reader.readPrivateImage(resolved.url,request.signal):undefined;
    return image?{pageCount:1,images:[image],pages:[]}:undefined;
  };
  const additional=survey&&prepared&&prepared.pageCount>1?await raw():undefined;
  const part=prepared&&additional?{...prepared,pages:[...prepared.pages,...additional.pages.filter(p=>p.page!==1)]}
    :prepared??await raw();
  check(!request.signal.aborted,'NETWORK');
  if(!part||(!part.images?.length&&!part.pages.some(p=>(survey||p.page===page)&&p.text.trim()))){
    return {mode:'rules',sources:[source],text:say(lang,
      'Je n’ai pas pu lire la page '+page+' de ce fichier. Vérifie la page ou essaie « Lire le plan ». Les repères des réserves ne permettent pas de compter les pièces.',
      'I could not read page '+page+' of this file. Check the page or open the drawing. Issue pins do not count rooms.',
      'No pude leer la página '+page+' del archivo. Comprueba la página o abre el plano. Las incidencias no permiten contar habitaciones.')};
  }
  // An uncached download may race a replacement or a loss of access.
  if(!prepared||additional)await resolveFile(auth,scope,{...file,assetId});
  const owner=auth.authority.userId;
  const binding={lang,projectId,planId:row.id,assetId,page,pinLinks:true as const,roomExamples:true as const};
  const memory=prepared?(initialReviews(owner,binding,opened?.reviews)?.(owner,binding)
    ??await planMemory(auth,scope,binding)):undefined;
  check(!request.signal.aborted,'NETWORK');
  return {source,...(survey&&prepared&&surveyIdentity?{surveyIdentity}:{}),memory:memory??{version:0,revisions:[]},input:{...file,assetId,page,question,today:input.today,history:input.history,
    focus:{kind,id:row.id},analysis:prepared?.analysis,images:part.images,pages:part.pages,pageCount:part.pageCount}};
}

// The model cannot select an organization, send a URL, mutate a record or
// choose an arbitrary query. Routing and exact counts are calculated locally.
export async function siteChat(request:Request,auth:Auth,scope:Scope,input:Input,d:Snapshot,enabled:boolean):Promise<Result>{
  check(enabled,'UNAVAILABLE');
  check(input.task==='chat'&&input.projectId===scope.projectId&&d.site.id===scope.projectId,'FORBIDDEN');
  check(!request.signal.aborted,'NETWORK');
  if(input.brief&&!wholeSite.test(fold(input.question||'')))return answer(auth.supabase,input,d,enabled);
  const previous=input.history?.filter(h=>h.role==='user').at(-1)?.text;
  const prior=fold(previous??'');
  let q=fold(input.question||'');
  let file:FileRef|undefined;
  if(input.focus){
    const {kind,id}=input.focus;
    const groups={reserve:d.reserves,task:d.tasks,visit:d.visits,company:d.companies,plan:d.plans,document:d.documents};
    const row=find(groups[kind],id);
    if(kind==='plan'||kind==='document')file={kind,row};
    if(kind==='reserve'&&row.plan_id&&drawingWords.test(q)&&roomWords.test(q)){
      file={kind:'plan',row:find(d.plans,row.plan_id)};
    }
  }

  let survey:Survey|undefined;
  const load=(row:Row,selection:Row[])=>{
    survey??=createSurvey(auth,input.projectId,selection.map(p=>p.id));
    return loadSheet(request,auth,scope,input,{kind:'plan',row},1,survey);
  };
  const building=await buildingInventory(input,d,file?.kind==='plan'?file.row:undefined,load,request.signal,model=>runModel(auth.supabase,model));
  if(building)return building;
  if(wholeSite.test(q)&&(drawingWords.test(q)||roomWords.test(q)||isTechnical(q)||compareWords.test(q))&&
    (!issueWords.test(q)||isTechnical(q)||compareWords.test(q))){
    return compareCatalogue(auth.supabase,input,d,load,request.signal);
  }
  if(input.focus&&(siteWords.test(q)||wholeSite.test(q))&&!/\b(batiment|building|edificio)\b/.test(q)){
    const whole={...input,focus:undefined};
    const current=await withSiteTools(scope,whole,{...d,siteTools:undefined});
    return answer(auth.supabase,whole,current,enabled);
  }
  const followup=previous&&q.split(' ').length<=10&&!issueWords.test(q)&&!roomWords.test(q)&&!isTechnical(q)&&
    (drawingWords.test(prior)||roomWords.test(prior)||compareWords.test(prior))&&
    d.plans.some(r=>mentions(q,r.building)||mentions(q,r.name));
  if(followup){
    input={...input,question:previous};
    q=prior+' '+q;
  }
  if((!file||file.kind==='plan')&&compareWords.test(q)&&!relatedDocuments.test(q)&&
    (drawingWords.test(q)||d.plans.some(p=>mentions(q,p.name)||mentions(q,p.building)||mentions(q,p.level,2)))){
    const selected=file?.row;
    const others=d.plans.filter(p=>p.id!==selected?.id);
    const named=others.filter(p=>mentions(q,p.name)||mentions(q,p.name?.split(' ')[0],5));
    const buildings=others.filter(p=>mentions(q,p.building));
    const levels=others.filter(p=>mentions(q,p.level,2));
    let candidates=named.length?named:others;
    if(buildings.length)candidates=candidates.filter(p=>buildings.includes(p));
    if(levels.length)candidates=candidates.filter(p=>levels.includes(p));
    if(selected&&levels.length&&!buildings.length&&selected.building){
      candidates=candidates.filter(p=>p.building===selected.building);
    }
    if(selected&&buildings.length&&candidates.length>1){
      const same=candidates.filter(p=>fold(p.name)===fold(selected.name)&&fold(p.level||'')===fold(selected.level||''));
      if(same.length===1)candidates=same;
    }
    const pair=selected?[selected,...candidates]:candidates;
    if(pair.length!==2||(!named.length&&!buildings.length&&!levels.length)){
      const refs=(candidates.length?candidates:others).map(row=>({kind:'plan' as const,row}));
      const result=clarify(input,refs);
      result.text=say(input.lang,
        'Pour comparer les plans, précise '+(selected?'le second plan':'les deux plans')+' par titre, bâtiment et niveau.',
        'Specify the drawings by title, building and floor for comparison.',
        'Para comparar, indica los planos por título, edificio y planta.')+'\n'+result.text.split('\n').slice(1).join('\n');
      return result;
    }
    const [a,b]=await Promise.all(pair.map(row=>loadSheet(request,auth,scope,input,{kind:'plan',row})));
    if('mode' in a)return a;
    if('mode' in b)return b;
    check(!request.signal.aborted,'NETWORK');
    return compareSheets(auth.supabase,input,d,[a,b]);
  }

  if(!file&&!input.focus&&!siteWords.test(q)){
    const options=choices(d,{...input,question:q});
    if(options.length>1)return clarify(input,options);
    file=options[0];
  }
  if(!file)return answer(auth.supabase,input,d,enabled);
  const focus={kind:file.kind,id:file.row.id};
  const selected={...input,focus};
  // Status lists and deadlines are database questions. Do not fetch a PDF
  // or pay for vision unless the answer needs drawing evidence.
  if(file.kind==='plan'&&issueWords.test(q)&&!roomWords.test(q)&&!isTechnical(q)&&!relatedOperations.test(q)&&
    !/\b(ou|localise|position|place|dessin|image|where|locate|donde|situa|zones?)\b/.test(q)){
    return answer(auth.supabase,selected,d,enabled);
  }
  const doc=file.kind==='plan'&&relatedDocuments.test(q)?documentChoices(d,q):[];
  if(doc.length>1)return clarify(input,doc);
  const sheet=await loadSheet(request,auth,scope,selected,file);
  if('mode' in sheet)return sheet;
  let support:SupportingEvidence|undefined;
  if(file.kind==='plan'&&(relatedDocuments.test(q)||relatedOperations.test(q))){
    support={sources:[],extra:{}};
    if(relatedOperations.test(q)){
      const whole={...input,focus:undefined};
      const site=await withSiteTools(scope,whole,{...d,siteTools:undefined});
      support.extra=siteContext(site,whole,input.today||new Date().toISOString().slice(0,10));
    }
    if(relatedDocuments.test(q)){
      const other=doc[0]?await loadSheet(request,auth,scope,selected,doc[0],1):undefined;
      const excerpts=other&&'input' in other?passages(other.input.pages||[],input.question||'',1).slice(0,3):[];
      if(other&&'input' in other&&excerpts.length){
        support.sources=excerpts.map(p=>({...other.source,page:p.page,detail:p.text}));
        support.extra.documentCoverage={pages:other.input.pageCount,searched:Math.min(other.input.pageCount||1,12)};
      }else{
        support.extra.requestedDocument='unavailable';
        support.notice=say(input.lang,'Document complémentaire introuvable ou illisible. Le rapprochement reste à vérifier.',
          'Supporting document missing or unreadable. Cross-check pending.',
          'Documento complementario no encontrado o ilegible. Verificación pendiente.');
      }
    }
  }
  check(!request.signal.aborted,'NETWORK');
  const result=await answer(auth.supabase,sheet.input,d,enabled,sheet.memory,support);
  // Archive only navigable sources. Text excerpts and private links stay server-side.
  const cited:Source[]=[];
  for(const s of result.sources){
    if(s.id===sheet.source.id&&s.kind===sheet.source.kind)cited.push({...sheet.source,page:s.page??sheet.input.page});
    else if(s.kind==='reserve')cited.push(evidence('reserve',find(d.reserves,s.id),input.lang));
    else if(s.kind==='document'&&doc[0]?.row.id===s.id)cited.push({...evidence('document',doc[0].row,input.lang),page:s.page});
  }
  if(!cited.some(s=>s.id===sheet.source.id&&s.kind===sheet.source.kind))cited.unshift({...sheet.source,page:sheet.input.page});
  return {...result,sources:cited.slice(0,12)};
}
