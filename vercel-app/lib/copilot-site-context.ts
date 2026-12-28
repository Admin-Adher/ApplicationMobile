import type { SupabaseClient } from '@supabase/supabase-js';
import type { Input } from '../../lib/copilot/contracts';
import { fold, relevance, terms } from '../../lib/copilot/retrieval';
import { readProgress } from '../../lib/plan-progress/core';
import type { Row, Snapshot, TechnicalPassage } from './copilot-data';
import { visitWork } from './copilot-evidence';
import { check, civilDay } from './copilot-input';
import { protectedProgress, type progressReader } from './copilot-site-progress';

type Scope = { user: SupabaseClient; org: string; projectId: string; enabled: boolean;
  readProgressV3?:ReturnType<typeof progressReader> };
type Facts = NonNullable<Snapshot['siteTools']>[string];

// Only application-defined keys reach the prompt, never a status, label,
// person, identifier or address supplied by a row in the project.
function counts(rows:Row[], keys:string[], field='status') {
  const values:Record<string,number> = Object.fromEntries([...keys,'other'].map(k=>[k,0]));
  for (const row of rows) {
    const key = row[field];
    values[keys.includes(key) ? key : 'other']++;
  }
  return values;
}

function reserveFacts(rows:Row[],today:string) {
  const issues=rows.filter(r=>r.kind!=='observation');
  const active=issues.filter(r=>r.status!=='closed');
  const outstanding=active.filter(r=>r.status!=='verification');
  return {
    reserves:issues.length, observations:rows.length-issues.length,
    reserveStatus:counts(issues,['open','waiting','in_progress','verification','closed']),
    activeIncludingVerification:active.length,
    activePriority:counts(active,['critical','high','medium','low'],'priority'),
    overdueExcludingVerification:outstanding.filter(r=>civilDay(r.deadline)&&civilDay(r.deadline)<today).length,
    missingDeadlineExcludingVerification:outstanding.filter(r=>!civilDay(r.deadline)).length,
  };
}

function taskFacts(rows:Row[],today:string) {
  return {tasks:rows.length, taskStatus:counts(rows,['todo','in_progress','delayed','done']),
    overdueTasks:rows.filter(r=>r.status!=='done'&&civilDay(r.deadline)&&civilDay(r.deadline)<today).length};
}

function checklistFacts(items:Row[]) {
  const checked=items.filter(i=>(i?.done??i?.checked)===true).length;
  const unchecked=items.filter(i=>(i?.done??i?.checked)===false).length;
  return {items:items.length,checked,unchecked,unknown:items.length-checked-unchecked};
}

function companyFacts(d:Snapshot,company:Row,today:string) {
  const name=fold(company.name||'');
  const byName=!!name&&d.companies.filter(c=>fold(c.name||'')===name).length===1;
  const assigned=(value:unknown)=>value===company.id||(byName&&typeof value==='string'&&fold(value)===name);
  const reserves=d.reserves.filter(r=>assigned(r.company)||(Array.isArray(r.companies)&&r.companies.some(assigned)));
  return {matching:byName?'idOrUniqueName':'idOnly',...reserveFacts(reserves,today),...taskFacts(d.tasks.filter(t=>assigned(t.company)),today)};
}

function namedMatch(d:Snapshot,question:string,today:string) {
  const q=' '+fold(question)+' ';
  const named=(row:Row)=>{
    const name=typeof row.name==='string'?fold(row.name):'';
    return name.length>=3&&q.includes(' '+name+' ');
  };
  const companies=d.companies.filter(named);
  const lots=d.lots.filter(named);
  const plans=d.plans.filter(named);
  // Preserve the full-site totals alongside the filtered set. Never infer
  // an identity from a partial name, ambiguous title or the previous prompt.
  if(companies.length+lots.length+plans.length!==1)return;
  if(companies.length)return {scope:'namedCompany',...companyFacts(d,companies[0],today)};
  if(lots.length)return {scope:'namedLot',...reserveFacts(d.reserves.filter(r=>r.lot_id===lots[0].id),today)};
  return {scope:'namedPlan',...reserveFacts(d.reserves.filter(r=>r.plan_id===plans[0].id),today)};
}

