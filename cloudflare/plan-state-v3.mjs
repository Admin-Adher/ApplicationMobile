// Pure D1 reserve transitions. The caller authorizes the command against the
// live session and locks its site, plan, counter and event journal. It must
// deduplicate operations and event IDs before reducing, then atomically store
// the receipt, optional row and event. A null row does NOT mean no event.
import {isDeepStrictEqual as same} from 'node:util';
import {Buffer} from 'node:buffer';
import {d1MutationRequest,bindSubject,liftComment,linkedCreation} from './plan-mutations-v3.mjs';
import {siteLiftRequest} from './plan-site-lift-v3.mjs';

const states=['open','in_progress','waiting','verification','closed'];
const id=x=>typeof x==='string' && x.length>0 && x.length<=255 && x.trim()===x &&
  x.isWellFormed() && !x.includes('\0');
const number=x=>Number.isSafeInteger(x) && x>0 && x<=2147483647;
const iso=x=>typeof x==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString()===x;
function check(ok,code='STATE') {if(!ok) throw Error(code);}

// Re-run the shared field whitelist and canonical request hash against the
// bound copy. Do not spread an unchecked patch, even for internal callers.
function checked(change,actorName) {
  const {kind,actor,sessionId,...input}=change;
  if(kind==='delete') delete input.patch; // derived from the verified actor
  const req=d1MutationRequest(kind,input);
  const result=bindSubject(req,{actor,actorName,sessionId,org:req.org,site:req.site,
    reserve:req.reserve,plan:req.plan,allowed:true});
  check(same(result,change),'BINDING');
  return result;
}

// Match numeric(6,3) on the decimal representation sent by the client,
// including exact half steps which binary floating point can round down.
function point(n) {
  if(n===null) return null;
  const [whole,fraction='']=String(n).split('.');
  return (Number(whole)*1000+Number(fraction.padEnd(3,'0').slice(0,3))+
    Number(fraction[3]>='5'))/1000;
}

function createRow(m,planNumber) {
  check(number(planNumber),'COUNTER');
  const f=m.fields;
  return {
    id:m.reserve,organization_id:m.org,chantier_id:m.site,plan_id:m.plan,
    version:1,plan_number:planNumber,plan_x:point(f.plan_x),plan_y:point(f.plan_y),
    title:f.title,description:f.description??null,created_at:f.created_at,
    status:'open',priority:f.priority??'medium',kind:f.kind??'reserve',deadline:f.deadline??null,
    building:f.building??null,zone:f.zone??null,level:f.level??null,company:f.company??null,
    companies:f.companies??null,responsable_nom:f.responsable_nom??null,
    building_id:f.building_id??null,level_id:f.level_id??null,lot_id:f.lot_id??null,visite_id:null,linked_task_id:null,
    history:f.history??[],comments:[],photos:null,photo_uri:null,photo_annotations:null,
    enterprise_signature:null,enterprise_signataire:null,enterprise_acknowledged_at:null,
    company_signatures:null,closed_at:null,closed_by:null,archived_at:null,archived_by:null,
    deleted_at:null,deleted_by:null,overdue_notified_for_deadline:null,
    overdue_last_notified_date:null,overdue_reminder_count:0,
    overdue_push_last_notified_date:null,overdue_push_reminder_count:0,
  };
}

// Only an immutable actor ID proves ownership. Legacy name-only comments
// remain visible, but are never adopted by a different account by name.
function editComment(prev,m,{actorName,now}) {
  const {id:ref,action,content,previousContent}=m.patch.comment;
  const comments=prev.comments??[],history=prev.history??[];
  if(!Array.isArray(comments)||!Array.isArray(history)||!id(actorName))
    return {error:'invalid_payload'};
  const found=comments.filter(c=>c?.id===ref);
  if(action==='add') {
    if(found.length||history.some(h=>h?.id===ref))return {error:'duplicate_operation_mismatch'};
    const identity={id:ref,author:actorName,createdAt:now};
    return {row:{...prev,
      comments:[...comments,{...identity,authorId:m.actor,content}],
      history:[...history,{...identity,actorId:m.actor,action:'Commentaire ajouté'}]}};
  }
  if(!found.length)return {error:'conflict'};
  if(found.length!==1)return {error:'invalid_payload'};
  const current=found[0];
  if(current.authorId!==m.actor)return {error:'forbidden'};
  if(action==='delete')return {row:{...prev,comments:comments.filter(c=>c!==current)}};
  if(current.content!==previousContent)return {error:'conflict'};
  if(current.content===content)return {row:prev};
  return {row:{...prev,comments:comments.map(c=>c===current?{...c,content,editedAt:now}:c)}};
}

