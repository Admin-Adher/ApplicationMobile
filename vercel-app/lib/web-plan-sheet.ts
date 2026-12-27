import { listWorkspaceOperations } from './web-outbox';

type Row = Record<string,unknown>;
type Scope = { owner:string; userId:string; organizationId:string; plan:{id:string;uri:string;chantier_id?:string} };
type Session = {access_token:string;user:{id:string;is_anonymous?:boolean}};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const record = (v:unknown):v is Row => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const id = (v:unknown,n=255):v is string => typeof v==='string' && v.length>0 && v.length<=n &&
  v.trim()===v && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(v);
const bytes = (value:unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const exact = (row:Row,keys:string[]) => Object.keys(row).length===keys.length && keys.every(k=>Object.hasOwn(row,k));
const asset = (value:unknown) => id(value) && value.startsWith('btmedia://') && uuid.test(value.slice(10));
const safeString = (v:string) => !/[\0\ud800-\udfff]/u.test(v) &&
  !/(?:btmedia:|btlocal:|https?:|data:|file:|content:|blob:|^(?:\/?photos|\/?documents)\/)/i.test(v.trim());
const blocked = new Set(['__proto__','constructor','prototype','org','organization_id','site','chantier_id',
  'actor','sessionId','permissions','permissionsOverride','credential','requestHash','commandSecret',
  'billed','price','amount','photos','attachments','photoRefs','photo_uri','history','elementActivity']);
function safe(value:unknown,depth=0):boolean {
  if(depth>32) return false;
  if(Array.isArray(value)) return value.every(item=>safe(item,depth+1));
  if(record(value)) return Object.entries(value).every(([k,v])=>id(k,600) && !blocked.has(k) &&
    (k!=='blockers'||(Array.isArray(v)&&!v.length)) && safe(v,depth+1));
  return value===null || typeof value==='boolean' || Number.isFinite(value) ||
    (typeof value==='string' && safeString(value));
}
function check(ok:unknown,message='Suivi du plan indisponible. Synchronisez le chantier.'):asserts ok {
  if(!ok) throw Error(message);
}

// The editor normalizes a missing price to zero. Never turn this placeholder
// into a price patch or store the price of an imported item in the queue.
function progressChange(value:unknown,plan:string) {
  check(record(value) && exact(value,['target','key','before','after']) && id(value.key,600));
  const {target,key}=value;
  check(target==='elements'||target==='calibrations','La facturation n’est pas disponible sur ce plan.');
  const clean=(v:unknown,whole:boolean) => {
    if(target!=='elements') {
      check(key.startsWith(plan+':')&&(v===null||typeof v==='number'&&v>0&&v<=1e9));
      return v;
    }
    if(v===null)return null;
    check(record(v));
    if(whole)check(v.docId===plan && v.id===key);
    if(!Object.hasOwn(v,'price'))return v;
    check(whole&&v.price===0,'Les montants ne sont pas modifiables sur ce plan.');
    const copy={...v};delete copy.price;
    return copy;
  };
  return {target,key,before:clean(value.before,value.after===null),after:clean(value.after,value.before===null)};
}

export function sheetCommand(kind:'plan_annotation'|'plan_progress',payload:Row) {
  const {id:operation,planId:plan,sourceRef,delta,changes}=payload;
  check(id(operation)&&uuid.test(operation)&&id(plan)&&asset(sourceRef));
  const invalid='Les pièces jointes, les liens privés et les données financières sont exclus du pilote.';
  if(kind==='plan_annotation') {
    check(record(delta)&&exact(delta,['added','removed']));
    const {added,removed}=delta;
    check(Array.isArray(added)&&added.length<=2000&&added.every(a=>record(a)&&id(a.id,128))&&
      Array.isArray(removed)&&removed.length<=20000&&removed.every(k=>id(k,128))&&added.length+removed.length);
    check(safe(delta),invalid);
    return {path:'annotate',body:{operation,plan,added,removed}};
  }
  check(Array.isArray(changes)&&changes.length&&changes.length<=500);
  const clean=changes.map(change=>progressChange(change,plan));
  check(safe(clean),invalid);
  check(bytes(clean)<=1_000_000,'Modification d’avancement trop volumineuse.');
  return {path:'progress',body:{operation,plan,sourceRef,changes:clean}};
}

// Never overlay an unconfirmed local document, including a previous SQL
// draft that may still contain amounts or media. Resume after reconciliation.
export async function assertProgressSettled(scope:Scope) {
  const rows=await listWorkspaceOperations(scope.owner);
  check(!rows.some(row=>row.kind==='plan_progress'&&row.payload.planId===scope.plan.id),
    'Vérifiez la modification d’avancement en attente avant de recharger ce plan.');
}

export async function readWebPlanProgress(scope:Scope, session:Session|null, current:()=>boolean, signal:AbortSignal) {
  const {userId:actor,organizationId:org,plan:{id:plan,uri:sourceRef,chantier_id:site}}=scope;
  const live=()=>current()&&!signal.aborted;
  check(live()&&uuid.test(org)&&process.env.NEXT_PUBLIC_PLAN_WRITES_V3_ORG===org&&
    process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG===org&&id(site)&&site!=='*'&&process.env.NEXT_PUBLIC_PLAN_WRITES_V3_SITE===site&&
    id(plan)&&asset(sourceRef)&&session?.access_token&&!session.user.is_anonymous&&
    session.user.id===actor&&scope.owner===actor+':'+org);
  const controller=new AbortController();
  const stop=()=>controller.abort();
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,60_000);
  try {
    const response=await fetch('/api/plan-command/read-progress',{
      method:'POST',mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',
      signal:controller.signal,body:JSON.stringify({plan,sourceRef}),headers:{
        'Content-Type':'application/json',Accept:'application/json',Authorization:'Bearer '+session.access_token,
        'X-BuildTrack-Client':'web','X-BuildTrack-Media-Protocol':'1','X-BuildTrack-Client-Version':'web-current',
      },
    });
    check(live()&&!controller.signal.aborted&&!response.redirected&&response.status===200&&
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json');
    const data:unknown=await response.json();
    check(live()&&!controller.signal.aborted&&record(data)&&exact(data,['actor','org','site','plan','sourceRef','document'])&&
      data.actor===actor&&data.org===org&&data.site===site&&data.plan===plan&&data.sourceRef===sourceRef);
    const doc=data.document;
    check(record(doc)&&exact(doc,['elements','calibrations','billed'])&&record(doc.billed)&&!Object.keys(doc.billed).length&&
      Array.isArray(doc.elements)&&doc.elements.length<=10000&&doc.elements.every(e=>record(e)&&e.docId===plan)&&
      record(doc.calibrations)&&Object.keys(doc.calibrations).every(k=>k.startsWith(plan+':'))&&
      safe(doc.elements)&&safe(doc.calibrations)&&bytes(doc)<=4_194_304);
    return doc;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
    controller.abort();
  }
}