// Counts come from every authorized row, independently of the limited list
// of illustrative source citations in the chat. A focused answer never
// receives site-wide data. Summary snapshots have no plans, lots or files.
export function siteContext(d:Snapshot,input:Input,today:string) {
  if (!input.projectId || input.projectId!==d.site.id || !['chat','summary'].includes(input.task) || input.brief) return {};
  const focus=input.focus;
  if(focus){
    const {id,kind}=focus;
    if(kind==='plan'&&d.plans.some(p=>p.id===id)){
      const current=d.progressBinding?.planId===id&&(!input.assetId||d.progressBinding.assetId===input.assetId);
      return {siteFacts:{scope:'selectedPlan',...reserveFacts(d.reserves.filter(r=>r.plan_id===id),today),
        progress:d.siteTools?.progress&&!current?{availability:'unavailable'}:d.siteTools?.progress}};
    }
    const company=kind==='company'&&d.companies.find(c=>c.id===id);
    if(company)return {siteFacts:{scope:'selectedCompany',...companyFacts(d,company,today)}};
    const visit=kind==='visit'&&d.visits.find(v=>v.id===id);
    if(visit)return {siteFacts:{scope:'selectedVisit',...reserveFacts(visitWork(d,visit),today),
      checklist:Array.isArray(visit.checklist_items)?checklistFacts(visit.checklist_items):undefined}};
    return {};
  }
  const technicalPassages=input.task==='chat'&&input.question
    ?d.technicalReading?.(input.projectId,input.question,today):undefined;
  return {technicalPassages,siteFacts:{
    scope:'wholeSite',...reserveFacts(d.reserves,today),...taskFacts(d.tasks,today),
    visits:d.visits.length,visitStatus:counts(d.visits,['planned','in_progress','completed']),
    affiliatedCompanies:d.companies.length,
    ...(input.task==='chat'?{
      lots:d.lots.length, currentPlans:d.plans.length, planTypes:counts(d.plans,['pdf','image'],'file_type'),
      documents:d.documents.length,documentTypes:counts(d.documents,['plan','report','technical','photo'],'type'),
      filtered:namedMatch(d,input.question??'',today),operations:d.siteTools?.progress?undefined:d.siteTools,
    }:{}),
  }};
}

type Tool = {
  intent:RegExp; table:string; fields:string;
  detailFields?:string;
  aggregate:(rows:Row[],today:string)=>Facts;
};

const tools:Record<string,Tool>={
  meetingReports:{
    intent:/\b(rapports?|comptes? rendus?|reunions?|decisions?|actions?|meetings?|reports?|minutes|informes?|reuniones|actas?|acciones)\b/,
    table:'project_meeting_reports',fields:'day:report->>date,actions:report->actions,decisions:report->decisions',
    aggregate:(rows,today)=>{
      check(rows.every(r=>Array.isArray(r.actions)&&Array.isArray(r.decisions)));
      const actions=rows.flatMap(r=>r.actions);
      const dates=rows.map(r=>civilDay(r.day)).filter(Boolean).sort();
      return {reports:rows.length, latestRecordedDate:dates[dates.length-1]||'unknown',
        decisions:rows.reduce((n,r)=>n+r.decisions.length,0), actions:actions.length,
        actionStatus:counts(actions,['pending','done']),
        overduePending:actions.filter(a=>a.status==='pending'&&civilDay(a.deadline)&&civilDay(a.deadline)<today).length};
    },
  },
  journal:{
    intent:/\b(journal|journaux|effectifs?|ouvriers?|equipes?|logbook|workers?|crews?|diario|obreros?|trabajadores?|travaux (realises|effectues)|materiaux (utilises|livres)|work done|trabajos realizados)\b/,
    table:'journal_entries',fields:'entry_date,worker_count',detailFields:'work_done,materials',
    aggregate:(rows,today)=>{
      const dates=rows.map(r=>civilDay(r.entry_date)).filter(Boolean).sort();
      const last=dates[dates.length-1];
      const oneCount=(day:string)=>{
        const reports=rows.filter(r=>civilDay(r.entry_date)===day);
        const workers=reports[0]?.worker_count;
        return reports.length===1&&Number.isSafeInteger(workers)&&workers>=0?workers:'unknown';
      };
      // A second entry on a day may refer to exactly the same people.
      return {entries:rows.length,days:new Set(dates).size,latestRecordedDate:last||'unknown',
        workersOnLastDate:last?oneCount(last):'unknown',workersToday:oneCount(today)};
    },
  },
  checks:{
    intent:/\b(check ?lists?|controles?|inspections?|verifications?|listas? de control)\b/,
    table:'checklists',fields:'items',detailFields:'created_at',
    aggregate:rows=>{
      check(rows.every(r=>Array.isArray(r.items)));
      return {checklists:rows.length,...checklistFacts(rows.flatMap(r=>r.items))};
    },
  },
  incidents:{
    intent:/\b(incidents?|accidents?|securite|safety|incidentes?|accidentes?|seguridad)\b/,
    table:'incidents',fields:'status,severity',detailFields:'title,reported_at',
    aggregate:rows=>({incidents:rows.length,status:counts(rows,['open','investigating','resolved']),
      severity:counts(rows,['minor','moderate','major','critical'],'severity')}),
  },
  handovers:{
    intent:/\b(oprs?|receptions?|handovers?|recepcion|recepciones)\b/,
    table:'oprs',fields:'status',detailFields:'title,date,items',
    aggregate:rows=>({oprs:rows.length,status:counts(rows,['draft','in_progress','signed'])}),
  },
};

