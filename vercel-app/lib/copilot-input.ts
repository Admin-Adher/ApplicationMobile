import { readRoomExample, roomCategory } from '../../lib/copilot/plan-learning';
import type { PlanAnalysis,PlanFeature,PlanReview,PlanScope } from '../../lib/copilot/plan-intelligence';
import { isScanTarget, tasks, type Failure, type Input } from '../../lib/copilot/contracts';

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
  check(clean.length && !/[\uD800-\uDFFF]/u.test(clean) && !/[\x00-\x1f]/.test(clean));
  return clean;
}
function pageNum(v: unknown) {
  check(typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 9999);
  return v;
}

function uuid(value: unknown):string {
  check(typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value));
  return value.toLowerCase();
}
function index(value:unknown, minimum=0):number {
  check(typeof value==='number' && Number.isSafeInteger(value) && value>=minimum && value<=2147483646);
  return value;
}
function conversation(raw:unknown):NonNullable<Input['conversation']> {
  check(record(raw));
  const { action }=raw;
  if (action==='list') return {action,offset:index(raw.offset ?? 0)};
  if (action==='read') return {action,id:uuid(raw.id),before:raw.before==null?undefined:index(raw.before,1)};
  if (action==='delete') return {action,id:uuid(raw.id),version:index(raw.version,1)};
  check(action==='send');
  const id=raw.id==null?undefined:uuid(raw.id);
  const version=index(raw.version);
  check(id ? version>0 : version===0);
  return {action,id,version,requestId:uuid(raw.requestId)};
}

