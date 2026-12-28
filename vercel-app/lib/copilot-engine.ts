import type { SupabaseClient } from '@supabase/supabase-js';
import type { Input, Result, Source } from '../../lib/copilot/contracts';
import { fold,passages } from '../../lib/copilot/retrieval';
import { planQuantities } from './copilot-quantities';
import { technicalReading } from './copilot-technical';
import { roomRegister,roomCount } from './copilot-rooms';
import { siteContext } from './copilot-site-context';
import { assign, baseline, catalog, clean, companyWork, evidence, find, open, ranked, risks, say, similar, summary, visitWork } from './copilot-evidence';
import { siteBrief } from './copilot-summary';
import { check, civilDay } from './copilot-input';
import { type ModelResult, ModelError, runModel } from './copilot-model';
import type { Row, Snapshot } from './copilot-data';
import { ground,issueRoomAnswers,spatial } from './copilot-spatial';
import type { PlanMemory } from '../../lib/copilot/plan-intelligence';
import { previewPins,planEvidence, type PlanSource } from './copilot-plan';

type Evidence = {
  sources:PlanSource[]; extra:Record<string,unknown>; fallback?:string; prefix?:string;
  registeredIssues?:boolean;
  notice?:string; local?:boolean; stats?:Result['stats']; priorities?:Result['priorities'];
};
const lines = (sources:Source[]) => sources.map(s => '• ' + [s.label,s.detail].filter(Boolean).join(' — ')).join('\n');
const withDescription = (source:Source,row:Row) => ({
  ...source, detail:[source.detail,clean(row.description,480)].filter(Boolean).join(' · '),
});
function unique(list:Source[]) {
  const seen = new Set<string>();
  return list.filter(r=>{
    const key = JSON.stringify([r.kind,r.id,r.page]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function related(d:Snapshot, input:Input, today:string):Evidence {
  const {lang,task} = input;
  const t = (fr:string,en:string,es:string) => say(lang,fr,en,es);
  const none = t('Aucune donnée correspondante.','No matching records.','No hay registros coincidentes.');
  const reserve = (r:Row) => withDescription(evidence('reserve',r,lang),r);
  const blank = (str:string):Evidence => ({sources:[],extra:{},fallback:str,local:true});

  if (task === 'dictate' || task === 'photo') {
    // Limit assignment hints to active project trade names. Never send the full directory.
    const lots = d.lots.slice(0,70).map(l=>clean(l.name,80));
    const companies = task==='dictate' ? d.companies.filter(c=>fold(input.question || '').includes(fold(c.name)))
      .slice(0,6).map(c=>clean(c.name,90)) : [];
    return {sources:[],extra:{lots,companies}};
  }
  if (task === 'duplicates') {
    const probe = input.reserveId ? find(d.reserves,input.reserveId) : input.question ? {title:input.question} : undefined;
    const sources = similar(d,lang,probe);
    const count = probe ? sources.length : sources.length/2;
    const msg = count ? t(`${count} rapprochement(s) à vérifier. Le score indique la ressemblance, sans fusion automatique.`,
      `${count} potential matches. Scores indicate similarity. No automatic merging.`,
      `${count} coincidencias posibles. La puntuación indica similitud. No se combinan automáticamente.`)
      : t('Aucun doublon évident parmi les réserves ouvertes. Vérifiez aussi les libellés différents.',
        'No clear duplicate among open issues. Check alternative wording too.',
        'No hay duplicados claros entre las reservas abiertas. Revise también otras descripciones.');
    return {sources,extra:{},fallback:msg,local:true};
  }
  if (task === 'verify') {
    const r=find(d.reserves,input.reserveId);
    check(open(r),'INPUT');
    return {sources:[reserve(r)],extra:{imageOrder:['before','after']}};
  }
  if (task === 'visit') {
    const v=find(d.visits,input.visitId);
    const notes=clean(v.notes,4000);
    const checklist=(Array.isArray(v.checklist_items)?v.checklist_items:[]).slice(0,60)
      .map((x:Row)=>({ label:clean(x?.label,120), checked:x?.checked===true })).filter((x:{label:string})=>x.label);
    const linked=visitWork(d,v);
    const sources=[evidence('visit',v,lang),...linked.map(reserve)];
    const checks=checklist.map((x:{checked:boolean;label:string})=>(x.checked?'☑ ':'☐ ')+x.label).join('\n');
    return {sources,extra:{notes,checklist,linked:linked.length},
      fallback:[t('Compte rendu de visite','Site visit report','Informe de visita'),lines(sources.slice(0,1)),notes,checks,
        t('Constats associés','Linked findings','Observaciones vinculadas')+' ('+linked.length+')',lines(sources.slice(1))||none]
        .filter(Boolean).join('\n\n')};
  }
  if (task === 'reminder') {
    const company=find(d.companies,input.companyId);
    const all=companyWork(d,company);
    // When the user came from a single issue, never fall back to a
    // contractor-wide reminder if that issue changed whilst the form was open.
    const outstanding=input.reserveId ? [find(all,input.reserveId)] : all;
    if (!outstanding.length) return blank(t('Aucun travail en attente attribué sans ambiguïté à cette entreprise. Aucune relance à préparer.',
      'No outstanding work uniquely assigned to this contractor. No reminder needed.',
      'No hay trabajo pendiente asignado de forma inequívoca a esta empresa. No procede un recordatorio.'));
    const sources=outstanding.map(r=>evidence('reserve',r,lang));
    const project=clean(d.site.name);
    const name=clean(company.name);
    const request = input.tone === 'firm'
      ? t('Merci de confirmer la date de votre intervention et les actions prévues.',
          'Please confirm your intervention date and the actions planned.',
          'Les rogamos que confirmen la fecha de intervención y las acciones previstas.')
      : input.tone === 'brief'
        ? t('Quelle date pouvez-vous confirmer ?', 'What date can you confirm?', '¿Qué fecha pueden confirmar?')
        : t('Pouvez-vous me confirmer votre avancement et la date prévue pour votre intervention ?',
            'Could you confirm your progress and the planned date for your next visit?',
            '¿Podrían confirmar el avance y la fecha prevista para su intervención?');
    const fallback=[
      t('Suivi des réserves','Outstanding issues','Seguimiento de reservas')+' — '+project+' · '+name,
      t('Bonjour,','Hello,','Buenos días,'),
      input.tone === 'brief' ? '' : t('Voici les points encore ouverts qui vous sont attribués.',
        'The following items are still assigned to your team.','Estos son los puntos que siguen pendientes para su equipo.'),
      lines(sources), request,
      t('Merci et bonne journée.','Thank you.','Muchas gracias.'),
    ].filter(Boolean).join('\n\n');
    return {sources,extra:{company:name,outstanding:outstanding.length,tone:input.tone || 'warm'},fallback,local:sources.length>24};
  }
  if (task === 'plan' || (task === 'search' && input.documentId)) {
    const plan = task==='plan';
    const row = plan ? find(d.plans,input.planId) : find(d.documents,input.documentId);
    const ref=evidence(plan?'plan':'document',row,lang);
    const pages=input.focus ? passages(input.pages||[],input.question||'',input.page||1) : input.pages || [];
    const sources:Source[]=pages.map(p=>({...ref,page:p.page,detail:p.text}));
    if (!sources.some(s=>s.page===input.page)) sources.push({...ref,page:input.page});
    const meta={...(input.focus?{...siteContext(d,{...input,task:'chat'},today),
        history:(input.history||[]).slice(-6).map(h=>({...h,text:clean(h.text,800)}))}:{}),
      metadata:ref.detail,selectedPage:input.page,pageCount:input.pageCount,
      excerptsAreUnverified:true, imagePage:input.images?.length ? input.page : undefined};
    if (plan) {
      const issues=planEvidence(d.reserves,input);
      return { sources:[...sources,...issues.sources], notice:issues.notice, registeredIssues:issues.issueQuery,
        extra:{...meta,planIssues:issues.planIssues} };
    }
    const notice=t('Recherche dans le texte des 80 premières pages et la page choisie. Seule la page choisie peut être analysée en image.',
      'Search covers text in the first 80 pages and the selected page. Only the selected page can be analysed visually.',
      'Se busca en el texto de las 80 primeras páginas y la elegida. Solo la página elegida se analiza visualmente.');
    if(input.focus)return {sources,extra:meta,notice:t(
      'Lecture de la page choisie et recherche dans les premières pages du PDF.',
      'Reading the selected page and searching the first pages of the PDF.',
      'Lectura de la página elegida y búsqueda en las primeras páginas del PDF.')};
    return {sources,notice,extra:meta,
      fallback:pages.map(p=>ref.label+' · p. '+p.page+'\n'+p.text).join('\n\n') ||
        t('Aucun texte extrait de cette page.','No text could be extracted.','No se pudo extraer texto.')};
  }
  if (task === 'search') {
    const sources=ranked(d,input);
    const notice=t('Recherche dans les titres, catégories et révisions. Sélectionnez un document pour lire son contenu.',
      'Search covers titles, categories and revisions. Select a document to read its content.',
      'Se buscan títulos, categorías y revisiones. Elija un documento para leer su contenido.');
    return {sources,notice,extra:{metadataOnly:true},fallback:lines(sources)||none,local:true};
  }
  const stats=summary(d,today);
  const counters = {
    active: stats.activeReservesIncludingVerification, closed: stats.closedReserves,
    overdue: stats.overdueReservesExcludingVerification, verification: stats.awaitingVerification,
    lateTasks: stats.overdueTasks,
  };
  if (task==='summary') {
    const brief=siteBrief(d,today,lang,stats);
    return {...brief,extra:{...brief.extra,...siteContext(d,input,today)},stats:counters};
  }
  if (task==='chat' && input.brief) {
    // Rebuild every fact with the requesting user's current rights. The old
    // summary can help resolve a pronoun, but belongs to untrusted history.
    const brief = siteBrief(d,today,lang,stats);
    const displayed = input.brief.items.map(({kind,id}) => {
      const row = (kind==='reserve' ? d.reserves : d.tasks).find(r=>r.id===id);
      if (!row || row.kind==='observation') return undefined;
      const current = brief.sources.find(s=>s.id===id && s.kind===kind) || evidence(kind,row,lang);
      return kind==='reserve' ? withDescription(current,row) : current;
    });
    const first = displayed.filter((s):s is Source => s !== undefined);
    const matches = ranked(d,input);
    const sources = unique([...first, ...matches.slice(0,6), ...brief.sources, ...matches.slice(6)]);
    const history = [
      { role:'assistant', text:clean(input.brief.excerpt,3000) },
      ...(input.history||[]).slice(-6).map(h=>({...h,text:clean(h.text,800)})),
    ];
    const displayedPrioritySourceNumbers = displayed.map(item => item
      ? sources.findIndex(s=>s.kind===item.kind && s.id===item.id) + 1 : null);
    return { sources, extra:{ ...brief.extra, displayedPrioritySourceNumbers, history } };
  }
  const risky=risks(d,today,lang);
  const brief=[
    t('Réserves ouvertes','Open issues','Reservas abiertas')+' · '+stats.activeReservesIncludingVerification,
    t('À vérifier','To verify','Por verificar')+' · '+stats.awaitingVerification,
    t('Réserves en retard hors vérification','Overdue issues excluding verification','Reservas vencidas sin las pendientes de verificación')+' · '+stats.overdueReservesExcludingVerification,
    t('Tâches en retard','Overdue tasks','Tareas vencidas')+' · '+stats.overdueTasks,
  ].join('\n');
  if (task==='delays') {
    const notice=t('Indicateurs fondés sur les échéances et l’avancement déclaré. Le repère linéaire suppose un rythme régulier.',
      'Based on deadlines and reported progress. The linear baseline assumes steady work.',
      'Basado en los plazos y el avance registrado. El avance lineal supone un ritmo constante.');
    if (input.focus) {
      const row=find(d.tasks,input.focus.id);
      const signal=risky.find(s=>s.kind==='task' && s.id===row.id);
      const selected=signal || {...evidence('task',row,lang),expected:baseline(row,today)};
      const observation=t('Aucune alerte calculable pour cette tâche.', 'No risk signal calculated for this task.', 'No se calculó ninguna alerta para esta tarea.');
      return {sources:[selected],notice,extra:{risks:signal ? 1 : 0},local:!signal,
        fallback:[!signal && observation,lines([selected])].filter(Boolean).join('\n')};
    }
    return {sources:risky,notice,stats:counters,extra:{stats,risks:risky.length},prefix:brief,
      fallback:lines(risky.slice(0,24)) || t('Aucune alerte calculable avec les dates renseignées.','No signals from the available dates.','Sin alertas con las fechas disponibles.'),
      local:!risky.length};
  }

  const pending=d.reserves.filter(r=>open(r) && r.status==='verification').map(reserve);
  const visits=[...d.visits].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const last=visits.find(v=>v.status==='completed' && civilDay(v.date) && civilDay(v.date)<=today);
  const sinceVisit=last?d.reserves.filter(r=>civilDay(r.created_at)>civilDay(last.date) || civilDay(r.closed_at)>civilDay(last.date)):[];
  const common = {stats,lastCompletedVisit:last?civilDay(last.date):undefined,
    changesAfterVisitDay:last?{created:sinceVisit.filter(r=>civilDay(r.created_at)>civilDay(last.date)).length,
      closed:sinceVisit.filter(r=>civilDay(r.closed_at)>civilDay(last.date)).length}:undefined};
  if (input.focus) {
    // Resolve the current page with the user's own RLS-filtered snapshot. Do
    // not trust client labels or introduce records from a different page.
    const {kind,id}=input.focus;
    const groups = {reserve:d.reserves,task:d.tasks,visit:d.visits,company:d.companies,plan:d.plans,document:d.documents};
    const row=find(groups[kind],id);
    const current=evidence(kind,row,lang);
    if (kind==='task') current.expected=baseline(row,today);
    const sources:Source[]=[kind==='reserve'?reserve(row):current];
    if (kind==='visit') sources.push(...visitWork(d,row).slice(0,24).map(reserve));
    if (kind==='company') sources.push(...companyWork(d,row).slice(0,24).map(reserve));
    const issues=kind==='plan'?planEvidence(d.reserves,{...input,planId:id}):undefined;
    if(issues)sources.push(...issues.sources);
    const extra = {
      ...siteContext(d,input,today),planIssues:issues?.planIssues,
      currentRecord:1,
      notes:kind==='visit'?clean(row.notes,3000):undefined,
      metadataOnly:kind==='document'||kind==='plan',
      history:(input.history||[]).slice(-6).map(h=>({...h,text:clean(h.text,800)})),
    };
    return {sources,extra};
  }
  const byCompany = d.companies.map(c=>{
    const work=companyWork(d,c);
    return {name:clean(c.name,80),outstanding:work.length,overdue:work.filter(r=>civilDay(r.deadline)&&civilDay(r.deadline)<today).length};
  }).filter(c=>c.outstanding).sort((a,b)=>b.overdue-a.overdue || b.outstanding-a.outstanding).slice(0,20);
  const sources=unique([...ranked(d,input),...risky.slice(0,8),...pending.slice(0,4),
    ...sinceVisit.slice(0,6).map(reserve),...visits.slice(0,3).map(v=>evidence('visit',v,lang))]);
  return {sources,extra:{...common,...siteContext(d,input,today),byCompany,history:(input.history||[]).slice(-6).map(h=>({...h,text:clean(h.text,800)}))}};
}

export function packEvidence(data:Evidence,today:string,site:string) {
  // IDs, signed links, contacts, employees and signatures are never part of the structured request.
  const context = {today,site:clean(site),...data.extra,sources:[] as Record<string,unknown>[],partial:false};
  for (const {kind,label,detail,page,progress,expected,reserveNumber,positionPct} of data.sources.slice(0,40)) {
    const n=context.sources.length+1;
    context.sources.push({n,kind,label,detail,page,progress,expected,reserveNumber,positionPct});
    if (JSON.stringify(context).length>35000) { context.sources.pop(); break; }
  }
  context.partial=context.sources.length<data.sources.length;
  return {content:JSON.stringify(context),partial:context.partial};
}

export type SupportingEvidence={sources:Source[];extra:Record<string,unknown>;notice?:string};
export async function answer(admin:SupabaseClient, input:Input, d:Snapshot, enabled:boolean,
    memory:PlanMemory={version:0,revisions:[]},support?:SupportingEvidence): Promise<Result> {
  const {task,lang}=input;
  check(task!=='catalog');
  const today=input.today || new Date().toISOString().slice(0,10);
  const data=related(d,input,today);
  if(task==='plan'){
    const source=evidence('plan',find(d.plans,input.planId),lang);
    const register=roomRegister(input,memory);
    const direct=roomCount(input,register,source);
    if(direct&&!support)return direct;
    if(register)data.extra.roomRegister=register;
    const reading=technicalReading(input,memory,source);
    if(reading.direct&&!support)return reading.direct;
    if(reading.facts){
      data.extra.technicalReading=reading.facts;
      const quantities=planQuantities(input,memory,source);
      const printed=reading.facts.sameLineDimensions;
      if(quantities.direct&&!support&&Array.isArray(printed)&&!printed.length)return quantities.direct;
      if(quantities.facts)data.extra.quantities=quantities.facts;
      if(reading.warning)data.notice=[data.notice,reading.warning].filter(Boolean).join(' ');
    }
    if(support){
      const plan=data.sources.filter(s=>s.kind==='plan');
      data.sources=[...plan,...support.sources,...data.sources.filter(s=>s.kind!=='plan')];
      data.extra.supplementary=support.extra;
      if(support.notice)data.notice=[data.notice,support.notice].filter(Boolean).join(' ');
    }
  }
  const page=task==='plan'&&input.analysis?spatial(input,memory,input.pageCount===1?previewPins(d.reserves,input.planId!).planPins:[]):undefined;
  if(page?.direct.length){
    const numbers=new Set(page.direct.map(row=>row.pin.number));
    return issueRoomAnswers(input,page.direct,data.sources.filter(s=>s.kind==='plan'||(s.reserveNumber&&numbers.has(s.reserveNumber))));
  }
  const packed=packEvidence(page?{...data,extra:{...data.extra,...page.geometry},
    sources:data.sources.map(s=>s.kind==='plan'&&page.excerpt?{...s,detail:page.excerpt}:s)}:data,today,d.site.name);
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  const prefix=data.prefix ? data.prefix+'\n\n' : '';
  const limited=packed.partial ? t('Les sources affichées sont une sélection.','A selection of records is shown.','Se muestra una selección.') : '';
  const warning=(msg='')=>[data.notice,limited,msg].filter(Boolean).join(' ') || undefined;
  const fallback=(message=''):Result=>({priorities:data.priorities,stats:data.stats,text:prefix+data.fallback,sources:data.sources.slice(0,40),mode:'rules',warning:warning(message)});
  if (data.local) return fallback();
  let model: ModelResult;
  try {
    if (!enabled) throw new ModelError('UNAVAILABLE');
    model=await runModel(admin,{task,lang,question:input.question||'',images:input.images||[],context:packed.content});
  } catch (e) {
    if (!(e instanceof ModelError) || !data.fallback || e.code==='INPUT') throw e;
    return fallback(e.code==='LIMIT' ? t('Budget IA épuisé. Résultat calculé sans génération.',
      'AI budget exhausted. Showing a calculated result.','Presupuesto de IA agotado. Resultado calculado sin generación.')
      : t('IA indisponible. Résultat préparé à partir des données enregistrées.',
        'AI unavailable. Prepared from recorded data.','IA no disponible. Resultado preparado con los datos registrados.'));
  }
  const cited=model.citations.map(n=>data.sources[n-1]).filter(Boolean);
  const draft=model.draft ? assign(model.draft,d) : undefined;
  if (draft) {
    const words = fold(input.question || '');
    // An apartment identifier (e.g. 203) is not a floor number. Keep room
    // references in the zone even when there is no corresponding hierarchy.
    const room = words.match(/\b(appartement|appart|apt|apartment|piso|vivienda|logement|local|suite|chambre|room|habitacion) (\d+[a-z]?)\b/);
    const floor = /\b(niveau|etage|rdc|floor|level|storey|planta|nivel|r \d+)\b/.test(words);
    if (!floor || (room && fold(draft.level || '') === room[2])) delete draft.level;
    if (!/\b(batiment|bat|immeuble|tour|bloc|building|tower|block|edificio|torre|bloque)\b/.test(words)) delete draft.building;
    if (room && !fold(draft.zone || '').split(' ').includes(room[2])) {
      const roomName=room[1][0].toUpperCase()+room[1].slice(1)+' '+room[2];
      draft.zone = [roomName,draft.zone].filter(Boolean).join(' · ').slice(0,120);
    }
    if (task==='photo') {
      delete draft.deadline;
      if (!input.question) { delete draft.zone; delete draft.company; }
    }
  }
  const sources = draft ? similar(d,lang,{...draft,lot_id:draft.lotId}) :
    task==='delays' || task==='summary' ? unique([...cited,...data.sources]).slice(0,24) :
      cited.length?cited:task==='chat'?[]:task==='plan'?data.sources.filter(s=>s.kind==='plan'):data.sources.slice(0,12);
  const response = draft ? t('Proposition à relire avant création.','Review the draft before creating the issue.','Revise el borrador antes de crear la reserva.') : model.text;
  // The UI links the actual records below the answer. Do not leave an
  // orphaned internal reference like "[2]" beside a reserve number.
  const text = task === 'chat' && input.brief
    ? response.replace(/[ \t]*\[(\d{1,2})\]/g, (tag:string, n:string) =>
      model.citations.includes(Number(n)) ? '' : tag).trim() || response : response;
  // Saved pins already have exact coordinates. Do not cover them with an
  // approximate generated point when the question concerns existing issues.
  const marker=data.registeredIssues ? undefined : model.marker;
  const result:Result={text:prefix+text,mode:'model',draft,priorities:data.priorities,stats:data.stats,marker,verdict:model.verdict,sources,remaining:model.remaining,limit:model.limit,warning:warning()};
  return page?ground(input,page,result,data.registeredIssues):result;
}
export { catalog };
