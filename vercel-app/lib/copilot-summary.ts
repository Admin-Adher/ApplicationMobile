import type { Lang, Source, Result } from '../../lib/copilot/contracts';
import { fold } from '../../lib/copilot/retrieval';
import type { Row, Snapshot } from './copilot-data';
import { clean, evidence, open, risk, say, summary } from './copilot-evidence';
import { civilDay } from './copilot-input';

const due = (r: Row) => civilDay(r.deadline);
const priority = (r: Row) => r.priority === 'critical' ? 2 : r.priority === 'high' ? 1 : 0;
const byDate = (a: Row, b: Row) => (due(a) || 'z').localeCompare(due(b) || 'z') || priority(b) - priority(a);
const byPriority = (a: Row, b: Row) => priority(b) - priority(a) || byDate(a, b);

// Resolve assignments against the caller's company directory once. Count a
// reserve only when all of its labels point to a single, unambiguous company.
function contractors(companies: Row[]) {
  const byId = new Map<string,string>();
  const byName = new Map<string,string>();
  for (const c of companies) {
    const name = clean(c.name, 120);
    const key = fold(name);
    if (!key) continue;
    byId.set(c.id, name);
    byName.set(key, byName.has(key) ? '' : name);
  }
  return (r: Row) => {
    const labels = [...(Array.isArray(r.companies) ? r.companies : []), r.company]
      .map(value => clean(value, 120)).filter(Boolean);
    const names = labels.map(label => byId.get(label) || byName.get(fold(label)));
    const name = names[0];
    return name && byName.get(fold(name)) && names.every(n => n === name) ? name : '';
  };
}

