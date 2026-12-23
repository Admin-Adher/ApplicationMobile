import type { Catalog, Draft, Input, Lang, Source } from '../../lib/copilot/contracts';
import { fold, relevance, terms, match, signature, type Signature } from '../../lib/copilot/retrieval';
import { check, civilDay } from './copilot-input';
import type { Row, Snapshot } from './copilot-data';

export const say = (lang:Lang,fr:string,en:string,es:string) => ({fr,en,es})[lang];
export const clean = (value:unknown, limit = 160) => typeof value === 'string'
  ? value.replace(/[\x00-\x1f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,limit) : '';
const join = (...parts:unknown[]) => parts.filter(Boolean).join(' · ');
const place = (r:Row) => join(clean(r.building),clean(r.level),clean(r.zone));
const companyNames = (r:Row) => [...new Set<string>([...(Array.isArray(r.companies) ? r.companies : []),r.company]
  .map(x => clean(x)).filter(Boolean))];
const description = (r:Row) => clean(r.description,450);
const label = (r:Row) => join(r.plan_number != null ? '#' + r.plan_number : '',clean(r.title || r.name));
const days = (start:string,end:string) => (Date.parse(end)-Date.parse(start))/86400000;
export const open = (r:Row) => r.status !== 'closed' && r.kind !== 'observation';
const outstanding = (r:Row) => open(r) && r.status !== 'verification';
const overdue = (r:Row,today:string) => outstanding(r) && !!civilDay(r.deadline) && civilDay(r.deadline)<today;
const newest = (a:Row,b:Row) => String(b.date || b.created_at || '').localeCompare(String(a.date || a.created_at || ''));
function localizedStatus(r:Row, lang:Lang) {
  switch (r.status) {
    case 'open': return say(lang,'Ouverte','Open','Abierta');
    case 'waiting': return say(lang,'En attente','Waiting','En espera');
    case 'verification': return say(lang,'À vérifier','To verify','Por verificar');
    case 'closed': return say(lang,'Clôturée','Closed','Cerrada');
    case 'todo': return say(lang,'À faire','To do','Por hacer');
    case 'delayed': return say(lang,'En retard','Delayed','Con retraso');
    case 'in_progress': return say(lang,'En cours','In progress','En curso');
    case 'done': case 'completed': return say(lang,'Terminée','Completed','Terminada');
    case 'planned': return say(lang,'Planifiée','Scheduled','Planificada');
    default: return '';
  }
}

export function evidence(kind:Source['kind'],r:Row,lang:Lang):Source {
  const due = civilDay(r.deadline);
  const deadline = due && (say(lang,'Échéance','Due','Vencimiento')+' '+due);
  let detail = join(place(r),localizedStatus(r,lang),deadline,companyNames(r).join(', '));
  if (kind === 'visit') detail = join(civilDay(r.date),place(r),localizedStatus(r,lang));
  if (kind === 'plan') detail = join(place(r),r.revision_code || r.revision_number);
  if (kind === 'document') detail = join(r.category,r.type,civilDay(r.uploaded_at));
  const progress = kind === 'task' && Number.isFinite(r.progress) && r.progress >= 0 && r.progress <= 100
    ? r.progress as number : undefined;
  if (progress !== undefined) detail = join(detail,progress + ' %');
  return {kind,id:r.id,label:label(r) || '—',detail:detail.slice(0,540), ...(progress !== undefined ? {progress} : {})};
}

export function catalog(d:Snapshot, lang:Lang): Pick<Catalog,'project'|'reserves'|'visits'|'companies'|'plans'|'documents'> {
  const options = (kind:Source['kind'], list:Row[]) => list.map(r=>evidence(kind,r,lang));
  return {project:clean(d.site.name),reserves:options('reserve',d.reserves.filter(open).sort(newest)),
    visits:options('visit',[...d.visits].sort(newest)),companies:options('company',d.companies).sort((a,b)=>a.label.localeCompare(b.label)),
    plans:options('plan',d.plans),documents:options('document',d.documents)};
}

export function find(rows:Row[],id?:string) {
  const row = rows.find(r=>r.id===id);
  check(row,'FORBIDDEN');
  return row;
}
export function summary(d:Snapshot,today:string) {
  const live = d.reserves.filter(open);
  const pending = d.tasks.filter(t => t.status !== 'done');
  return {
    activeReservesIncludingVerification:live.length,
    overdueReservesExcludingVerification:live.filter(r=>overdue(r,today)).length,
    awaitingVerification:live.filter(r=>r.status==='verification').length,
    withoutDeadline:live.filter(r=>!civilDay(r.deadline)).length,
    closedReserves:d.reserves.filter(r=>r.status==='closed' && r.kind !== 'observation').length,
    observations:d.reserves.filter(r=>r.kind==='observation').length,
    dueNext7DaysIncludingToday:live.filter(r=>outstanding(r) && civilDay(r.deadline)>=today && days(today,civilDay(r.deadline))<=7).length,
    activeTasks:pending.length, overdueTasks:pending.filter(t=>civilDay(t.deadline) && civilDay(t.deadline)<today).length,
  };
}

// A transparent schedule signal, never a statistical probability of failure.
// Only compare progress to a linear baseline if both calendar dates exist.
export function risk(row:Row,kind:'task'|'reserve',today:string,lang:Lang) {
  if (kind==='reserve' ? !outstanding(row) : row.status==='done') return;
  const due = civilDay(row.deadline);
  const delta = days(today,due);
  const out = (weight:number,reason:string) => ({weight,reason});
  if (delta < 0) return out(500+Math.min(90,-delta),say(lang,`Échéance dépassée de ${-delta} j`,`${-delta} d overdue`,`${-delta} d de retraso`));
  if (row.status==='delayed') return out(480,say(lang,'Retard déclaré','Reported delay','Retraso declarado'));
  if (!due) return;
  const expected = baseline(row,today);
  if (expected !== undefined) {
    if (expected-row.progress>=20) return out(330+expected-row.progress,
      say(lang,`Risque à vérifier, échéance non dépassée · Repère linéaire au ${today} de ${expected} %`,
        `Risk only, not overdue · Linear baseline on ${today} of ${expected}%`,
        `Riesgo por verificar, plazo no vencido · Referencia lineal al ${today} del ${expected} %`));
  }
  if (delta===0) return out(310,say(lang,'Échéance aujourd’hui','Due today','Vence hoy'));
  if (delta<=7 && (delta<=3 || ['open','waiting','todo'].includes(row.status) || ['critical','high'].includes(row.priority))) {
    return out(280-delta,say(lang,`À vérifier sous ${delta} j`,`Check within ${delta} d`,`Revisar en ${delta} d`));
  }
}

export function baseline(row:Row,today:string) {
  const due=civilDay(row.deadline), start=civilDay(row.start_date);
  if (!start || !due || start>=due || !Number.isFinite(row.progress) || row.progress<0 || row.progress>100) return undefined;
  return Math.min(100, Math.max(0, Math.round(100*days(start,today)/days(start,due))));
}

export function risks(d: Snapshot,today:string,lang:Lang) {
  return (['reserve','task'] as const).flatMap(kind=>(kind==='reserve'?d.reserves:d.tasks).flatMap(r=>{
    const item=risk(r,kind,today,lang);
    if (!item) return [];
    const source=evidence(kind,r,lang);
    if (kind === 'task') source.expected = baseline(r,today);
    return [{weight:item.weight,source:{...source,detail:join(item.reason,source.detail)}}];
  })).sort((a,b)=>b.weight-a.weight).map(x=>x.source);
}

export function companyWork(d:Snapshot,company:Row) {
  const byName = d.companies.filter(c=>fold(c.name)===fold(company.name)).length===1;
  return d.reserves.filter(r=>outstanding(r) && companyNames(r).some(x=>x===company.id || (byName && fold(x)===fold(company.name))))
    .sort((a,b)=>(civilDay(a.deadline)||'z').localeCompare(civilDay(b.deadline)||'z'));
}
export function visitWork(d:Snapshot,visit:Row) {
  const ids = new Set(Array.isArray(visit.reserve_ids)?visit.reserve_ids:[]);
  return d.reserves.filter(r=>r.visite_id===visit.id || (!r.visite_id && ids.has(r.id)));
}

export function similar(d:Snapshot,lang:Lang,probe?:Row) {
  const rows = d.reserves.filter(open).map(signature);
  const pairs: {a:Row;b:Row;score:number}[] = [];
  // Inverted index keeps a whole-site scan bounded on generic trade words.
  const index = new Map<string,Signature[]>();
  const target = probe ? signature(probe) : null;
  for (const b of rows) {
    const candidates = target ? [target] : [...new Set(b.keys.flatMap(key=>index.get(key) || []))];
    for (const a of candidates) {
      const score = match(a,b);
      if (score) pairs.push({a:a.r,b:b.r,score});
    }
    if (!target) for (const key of b.keys) {
      const list = index.get(key) || [];
      list.push(b);
      if (list.length>120) list.shift();
      index.set(key,list);
    }
    if (pairs.length>120) { pairs.sort((a,b)=>b.score-a.score); pairs.length=24; }
  }
  return pairs.sort((a,b)=>b.score-a.score).slice(0,6).flatMap(({a,b,score},i) =>
    (probe ? [b] : [a,b]).map(r=>{
      const source=evidence('reserve',r,lang);
      return {...source,score,detail:join(probe?'':say(lang,'Paire ','Pair ','Par ')+(i+1),source.detail)};
    }));
}

export function assign(raw: Omit<Draft,'lotId'> & {lot?:string},d:Snapshot): Draft {
  const {lot,company,...draft}=raw;
  const matches = lot ? d.lots.filter(l=>fold(l.name)===fold(lot)) : [];
  const found = matches.length===1 ? matches[0] : undefined;
  const selected = company ? d.companies.filter(c=>fold(c.name)===fold(company))
    : found ? d.companies.filter(c=>c.id===found.company_id) : [];
  const candidate = selected.length===1 ? selected[0] : undefined;
  const unique = candidate && d.companies.filter(c=>fold(c.name)===fold(candidate.name)).length===1;
  return {...draft,lotId:found?.id,company:unique && (!found?.company_id || found.company_id===candidate?.id) ? candidate?.name : undefined};
}

export function ranked(d:Snapshot,input:Input) {
  const {lang,task,question} = input;
  const q = terms(question || '').slice(0,60);
  const records = [...d.documents.map(r=>evidence('document',r,lang)),...d.plans.map(r=>evidence('plan',r,lang))];
  if (task==='chat') {
    for (const [kind,list] of [['reserve',d.reserves],['task',d.tasks],['visit',d.visits]] as const) {
      for (const row of list) {
        const source = evidence(kind,row,lang);
        source.detail=join(source.detail,kind==='reserve'?description(row):'');
        records.push(source);
      }
    }
  }
  return records.map(s=>({s,rank:relevance(q, join(s.label,s.detail))})).filter(x=>x.rank>0)
    .sort((a,b)=>b.rank-a.rank).slice(0,24).map(x=>x.s);
}