// A row can include names and contact details even in a technical field.
// Only retain entire, short statements in a controlled trade vocabulary.
// Never remove an unknown word, number, condition or negation from a clause.
const trades=new Set(fold(
  'béton mortier ciment sable gravier granulats coulage bétonnage coffrage décoffrage ferraillage armature acier '+
  'poutre poteau dalle chape fondation voile linteau mur brique maçonnerie structure joint fissure carottage '+
  'façade isolation isolant laine roche membrane toiture toit terrasse étanchéité étanche infiltration fuite humidité eau pluie température '+
  'porte fenêtre menuiserie vitrage seuil cloison plafond plâtre placo doublage sol carrelage carreau faïence colle '+
  'peinture enduit résine revêtement finition faux silicone bois parquet métal aluminium verre '+
  'électricité électrique disjoncteur armoire tableau câble câblage prise éclairage luminaire raccordement terre '+
  'gaine réseau ventilation soufflage extraction cvc climatisation chauffage plomberie canalisation évacuation '+
  'tuyau tuyauterie tube pvc cuivre raccord vanne robinet robinetterie douche sanitaire wc lavabo descente siphon '+
  'pression débit pente niveau altitude épaisseur largeur hauteur longueur diamètre surface volume cote mesure '+
  'plan norme cctp dtu tolérance essai test conformité conforme résistance support ancrage fixation étaiement '+
  'sécurité incendie protection garde corps chute échafaudage escalier accès accessibilité pmr trémie ouverture '+
  'bâtiment bloc étage rdc zone aile nord sud ouest local technique hall circulation couloir chambre '+
  'salle bain cuisine balcon parking garage entresol extérieur intérieur jardin piscine bassin chantier '+
  'concrete cement roof floor steel wall beam slab waterproofing leak water pipe ventilation duct wiring plumbing '+
  'door window insulation crack fire safety pressure slope thickness height paint tiles cable joint ceiling drainage '+
  'hormigón concreto cemento acero cubierta impermeabilización fuga agua tubería conducto cableado puerta ventana '+
  'pintura muro losa viga grieta aislamiento incendio seguridad presión pendiente espesor altura desagüe'
).split(' '));
const wording=new Set(fold(
  'a au aux et de des du dans en le la les l il un une sur sous entre avec sans d par pour vers autour chaque ou '+
  'ce cette ces que qu qui même tout tous toutes depuis jusque jusqu après avant dès pendant puis sauf '+
  'si sinon tant condition uniquement seulement obligatoire requis requise nécessaire selon suivant suite lorsque '+
  'ne n pas aucun aucune non jamais ni interdit interdite refusé refusée impossible manque manquant '+
  'minimum maximum moins plus environ sous réserve attente réserves validé validée validation accepté acceptée '+
  'maintenir confirmer prévoir prévu prévue conserver arrêter arrêt suspendre suspendu suspendue '+
  'faire fait faite effectué effectuée effectuer réalisé réalisée réaliser doit doivent être est sont été reste '+
  'reprise reprendre refaire refait réparer réparation corriger correction remplacer remplacement changer '+
  'poser posé posée pose dépose déposer installer installé installée installation montage passer passage '+
  'renforcer renforcement couler coulé coulée appliquer appliqué application contrôler contrôlé contrôlée '+
  'contrôle tester testé testée vérifier vérifié vérifiée vérification essai surveiller inspection à valider '+
  'nettoyer nettoyage fermer fermeture traiter traitement achever terminé terminée fini fin démarrage démarrer '+
  'travaux travail en cours retard bloqué bloquée blocage défaut anomalie problème dégradation rupture risque '+
  'livraison livrer livré livrée reçu reçue utilisé utilisée fourni fournie fourniture stock matériau matériaux '+
  'sec sèche humide chaud chaude froid froide pluvial pluviale usée potable coupe feu armé armée armées '+
  'principal principale bas basse haut haute gauche droite horizontal verticale vertical supérieur supérieure inférieur inférieure '+
  'm mm cm kg mètre litre tonne sac rouleau palette dalle plaque barre panneau pièce bar degré x '+
  'the and of on in out to a an for with without by from at no not never if unless only must be before after '+
  'approved pending installed install checked check failed verify replace repair repaired work completed delivered '+
  'el los las un una de del en por para y con sin no si solo salvo antes después hasta obligatorio aprobado '+
  'aprobada pendiente instalado instalada revisar comprobar sustituir reparar colocar realizar trabajo entrega'
).split(' '));
const known=(set:Set<string>,word:string)=>set.has(word)||(word.endsWith('s')&&set.has(word.slice(0,-1)));

