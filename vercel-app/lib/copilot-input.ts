import { tasks, type Failure, type Input } from '../../lib/copilot/contracts';

export class CopilotError extends Error {
  constructor(public code: Failure['code']) { super(code); }
}
export function check(value: unknown, code: Failure['code'] = 'INVALID'): asserts value {
  if (!value) throw new CopilotError(code);
}

export function civilDay(value: unknown): string {
  if (typeof value !== 'string') return '';
  const day = value.slice(0,10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const ms = Date.parse(day);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === day ? day : '';
}

const record = (v: unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function str(v: unknown, limit: number) {
  check(typeof v === 'string' && v.length <= limit && !v.includes('\0'));
  return v.trim();
}
function id(v: unknown) {
  const clean = str(v,255);
  check(clean.length && !/[\x00-\x1f]/.test(clean));
  return clean;
}
function pageNum(v: unknown) {
  check(typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 9999);
  return v;
}

export function parseInput(raw: unknown, fileOnly = false): Input {
  check(record(raw));
  check(raw.lang === 'fr' || raw.lang === 'en' || raw.lang === 'es');
  const task = tasks.find(t => t === raw.task) ?? (raw.task === 'catalog' ? 'catalog' : null);
  check(task);
  const input: Input = {task, lang:raw.lang, projectId:id(raw.projectId)};
  if (task === 'catalog') { check(!fileOnly); return input; }
  if (task === 'plan') input.planId = id(raw.planId);
  if (task === 'search' && raw.documentId) input.documentId = id(raw.documentId);
  if (fileOnly) { check(input.planId || input.documentId); return input; }
  if (task === 'verify' || (task === 'duplicates' && raw.reserveId)) input.reserveId = id(raw.reserveId);
  if (task === 'visit') input.visitId = id(raw.visitId);
  if (task === 'reminder') {
    input.companyId = id(raw.companyId);
    if (raw.reserveId != null) input.reserveId = id(raw.reserveId);
    if (raw.tone != null) {
      check(raw.tone === 'warm' || raw.tone === 'brief' || raw.tone === 'firm');
      input.tone = raw.tone;
    }
  }
  if (raw.focus != null) {
    check(record(raw.focus));
    const {kind} = raw.focus;
    check(kind === 'task' || kind === 'visit' || kind === 'reserve' || kind === 'company' || kind === 'plan' || kind === 'document');
    check(task === 'chat' || (task === 'delays' && kind === 'task'));
    input.focus = {kind, id:id(raw.focus.id)};
  }
  input.question = str(raw.question ?? '',4000);
  check(!['chat','dictate','search'].includes(task) || input.question,'INPUT');
  if (raw.brief != null) {
    check(task === 'chat' && !input.focus && record(raw.brief));
    const { excerpt, items } = raw.brief;
    check(Array.isArray(items) && items.length <= 2);
    input.brief = {
      excerpt: str(excerpt,3000),
      items: items.map(item => {
        check(record(item) && (item.kind === 'reserve' || item.kind === 'task'));
        return {kind:item.kind, id:id(item.id)};
      }),
    };
  }
  if (task === 'chat' && raw.history != null) {
    check(Array.isArray(raw.history) && raw.history.length <= 8);
    input.history = raw.history.map(row => {
      check(record(row) && (row.role === 'user' || row.role === 'assistant'));
      return {role: row.role, text:str(row.text,1500)};
    });
  }
  if (raw.today) {
    const day = civilDay(raw.today);
    check(day && day === raw.today && Math.abs(Date.parse(day) - Date.now()) <= 48 * 3600000);
    input.today = day;
  }
  const images = raw.images ?? [];
  check(Array.isArray(images) && images.length <= 2);
  const file = !!(input.planId || input.documentId);
  const expected = task === 'verify' ? 2 : task === 'photo' || task === 'plan' ? 1 : 0;
  check(images.length === expected || (input.documentId && images.length === 1), 'INPUT');
  input.images = images.map(image => {
    check(typeof image === 'string' && image.length <= 1_400_000, 'TOO_LARGE');
    check(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(image), 'INPUT');
    return image;
  });
  if (images.length === 2) check(images[0] !== images[1], 'INPUT');
  if (file) {
    input.page = pageNum(raw.page ?? 1);
    input.pageCount = pageNum(raw.pageCount);
    check(input.page <= input.pageCount);
    input.assetId = id(raw.assetId);
    const pages = raw.pages ?? [];
    check(Array.isArray(pages) && pages.length <= 7);
    const seen = new Set<number>();
    input.pages = pages.map(row => {
      check(record(row));
      const page = pageNum(row.page);
      check(page <= input.pageCount! && !seen.has(page) && (page === input.page || (task === 'search' && page <= 80)));
      seen.add(page);
      return { page, text:str(row.text,1600) };
    });
    check(input.pages.some(p => p.text) || images.length > 0, 'INPUT');
  }
  return input;
}

export async function readCopilotBody(req: Request, fileOnly = false) {
  const limit = fileOnly ? 4096 : 3_100_000;
  check(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json' && req.body);
  check(Number(req.headers.get('content-length')) <= limit, 'TOO_LARGE');
  const stream = req.body.getReader(), decoder = new TextDecoder();
  let length = 0, json = '';
  for (;;) {
    const {value,done} = await stream.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) { await stream.cancel(); throw new CopilotError('TOO_LARGE'); }
    json += decoder.decode(value,{stream:true});
  }
  let raw: unknown;
  try { raw = JSON.parse(json + decoder.decode()); } catch { throw new CopilotError('INVALID'); }
  return parseInput(raw,fileOnly);
}
