// Server-only D1 binding. Never route the import or projection reader to an
// HTTP handler. The coordinator owns writer exclusion; the server must check
// the authenticated principal, permissions and external fences for this nonce.
import {businessTimestamp} from './plan-journal-time-v3.mjs';
import {Buffer} from 'node:buffer';
import {reduceReserve,reduceSiteLift} from './plan-state-v3.mjs';
import {siteLiftTargetSql} from './plan-site-lift-v3.mjs';
import {linkedCreation} from './plan-mutations-v3.mjs';
import {reserveReferenceError} from './plan-d1-sheet-v3.mjs';
import {fitsMobileRow} from './plan-d1-capacity-v3.mjs';

const kinds=['plans','reserves','events','assignments','receipts'];
const states=['open','in_progress','waiting','verification','closed'];
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const id=s=>typeof s==='string' && s.length>0 && s.length<=255 && s.trim()===s &&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
const hash=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const counter=n=>Number.isSafeInteger(n) && n>=0 && n<=2147483647;
const timestamp=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(?:\d{3})?Z$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s.slice(0,23)+'Z';
const counts=delta=>Object.fromEntries(kinds.map(k=>[k,delta[k]?.length??0]));
function check(ok,code='INVENTORY') {if(!ok) throw Error(code);}
function live(c) {
  check(c.validUntil===undefined || (Number.isSafeInteger(c.validUntil) && c.validUntil>Date.now()),'FENCE');
}
function scope(claim,read=false) {
  const {org,site,nonce,operation,validUntil}=claim??{};
  check(uuid(org) && id(site) && site!=='*' && typeof nonce==='string' && /^[a-f0-9]{32}$/.test(nonce) &&
    (operation==='mutate' || (read && operation==='publish')),'SCOPE');
  return {org,site,nonce,operation,validUntil};
}
async function head(db,c) {
  live(c);
  const state=await db.prepare(`SELECT j.revision,j.sealed,j.nonce FROM bt_plan_writers w
    LEFT JOIN bt_journal_commits j ON j.org=w.org AND j.site=w.site
    WHERE w.org=? AND w.site=? AND w.nonce=? AND w.status='held' AND w.operation=?
      AND (w.operation='publish' OR EXISTS(SELECT 1 FROM bt_journal_fenced f WHERE f.nonce=w.nonce))
    ORDER BY j.revision DESC LIMIT 1`).bind(c.org,c.site,c.nonce,c.operation).first();
  live(c);
  check(state && (state.revision===null || state.sealed===1),'FENCE');
  return state;
}
function receipt(raw,reserve) {
  check(raw?.reserve_id===reserve && ['ok','forbidden','deleted','conflict','version_conflict',
    'not_found','invalid_payload','duplicate_operation_mismatch'].includes(raw.status),'RECEIPT');
  const copy={status:raw.status,reserve_id:reserve};
  for(const key of ['version','current_version','plan_number']) if(raw[key]!==undefined) {
    check(Number.isSafeInteger(raw[key]) && raw[key]>=0,'RECEIPT');
    copy[key]=raw[key];
  }
  return copy;
}