function statement(value:unknown){
  if(typeof value!=='string'||value.length>360)return;
  const text=value.normalize('NFC').replace(/\s+/g,' ').trim();
  if(!text||/[^a-zA-Z\d ²³°Øø×.,%<>=≤≥±'’()\-–]/u.test(text.normalize('NFD').replace(/[\u0300-\u036f]/g,''))||
      /\p{L}\.\p{L}|\b\d{6,}\b/u.test(text))return;
  // Only quantities with a unit are eligible. No phone numbers, arbitrary
  // room codes, record IDs or free-standing digit strings enter the context.
  const bare=text.replace(/\b\d{1,5}(?:[.,]\d{1,3})?\s*(?:mm|cm|m|kg|litres?|tonnes?|sacs?|rouleaux?|palettes?|bar|pa|kpa|mpa|kw|l|v|w|h|°c|%)(?:²|³|2|3)?(?![\p{L}\d])/giu,' ');
  if(/[\d²³]/.test(bare))return;
  const words=fold(bare).split(' ');
  if(!words.some(w=>known(trades,w))||!words.every(w=>known(trades,w)||known(wording,w)))return;
  return text;
}

function detailQuery(question:string,today:string){
  const q=fold(question);
  if(/\b(combien|nombre|total|effectifs?|ouvriers?|auteurs?|responsables?|personnes?|signatures?|contacts?|qui|telephone|mail|email|bilan complet|synthese complete|how many|workers?|who|full site report|cuantos?|quien|informe completo)\b/.test(q))return;
  const iso=question.match(/\b(\d{4}-\d\d-\d\d)\b/);
  const local=question.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/);
  const day=iso?civilDay(iso[1]):local?civilDay([local[3],local[2].padStart(2,'0'),local[1].padStart(2,'0')].join('-')):
    /\b(aujourd hui|today|hoy)\b/.test(q)?today:/\b(hier|yesterday|ayer)\b/.test(q)?
      new Date(Date.parse(today)-86400000).toISOString().slice(0,10):'';
  if((iso||local)&&!day)return;
  const topics=terms(q).filter(w=>known(trades,w)&&!['chantier','technique','plan'].includes(w)).slice(0,12);
  if(!topics.length&&!day&&!/\b(decisions?|actions?|travaux|materiaux|libelles?|titres?|details?|descriptions?|contenu|liste|dernier(?:e)?s?|quels?|quelles?|decided|work done|materials?|items?|titles?|latest|what|decisiones|acciones|trabajos?|materiales|detalles|cuales)\b/.test(q))return;
  return {q,topics,day,late:/\b(retard|overdue|atrasadas?)\b/.test(q)};
}
type Query=NonNullable<ReturnType<typeof detailQuery>>;
type Match={score:number;passage:TechnicalPassage};
const rank=(a:Match,b:Match)=>b.score-a.score||(b.passage.date??'').localeCompare(a.passage.date??'')||
  a.passage.source.localeCompare(b.passage.source)||a.passage.text.localeCompare(b.passage.text);

