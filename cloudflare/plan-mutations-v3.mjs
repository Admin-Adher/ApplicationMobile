// Trusted server only. These are separate operations, never a dispatch by
// SQL, table name or an RPC name provided by the caller.
import { createHash } from 'node:crypto';

const record=x=>x!==null && typeof x==='object' && !Array.isArray(x) &&
  [Object.prototype,null].includes(Object.getPrototypeOf(x));
const string=(x,n=255)=>typeof x==='string' && x.length<=n && x.isWellFormed() && !x.includes('\0');
const id=x=>string(x) && x.trim()===x && x.length>0;
const uuid=x=>id(x) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const iso=x=>string(x,24) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString()===x;
const date=x=>string(x,10) && iso(x+'T00:00:00.000Z');
const version=x=>Number.isSafeInteger(x) && x>=0;
const statuses=['open','in_progress','waiting','verification','closed'];
const priorities=['low','medium','high','critical'];
function check(ok,code='EDIT') {if(!ok) throw Error(code);}

// Match lib/reserveOutbox.ts, including sorted nested history keys. Work
// exclusively on the frozen copy authorized before the D1 write lock.
function ordered(value) {
  if(Array.isArray(value)) return Object.freeze(value.map(ordered));
  if(!record(value)) return value;
  return Object.freeze(Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])])));
}
function digest(body) {
  return createHash('sha256').update(JSON.stringify(ordered(body))).digest('hex');
}
function fieldsOf(x,keys) {
  check(record(x) && Object.keys(x).every(k=>keys.includes(k) && x[k]!==undefined));
  return {...x};
}
function historyEntry(input) {
  const h=fieldsOf(input,['id','action','author','createdAt','oldValue','newValue']);
  check(id(h.id) && id(h.author) && iso(h.createdAt) && id(h.action)
    && [h.oldValue,h.newValue].every(x=>x==null || string(x,4096)));
  return h;
}
// A single comment delta is a D1-only edit. Never accept a comments array,
// author, timestamp, history, photo or a sibling edit with it. Bind the add
// to its durable operation so a replay cannot create a second comment.
function commentEdit(patch,operation) {
  fieldsOf(patch,['comment']);
  const c=fieldsOf(patch.comment,['action','id','content','previousContent']);
  check(id(c.id)&&c.id.length<=128&&!/[\s\x00-\x1f\x7f-\x9f]/.test(c.id));
  check(['add','edit','delete'].includes(c.action));
  if(c.action==='add') check(uuid(operation)&&c.id===operation);
  if(c.action==='delete') check(!Object.hasOwn(c,'content'));
  else check(string(c.content,500)&&c.content.length>0&&c.content.trim()===c.content);
  if(c.action==='edit') check(string(c.previousContent,500)&&c.previousContent.length>0);
  else check(!Object.hasOwn(c,'previousContent'));
  return ordered({comment:c});
}
// A staff lift with text is a single versioned D1 action. Its destination,
// author, event, history and comment are all derived by the reducer.
export const liftComment = lift => (lift.action==='request'?'Demande de levée — ':'Levée refusée — ')+lift.reason;
function liftEdit(patch,operation,baseVersion) {
  fieldsOf(patch,['lift']);
  const lift=fieldsOf(patch.lift,['action','plan','fromStatus','reason']);
  check(uuid(operation)&&baseVersion>=1&&id(lift.plan)&&!/[\x00-\x1f\x7f]/.test(lift.plan));
  check(lift.action==='request'?['open','in_progress','waiting'].includes(lift.fromStatus)
    : lift.action==='reject'&&lift.fromStatus==='verification');
  check(string(lift.reason,500)&&lift.reason.length>0&&lift.reason.trim()===lift.reason&&liftComment(lift).length<=500);
  return ordered({lift});
}
const referenceKeys=['building_id','level_id','lot_id'];
export const linkedCreation=m=>m.kind==='create'&&referenceKeys.some(k=>Object.hasOwn(m.fields,k));
// A location is a complete pair on a specific plan. An absent lot means
// unchanged, whereas an explicit null removes the selection. Never accept
// raw foreign keys on scalar patches or a partial building / floor pair.
function relinkEdit(patch,operation,baseVersion) {
  const {relink,...rest}=patch;
  const place=['building_id','level_id','building','level'];
  const links=fieldsOf(relink,['plan','lot_id',...place]);
  const selected=k=>Object.hasOwn(links,k);
  const valid=x=>id(x)&&x!=='*'&&!/[\x00-\x1f\x7f]/.test(x);
  check(uuid(operation)&&baseVersion>=1&&valid(links.plan)&&
    !Object.hasOwn(rest,'building')&&!Object.hasOwn(rest,'level')&&Object.hasOwn(rest,'history'));
  if(place.some(selected))check(place.every(k=>valid(links[k])));
  else check(selected('lot_id'));
  if(selected('lot_id'))check(links.lot_id===null||valid(links.lot_id));
  return ordered({...content(rest,false,true,true),relink:links});
}
function content(input,create,d1,relink=false) {
  const values=fieldsOf(input,['title','description','priority','deadline','building','zone','level','plan_x','plan_y',
    ...(d1&&create?referenceKeys:[]),
    ...(d1?['history']:[]),
    ...(create?['created_at','kind','status','company','companies','responsable_nom']:[])]);
  check(relink||Object.keys(values).some(key=>key!=='history'));
  for(const [key,value] of Object.entries(values)) {
    if(referenceKeys.includes(key)) {
      check(id(value)&&value!=='*'&&!/[\x00-\x1f\x7f]/.test(value));
    } else if(key==='history') {
      // Form history is one new entry, never a client snapshot of the log.
      // Quick creation on a sheet may have an explicitly empty history.
      check(Array.isArray(value)&&(value.length===1||(create&&value.length===0)));
      if(value.length) {
        const h=historyEntry(value[0]);
        check(!/[\s\x00-\x1f\x7f]/.test(h.id)&&!/[\x00-\x1f\x7f]/.test(h.action));
        values.history=[h];
      }
    } else if(key==='plan_x'||key==='plan_y') {
      check(value===null || (Number.isFinite(value) && value>=0 && value<=100 &&
        /^[0-9]{1,3}(?:[.][0-9]{1,20})?$/.test(String(value))));
    } else if(key==='companies') {
      check(value===null || (Array.isArray(value) && value.length<=100 && value.every(id)));
    } else {
      check(value===null || string(value,key==='description'?65536:4096));
    }
  }
  check(values.priority==null || priorities.includes(values.priority));
  if(create) {
    check((!values.building_id||id(values.building))&&
      (!values.level_id||(values.building_id&&id(values.level))));
    check(values.title?.trim() && (iso(values.created_at)||date(values.created_at)) &&
      (values.kind==null || ['reserve','observation'].includes(values.kind)) &&
      (values.status===undefined || values.status==='open') &&
      values.plan_x!=null && values.plan_y!=null);
  }
  return ordered(values);
}
function statusEvent(input,reserve) {
  const event=fieldsOf(input,['id','reserve_id','from_status','to_status','actor_id','actor_name','occurred_at',
    'reason','history_entry','closed_at','closed_by']);
  check(id(event.id) && event.reserve_id===reserve && iso(event.occurred_at) && statuses.includes(event.to_status)
    && (event.from_status==null || statuses.includes(event.from_status))
    && (event.actor_id==null || uuid(event.actor_id)) && (event.actor_name==null || id(event.actor_name))
    && (event.reason==null || string(event.reason,4096)));
  if(event.to_status==='closed'){
    check((event.closed_at==null || date(event.closed_at) || iso(event.closed_at))
      && (event.closed_by==null || id(event.closed_by)));
  } else check(event.closed_at==null && event.closed_by==null);
  if(event.history_entry!=null) event.history_entry=historyEntry(event.history_entry);
  return ordered(event);
}