// A bounded JSON bind per chunk avoids a statement per row and never sends
// an aggregate containing the entire project through a single D1 parameter.
function append(db,c,revision,delta) {
  const out=[];
  const sql=`INSERT INTO bt_journal_log(org,site,revision,kind,ref,body)
    SELECT ?,?,?,?,CASE ? WHEN 'receipts' THEN json_extract(value,'$.operation')
      WHEN 'assignments' THEN json_array(json_extract(value,'$.plan'),json_extract(value,'$.reserve'))
      ELSE json_extract(value,'$.id') END,value FROM json_each(?)`;
  for(const k of kinds) {
    let chunk=[],bytes=2;
    const flush=()=>out.push(db.prepare(sql).bind(c.org,c.site,revision,k,k,'['+chunk.join(',')+']'));
    for(const entry of delta[k]??[]) {
      const row=JSON.stringify(entry);
      const n=Buffer.byteLength(row)+1;
      check(n+2<=98304,'ITEM_TOO_LARGE');
      if(bytes+n>98304) {flush();chunk=[];bytes=2;}
      chunk.push(row);
      bytes+=n;
    }
    if(chunk.length) flush();
  }
  return out;
}
async function commit(db,c,revision,delta,value) {
  const {org,site,nonce}=c;
  check(Number.isSafeInteger(revision) && revision>=0,'REVISION');
  const batch=[
    db.prepare(`INSERT INTO bt_journal_commits(nonce,org,site,revision,counts,deadline)
      VALUES (?,?,?,?,?,?)`).bind(nonce,org,site,revision,JSON.stringify(counts(delta)),c.validUntil??null),
    ...append(db,c,revision,delta),
    db.prepare('UPDATE bt_journal_commits SET sealed=1 WHERE nonce=?').bind(nonce),
  ];
  live(c);
  const results=await db.batch(batch);
  check(results?.length===batch.length && results.every(r=>r?.success===true),'COMMIT_UNKNOWN');
  const seen=await head(db,c);
  check(seen.revision===revision && seen.nonce===nonce,'COMMIT_UNKNOWN');
  return {committed:true,nonce,value};
}

// Bootstrap once under a *mutation* fence. The importer must obtain the
// independent counts, high water marks, permanent assignments, event ledger
// and retained operation receipts from the same exclusive source snapshot.
// Neither a visible pin list nor a per-user cache is a complete inventory.
export async function seedReserveD1(db,claim,inventory) {
  const c=scope(claim);
  const session=db.withSession('first-primary');
  const data=structuredClone(inventory);
  const {plans,reserves,assignments,events,receipts,expected}=data;
  check(kinds.every(k=>Array.isArray(data[k]) && data[k].length===expected?.[k]) && plans.length);
  const all=new Map(),rows=new Set(),numbers=new Map();
  data.plans=plans.map(p=>{
    check(id(p.id) && counter(p.lastNumber) && !all.has(p.id) &&
      (p.disabled===undefined || typeof p.disabled==='boolean'));
    all.set(p.id,p.lastNumber);
    return {id:p.id,lastNumber:p.lastNumber,disabled:p.disabled===true};
  });
  const key=(plan,reserve)=>JSON.stringify([plan,reserve]);
  data.assignments=assignments.map(({plan,reserve,number})=>{
    check(id(reserve) && counter(number) && number>0 && number<=all.get(plan));
    numbers.set(key(plan,reserve),number);
    return {plan,reserve,number};
  });
  for(const row of reserves) {
    check(id(row.id) && row.organization_id===c.org && row.chantier_id===c.site &&
      !rows.has(row.id) && states.includes(row.status) &&
      Number.isSafeInteger(row.version) && row.version>=1);
    check(row.plan_id===null ? row.plan_number===null :
      (all.has(row.plan_id) && counter(row.plan_number) &&
       numbers.get(key(row.plan_id,row.id))===row.plan_number));
    check((row.plan_x===null && row.plan_y===null) ||
      [row.plan_x,row.plan_y].every(n=>Number.isFinite(n) && n>=0 && n<=100));
    rows.add(row.id);
  }
  for(const e of events) {
    check(id(e.id) && rows.has(e.reserve_id) && e.organization_id===c.org &&
      states.includes(e.to_status) && timestamp(e.occurred_at) && timestamp(e.created_at));
  }
  data.receipts=receipts.map(r=>{
    check(id(r.operation) && uuid(r.actor) && id(r.reserve) && hash(r.requestHash));
    return {operation:r.operation,actor:r.actor,reserve:r.reserve,requestHash:r.requestHash,
      receipt:receipt(r.receipt,r.reserve)};
  });
  check((await head(session,c)).revision===null,'ALREADY_SEEDED');
  return commit(session,c,0,data,{revision:0,counts:counts(data)});
}

const latestSql=`SELECT body FROM bt_journal_log WHERE org=? AND site=? AND kind='events'
  AND json_extract(body,'$.reserve_id')=? ORDER BY
  substr(rtrim(json_extract(body,'$.occurred_at'),'Z')||'000',1,26) DESC,
  substr(rtrim(json_extract(body,'$.created_at'),'Z')||'000',1,26) DESC,ref DESC LIMIT 1`;