function selectPassages(tool:Tool,rows:Row[],query:Query,today:string){
  const {q,topics,day,late}=query;
  const matches:Match[]=[];
  const add=(source:TechnicalPassage['source'],date:string,raw:unknown,status?:string,deadline?:string)=>{
    if((day&&date!==day)||(late&&!(source==='action'&&status==='pending'&&deadline&&deadline<today)))return;
    const text=statement(raw);
    if(!text)return;
    const score=relevance(topics,text);
    if(topics.length&&!score)return;
    if(matches.some(m=>m.passage.date===(date||undefined)&&m.passage.source===source&&
      m.passage.text===text&&m.passage.status===status&&m.passage.deadline===deadline))return;
    matches.push({score,passage:{source,date:date||undefined,text,status,deadline}});
    if(matches.length>16){matches.sort(rank);matches.pop();}
  };
  const status=(s:unknown,...keys:string[])=>typeof s==='string'&&keys.includes(s)?s:undefined;
  const decisions=/\b(decisions?|decisiones)\b/.test(q),actions=/\b(actions?|acciones)\b/.test(q);
  const work=/\b(travaux|work done|trabajos?)\b/.test(q),materials=/\b(materiaux|materials?|materiales)\b/.test(q);
  for(const row of rows){
    if(tool===tools.meetingReports){
      const date=civilDay(row.day);
      if(decisions||!actions)for(const text of row.decisions)add('decision',date,text);
      if(actions||!decisions)for(const a of row.actions)add('action',date,a?.description,
        status(a?.status,'pending','done'),civilDay(a?.deadline)||undefined);
    }else if(tool===tools.journal){
      const date=civilDay(row.entry_date);
      if(work||!materials)add('work',date,row.work_done);
      if(materials||!work)add('materials',date,row.materials);
    }else if(tool===tools.checks){
      for(const item of row.items){
        const checked=item?.done??item?.checked;
        add('check',civilDay(row.created_at),item?.label,checked===true?'checked':checked===false?'unchecked':undefined);
      }
    }else if(tool===tools.incidents){
      add('incident',civilDay(row.reported_at),row.title,status(row.status,'open','investigating','resolved'));
    }else if(tool===tools.handovers){
      const date=civilDay(row.date);
      add('handover',date,row.title,status(row.status,'draft','in_progress','signed'));
      if(Array.isArray(row.items))for(const item of row.items)
        add('handoverItem',date,item?.description,status(item?.status,'ok','reserve','non_applicable'));
    }
  }
  return matches;
}

function reading(results:Match[],project:string,question:string,today:string):Snapshot['technicalReading']{
  const kept:TechnicalPassage[]=[];
  for(const {passage} of results.sort(rank)){
    if(JSON.stringify({technicalPassages:[...kept,passage]}).length<=2800)kept.push(passage);
    if(kept.length===16)break;
  }
  if(kept.length)return (site,q,day)=>site===project&&question===q&&today===day?kept:undefined;
}

async function readTool(scope:Scope,tool:Tool,today:string,signal:AbortSignal,query:Query|undefined,results:Match[]) {
  const fields=tool.fields+(query&&tool.detailFields?','+tool.detailFields:'');
  const rows:Row[]=[];
  const seen=new Set<string>();
  let total:number|undefined;
  do {
    const {data,count,error}=await scope.user.from(tool.table)
      .select('id,organization_id,chantier_id,'+fields,{count:'exact'})
      .eq('organization_id',scope.org).eq('chantier_id',scope.projectId)
      .order('id').range(rows.length,rows.length+499).abortSignal(signal);
    // Missing counts, drift between pages and server-side caps must not
    // masquerade as zero or a complete dataset.
    check(!error&&Array.isArray(data)&&count!==null&&Number.isSafeInteger(count)&&count>=0&&count<=5000);
    check((total===undefined||total===count)&&rows.length+data.length<=count&&(data.length||!count));
    total=count;
    for(const row of data as unknown as Row[]){
      check(row.organization_id===scope.org&&row.chantier_id===scope.projectId&&
        typeof row.id==='string'&&row.id&&!seen.has(row.id));
      seen.add(row.id);
      rows.push(row);
    }
  } while(rows.length<total);
  const facts=tool.aggregate(rows,today);
  signal.throwIfAborted();
  // Filter only after validating identity, cardinality and every RLS page.
  if(query)results.push(...selectPassages(tool,rows,query,today));
  return facts;
}