export function mutationRequest(kind,input) {
  return requestFor(kind,input,false);
}
// Selected only by the D1 path. Legacy SQL creation hardcodes an empty
// history and must continue to reject a history supplied in form data.
export function d1MutationRequest(kind,input) {
  return requestFor(kind,input,true);
}
function requestFor(kind,input,d1) {
  const common=['org','site','reserve','operation','requestHash'];
  const keys={edit:['baseVersion','patch'],create:['plan','fields'],status:['event'],delete:['baseVersion','deletedAt']};
  const data=fieldsOf(input,[...common,...keys[kind]]);
  const {org,site,reserve,operation,baseVersion,plan}=data;
  check(uuid(org) && [site,reserve,operation].every(id));
  const result={kind,org,site,reserve,operation};
  let body;
  if(kind==='status') {
    result.event=statusEvent(data.event,reserve);
    body={fn:'append_reserve_status_event',event:result.event};
  } else if(kind==='create') {
    check(id(plan));
    result.plan=plan;
    result.fields=content(data.fields,true,d1);
    body={fn:'plan_v3_create',org,site,plan,reserve,fields:result.fields};
  } else {
    check(version(baseVersion));
    result.baseVersion=baseVersion;
    if(kind==='delete') {
      check(iso(data.deletedAt));
      result.deletedAt=data.deletedAt;
      // Bind the durable audit actor only after identity verification.
      if(data.requestHash!==undefined) check(string(data.requestHash,64),'DIGEST');
      result.requestHash=data.requestHash;
      return Object.freeze(result);
    }
    if(d1&&record(data.patch)&&Object.hasOwn(data.patch,'comment'))result.patch=commentEdit(data.patch,operation);
    else if(d1&&record(data.patch)&&Object.hasOwn(data.patch,'lift'))result.patch=liftEdit(data.patch,operation,baseVersion);
    else if(d1&&record(data.patch)&&Object.hasOwn(data.patch,'relink'))result.patch=relinkEdit(data.patch,operation,baseVersion);
    else result.patch=content(data.patch,false,d1);
    body={fn:'apply_reserve_patch',reserve_id:reserve,base_version:baseVersion,patch:result.patch};
  }
  result.requestHash=digest(body);
  check(data.requestHash===undefined || data.requestHash===result.requestHash,'DIGEST');
  return Object.freeze(result);
}

