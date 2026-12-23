import type { Input, Lang, Result } from './contracts';
import { summaryInput, type SummaryReport } from './summary';

export type SummaryTurn = { question: string; result: Result };

function takeaway(text: string) {
  // Keep the first complete thought. Never cut a number, negation or unit.
  const lead = text.trim().split(/\n/)[0].replace(/^#+\s*|\*\*/g, '').trim();
  if (lead.length < 20 && !/[.!?]$/.test(lead)) return '';
  if (lead.length <= 180) return lead;
  return lead.match(/^.{1,179}?[.!?](?=\s)/u)?.[0] ?? '';
}

export function summaryView(report: SummaryReport, lang: Lang) {
  const t = (fr:string, en:string, es:string) => ({fr, en, es})[lang];
  const { active, closed, overdue, verification, lateTasks } = report.stats ??
    { active:0, closed:0, overdue:0, verification:0, lateTasks:0 };
  const total = active + closed;
  const percent = total ? (closed === total ? 100 : Math.min(99, Math.round(100 * closed / total))) : null;
  const segments = [
    { key:'closed', count:closed, label:t('Levées','Closed','Cerradas'), color:'#087957' },
    { key:'overdue', count:overdue, label:t('En retard','Overdue','Vencidas'), color:'#BF3545' },
    { key:'verification', count:verification, label:t('À vérifier','To verify','Por verificar'), color:'#AB610A' },
    { key:'other', count:Math.max(0, active - overdue - verification), label:t('Autres ouvertes','Other open','Otras abiertas'), color:'#4068AC' },
  ] as const;
  const priorities = report.priorities?.slice(0,2) ?? [];
  const ideas = [
    overdue && t('Qui relancer en premier ?', 'Who should I contact first?', '¿A quién aviso primero?'),
    verification && t('Quelles levées vérifier ?', 'Which fixes need checking?', '¿Qué cierres reviso?'),
    lateTasks && t('Quelles tâches ont du retard ?', 'Which tasks are late?', '¿Qué tareas van tarde?'),
    priorities.length > 0 && t('Par quoi commencer ?', 'Where should I start?', '¿Por dónde empiezo?'),
    t('Quelles échéances approchent ?', 'What’s due soon?', '¿Qué vence pronto?'),
    t('Quand est la prochaine visite ?', 'When is the next visit?', '¿Cuándo es la próxima visita?'),
  ];
  const suggestions = ideas.filter((s): s is string => typeof s === 'string').slice(0,2);
  const highlight = report.mode === 'model' ? takeaway(report.text) : '';
  return { heading:t('Suivi des réserves','Issue tracking','Seguimiento de reservas'),
    total, percent, segments, highlight, priorities, suggestions };
}

// Only text from this open report and the last three exchanges can leave the
// sheet. Reference IDs are resolved again by the server, never by the model.
export function followUpInput(projectId:string, lang:Lang, report:SummaryReport,
  turns:SummaryTurn[], draft:string):Input {
  const question = draft.trim();
  if (!question || question.length > 4000) throw new Error('INPUT');
  return {
    ...summaryInput(projectId,lang), task:'chat', question,
    brief: {
      excerpt:report.text.slice(0,3000),
      items:(report.priorities ?? []).slice(0,2).map(({source:{kind,id}}) => ({kind,id})),
    },
    history:turns.slice(-3).flatMap(turn => [
      { role:'user' as const, text:turn.question.slice(0,800) },
      { role:'assistant' as const, text:turn.result.text.slice(0,800) },
    ]),
  };
}
