import type { Catalog, Draft, Input, Lang, Result, Task } from '../../../../lib/copilot/contracts';

export type Photo = { data: string; file: File };
export type Form = {
  question: string;
  choice: string;
  page: string;
  images: [Photo?, Photo?];
  conversation: { question: string; result: Result }[];
  result?: Result;
  edited?: string;
};

export function emptyForm(): Form {
  return { question: '', choice: '', page: '1', images: [], conversation: [] };
}

export const tools: Task[][] = [
  ['chat', 'summary', 'delays', 'visit', 'reminder'],
  ['dictate', 'photo', 'duplicates', 'verify'],
  ['plan', 'search'],
];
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
export function makeInput(task: Task, f: Form, projectId: string, lang: Lang, catalog: Catalog): Input | null {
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