const counterSql=`SELECT max(json_extract(p.body,'$.lastNumber'),coalesce((
    SELECT max(json_extract(a.body,'$.number')) FROM bt_journal_log a WHERE a.org=p.org
      AND a.site=p.site AND a.kind='assignments' AND json_extract(a.body,'$.plan')=p.ref),0)) AS high
  FROM bt_journal_log p WHERE p.org=? AND p.site=? AND p.kind='plans' AND p.ref=?
    AND json_extract(p.body,'$.disabled')=0`;
const noWrite=(status,reserve)=>({receipt:{status,reserve_id:reserve}});

async function apply(db,m,actorName,claim,subject) {
  const {org,site,reserve,kind}=m;
  const current=await db.prepare(`SELECT body FROM bt_journal_log WHERE org=? AND site=? AND
    kind='reserves' AND ref=? ORDER BY revision DESC LIMIT 1`).bind(org,site,reserve).first();
  const previous=current?JSON.parse(current.body):null;
  if(kind!=='create' && !previous) return noWrite('not_found',reserve);
  if(kind==='create' && previous) return noWrite('conflict',reserve);
  const plan=kind==='create'?m.plan:previous.plan_id;
  const counter=await db.prepare(counterSql).bind(org,site,plan).first();
  check(counter && Number.isSafeInteger(counter.high),'PLAN');
  if(kind==='create') {
    // A hard-deleted or moved record can still have permanent assignments.
    const used=await db.prepare(`SELECT 1 AS used FROM bt_journal_log
      WHERE (kind='assignments' AND json_extract(body,'$.reserve')=?)
         OR (kind='reserves' AND ref=?) LIMIT 1`).bind(reserve,reserve).first();
    if(used) return noWrite('conflict',reserve);
  }
  const relink=kind==='edit'&&Object.hasOwn(m.patch,'relink');
  const referencesChecked=linkedCreation(m)||relink;
  if(referencesChecked){
    if(relink){
      if(previous.deleted_at!=null)return noWrite('deleted',reserve);
      if(previous.version!==m.baseVersion)
        return {receipt:{status:'version_conflict',reserve_id:reserve,current_version:previous.version}};
      if(previous.plan_id!==m.patch.relink.plan)return noWrite('conflict',reserve);
    }
    const reason=await reserveReferenceError(db,claim,m,subject,previous);
    if(reason)return noWrite(reason,reserve);
  }
  let latestEvent=null;
  const lift=kind==='edit'&&Object.hasOwn(m.patch,'lift');
  if(kind==='status'||lift) {
    const seen=await db.prepare("SELECT 1 AS used FROM bt_journal_log WHERE kind='events' AND ref=?")
      .bind(lift?m.operation:m.event.id).first();
    if(seen) return noWrite('duplicate_operation_mismatch',reserve);
    const latest=await db.prepare(latestSql).bind(org,site,reserve).first();
    if(latest) latestEvent=JSON.parse(latest.body);
  }
  return reduceReserve(m,previous,{now:businessTimestamp(claim.timing),planNumber:counter.high+1,latestEvent,actorName,
    referencesChecked});
}

