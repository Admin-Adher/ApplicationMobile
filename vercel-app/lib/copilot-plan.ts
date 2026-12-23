import type { Input, PlanPin, Source } from '../../lib/copilot/contracts';
import { fold, relevance, terms } from '../../lib/copilot/retrieval';
import { clean, evidence, say } from './copilot-evidence';
import type { Row } from './copilot-data';

type Point = { x:number; y:number };
export type PlanSource = Source & { reserveNumber?:number; positionPct?:Point };

const numbered = (row:Row) => Number.isSafeInteger(row.plan_number) && row.plan_number > 0;
const inRange = (v:unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const visible = (rows:Row[],id:string) => rows.filter(r=>r.plan_id===id && r.kind!=='observation' && !r.deleted_at && !r.archived_at);

function point(row:Row):Point | undefined {
  return inRange(row.plan_x) && inRange(row.plan_y) ? {x:row.plan_x,y:row.plan_y} : undefined;
}

export function previewPins(rows:Row[], planId:string) {
  const issues = visible(rows,planId);
  const planPins: PlanPin[] = [];
  for (const row of issues) {
    const xy=point(row);
    if (!xy || !numbered(row)) continue;
    planPins.push({...(typeof row.id==='string' && row.id?{id:row.id}:{}),number:row.plan_number, ...xy, title:clean(row.title), status:clean(row.status,32)});
  }
  planPins.sort((a,b)=>a.number-b.number);
  return {planPins, planPinsPartial:planPins.length!==issues.length};
}

// A density summary is counted over the full authorized set, before selecting
// model sources. The grid describes the printed page, never a room or distance.
function distribution(rows:Row[]) {
  const cells=new Map<string,number>();
  for (const r of rows) {
    const p=point(r);
    if (!p) continue;
    const column=p.x<100/3?'left':p.x>200/3?'right':'center';
    const band=p.y<100/3?'top':p.y>200/3?'bottom':'middle';
    const key=band+'-'+column;
    cells.set(key,(cells.get(key)||0)+1);
  }
  return Object.fromEntries([...cells].sort((a,b)=>b[1]-a[1]));
}

export function issueNumbers(question:string) {
  // An apartment, plan number, page or dimension is not an issue number.
  const requested=new Set<number>();
  const queryWithPins=fold(question.replace(/#\s*(?=\d)/g,' pin '));
  const numbers=/\b(?:reserves?|reperes?|reservas?|issues?|pins?|marcadores?|incidencias?|defects?|defauts?) (?:n(?:os?|umero|umeros|umber|umbers)? )?(\d+(?: (?:et |and |y |e |ou |or |o |a )?\d+)*)/g;
  for (const match of queryWithPins.matchAll(numbers)) {
    for (const digits of match[1].match(/\d+/g) || []) {
      const n=Number(digits);
      if (Number.isSafeInteger(n) && n>0) requested.add(n);
    }
  }
  return requested;
}

// The client renders the original JPEG plus overlays. None of the issue IDs,
// numbers or positions sent to the model are taken from the client's overlay.
export function planEvidence(rows:Row[], input:Input) {
  const list=visible(rows,input.planId!);
  const question=input.question || '';
  const query=terms(question).slice(0,60);
  const words=fold(question);
  const issueQuery=/\b(reserves?|observaciones?|reservas?|issues?|pins?|marcadores?|incidencias?|defects?|defauts?|problemes?|anomalies?)\b/.test(words) || /#\s*\d/.test(question)
    || /\breperes? (?:n(?:os?|umero|umeros)? )?\d+\b/.test(words)
    || (/\breperes?\b/.test(words)&&!input.analysis);
  const requested=issueNumbers(question);
  const live=list.filter(r=>r.status!=='closed');
  const first=input.page===1;
  const multi=Number(input.pageCount)>1;
  const missingNumbers=[...requested].filter(n=>!list.some(r=>r.plan_number===n)).slice(0,20);
  const ranked=list.map(r=>{
    const ref=evidence('reserve',r,input.lang);
    const reserveNumber=numbered(r) ? r.plan_number as number : undefined;
    const detail=[ref.detail,clean(r.description,480)].filter(Boolean).join(' · ');
    const source:PlanSource={...ref,detail,reserveNumber,positionPct:first?point(r):undefined};
    return {source,rank:(requested.has(r.plan_number)?1000:0)+relevance(query,ref.label+' '+detail)+(r.status==='closed'?0:0.5)};
  }).sort((a,b)=>b.rank-a.rank || (a.source.reserveNumber??Infinity)-(b.source.reserveNumber??Infinity));
  // A registered point belongs to the initial sheet in the current plan
  // workspace. There is no per-issue PDF page field in legacy records.
  const planIssues={
    total:list.length, openIncludingVerification:live.length, closed:list.length-live.length,
    ...(first ? {openByPageThird:distribution(live),openWithoutPosition:live.filter(r=>!point(r)).length} : {}),
    positionScope:first ? multi?'first-page-unconfirmed':'single-page' : 'no-page-association',
    ...(missingNumbers.length ? {missingRequestedNumbers:missingNumbers}:{}),
  };
  const notice=multi && list.length ? say(input.lang,
    'Les réserves concernent le fichier. Leur page exacte reste à vérifier.',
    'Issues belong to the file. Check their page before using a location.',
    'Las reservas corresponden al archivo. Compruebe la página de cada ubicación.') : undefined;
  return {sources:ranked.map(x=>x.source),planIssues,notice,issueQuery};
}