// Counters cover the full authorized snapshot. Independent quotas prevent a
// long backlog from pushing new critical work, verifications or visits out.
export function siteBrief(d: Snapshot, today: string, lang: Lang, totals: ReturnType<typeof summary>) {
  const t = (fr:string, en:string, es:string) => say(lang, fr, en, es);
  const day = (delta: number) => new Date(Date.parse(today) + delta * 86400000).toISOString().slice(0,10);
  const horizon = day(7);
  const late = (r: Row) => !!due(r) && due(r) < today;
  const soon = (r: Row) => due(r) >= today && due(r) <= horizon;
  const issues = d.reserves.filter(r => r.kind !== 'observation');
  const current = issues.filter(open);
  const work = current.filter(r => r.status !== 'verification');
  const pending = current.filter(r => r.status === 'verification').sort(byPriority);
  const tasks = d.tasks.filter(r => r.status !== 'done');
  const company = contractors(d.companies);
  const groups = new Map<string,{name:string; outstanding:number; overdue:number}>();
  for (const row of work) {
    const name = company(row);
    if (!name) continue;
    const group = groups.get(name) || {name, outstanding:0, overdue:0};
    group.outstanding++;
    if (late(row)) group.overdue++;
    groups.set(name,group);
  }
  const byCompany = [...groups.values()].sort((a,b) => b.overdue-a.overdue || b.outstanding-a.outstanding).slice(0,3);

  const visits = d.visits.filter(v => civilDay(v.date)).sort((a,b) => civilDay(a.date).localeCompare(civilDay(b.date)));
  const last = visits.filter(v => v.status === 'completed' && civilDay(v.date) <= today).pop();
  const next = visits.find(v => v.status === 'planned' && civilDay(v.date) >= today);
  const underway = visits.filter(v => v.status === 'in_progress' && civilDay(v.date) <= today).pop();
  const lastDay = last && civilDay(last.date);
  const after = (date:unknown) => !!lastDay && civilDay(date) > lastDay && civilDay(date) <= today;
  const changesAfterVisitDay = lastDay ? {
    created: issues.filter(r => after(r.created_at)).length,
    closed: issues.filter(r => r.status === 'closed' && after(r.closed_at)).length,
  } : undefined;

  const sources: Source[] = [];
  const selected = new Set<Row>();
  const records = new Map<Source,Row>();
  function pick(rows: Row[], kind: 'reserve'|'task'|'visit', count: number) {
    const picks = rows.filter(r => !selected.has(r)).slice(0,count);
    return picks.map(r => {
      selected.add(r);
      const ref = evidence(kind, {...r, company:company(r), companies:[]}, lang);
      const severity = priority(r) === 2 ? t('Critique','Critical','Crítica')
        : priority(r) === 1 ? t('Priorité haute','High priority','Prioridad alta') : '';
      const reason = kind === 'task' ? risk(r,kind,today,lang)?.reason : '';
      const detail = [severity, reason, ref.detail].filter(Boolean).join(' · ');
      const source = {...ref, detail};
      sources.push(source);
      records.set(source, r);
      return source;
    });
  }
  const urgent = pick(work.filter(r => priority(r) > 0).sort(byPriority), 'reserve', 3);
  const overdue = pick(work.filter(late).sort(byPriority), 'reserve', 3);
  const upcoming = pick(work.filter(soon).sort(byDate), 'reserve', 3);
  const verify = pick(pending, 'reserve', 2);
  const unscheduled = pick(work.filter(r => !due(r)), 'reserve', 1);
  const other = !urgent.length && !overdue.length && !upcoming.length
    ? pick([...work].sort(byDate), 'reserve', 2) : [];
  const schedule = [
    ...pick(tasks.filter(r => late(r) || r.status === 'delayed').sort(byPriority), 'task', 2),
    ...pick(tasks.filter(soon).sort(byDate), 'task', 2),
    ...pick(tasks.filter(r => risk(r,'task',today,lang)).sort(byPriority), 'task', 1),
  ];
  if (!schedule.length) schedule.push(...pick([...tasks].sort(byPriority), 'task', 2));
  const tours = pick([last, underway, next].filter((v): v is Row => !!v), 'visit', 3);
  // The two visible actions link to actual records, independently of generated
  // prose or citation order. Completed visits and observations are never actions.
  const priorities: NonNullable<Result['priorities']> = [];
  function action(list: Source[], label: string) {
    for (const source of list) {
      if (priorities.length === 2) break;
      const row = records.get(source)!;
      const floor = clean(row.level,40);
      const level = /^-?\d+$/.test(floor) ? t('Niveau ', 'Level ', 'Nivel ') + floor : floor;
      const location = [clean(row.building,80), level, clean(row.zone,80), company(row)].filter(Boolean).join(' · ');
      const title = source.kind === 'reserve' && priority(row) === 2 && row.status !== 'verification'
        ? t('Point critique','Critical issue','Punto crítico') : label;
      priorities.push({ source, label:title, date:due(row) || undefined, location:location || undefined });
    }
  }
  const taskLate = (s: Source) => late(records.get(s)!) || records.get(s)!.status === 'delayed';
  action(urgent, t('Traiter en priorité','Handle first','Atender primero'));
  action(overdue, t('Confirmer la reprise','Confirm a new date','Confirmar nueva fecha'));
  action(schedule.filter(taskLate), t('Revoir le planning','Review schedule','Revisar el calendario'));
  action(verify, t('Vérifier la levée','Check the fix','Verificar el cierre'));
  action(upcoming, t('Anticiper l’échéance','Check the deadline','Revisar el plazo'));
  action(schedule.filter(s => !taskLate(s)), t('Suivre la tâche','Check progress','Revisar el avance'));
  action(unscheduled, t('Fixer une échéance','Set a deadline','Fijar un plazo'));
  action(other, t('Suivre la réserve','Review the issue','Revisar la reserva'));
  const extra = {
    stats: {...totals, criticalOutstandingReserves: work.filter(r => r.priority === 'critical').length,
      tasksDueThroughHorizon:tasks.filter(soon).length},
    horizon, lastCompletedVisit:lastDay, changesAfterVisitDay,
    nextPlannedVisit:next && civilDay(next.date), byCompany,
    sourcesAreExamples: sources.length < current.length + tasks.length + visits.length,
  };

  // The same reviewed facts remain useful with generation disabled or a
  // depleted budget. Keep the report readable in plain-text PDF exports.
  const block = (title: string, items: Source[]) => items.length
    ? [title, ...items.map(s => '• '+[s.label,s.detail].filter(Boolean).join(' — '))].join('\n') : '';
  const fallback = [
    current.length || tasks.length || tours.length || totals.closedReserves
      ? [t('Point du jour','Site overview','Situación de hoy')+' · '+today,
          t('Réserves ouvertes','Open issues','Reservas abiertas')+' · '+current.length+'   '+
          t('Levées','Closed','Cerradas')+' · '+totals.closedReserves,
          t('En retard hors vérification','Overdue excluding verification','Vencidas sin las pendientes de verificación')+' · '+totals.overdueReservesExcludingVerification,
        ].join('\n')
      : t('Aucune réserve, tâche ou visite à résumer pour le moment.','No issues, tasks or visits to summarize yet.','Todavía no hay reservas, tareas ni visitas para resumir.'),
    block(t('Priorités à traiter','Top priorities','Prioridades'),urgent),
    block(t('Dates de reprise à confirmer','Confirm new intervention dates','Confirmar fechas de intervención'),overdue.slice(0,2)),
    byCompany.length && [t('Réserves attribuées à une seule entreprise','Single-contractor issues','Reservas de una sola empresa'),
      ...byCompany.map(c => c.name+' · '+t('À traiter','Outstanding','Pendientes')+' '+c.outstanding+' · '+
        t('En retard','Overdue','Vencidas')+' '+c.overdue)].join('\n'),
    block(t('Contrôles avant levée','Check before closing','Comprobar antes del cierre')+' · '+pending.length,verify),
    block(t('Échéances à venir','Upcoming deadlines','Próximos vencimientos'),upcoming),
    block(t('Planning à vérifier','Schedule review','Revisar el calendario'),schedule),
    block(t('Fixer une échéance','Set a deadline','Fijar un plazo'),unscheduled),
    block(t('Prochaines réserves à suivre','Next issues to track','Siguientes reservas'),other),
    block(t('Visites','Site visits','Visitas'),tours),
    changesAfterVisitDay && t('Depuis la dernière visite terminée','Since the last completed visit','Desde la última visita finalizada')+
      ' · '+t('Nouvelles réserves','New issues','Nuevas reservas')+' '+changesAfterVisitDay.created+
      ' · '+t('Levées','Closed','Cerradas')+' '+changesAfterVisitDay.closed,
  ].filter(Boolean).join('\n\n');
  return {sources,extra,priorities,fallback,local:!sources.length};
}
