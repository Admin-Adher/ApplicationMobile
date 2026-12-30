import { parseDuctCandidates } from './duct-candidates';
import type { DuctCandidates } from '../../lib/plan-progress/detection';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isScanTarget, tasks, type Lang, type Task } from '../../lib/copilot/contracts';

export type ModelInput = {
  task: Task; lang: Lang; question: string; context: string; images: string[];
};
type Proposal = {
  title: string; description: string; priority: 'low' | 'medium' | 'high' | 'critical';
  zone?: string; building?: string; level?: string; deadline?: string; lot?: string; company?: string;
};
export type ModelResult = {
  scan?: DuctCandidates;
  inventory?: { numbered: number; estimated: number; base: number; possible: number; extraLabel: string };
  settledNeurons?: number;
  text: string; citations: number[]; draft?: Proposal;
  marker?: { x: number; y: number };
  verdict?: 'visible' | 'partial' | 'persists' | 'inconclusive';
  remaining?: number; limit?: number;
};
export class ModelError extends Error {
  constructor(public readonly code: 'UNAVAILABLE' | 'LIMIT' | 'RATE' | 'INPUT' | 'MODEL') {
    super(code);
  }
}

function settings() {
  if (typeof window !== 'undefined') return null;
  const secret = process.env.BUILDTRACK_INSPECTION_SECRET?.trim();
  const address = process.env.BUILDTRACK_INSPECTION_WORKER_URL?.trim();
  if (!secret || !/^[A-Za-z0-9._~+\/=-]{32,256}$/.test(secret) || !address) return null;
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.workers.dev') || url.port
      || url.username || url.password || url.search || url.hash || url.pathname !== '/v1/inspect') return null;
    return { secret, url: new URL('/v1/copilot', url.origin).href };
  } catch { return null; }
}

export function modelConfigured(): boolean {
  return settings() !== null;
}

type Budget = { remaining: number; limit: number };
// One bounded generation, on the same ledger as video inspections. A timeout,
// lost receipt or failed settlement leaves the full hold in place.
const HOLD = 350;

async function ledger(admin: SupabaseClient, operation: 'read' | 'reserve' | 'settle', id?: string, neurons?: number) {
  try {
    const { data, error } = await admin.rpc('inspection_ai_budget', {
      p_operation: operation,
      ...(id ? { p_reservation: id } : {}),
      ...(neurons !== undefined ? { p_neurons: neurons } : {}),
    });
    if (error || !data || typeof data.ok !== 'boolean' || typeof data.blocked !== 'boolean'
      || (data.limit !== 10_000 && data.limit !== 8_000) || !Number.isFinite(data.used) || data.used < 0
      || !Number.isFinite(data.remaining) || data.remaining < 0 || data.remaining > data.limit) return undefined;
    const budget: Budget = { remaining: data.remaining, limit: data.limit };
    return { ok: data.ok as boolean, blocked: data.blocked as boolean, budget };
  } catch { return undefined; }
}

export async function readBudget(admin: SupabaseClient): Promise<Budget | undefined> {
  const read = await ledger(admin, 'read');
  return read?.ok ? read.budget : undefined;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const strings = (list: unknown) => Array.isArray(list) && list.every(v => typeof v === 'string');
function validSurvey(value: unknown) {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.groups) || !value.groups.length) return false;
  const { alignment } = value;
  if (alignment !== undefined && (!object(alignment) || typeof alignment.building !== 'string'
    || typeof alignment.level !== 'string' || !strings(alignment.referenceBuildings)
    || !count(alignment.vertical) || !count(alignment.horizontal)
    || typeof alignment.errorPoints !== 'number' || !Number.isFinite(alignment.errorPoints) || alignment.errorPoints < 0)) return false;
  return value.groups.every(g => object(g) && strings(g.buildings) && count(g.copies) && g.copies > 0
    && typeof g.level === 'string' && strings(g.labels) && object(g.perFloor)
    && count(g.perFloor.numbered) && count(g.perFloor.estimated));
}

// Only verify the wire types here. The caller must compare the model's
// actual counts with its independent survey, including any disagreement.
function validInventory(value: unknown): value is NonNullable<ModelResult['inventory']> {
  return object(value) && Object.keys(value).length === 5 && count(value.numbered) && count(value.estimated)
    && count(value.base) && count(value.possible) && typeof value.extraLabel === 'string'
    && value.extraLabel.length <= 32 && /^(?:[a-z0-9]+(?:[-_][a-z0-9]+)*)?$/i.test(value.extraLabel);
}

