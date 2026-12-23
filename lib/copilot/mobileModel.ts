import type { Chantier, Company, Lot, ReservePhoto } from '../../constants/types';
import type { Catalog, Choice, Draft, Input, Result, Task } from './contracts';

export type Proposal = { draft: Draft; photoUri?: string; marker?: Result['marker']; fields?: (keyof Draft)[] };
export type Form = {
  note: string;
  choice: string;
  page: string;
  before?: string;
  after?: string;
  chat: { question: string; answer: string }[];
  result?: Result;
  edited?: string;
  parts?: string[];
  preview?: string;
  planAnswer?: { assetId: string; page: number; question: string; result: Result };
  skipped?: (keyof Draft)[];
  omitPhoto?: boolean;
  marker?: Result['marker'];
  useMarker?: boolean;
};

export function newForm(): Form {
  return { note: '', choice: '', page: '1', chat: [] };
}

export function evidence(photos: ReservePhoto[] = [], legacy?: string) {
  return {
    before: photos.find(photo => photo.kind === 'defect')?.uri ?? legacy,
    after: [...photos].reverse().find(photo => photo.kind === 'resolution')?.uri,
  };
}

export function choices(task: Task, catalog: Catalog): Choice[] | undefined {
  switch (task) {
    case 'verify': case 'duplicates': return catalog.reserves;
    case 'visit': return catalog.visits;
    case 'reminder': return catalog.companies;
    case 'plan': return catalog.plans;
    case 'search': return catalog.documents;
  }
}

export function available(task: Task, canCreate: boolean, remote: boolean) {
  if (!canCreate && ['dictate', 'photo', 'verify', 'reminder'].includes(task)) return false;
  return remote || !['chat', 'dictate', 'photo', 'verify', 'plan'].includes(task);
}

export function missing(task: Task, form: Form, catalog: Catalog) {
  if (!available(task, catalog.canCreate, true)) return 'permission';
  if (['chat', 'search', 'dictate'].includes(task) && !form.note.trim()) return 'note';
  const list = choices(task, catalog);
  if (list && !list.some(row => row.id === form.choice) &&
      (form.choice || (task !== 'search' && task !== 'duplicates'))) return 'choice';
  if ((task === 'plan' || (task === 'search' && form.choice)) && !/^[1-9]\d{0,3}$/.test(form.page)) return 'page';
  if ((task === 'photo' || task === 'verify') && !form.before) return 'before';
  if (task === 'verify' && (!form.after || form.after === form.before)) return 'after';
}

export function requestFor(task: Task, form: Form, projectId: string, lang: Input['lang'], date = new Date()): Input {
  const today = [date.getFullYear(), String(date.getMonth()+1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  const input: Input = { task, projectId, lang, today };
  if (form.note.trim() && !(task === 'duplicates' && form.choice)) input.question = form.note.trim();
  if (task === 'chat' && form.chat.length) {
    input.history = form.chat.slice(-4).flatMap(turn => [
      { role: 'user' as const, text: turn.question.slice(0, 1500) },
      { role: 'assistant' as const, text: turn.answer.slice(0, 1500) },
    ]);
  }
  if (form.choice) {
    if (task === 'visit') input.visitId = form.choice;
    if (task === 'reminder') input.companyId = form.choice;
    if (task === 'verify' || task === 'duplicates') input.reserveId = form.choice;
    if (task === 'search' || task === 'plan') {
      if (task === 'plan') input.planId = form.choice;
      else input.documentId = form.choice;
      input.page = Number(form.page);
    }
  }
  return input;
}

// Keep sensitive fields and photo URIs out of navigation URLs. A handoff is
// short-lived and scoped to the requester, organisation and active job site.
let handoff: { token: string; scope: string; proposal: Proposal; until: number } | undefined;

export function offerProposal(token: string, scope: string, proposal: Proposal) {
  handoff = { token, scope, proposal, until: Date.now() + 60_000 };
}

export function readProposal(token: string | undefined, scope: string) {
  if (handoff && handoff.until <= Date.now()) handoff = undefined;
  if (token && handoff?.token === token && handoff.scope === scope) return handoff.proposal;
}

export function forgetProposal(token: string | undefined) {
  if (token && handoff?.token === token) handoff = undefined;
}

export function matchDraft(draft: Draft, site: Chantier, companies: Company[], lots: Lot[]) {
  // Ambiguous company names must be picked manually in the regular editor.
  const matches = companies.filter(c => c.name === draft.company && (!site.companyIds?.length || site.companyIds.includes(c.id)));
  const lot = lots.find(l => l.id === draft.lotId && (!l.chantierId || l.chantierId === site.id));
  const deadline = draft.deadline?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = deadline && new Date(draft.deadline!);
  const building = site.buildings?.find(b => b.name === draft.building) ??
    (!draft.building && draft.level && site.buildings?.length === 1 ? site.buildings[0] : undefined);
  const level = building?.levels?.find(l => l.name === draft.level);
  return {
    ...draft, company: matches.length === 1 ? matches[0].name : undefined, lotId: lot?.id,
    deadline: deadline && date && Number.isFinite(date.getTime()) && date.toISOString().startsWith(deadline[0])
      ? [deadline[3], deadline[2], deadline[1]].join('/') : undefined,
    building: building?.name, level: level?.name,
  };
}

export function escapePdf(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
