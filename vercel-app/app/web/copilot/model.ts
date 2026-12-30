import type { Catalog, Choice, Draft, Input, Lang, Result, Source, Task } from '../../../../lib/copilot/contracts';

import { fold, match, signature } from '../../../../lib/copilot/retrieval';

export type WebContext = {
  choice?: string; companyIds?: string[]; page?: number; question?: string;
  currentPage?: (page: number) => string | undefined;
  currentPdf?: () => Promise<Blob | undefined>;
  onPlanAccess?: (allowed: boolean) => void;
  file?: File; photoRef?: string; reserveId?: string;
  scopeKey?: string; label?: string; current?: Partial<Draft>;
  focus?: Input['focus']; lots?: Choice[]; matches?: Source[]; matchText?: string;
};
export type Tone = NonNullable<Input['tone']>;
export type Version = { question: string; result: Result; edited?: string; subject?: string };
export type Photo = { data: string; file: File; attached?: boolean };
export type Form = {
  question: string;
  choice: string;
  page: string;
  images: [Photo?, Photo?];
  conversation: { question: string; result: Result }[];
  result?: Result;
  edited?: string;
  subject?: string;
  sections?: string[];
  tone?: Tone;
  versions?: Partial<Record<Tone, Version>>;
  preview?: string;
  planDraft?: boolean;
  planAnswer?: { assetId: string; page: number; question: string; result: Result };
  changed?: Draft;
  include?: (keyof Draft)[];
  marker?: Result['marker'] | null;
  markAccepted?: boolean;
};

export function emptyForm(): Form {
  return { question: '', choice: '', page: '1', images: [], conversation: [] };
}

export const localTools = new Set<Task>(['summary', 'duplicates', 'delays', 'visit', 'search', 'reminder']);
export const choices = {
  duplicates: 'reserves', verify: 'reserves', plan: 'plans', search: 'documents',
  visit: 'visits', reminder: 'companies',
} as const;

export function selection(task: Task): (typeof choices)[keyof typeof choices] | undefined {
  return choices[task as keyof typeof choices];
}

export function canRun(task: Task, catalog: Catalog) {
  if (!catalog.canCreate && ['dictate', 'photo', 'verify', 'reminder'].includes(task)) return false;
  return localTools.has(task) || (catalog.enabled && catalog.remaining !== 0);
}

export function mayUseModel(task: Task, form: Form, catalog: Catalog) {
  return catalog.enabled && catalog.remaining !== 0 && task !== 'duplicates' && (task !== 'search' || !!form.choice);
}

export function acceptsQuestion(task: Task, f: Form) {
  return task !== 'delays' && task !== 'summary' && (task !== 'duplicates' || !f.choice);
}