export function bindSubject(change,subject) {
  const {actor,actorName,sessionId}=subject??{};
  const {org,site,reserve,kind,plan,baseVersion,event}=change;
  check(uuid(actor) && uuid(sessionId) && subject.org===org && subject.site===site && subject.reserve===reserve
    && subject.allowed===true && (kind!=='create' || subject.plan===plan),'FORBIDDEN');
  if(kind==='status') {
    check((event.actor_id==null || event.actor_id===actor) &&
      [event.actor_name,event.history_entry?.author,event.closed_by].every(x=>x==null || x===actorName),'FORBIDDEN');
  }
  const entry=kind==='create'?change.fields?.history?.[0]:kind==='edit'?change.patch?.history?.[0]:null;
  if(entry) check(entry.author===actorName,'FORBIDDEN');
  if(kind==='delete') {
    // The verified actor ID stays stable even across a rename or a retry.
    const patch=Object.freeze({deleted_at:change.deletedAt,deleted_by:actor});
    const requestHash=digest({fn:'apply_reserve_patch',reserve_id:reserve,base_version:baseVersion,patch});
    check(change.requestHash===undefined || change.requestHash===requestHash,'DIGEST');
    return Object.freeze({...change,actor,sessionId,patch,requestHash});
  }
  return Object.freeze({...change,actor,sessionId});
}

// The authenticated insert never falls back to the legacy upsert. Check
// the plan and the current application permission again under RLS.
const createSql=`insert into public.reserves
  (organization_id,chantier_id,id,plan_id,title,description,priority,status,kind,created_at,
   plan_x,plan_y,building,zone,level,deadline,company,companies,responsable_nom,history,comments)
  select p.organization_id,p.chantier_id,$3,p.id,d->>'title',d->>'description',
    coalesce(d->>'priority','medium'),'open',coalesce(d->>'kind','reserve'),d->>'created_at',
    (d->>'plan_x')::numeric,(d->>'plan_y')::numeric,d->>'building',d->>'zone',d->>'level',
    d->>'deadline',d->>'company',nullif(d->'companies','null'::jsonb),d->>'responsable_nom','[]'::jsonb,'[]'::jsonb
  from public.site_plans p cross join (select $5::jsonb as d) payload
  where p.organization_id=$1 and p.chantier_id=$2 and p.id=$4 and p.deleted_at is null
    and auth.uid()=$6::uuid and public.auth_user_has_permission('canCreate')
    and (public.auth_user_org()=$1 or public.auth_user_role()='super_admin')
  on conflict (id) do nothing returning id,organization_id,chantier_id,plan_id,version,plan_number`;