export function parseInput(raw: unknown, fileOnly = false): Input {
  check(record(raw));
  check(raw.lang === 'fr' || raw.lang === 'en' || raw.lang === 'es');
  const task = tasks.find(t => t === raw.task) ?? (raw.task === 'catalog' ? 'catalog' : null);
  check(task);
  const input: Input = {task, lang:raw.lang, projectId:id(raw.projectId)};
  if(task==='chat')check(raw.pages==null && raw.assetId==null && raw.planId==null && raw.documentId==null);
  if (raw.catalogFor !== undefined) {
    check(task === 'catalog' && !fileOnly && raw.catalogFor === 'plan');
    input.catalogFor = 'plan';
  }
  if(raw.analysis!=null){
    check(task==='plan'&&!fileOnly&&raw.ductScanRef===undefined);
    input.analysis=parseAnalysis(raw.analysis);
  }
  if (raw.target !== undefined) {
    check(!fileOnly && task==='plan' && raw.ductScanRef !== undefined && isScanTarget(raw.target),'INPUT');
    input.target=raw.target;
  }
  if (raw.conversation != null) {
    check(!fileOnly && task==='chat' && !raw.history && !raw.images && !raw.pages);
    input.conversation=conversation(raw.conversation);
    if (input.conversation.action!=='send') {
      check(raw.question==null && !raw.focus && !raw.brief);
      return input;
    }
    if (input.conversation.id) check(!raw.focus && !raw.brief);
  }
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
  if (input.conversation) check(!/[\uD800-\uDFFF]/u.test(input.question));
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
    if (raw.ductScanRef !== undefined) {
      check(task==='plan' && !raw.assetId && !raw.question && !raw.pages && input.pageCount<=2000,'INPUT');
      input.ductScanRef=str(raw.ductScanRef,4096);
      check(input.ductScanRef,'INPUT');
    } else input.assetId = id(raw.assetId);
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
  const raw=await readJson(req,fileOnly ? 4096 : 3_100_000);
  const input=parseInput(raw,fileOnly);
  // A hint for the independent, actor-scoped registry query only. The
  // service AND the caller-visible row must confirm the same reference.
  if(fileOnly && input.task==='plan' && req.headers.get('x-buildtrack-split')==='1'
      && record(raw) && typeof raw.splitRef==='string' && raw.splitRef.length<=1024 &&
      /^(?:btmedia:\/\/[0-9a-f-]{36}|https:\/\/buildtrack-files\.[a-z0-9-]+\.workers\.dev\/[^?#\s\\]+)$/i.test(raw.splitRef)){
    return Object.assign(input,{splitRef:raw.splitRef});
  }
  return input;
}

async function readJson(req:Request,limit:number){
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
  return raw;
}

function coordinate(x:unknown) {
  check(typeof x==='number' && x>=0 && x<=100);
  return x;
}
function point(p:unknown) {
  check(record(p));
  return {x:coordinate(p.x),y:coordinate(p.y)};
}
function feature(raw:unknown):PlanFeature{
  check(record(raw));
  const {kind,polygon}=raw;
  const key=str(raw.id,128),label=str(raw.label,140);
  check(/^[a-zA-Z0-9._:-]+$/.test(key)&&label&&!/[\x00-\x1f]/.test(label));
  check(kind==='room'||kind==='equipment'||kind==='network'||kind==='symbol'||kind==='note'||kind==='label');
  const f:PlanFeature={id:key,kind,label,...point(raw)};
  if(kind==='symbol' && raw.axis===true) f.axis=true;
  if(polygon!==undefined){
    check((kind==='room'||kind==='network')&&Array.isArray(polygon)&&polygon.length<129&&polygon.length>=(kind==='room'?3:2));
    f.polygon=polygon.map(point);
  }
  return f;
}
export function parseAnalysis(raw:unknown):PlanAnalysis{
  check(record(raw));
  check(Buffer.byteLength(JSON.stringify(raw))<=220000,'TOO_LARGE');
  const {lines,features,width,height}=raw;
  check(typeof width==='number'&&width>0&&width<1e7&&typeof height==='number'&&height>0&&height<1e7&&height/width<=500&&width/height<=500);
  check(Array.isArray(lines)&&lines.length<=3500&&Array.isArray(features)&&features.length<=600);
  const items=features.map(feature);
  check(new Set(items.map(f=>f.id)).size===items.length);
  return {width,height,features:items,partial:raw.partial===true,
    lines:lines.map(row=>{
      check(Array.isArray(row)&&row.length===3);
      return [coordinate(row[0]),coordinate(row[1]),str(row[2],360)];
    })};
}

export async function readPlanReview(req:Request):Promise<{scope:PlanScope;change?:{version:number;review:PlanReview}}>{
  const v=await readJson(req,16384);
  check(record(v));
  const {lang,change}=v;
  check(lang==='fr'||lang==='es'||lang==='en');
  const scope={projectId:id(v.projectId),planId:id(v.planId),page:pageNum(v.page),assetId:id(v.assetId),lang} as PlanScope;
  if(v.pinLinks===true)scope.pinLinks=true;
  if(v.roomExamples===true)scope.roomExamples=true;
  if(change===undefined)return {scope};
  check(record(change)&&record(change.review));
  const {action}=change.review;
  if(action==='link'||action==='unlink'){
    const {pin,feature:target}=change.review;
    check(scope.pinLinks && scope.page===1 && record(pin) && record(target));
    const key=action==='unlink'?'unlink':str(target.id,128);
    check(/^[a-zA-Z0-9._:-]+$/.test(key));
    const coords=point(pin);
    return {scope,change:{version:index(change.version),review:{
      action,pin:{id:id(pin.id),number:index(pin.number,1),...coords},
      feature:{id:key,kind:'label',label:'pin',...coords},
    }}};
  }
  check(action==='confirm'||action==='correct'||action==='reject'||action==='add'||action==='undo');
  const target=feature(change.review.feature);
  const review:PlanReview={action,feature:target};
  if(change.review.example!==undefined){
    const sample=readRoomExample(change.review.example);
    check(scope.roomExamples && (action==='correct'||action==='add') &&
      target.kind==='room' && target.polygon && sample && sample.category===roomCategory(target.label));
    review.example=sample;
  }
  return {scope,change:{version:index(change.version),review}};
}