function editRow(prev,patch) {
  const row={...prev};
  for(const [key,value] of Object.entries(patch)) {
    if(key==='history') continue;
    if(key==='relink'){
      for(const field of ['building_id','level_id','building','level','lot_id'])
        if(Object.hasOwn(value,field))row[field]=value[field];
      continue;
    }
    if(key==='plan_x'||key==='plan_y') row[key]=point(value);
    else if(key==='priority') row.priority=value??prev.priority;
    else if(key==='deadline') row.deadline=value||null;
    else row[key]=value??'';
  }
  return row;
}

// Compare UTC instants without losing the sub-millisecond digits of an
// imported event. D1 must use the same normalized keys and BINARY ID order.
function timeKey(s) {
  check(typeof s==='string' && (s.length===24 || (s.length===27 && /\.\d{6}Z$/.test(s))) &&
    iso(s.slice(0,23)+'Z') && s.endsWith('Z'),'JOURNAL');
  return s.slice(0,-1).padEnd(26,'0');
}
function newest(event,latest) {
  if(latest===null) return true;
  check(latest?.organization_id===event.organization_id && latest.reserve_id===event.reserve_id &&
    id(latest.id) && states.includes(latest.to_status),'JOURNAL');
  const occurrence=timeKey(latest.occurred_at),created=timeKey(latest.created_at);
  if(timeKey(event.occurred_at)!==occurrence) return timeKey(event.occurred_at)>occurrence;
  if(timeKey(event.created_at)!==created) return timeKey(event.created_at)>created;
  return Buffer.compare(Buffer.from(event.id),Buffer.from(latest.id))>0;
}

function appendStatus(m,prev,{latestEvent,now}) {
  const e=m.event;
  const event={
    id:e.id,organization_id:m.org,reserve_id:m.reserve,actor_id:m.actor,actor_name:e.actor_name??null,
    operation_id:m.operation,request_hash:m.requestHash,from_status:e.from_status??null,to_status:e.to_status,
    occurred_at:e.occurred_at>now?now:e.occurred_at,created_at:now,reason:e.reason||null,
    closed_at:e.closed_at??null,closed_by:e.closed_by??null,history_entry:e.history_entry??null,
  };
  const latest=newest(event,latestEvent)?event:latestEvent;
  if(latestEvent?.id===event.id) return null;
  const row={...prev};
  // The status fold and history append are two independent version bumps.
  // The legacy insert trigger always re-folds the newest event. An older
  // offline event may expose a stale imported projection, never undo a
  // later decision. Preserve the winning actor and explicit closure date.
  row.status=latest.to_status;
  row.closed_at=row.status==='closed' ? latest.closed_at??latest.occurred_at.slice(0,10) : null;
  row.closed_by=row.status==='closed' ? latest.closed_by??null : null;
  if(!same(row,prev)) row.version++;
  if(event.history_entry) {
    const history=prev.history??[];
    check(Array.isArray(history));
    const old=history.find(h=>h?.id===event.history_entry.id);
    if(old && !same(old,event.history_entry)) return null;
    if(!old) {
      row.history=[...history,event.history_entry];
      row.version++;
    }
  }
  return {row,event};
}

function applyLift(m,prev,context) {
  const {actorName,now,latestEvent}=context;
  const lift=m.patch.lift;
  if(prev.archived_at!=null||prev.plan_id!==lift.plan||prev.status!==lift.fromStatus||
      (latestEvent&&latestEvent.to_status!==prev.status))return {error:'conflict'};
  const comments=prev.comments??[],history=prev.history??[];
  if(!id(actorName)||!Array.isArray(comments)||!Array.isArray(history))return {error:'invalid_payload'};
  if(comments.some(c=>c?.id===m.operation)||history.some(h=>h?.id===m.operation))
    return {error:'duplicate_operation_mismatch'};
  const request=lift.action==='request';
  const target=request?'verification':'in_progress';
  const labels={open:'Ouvert',in_progress:'En cours',waiting:'En attente',verification:'Vérification'};
  const identity={id:m.operation,author:actorName,createdAt:now};
  const entry={...identity,actorId:m.actor,action:request?'Levée demandée':'Levée refusée',
    oldValue:labels[prev.status],newValue:labels[target]};
  const event={id:m.operation,actor_name:actorName,from_status:prev.status,to_status:target,
    reason:lift.reason,occurred_at:now,history_entry:entry};
  const fold=appendStatus({...m,event},prev,context);
  if(!fold)return {error:'duplicate_operation_mismatch'};
  // An older event may enter the normal status ledger, but a lift must
  // win that fold or neither its text nor its event may be committed.
  if(fold.row.status!==target)return {error:'conflict'};
  fold.row.comments=[...comments,{...identity,authorId:m.actor,content:liftComment(lift)}];
  return fold;
}

