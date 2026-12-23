import type { SupabaseClient } from '@supabase/supabase-js';
import type { Input, Result, Source } from '../../lib/copilot/contracts';
import { fold } from '../../lib/copilot/retrieval';
import { assign, catalog, clean, companyWork, evidence, find, open, ranked, risks, say, similar, summary, visitWork } from './copilot-evidence';
import { check, civilDay } from './copilot-input';
import { type ModelResult, ModelError, runModel } from './copilot-model';
import type { Row, Snapshot } from './copilot-data';

type Evidence = {
  sources:Source[]; extra:Record<string,unknown>; fallback?:string; prefix?:string;
  notice?:string; local?:boolean;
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
    const outstanding=companyWork(d,company);
    if (!outstanding.length) return blank(t('Aucun travail en attente attribué sans ambiguïté à cette entreprise. Aucune relance à préparer.',
      'No outstanding work uniquely assigned to this contractor. No reminder needed.',
      'No hay trabajo pendiente asignado de forma inequívoca a esta empresa. No procede un recordatorio.'));
    const sources=outstanding.map(r=>evidence('reserve',r,lang));
    const project=clean(d.site.name);
    const name=clean(company.name);
    const fallback=[
      t('Suivi des réserves','Outstanding issues','Seguimiento de reservas')+' — '+project+' · '+name,
      t('Bonjour,','Hello,','Buenos días,'),
      t('Voici les points encore ouverts qui vous sont attribués.','The following items are still assigned to your team.',
        'Estos son los puntos que siguen pendientes para su equipo.'),
      lines(sources),
      t('Pouvez-vous me confirmer leur avancement et la date prévue pour votre intervention ?',
        'Could you confirm your progress and the planned date for your next visit?',
        '¿Podrían confirmar el avance y la fecha prevista para su intervención?'),
      t('Merci et bonne journée.','Thank you.','Muchas gracias.'),
    ].join('\n\n');
    return {sources,extra:{company:name,outstanding:outstanding.length},fallback,local:sources.length>24};
  }
  if (task === 'plan' || (task === 'search' && input.documentId)) {
    const plan = task==='plan';
    const row = plan ? find(d.plans,input.planId) : find(d.documents,input.documentId);
    const ref=evidence(plan?'plan':'document',row,lang);
    const pages=input.pages || [];
    const sources:Source[]=pages.map(p=>({...ref,page:p.page,detail:p.text}));
    if (!sources.some(s=>s.page===input.page)) sources.push({...ref,page:input.page});
    const notice=!plan ? t('Recherche dans le texte des 80 premières pages et la page choisie. Seule la page choisie peut être analysée en image.',
      'Search covers text in the first 80 pages and the selected page. Only the selected page can be analysed visually.',
      'Se busca en el texto de las 80 primeras páginas y la elegida. Solo la página elegida se analiza visualmente.') : undefined;
    return {sources,notice,extra:{metadata:ref.detail,selectedPage:input.page,pageCount:input.pageCount,
      excerptsAreUnverified:true, imagePage:input.images?.length ? input.page : undefined},
      fallback:plan ? undefined : pages.map(p=>ref.label+' · p. '+p.page+'\n'+p.text).join('\n\n') ||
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
    return {sources:risky,notice,extra:{stats,risks:risky.length},prefix:brief,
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
  if (task==='summary') {
    const sources=unique([...risky.slice(0,12),...pending.slice(0,8),...visits.slice(0,3).map(v=>evidence('visit',v,lang))]);
    return {sources,extra:common,prefix:brief,fallback:lines(sources.slice(0,10)) || none,local:!sources.length};
  }

  const byCompany = d.companies.map(c=>{
    const work=companyWork(d,c);
    return {name:clean(c.name,80),outstanding:work.length,overdue:work.filter(r=>civilDay(r.deadline)&&civilDay(r.deadline)<today).length};
  }).filter(c=>c.outstanding).sort((a,b)=>b.overdue-a.overdue || b.outstanding-a.outstanding).slice(0,20);
  const sources=unique([...ranked(d,input),...risky.slice(0,8),...pending.slice(0,4),
    ...sinceVisit.slice(0,6).map(reserve),...visits.slice(0,3).map(v=>evidence('visit',v,lang))]);
  return {sources,extra:{...common,byCompany,history:(input.history||[]).slice(-6).map(h=>({...h,text:clean(h.text,800)}))}};
}

export function packEvidence(data:Evidence,today:string,site:string) {
  // IDs, signed links, contacts, employees and signatures are never part of the structured request.
  const context = {today,site:clean(site),...data.extra,sources:[] as Record<string,unknown>[],partial:false};
  for (const {kind,label,detail,page} of data.sources.slice(0,40)) {
    const n=context.sources.length+1;
    context.sources.push({n,kind,label,detail,page});
    if (JSON.stringify(context).length>35000) { context.sources.pop(); break; }
  }
  context.partial=context.sources.length<data.sources.length;
  return {content:JSON.stringify(context),partial:context.partial};
}

export async function answer(admin:SupabaseClient, input:Input, d:Snapshot, enabled:boolean): Promise<Result> {
  const {task,lang}=input;
  check(task!=='catalog');
  const today=input.today || new Date().toISOString().slice(0,10);
  const data=related(d,input,today);
  const packed=packEvidence(data,today,d.site.name);
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  const prefix=data.prefix ? data.prefix+'\n\n' : '';
  const limited=packed.partial ? t('Les sources affichées sont une sélection.','A selection of records is shown.','Se muestra una selección.') : '';
  const warning=(msg='')=>[data.notice,limited,msg].filter(Boolean).join(' ') || undefined;
  const fallback=(message=''):Result=>({text:prefix+data.fallback,sources:data.sources.slice(0,40),mode:'rules',warning:warning(message)});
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
      cited.length?cited:task==='chat'?[]:data.sources.slice(0,12);
  const response = draft ? t('Proposition à relire avant création.','Review the draft before creating the issue.','Revise el borrador antes de crear la reserva.') : model.text;
  return {text:prefix+response,mode:'model',draft,verdict:model.verdict,sources,remaining:model.remaining,limit:model.limit,warning:warning()};
}
export { catalog };
