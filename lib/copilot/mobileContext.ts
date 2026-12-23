import type { Reserve } from '../../constants/types';
import type { Draft, Input, Source, Task } from './contracts';
import { match, signature, fold } from './retrieval';

export type DraftKey = keyof Draft;
export type Defaults = Partial<Record<DraftKey, string>>;
export type Probe = Pick<Reserve, 'title' | 'description' | 'zone' | 'level' | 'building' | 'lotId' | 'planId' | 'planX' | 'planY'>;
export type Tone = NonNullable<Input['tone']>;
export const tones: Tone[] = ['warm', 'brief', 'firm'];

function asProbe(r: Probe) {
  return signature({ ...r, lot_id: r.lotId, plan_id: r.planId, plan_x: r.planX, plan_y: r.planY });
}

// Only compare records already visible on this device. No remote call on typing.
export function nearby(site: string, rows: Reserve[], probe: Probe) {
  if (!probe.title.trim() && !probe.description.trim()) return [];
  const target = asProbe(probe);
  return rows.filter(r => r.chantierId === site && r.kind !== 'observation' && !r.deletedAt && !r.archivedAt && r.status !== 'closed')
    .map(row => ({ row, score: match(target, asProbe(row)) })).filter(m => m.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, 4);
}

export function linkContext(input: Input, focus?: Input['focus'], tone?: Tone): Input {
  if (input.task === 'reminder') return {
    ...input, ...(tone ? { tone } : {}), ...(focus?.kind === 'reserve' ? { reserveId: focus.id } : {}),
  };
  if (focus && (input.task === 'chat' || (input.task === 'delays' && focus.kind === 'task'))) return { ...input, focus };
  return input;
}

export function restoreChoice(task: Task, row?: string) {
  return row && ['verify', 'visit', 'plan', 'reminder', 'search'].includes(task) ? row : '';
}

export function excerpts(source: Source, query: string) {
  const tokens = new Set(fold(query).split(' ').filter(x => x.length > 3 || /\d/.test(x)));
  return (source.detail || '').split(/([\p{L}\p{N}]+)/u).map(part => ({ part, mark: tokens.has(fold(part)) }));
}

export function siteStats(rows: Reserve[], projectId: string, isLate: (row: Reserve) => boolean) {
  const relevant = rows.filter(r => r.chantierId === projectId && r.kind !== 'observation' && !r.archivedAt && !r.deletedAt);
  const closed = relevant.filter(r => r.status === 'closed').length;
  const opened = relevant.filter(r => r.status !== 'closed');
  const overdue = opened.filter(r => r.status !== 'verification' && isLate(r));
  const verification = opened.filter(r => r.status === 'verification').length;
  return { active: opened.length, closed, overdue: overdue.length, verification };
}

export function firstLine(text: string) {
  const parts = text.trim().split(/\r?\n/);
  const subject = parts[0]?.match(/^(?:objet|subject|asunto)\s*[:–—-]\s*(.+)$/i);
  return subject ? { subject: subject[1].trim(), body: parts.slice(1).join('\n').trim() } : { subject: '', body: text };
}