// Reject arbitrary URLs, mislabeled files and tiny compressed images that
// expand to extreme dimensions before acquiring a charge on the shared ledger.
function jpeg(image: unknown): boolean {
  if (typeof image !== 'string' || image.length > 1_400_000
    || !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(image)) return false;
  const raw = image.slice('data:image/jpeg;base64,'.length);
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length < 20 || raw.length % 4 !== 0 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let i = 2;
  while (i + 4 < bytes.length && bytes[i] === 255) {
    while (bytes[i] === 255) i++;
    if (i + 3 >= bytes.length) break;
    const marker = bytes[i++];
    const size = bytes.readUInt16BE(i);
    if (size < 2 || i + size >= bytes.length || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
      const height = bytes.readUInt16BE(i + 3), width = bytes.readUInt16BE(i + 5);
      return width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 8_388_608;
    }
    i += size;
  }
  return false;
}

function mask(text: string) {
  return text.replace(/(?:https?:\/\/|btmedia:\/\/|data:[^,\s]{1,120},|www\.)[^\s]+/gi, '…')
    .replace(/\S+/g, token => token.includes('@') && token.includes('.') ? '…' : token)
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '…');
}

function prepare(input: ModelInput) {
  const { task, lang, question, images } = input;
  if (!tasks.includes(task) || task === 'duplicates' || !['fr', 'es', 'en'].includes(lang)
    || typeof question !== 'string' || question.length > 4000
    || (['dictate', 'chat'].includes(task) && !question.trim())
    || typeof input.context !== 'string' || input.context.length > 36_000
    || !Array.isArray(images) || images.length > 2 || !images.every(jpeg)
    || (task === 'verify' ? images.length !== 2 || images[0] === images[1]
      : task === 'photo' ? images.length !== 1 : task!=='plan' && images.length > (task==='search' ? 1 : 0))) {
    throw new ModelError('INPUT');
  }
  try {
    const context: unknown = JSON.parse(input.context, (_, value: unknown) =>
      typeof value === 'string' ? mask(value) : value);
    if (!object(context)) throw new ModelError('INPUT');
    const bedroomSurvey = context.bedroomSurvey !== undefined;
    if (bedroomSurvey && (task !== 'chat' || images.length || !validSurvey(context.bedroomSurvey))) {
      throw new ModelError('INPUT');
    }
    const ductScan=task==='plan' && context.ductScan===true;
    if(task==='plan'&&images.length===2&&(context.planComparison!==true||ductScan||
        !Array.isArray(context.sources)||context.sources.length!==2||
        !context.sources.every(s=>object(s)&&s.kind==='plan')||images[0]===images[1]))throw new ModelError('INPUT');
    if (context.target !== undefined && (!ductScan || !isScanTarget(context.target))) throw new ModelError('INPUT');
    const numbers = new Set<number>();
    for (const source of Array.isArray(context.sources) ? context.sources : []) {
      if (!object(source) || typeof source.n !== 'number' || !Number.isSafeInteger(source.n)
          || source.n < 1 || numbers.has(source.n)) throw new ModelError('INPUT');
      numbers.add(source.n);
    }
    // Whitelist the transport fields. No session token, model, tools, role
    // or usage value from the caller can be included in the envelope.
    const body = JSON.stringify({ task, lang, question: mask(question), context, images });
    if (Buffer.byteLength(body) > 3_100_000) throw new ModelError('INPUT');
    return { body, numbers, ductScan, target:context.target, bedroomSurvey };
  } catch { throw new ModelError('INPUT'); }
}

function invalid(): never { throw new ModelError('MODEL'); }

function plain(value: unknown, max: number, optional = false): string {
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|<\s*\/?\s*[a-z!][^>]*>|\b(?:javascript|btmedia|https?|data):|www\./i.test(value)) invalid();
  return mask(value.trim());
}

function proposal(raw: unknown, task: Task): Proposal | undefined {
  if (!object(raw) || typeof raw.found !== 'boolean') invalid();
  if (!raw.found) return undefined;
  const { priority } = raw;
  if (priority !== 'low' && priority !== 'medium' && priority !== 'high' && priority !== 'critical') invalid();
  const draft: Proposal = {
    title: plain(raw.title, 150).replace(/\s+/g, ' '),
    description: plain(raw.description, 1500),
    priority: task === 'photo' ? 'low' : priority,
  };
  for (const field of ['zone', 'building', 'level', 'lot', 'company'] as const) {
    const value = plain(raw[field], 160, true);
    if (value) draft[field] = value.replace(/\s+/g, ' ');
  }
  const date = plain(raw.deadline, 10, true);
  if (date && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date) draft.deadline = date;
  return draft;
}