// A site-only lift can perform exactly one transition: request verification.
// The caller must also prove the absence of a permanent plan assignment
// under the same held journal claim. Never route a generic edit here.
export function reduceSiteLift(change,previous,context){
  const {kind,actor,sessionId,requestHash,...fields}=change;
  const {org,site,reserve,companyId,baseVersion,fromStatus,reason}=fields;
  const {name,now}=context;
  const command=bindSubject(siteLiftRequest(fields),{actor,sessionId,org,site,reserve,allowed:true});
  check(kind===command.kind&&requestHash===command.requestHash&&same(command,change)&&iso(now),'BINDING');
  check(previous?.id===reserve&&previous.organization_id===org&&previous.chantier_id===site&&
    previous.plan_id===null&&previous.plan_number===null&&previous.plan_x===null&&previous.plan_y===null&&
    previous.deleted_at==null&&previous.archived_at==null&&previous.version===baseVersion&&
    previous.status===fromStatus,'SCOPE');
  const scalar=previous.company??'',tokens=previous.companies??[];
  check(id(name)&&typeof scalar==='string'&&Array.isArray(tokens)&&tokens.every(v=>typeof v==='string'),'FORBIDDEN');
  let start=0,end=scalar.length;
  while(start<end&&scalar[start]===' ')start++;
  while(start<end&&scalar[end-1]===' ')end--;
  check(scalar.slice(start,end)===name||tokens.includes(companyId)||tokens.includes(name),'FORBIDDEN');
  const lift={action:'request',plan:null,fromStatus,reason};
  const fold=applyLift({...command,patch:{lift}},previous,context);
  if(fold.error)return {receipt:{status:fold.error,reserve_id:reserve}};
  check(fold.row.status==='verification'&&fold.row.version===baseVersion+2,'VERSION');
  return {...fold,receipt:{status:'ok',reserve_id:reserve,version:fold.row.version}};
}

export function reduceReserve(change,previous,context) {
  check(iso(context?.now),'CLOCK');
  const m=checked(change,context.actorName);
  const result=(status,extra={},row=null,event=null)=>structuredClone({
    receipt:{status,reserve_id:m.reserve,...extra},row,event,
  });
  if(previous!==null) {
    check(previous?.id===m.reserve && previous.organization_id===m.org &&
      previous.chantier_id===m.site,'SCOPE');
  }
  if(m.kind==='create') {
    if(previous!==null) return result('conflict');
    if(linkedCreation(m)&&context.referencesChecked!==true)return result('invalid_payload');
    const row=createRow(m,context.planNumber);
    return result('ok',{version:1,plan_number:row.plan_number},row);
  }
  if(previous===null) return result('not_found');
  if(previous.deleted_at!=null) return result('deleted');
  check(id(previous.plan_id) && number(previous.plan_number) &&
    Number.isSafeInteger(previous.version) && previous.version>=1 && states.includes(previous.status));
  let row,event=null;
  if(m.kind==='status') {
    const fold=appendStatus(m,previous,context);
    if(!fold) return result('duplicate_operation_mismatch');
    ({row,event}=fold);
  } else if(previous.version!==m.baseVersion) {
    return result('version_conflict',{current_version:previous.version});
  } else if(m.kind==='edit'&&Object.hasOwn(m.patch,'lift')) {
    const fold=applyLift(m,previous,context);
    if(fold.error)return result(fold.error);
    ({row,event}=fold);
  } else {
    if(m.kind==='edit'&&m.patch.relink){
      if(context.referencesChecked!==true)return result('invalid_payload');
      if(previous.plan_id!==m.patch.relink.plan||previous.archived_at!=null||previous.visite_id!=null||
          previous.linked_task_id!=null||previous.status==='closed'||previous.enterprise_signature!=null||
          previous.enterprise_acknowledged_at!=null||Object.keys(previous.company_signatures??{}).length)return result('conflict');
    }
    if(m.kind==='edit'&&['building','level'].some(key=>previous[key+'_id']!=null&&
        Object.hasOwn(m.patch,key)&&m.patch[key]!==previous[key]))return result('conflict');
    if(m.kind==='edit'&&Object.hasOwn(m.patch,'comment')) {
      const decision=editComment(previous,m,context);
      if(decision.error)return result(decision.error);
      row=decision.row;
    } else row=m.kind==='delete'?{...previous,...m.patch}:editRow(previous,m.patch);
    if(m.kind==='edit'&&m.patch.history) {
      // Replay is decided from the immutable operation receipt first. A
      // different operation cannot repurpose an entry ID or rewrite history.
      const prior=previous.history??[],entry=m.patch.history[0];
      if(!Array.isArray(prior)||same(row,previous)) return result('invalid_payload');
      if(prior.some(h=>h?.id===entry.id)) return result('duplicate_operation_mismatch');
      row.history=[...prior,entry];
    }
    if(!same(row,previous)) row.version++;
  }
  if((row.plan_x==null)!==(row.plan_y==null)) return result('invalid_payload');
  check(Number.isSafeInteger(row.version),'VERSION');
  return result('ok',{version:row.version},row.version===previous.version?null:row,event);
}