export function todayLocal(now = new Date()) {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

// Build each request from explicitly selected fields. Never include a photo,
// voice transcript or chat from an unrelated tool.
export function makeInput(task: Task, f: Form, projectId: string, lang: Lang, catalog: Catalog, context?: WebContext): Input | null {
  if (!projectId || projectId === 'all' || !canRun(task, catalog)) return null;
  const question = acceptsQuestion(task, f) ? f.question.trim() : '';
  if (question.length > 4000 || (!question && ['dictate', 'chat', 'search'].includes(task))) return null;
  const body: Input = { projectId, task, lang, today: todayLocal() };
  if (question) body.question = question;
  const list = selection(task);
  if (list) {
    if (!f.choice && task !== 'duplicates' && task !== 'search') return null;
    if (f.choice && !catalog[list].some(item => item.id === f.choice)) return null;
    if (f.choice) {
      if (list === 'reserves') body.reserveId = f.choice;
      if (list === 'visits') body.visitId = f.choice;
      if (list === 'companies') body.companyId = f.choice;
      if (list === 'plans') body.planId = f.choice;
      if (list === 'documents') body.documentId = f.choice;
    }
  }
  if (task === 'reminder') {
    if (context?.companyIds && !context.companyIds.includes(f.choice)) return null;
    if (context?.reserveId) {
      if (!catalog.reserves.some(item => item.id === context.reserveId)) return null;
      body.reserveId = context.reserveId;
    }
    if (f.tone) body.tone = f.tone;
  }
  if (context?.focus && (task === 'chat' || (task === 'delays' && context.focus.kind === 'task'))) {
    body.focus = { kind: context.focus.kind, id: context.focus.id };
  }
  if (body.planId || body.documentId) {
    if (!/^[1-9]\d{0,3}$/.test(f.page)) return null;
    body.page = Number(f.page);
  }
  if (task === 'photo' || task === 'verify') {
    const [before, after] = f.images;
    if (!before) return null;
    body.images = [before.data];
    if (task === 'verify') {
      if (!after || after.data === before.data) return null;
      body.images.push(after.data);
    }
  }
  if (task === 'chat' && f.conversation.length) {
    body.history = f.conversation.slice(-4).flatMap(turn => [
      { role: 'user' as const, text: turn.question.slice(0, 1500) },
      { role: 'assistant' as const, text: turn.result.text.slice(0, 1500) },
    ]);
  }
  return body;
}

export function draftAssignment(draft: Draft, projectId: string, companies: { name?: string; id: string }[],
  lots: { id: string; chantier_id?: string; chantierId?: string }[], assigned?: string[]) {
  const match = companies.filter(c => c.name && c.name === draft.company && (!assigned?.length || assigned.includes(c.id)));
  const lot = lots.find(item => item.id === draft.lotId && (item.chantier_id || item.chantierId) === projectId);
  return { companies: match.length === 1 && match[0].name ? [match[0].name] : [], lotId: lot?.id ?? '' };
}

export function beginForm(task: Task, context?: WebContext): Form {
  const local = task === 'duplicates' && !!context?.matches?.length;
  return {
    ...emptyForm(), question: context?.question ?? context?.matchText ?? '', choice: context?.choice ?? '',
    page: String(context?.page || 1), tone: task === 'reminder' ? 'warm' : undefined,
    result: local ? { mode: 'rules', sources: context!.matches!, text: '' } : undefined,
  };
}

export function changeTone(form: Form, tone: Tone): Form {
  const versions = { ...form.versions };
  const { question, result, edited, subject } = form;
  if (result && form.tone) versions[form.tone] = { question, result, edited, subject };
  return { ...form, versions, tone, result: undefined, edited: undefined, subject: undefined, ...versions[tone] };
}

export function reminderParts(raw: string, fallback: string) {
  const [first, ...rest] = raw.trim().split(/\r?\n/);
  const title = first.match(/^(?:objet|subject|asunto)\s*[:–—-]\s*(.+)/i)?.[1];
  return title && rest.length ? { subject: title, body: rest.join('\n').trim() } : { subject: fallback, body: raw };
}

export const proposalFields: (keyof Draft)[] = [
  'title','description','building','level','zone','lotId','company','deadline','priority',
];
export function suggestedSelection(next: Draft, current?: Partial<Draft>) {
  return proposalFields.filter(key => !!next[key]?.trim() && !current?.[key]?.trim());
}

export type MatchProbe = {
  projectId: string; excludeId?: string; title: string; location?: string; building?: string;
  level?: string; lotId?: string;
};

export function visibleCandidates(rows: readonly Record<string, any>[], projectId: string, excludeId?: string) {
  if (!projectId || projectId === 'all') return [];
  return rows.filter(r => r.chantier_id === projectId && r.id && r.id !== excludeId && r.kind !== 'observation' &&
      r.status !== 'closed' && !r.deleted_at && !r.archived_at)
    .map(r => signature(r));
}

export function localSuggestions(candidates: ReturnType<typeof visibleCandidates>, probe: MatchProbe): Source[] {
  if (fold(probe.title).length < 3) return [];
  const target = signature({ title: probe.title, zone: probe.location, building: probe.building, level: probe.level, lot_id: probe.lotId });
  const results: Source[] = [];
  for (const candidate of candidates) {
    const score = match(target, candidate);
    const r = candidate.r;
    if (!score || r.chantier_id !== probe.projectId || r.id === probe.excludeId) continue;
    results.push({ kind: 'reserve', id: r.id, score, label: [
      r.plan_number != null ? '#' + r.plan_number : '', r.title || r.description?.slice(0,120),
    ].filter(Boolean).join(' · '), detail: [r.building,r.level,r.zone,r.company].filter(Boolean).join(' · ') });
  }
  return results.sort((a,b) => b.score! - a.score!).slice(0,6);
}

// The label helps distinguish sheets with the same title. Only the ID goes
// to the chat API, which checks access and loads the plan on the server.
export function planChatContext(plan: { id: string; name: string; building?: string; level?: string }) {
  return {
    focus: { kind: 'plan' as const, id: plan.id },
    label: [plan.building, plan.level, plan.name].map(value => value?.trim()).filter(Boolean).join(' · '),
  };
}