function normalize(raw: unknown, task: Task, sources: Set<number>): ModelResult {
  if (!object(raw) || !Array.isArray(raw.citations) || raw.citations.length > 12
    || raw.citations.some(n => !Number.isSafeInteger(n) || !sources.has(n))) invalid();
  const result: ModelResult = { text: plain(raw.text, 7500), citations: [...new Set<number>(raw.citations)] };
  if (task === 'dictate' || task === 'photo') result.draft = proposal(raw.draft, task);
  if ((task === 'plan' || (task === 'photo' && result.draft)) && object(raw.marker)) {
    const { found, x, y } = raw.marker;
    // Unreliable coordinates must never masquerade as an exact plan pin.
    if (found === true && typeof x === 'number' && typeof y === 'number'
      && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= 100 && y <= 100) {
      result.marker = { x, y };
    }
  }
  if (task === 'verify') {
    const { verdict } = raw;
    if (verdict !== 'visible' && verdict !== 'partial' && verdict !== 'persists' && verdict !== 'inconclusive') invalid();
    result.verdict = verdict;
  }
  if (task === 'verify' || task === 'photo' || task === 'plan') {
    const visual = [result.text, result.draft?.title, result.draft?.description].join(' ');
    if (/\b(?:conformes?|non[ -]?conformes?|compliant|non[ -]?compliant|code violation|fuera de norma|incumple|certified safe|approved for use|réserve levée|defect closed|reserva cerrada)\b/iu.test(visual)) invalid();
  }
  return result;
}

export async function runModel(admin: SupabaseClient, input: ModelInput): Promise<ModelResult> {
  const config = settings();
  if (!config) throw new ModelError('UNAVAILABLE');
  const { body, numbers, ductScan, target, bedroomSurvey } = prepare(input);
  const id = randomUUID();
  const hold = await ledger(admin, 'reserve', id, HOLD);
  if (!hold) throw new ModelError('UNAVAILABLE');
  // A successful last reservation can legitimately leave no balance.
  if (!hold.ok) throw new ModelError(hold.blocked ? 'LIMIT' : 'UNAVAILABLE');
  let budget = hold.budget;
  let settledNeurons: number | undefined;
  try {
    const response = await fetch(config.url, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(65_000),
      headers: { Authorization: 'Bearer ' + config.secret, 'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)) },
      body,
    });
    if (response.status === 429) throw new ModelError('RATE');
    if ([401, 403, 404, 503].includes(response.status)) throw new ModelError('UNAVAILABLE');
    if (!response.ok && response.status !== 422) invalid();
    const text = await response.text();
    if (text.length > 50_000) invalid();
    const payload: unknown = JSON.parse(text);
    if (!object(payload)) invalid();
    const cost = object(payload.usage) ? payload.usage.neurons : null;
    // Only the authenticated Worker's own receipt can settle. A billed but
    // rejected completion also counts. The model's generated JSON is separate.
    if (typeof cost === 'number' && Number.isFinite(cost) && cost > 0 && cost <= 1_000_000) {
      const settlement = await ledger(admin, 'settle', id, cost);
      if (settlement?.ok) {
        budget = settlement.budget;
        if (bedroomSurvey) settledNeurons = cost;
      }
    }
    if (response.status === 422) invalid();
    if (ductScan) {
      // Older Workers always trace air ducts. Never mistake their output
      // for a different kind of guide during a rolling release.
      if (payload.target !== target) invalid();
      const scan=parseDuctCandidates(payload.result);
      if (!scan) invalid();
      return {text:'',citations:[],scan,...budget};
    }
    const result = normalize(payload.result, input.task, numbers);
    if (bedroomSurvey) {
      // The version belongs to the authenticated Worker envelope, never
      // to the generated content. An older Worker cannot attest this mode.
      if (payload.bedroomSurveyVersion !== 1 || !object(payload.result) || !validInventory(payload.result.inventory)) invalid();
      result.inventory = payload.result.inventory;
      if (settledNeurons !== undefined) result.settledNeurons = settledNeurons;
    }
    return { ...result, ...budget };
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError('UNAVAILABLE');
  }
}