async function progress(scope:Scope,id:string,signal:AbortSignal):Promise<{binding:Snapshot['progressBinding'];facts:Facts}> {
  const lookup=await scope.user.from('site_plans').select('id,organization_id,chantier_id,uri')
    .eq('organization_id',scope.org).eq('chantier_id',scope.projectId).eq('id',id).eq('file_type','pdf')
    .is('deleted_at',null).is('file_deleted_at',null).is('replaced_by_plan_id',null)
    .or('is_latest_revision.is.null,is_latest_revision.eq.true').abortSignal(signal).maybeSingle();
  const plan=lookup.data;
  check(!lookup.error&&plan?.id===id&&plan.organization_id===scope.org&&plan.chantier_id===scope.projectId&&
    typeof plan.uri==='string'&&plan.uri);
  const binding={planId:id,assetId:plan.uri.startsWith('btmedia://')?plan.uri.slice(10):undefined};
  const status=(elements:Row[])=>({trackedElements:elements.length,status:counts(elements,['todo','progress','installed','checked'])});
  if(protectedProgress(scope.org,scope.projectId)){
    check(scope.readProgressV3);
    const elements=await scope.readProgressV3(id,plan.uri,signal);
    return {binding,facts:{...status(elements),blockers:'unavailable'}};
  }
  const {data,error}=await scope.user.rpc('read_plan_progress',{p_plan_id:id,p_source_ref:plan.uri}).abortSignal(signal);
  check(!error);
  const {elements}=readProgress(data);
  check(elements.every(el=>el.docId===id));
  const blockers:Row[]=elements.flatMap(el=>Array.isArray(el.blockers)?el.blockers:[]);
  return {binding,facts:{...status(elements),
    blockers:counts(blockers,['open','assigned','in_progress','resolved','closed']),
    activeBlockingPoints:blockers.filter(b=>b.blocksProgress&&b.status!=='resolved'&&b.status!=='closed').length}};
}

// Execute only applicable read-only tools, using the caller's RLS client.
// Access failure or a partial read affects that tool alone, never chat.
export async function withSiteTools(scope:Scope,input:Input,d:Snapshot):Promise<Snapshot> {
  if(d.technicalReading)d={...d,technicalReading:undefined};
  if(!scope.enabled||!scope.org||!scope.projectId||scope.projectId!==input.projectId||d.site.id!==scope.projectId||
      input.task!=='chat'||input.brief||!input.question)return d;
  const q=fold(input.question);
  const today=civilDay(input.today)||new Date().toISOString().slice(0,10);
  const jobs:Record<string,(signal:AbortSignal)=>Promise<Facts>>={};
  const matches:Match[]=[];
  let progressBinding:Snapshot['progressBinding'];
  if(input.focus){
    const {kind,id}=input.focus;
    if(kind==='plan'&&d.plans.some(p=>p.id===id&&p.file_type==='pdf')&&
      /\b(avancement|progression|pose|poses|blocages?|bloquants?|gaines?|reseaux?|mep|progress|blockers?|installed|avance|bloqueos?|instalados?)\b/.test(q)){
      jobs.progress=async signal=>{
        const result=await progress(scope,id,signal);
        progressBinding=result.binding;
        return result.facts;
      };
    }
  }else{
    const comprehensive=/\b(bilan complet|synthese complete|full site report|informe completo)\b/.test(q);
    const details=detailQuery(input.question,today);
    for(const [name,tool] of Object.entries(tools)){
      if(comprehensive||tool.intent.test(q))jobs[name]=signal=>readTool(scope,tool,today,signal,details,matches);
    }
  }
  if(!Object.keys(jobs).length)return d;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),3000);
  try{
    const entries=await Promise.all(Object.entries(jobs).map(async ([name,run])=>{
      try{return [name,await run(controller.signal)] as const;}
      catch{return [name,{availability:'unavailable'}] as const;}
    }));
    return {...d,siteTools:Object.fromEntries(entries),progressBinding,
      technicalReading:reading(matches,scope.projectId,input.question,today)};
  }finally{clearTimeout(timeout);}
}