// Isolated from the plan writer. A site-only lift never reads a plan
// counter, creates an assignment or accepts a client-defined status.
export async function commitSiteLiftD1(db,claim,change,actorName,capacity,{name,revision}){
  const c=scope(claim),m=structuredClone(change);
  const {org,site,operation,reserve,actor,requestHash}=m;
  check(m.kind==='assignedSiteLift'&&org===c.org&&site===c.site&&Number.isSafeInteger(c.validUntil)&&
    Number.isSafeInteger(revision)&&revision>=0&&typeof capacity==='function','SCOPE');
  const session=db.withSession('first-primary');
  const state=await head(session,c);
  check(state.revision!==null&&state.revision>=revision,'NOT_SEEDED');
  const current=await session.prepare(`SELECT r.body FROM bt_journal_log r
    JOIN bt_journal_commits j USING(org,site,revision)
    WHERE r.org=? AND r.site=? AND r.kind='reserves' AND r.ref=? AND r.revision=? AND j.sealed=1
      AND ${siteLiftTargetSql}
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
        AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision)
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log used WHERE used.kind IN ('receipts','events') AND used.ref=?)`)
    .bind(org,site,reserve,revision,operation).first();
  check(current,'FENCE');
  const latest=await session.prepare(latestSql).bind(org,site,reserve).first();
  let decision=reduceSiteLift(m,JSON.parse(current.body),{name,actorName,now:new Date().toISOString(),
    latestEvent:latest?JSON.parse(latest.body):null});
  if(decision.row&&(!fitsMobileRow(decision.row)||
      !await capacity('reserves',decision.row,async()=>(await readReserveD1(db,claim)).reserves)))
    decision=noWrite('invalid_payload',reserve);
  const value=receipt(decision.receipt,reserve);
  const delta={receipts:[{operation,reserve,actor,requestHash,receipt:value}]};
  if(decision.row){delta.reserves=[decision.row];delta.events=[decision.event];}
  return commit(session,c,state.revision+1,delta,value);
}

export async function commitReserveD1(db,claim,change,actorName,capacity,subject) {
  const c=scope(claim),m=structuredClone(change);
  const {org,site,operation,reserve,actor,requestHash}=m;
  check(c.org===org && c.site===site && id(operation) && id(reserve) &&
    uuid(actor) && uuid(m.sessionId) && hash(requestHash),'SCOPE');
  const session=db.withSession('first-primary');
  const state=await head(session,c);
  check(state.revision!==null,'NOT_SEEDED');
  const revision=state.revision+1;
  const old=await session.prepare(`SELECT CASE WHEN org=? AND site=? AND json_extract(body,'$.actor')=?
    AND json_extract(body,'$.reserve')=? AND json_extract(body,'$.requestHash')=?
    THEN json_extract(body,'$.receipt') END AS result FROM bt_journal_log
    WHERE kind='receipts' AND ref=?`).bind(org,site,actor,reserve,requestHash,operation).first();
  if(old) {
    const value=old.result?receipt(JSON.parse(old.result),reserve):noWrite('duplicate_operation_mismatch',reserve).receipt;
    return commit(session,c,revision,{},value);
  }
  let decision=await apply(session,m,actorName,claim,subject);
  // This includes accumulated history, previous photos and the entire
  // mobile tuple. Reject before storing any event or permanent number.
  if(decision.row&&(!fitsMobileRow(decision.row)||(capacity&&
      !await capacity('reserves',decision.row,async()=>(await readReserveD1(db,claim)).reserves))))
    decision=noWrite('invalid_payload',reserve);
  const value=receipt(decision.receipt,reserve);
  const delta={receipts:[{operation,reserve,actor,requestHash,receipt:value}]};
  if(decision.row) delta.reserves=[decision.row];
  if(decision.event) delta.events=[decision.event];
  if(m.kind==='create' && decision.row)
    delta.assignments=[{plan:m.plan,reserve,number:decision.row.plan_number}];
  return commit(session,c,revision,delta,value);
}

// Internal rebuild input only. Read and verify the same held claim and global
// revision on both sides. The trusted publisher still applies actor visibility.
export async function readReserveD1(db,lease) {
  const c=scope(lease,true),session=db.withSession('first-primary');
  const {revision}=await head(session,c);
  check(revision!==null,'NOT_SEEDED');
  const rows=await session.prepare(`SELECT l.body FROM bt_journal_log l
    WHERE l.org=? AND l.site=? AND l.kind='reserves' AND NOT EXISTS(
      SELECT 1 FROM bt_journal_log n WHERE n.org=l.org AND n.site=l.site AND n.kind='reserves'
      AND n.ref=l.ref AND n.revision>l.revision)
    ORDER BY json_extract(l.body,'$.created_at') DESC,l.ref`).bind(c.org,c.site).all();
  check(rows.success && Array.isArray(rows.results) && (await head(session,c)).revision===revision,'SNAPSHOT');
  return {revision,reserves:rows.results.map(r=>JSON.parse(r.body))};
}