function receipt(raw,reserve) {
  check(['ok','version_conflict','deleted','forbidden','not_found','duplicate_operation_mismatch','invalid_payload']
    .includes(raw?.status) && (raw.reserve_id===reserve || (raw.status!=='ok' && raw.reserve_id===undefined)),'RESULT');
  const value={status:raw.status,reserve_id:reserve};
  for(const k of ['version','current_version']) if(raw[k]!==undefined) {
    check(version(raw[k]),'RESULT');
    value[k]=raw[k];
  }
  return value;
}
async function apply(conn,m) {
  const {kind,org,site,reserve,plan,fields,operation,requestHash,event,baseVersion,patch,actor}=m;
  if(kind==='create') {
    await conn.query("select set_config('app.audit_reason','plan_v3_create',true)");
    const {rows}=await conn.query(createSql,[org,site,reserve,plan,JSON.stringify(fields),actor]);
    if(!rows.length) return {undo:'conflict'};
    const row=rows[0];
    check(rows.length===1 && row.id===reserve && row.organization_id===org && row.chantier_id===site &&
      row.plan_id===plan && /^[0-9]+$/.test(String(row.version)) && version(Number(row.version))
      && Number.isSafeInteger(row.plan_number) && row.plan_number>0,'RESULT');
    return {status:'ok',reserve_id:reserve,version:Number(row.version),plan_number:row.plan_number};
  }
  const {rows}=kind==='status'
    ? await conn.query('select public.append_reserve_status_event($1,$2,$3::jsonb) as result where auth.uid()=$4::uuid',
      [operation,requestHash,JSON.stringify(event),actor])
    : await conn.query('select public.apply_reserve_patch($1,$2,$3,$4,$5::jsonb) as result where auth.uid()=$6::uuid',
      [operation,requestHash,reserve,baseVersion,JSON.stringify(patch),actor]);
  check(rows.length===1,'RESULT');
  const value=receipt(rows[0].result,reserve);
  if(kind==='status' && value.status==='ok') {
    // The old RPC silently ignores an event ID collision and may still
    // append history. Reject that transaction unless the stored row matches.
    const found=await conn.query(`select 1 as matched from public.reserve_status_events
      where organization_id=$1 and reserve_id=$2 and id=$3 and actor_id=$4
        and operation_id=$5 and request_hash=$6 and to_status=$7`,
      [org,reserve,event.id,actor,operation,requestHash,event.to_status]);
    if(!found.rows.length) return {undo:'duplicate_operation_mismatch'};
    check(found.rows.length===1 && found.rows[0].matched===1,'RESULT');
  }
  return value;
}

export async function executeMutation(conn,claim,m) {
  const {org,site,nonce}=claim;
  const {kind,actor,sessionId,reserve,plan,operation,requestHash}=m;
  check(m.org===org && m.site===site && claim.operation==='mutate','SCOPE');
  const live=await conn.query('select private.plan_v3_actor_live($1,$2,$3,$4) as live',
    [org,site,actor,sessionId]);
  check(live.rows.length===1 && [true,false].includes(live.rows[0].live),'SESSION');
  if(!live.rows[0].live) return {status:'forbidden',reserve_id:reserve};
  // If a conflicting insert wins, undo the journal entry too. Keep the
  // transaction open for an explicit COMMIT acknowledgement before release.
  await conn.query('SAVEPOINT before_reserve_change');
  const admit=kind==='create'
    ? await conn.query('select private.plan_v3_admit_create($1,$2,$3,$4,$5,$6,$7,$8) as nonce',
      [org,site,reserve,plan,nonce,actor,operation,requestHash])
    : await conn.query('select private.plan_v3_admit($1,$2,$3,$4) as nonce',[org,site,reserve,nonce]);
  check(admit.rows.length===1,'RECEIPT');
  const result=admit.rows[0].nonce;
  if(kind==='create' && result==='replay') return {status:'ok',reserve_id:reserve,replayed:true};
  if(kind==='create' && ['conflict','duplicate_operation_mismatch'].includes(result)) {
    await conn.query('ROLLBACK TO SAVEPOINT before_reserve_change');
    return {status:result,reserve_id:reserve};
  }
  check(result===nonce,'RECEIPT');
  let value;
  try {
    await conn.query('SET LOCAL ROLE authenticated');
    await conn.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
      [actor,JSON.stringify({sub:actor,role:'authenticated',session_id:sessionId})]);
    value=await apply(conn,m);
  } catch(error) {
    if(error?.code==='42501') value={undo:'forbidden'};
    else if(['23503','23505'].includes(error?.code)) value={undo:'conflict'};
    else if(['23502','23514','22007','22008','22P02'].includes(error?.code)) value={undo:'invalid_payload'};
    else throw error;
  }
  if(!value.undo) return value;
  await conn.query('ROLLBACK TO SAVEPOINT before_reserve_change');
  return {status:value.undo,reserve_id:reserve};
}
