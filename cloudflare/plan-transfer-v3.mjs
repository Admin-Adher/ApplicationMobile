// Operator-only verifier of an offline inventory. No reader binding, grant,
// mutation or publication. Input counts and fingerprints must be obtained
// independently from the same frozen source, never from this D1 database.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual as same} from 'node:util';
import {reserveLocations,sheetRequest,standardLotIds,readOnlyLocationPlans} from './plan-d1-sheet-v3.mjs';
import {fitsMobileRow} from './plan-d1-capacity-v3.mjs';
import {ref,safeKey} from './plan-photo-types-v3.mjs';
import {reserveInventoryFromRows} from './plan-reserve-inventory-v3.mjs';

const kinds=['reserves','events','assignments','counters','receipts','plans','progress','changes'];
const byPlan=['assignments','counters','progress','changes'];
const count=n=>Number.isSafeInteger(n)&&n>=0;
const id=x=>typeof x==='string'&&x.length>0&&x.trim()===x&&x.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(x);
const uuid=x=>id(x)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
function check(ok) { if(!ok)throw Error('TRANSFER_INTEGRITY'); }

const headerSql=`WITH inventory AS (
    SELECT batch,kind,count(*) AS rows,count(DISTINCT ref) AS refs
    FROM bt_transfer_item WHERE batch=? GROUP BY batch,kind
  )
  SELECT b.batch,b.org,b.site,b.state,b.opened,b.closed,m.kind,m.total,m.bytes,m.fingerprint,
    coalesce(i.rows,0) AS rows,coalesce(i.refs,0) AS refs,
    (SELECT coalesce(sum(rows),0) FROM inventory) AS items
  FROM bt_transfer b JOIN bt_transfer_manifest m ON m.batch=b.batch
  LEFT JOIN inventory i ON i.batch=b.batch AND i.kind=m.kind
  WHERE b.batch=? AND b.org=? AND b.site=? AND b.state='verified' LIMIT 9`;

// Page on the composite primary key. Bound the raw body and key bytes as
// well as the number of rows. A single oversized item occupies its own page.
// Check links inside the same batch, including references in optional fields.
const pageSql=`WITH sizes AS (
    SELECT batch,kind,pos,length(CAST(body AS BLOB)) AS n,length(CAST(ref AS BLOB)) AS r
    FROM bt_transfer_item WHERE batch=? AND kind=? AND pos>=? ORDER BY pos LIMIT 64
  ), page AS (
    SELECT batch,kind,pos,n,sum(n+r) OVER(ORDER BY pos ROWS UNBOUNDED PRECEDING) AS used FROM sizes
  )
  SELECT i.pos,i.ref,i.body,p.n,typeof(i.body) AS storage,
    NOT EXISTS(SELECT 1 FROM json_each(i.body) GROUP BY key HAVING count(*)>1) AS distinct_keys,
    EXISTS(SELECT 1 FROM bt_transfer_item a WHERE a.batch=i.batch AND a.kind='plans'
      AND a.ref=json_extract(i.body,'$.plan_id')) AS has_plan,
    EXISTS(SELECT 1 FROM bt_transfer_item a WHERE a.batch=i.batch AND a.kind='reserves'
      AND a.ref=json_extract(i.body,'$.reserve_id')) AS has_reserve,
    EXISTS(SELECT 1 FROM bt_transfer_item a WHERE a.batch=i.batch AND a.kind='reserves'
      AND a.ref=json_extract(i.body,'$.entity_id')) AS has_entity
  FROM page p JOIN bt_transfer_item i USING(batch,kind,pos)
  WHERE p.used<=1048576 OR p.pos=? ORDER BY i.pos`;

// All eight source keys are independent of their storage position.
// PostgreSQL json_build_array(... )::text inserts a space after the comma.
function sourceKey(kind,row) {
  switch(kind) {
    case 'assignments':
      check(id(row.plan_id)&&id(row.reserve_id));
      return '['+JSON.stringify(row.plan_id)+', '+JSON.stringify(row.reserve_id)+']';
    case 'counters': return row.plan_id;
    case 'receipts': return row.operation_id;
    case 'progress':
      check(id(row.plan_id)&&id(row.source_hash));
      return row.plan_id+':'+row.source_hash;
    default: return count(row.id)?String(row.id):row.id;
  }
}

function validateRow(item,kind,scope) {
  check(item.storage==='text'&&typeof item.body==='string'&&item.body.isWellFormed()&&
    item.n===Buffer.byteLength(item.body)&&item.distinct_keys===1&&id(item.ref));
  const row=JSON.parse(item.body);
  check(row&&Object.getPrototypeOf(row)===Object.prototype);
  if(!['receipts','changes'].includes(kind)||Object.hasOwn(row,'organization_id'))
    check(row.organization_id===scope.org);
  const primary=kind==='reserves'||kind==='plans';
  if(primary||Object.hasOwn(row,'chantier_id'))check(row.chantier_id===scope.site);
  check(sourceKey(kind,row)===item.ref);
  if(['plans','progress','changes'].includes(kind))
    check(!Object.hasOwn(row,'uri')&&!Object.hasOwn(row,'source_ref'));
  if(byPlan.includes(kind)||row.plan_id!=null)check(id(row.plan_id)&&item.has_plan===1);
  if(kind==='events'||row.reserve_id!=null)check(id(row.reserve_id)&&item.has_reserve===1);
  if(kind==='receipts')check(id(row.entity_id)&&item.has_entity===1);
  return row;
}

async function verify(db,input,inventory=false) {
  const scope=structuredClone(input);
  check(exact(scope,['batch','org','site','manifest']));
  const {batch,org,site,manifest}=scope;
  check(uuid(batch)&&uuid(org)&&id(site)&&site!=='*'&&exact(manifest,kinds));
  const counts={};
  let items=0;
  for(const kind of kinds) {
    const m=manifest[kind];
    check(exact(m,['total','bytes','fingerprint'])&&count(m.total)&&count(m.bytes)&&
      typeof m.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(m.fingerprint));
    counts[kind]=m.total;
    items+=m.total;
    check(count(items));
  }

  // Force the primary on each new read, particularly the closing check.
  async function read(sql,...bindings) {
    const page=await db.withSession('first-primary').prepare(sql).bind(...bindings).all();
    check(page?.success===true&&Array.isArray(page.results));
    return page.results;
  }
  async function snapshot() {
    const header=await read(headerSql,batch,batch,org,site);
    const remaining=new Set(kinds);
    check(header.length===kinds.length);
    const {opened,closed}=header[0];
    check(count(opened)&&opened>0&&count(closed)&&closed>=opened);
    for(const row of header) {
      check(row.batch===batch&&row.org===org&&row.site===site&&row.state==='verified'&&
        row.opened===opened&&row.closed===closed&&row.items===items&&remaining.delete(row.kind));
      const m=manifest[row.kind];
      check(row.total===m.total&&row.rows===m.total&&row.refs===m.total&&
        row.bytes===m.bytes&&row.fingerprint===m.fingerprint);
    }
    check(remaining.size===0);
    return {opened,closed};
  }

  const before=await snapshot();
  // Only the dual-journal bridge retains the progress and change ledgers.
  // Never expose intermediate rows before the independent closing check.
  const rows=inventory?Object.fromEntries(kinds.filter(k=>inventory==='both'||
    !['progress','changes'].includes(k)).map(k=>[k,[]])):null;
  for(const kind of kinds) {
    const m=manifest[kind];
    const aggregate=createHash('sha256');
    let pos=0,bytes=0;
    while(pos<m.total) {
      const page=await read(pageSql,batch,kind,pos,pos);
      check(page.length>0&&page.length<=64&&pos+page.length<=m.total);
      for(const row of page) {
        check(row.pos===pos);
        const body=validateRow(row,kind,scope);
        if(rows&&Object.hasOwn(rows,kind))rows[kind].push(body);
        bytes+=row.n;
        check(count(bytes)&&bytes<=m.bytes);
        // Keep the source serialization and UTF-8 bytes intact. The outer
        // hash consumes the ordered lowercase hex digests, including empty sets.
        aggregate.update(createHash('sha256').update(row.body).digest('hex'));
        pos++;
      }
    }
    check(pos===m.total&&bytes===m.bytes&&aggregate.digest('hex')===m.fingerprint);
  }
  const after=await snapshot();
  check(before.opened===after.opened&&before.closed===after.closed);
  if(inventory==='both')return rows;
  return rows?reserveInventoryFromRows(scope,rows):Object.freeze(counts);
}

export async function verifyPlanTransfer(db,input) {
  try {return await verify(db,input);}
  catch {throw Error('TRANSFER_INTEGRITY');} // Do not surface SQL or JSON error details.
}

// Offline operator only. Never expose this to a route, browser or Worker.
// The return value is the reserves branch, not authorization to seed or publish.
export async function readReserveInventory(db,input) {
  try {return await verify(db,input,true);}
  catch {throw Error('TRANSFER_INTEGRITY');}
}

// Private, offline operator only. A second export from the same frozen
// source carries the complete sheets and exact original references, NEVER
// inferred from a key, a title, an active plan, an ETag or an old revision.
const families=['plans','progress','operations','companies','lots','assets','links'];
const key=s=>id(s)&&s.length<=255&&s!=='*';
const sha=s=>createHash('sha256').update(s).digest('hex');
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
const plain=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const pair=(a,b)=>JSON.stringify([a,b]);
const time=x=>id(x)&&Number.isFinite(Date.parse(x));
const nullableTime=x=>x===null||time(x);
function safeReference(x) {
  if(!ref(x)||/(?:^|\/)\.{1,2}(?:\/|$)|%(?:2f|5c|2e|3f|23|00)/i.test(x)||x.startsWith('//'))return false;
  if(x.startsWith('btmedia://'))return uuid(x.slice(10));
  if(x.startsWith('https://')){
    const u=new URL(x);
    return u.protocol==='https:'&&!!u.hostname&&!u.username&&!u.password&&!u.search&&!u.hash;
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(x)&&safeKey(x.replace(/^\//,''));
}
function safeJson(value,depth=0) {
  check(depth<=64);
  if(Array.isArray(value)){for(const v of value)safeJson(v,depth+1);return;}
  if(plain(value)){
    for(const [k,v] of Object.entries(value)){
      check(k.isWellFormed()&&!k.includes('\0')&&!['__proto__','constructor','prototype'].includes(k)&&
        !/^(?:access_token|refresh_token|service_role|password|authorization|signed_?url)$/i.test(k));
      safeJson(v,depth+1);
    }
    return;
  }
  if(typeof value==='string')check(value.isWellFormed()&&!value.includes('\0')&&
    !/https?:\/\/[^\s]*[?&](?:token|signature|x-amz-signature|x-goog-signature)=/i.test(value));
  else check(value===null||typeof value==='boolean'||(Number.isFinite(value)&&Math.abs(value)<=Number.MAX_SAFE_INTEGER));
}

function frozenExport(scope,proof,raw) {
  const reviewed=Object.hasOwn(proof,'readOnlyLocations');
  check(exact(proof,['baseline','snapshot','bytes','fingerprint','expected',...(reviewed?['readOnlyLocations']:[])])&&
    uuid(proof.baseline)&&uuid(proof.snapshot)&&count(proof.bytes)&&typeof raw==='string'&&raw.isWellFormed()&&
    Buffer.byteLength(raw)===proof.bytes&&sha(raw)===proof.fingerprint);
  const x=JSON.parse(raw);
  // A single compact serialization rejects duplicate JSON keys, rounding
  // of integral identifiers, overwritten fields, BOMs and trailing data.
  check(JSON.stringify(x)===raw&&exact(x,['version','transfer','baseline','snapshot','site',...families])&&
    x.version===1&&same(x.transfer,scope)&&x.baseline===proof.baseline&&x.snapshot===proof.snapshot);
  safeJson(x);
  const {expected}=proof;
  const extra=Object.hasOwn(expected??{},'standardLots')?['standardLots','organizationLots']:[];
  check(exact(expected,[...families,'buildings','levels',...extra])&&Object.values(expected).every(count)&&
    families.every(k=>Array.isArray(x[k])&&expected[k]===x[k].length)&&
    expected.plans===scope.manifest.plans.total&&expected.progress===scope.manifest.progress.total&&
    expected.operations===scope.manifest.changes.total);
  const full={site:x.site,...Object.fromEntries(families.map(k=>[k,x[k]])),expected};
  if(reviewed)full.readOnlyLocations=proof.readOnlyLocations;
  const locations=reserveLocations(full);
  if(typeof full.site.buildings==='string')safeJson(JSON.parse(full.site.buildings));
  return {sheets:full,locations};
}

function index(rows,org) {
  const result=new Map();
  for(const row of rows){
    check(plain(row)&&row.organization_id===org&&key(row.id)&&!result.has(row.id));
    result.set(row.id,row);
  }
  return result;
}

// Require a one-to-one projection. Ordering in the supplemental export
// does not matter. Every non-redacted field, including nested JSON, must
// match exactly. The historical source_hash is just a join key.
function compareProjection(rows,full,identity,field) {
  const byId=new Map(rows.map(row=>[identity(row),row]));
  check(byId.size===full.length);
  for(const row of full){
    check(plain(row)&&Object.hasOwn(row,field));
    const k=identity(row),other={...row};
    delete other[field];
    check(same(other,byId.get(k))&&byId.delete(k));
  }
  check(!byId.size);
}

function checkCatalog({org,site},s,reserves,locations,locked) {
  check(exact(s.site,['id','organization_id','deleted_at','company_ids','buildings'])&&
    s.site.id===site&&s.site.organization_id===org&&s.site.deleted_at===null);
  const firms=index(s.companies,org),lots=index(s.lots,org),plans=index(s.plans,org),assets=index(s.assets,org);
  const {company_ids:ids}=s.site;
  check(ids===null||(Array.isArray(ids)&&ids.every(id=>firms.has(id))&&new Set(ids).size===ids.length));
  for(const c of firms.values())check(exact(c,['id','organization_id','name','deleted_at'])&&
    key(c.name)&&nullableTime(c.deleted_at));
  for(const lot of lots.values())check(exact(lot,['id','organization_id','chantier_id','company_id','deleted_at'])&&
    (lot.company_id===null||firms.has(lot.company_id))&&(lot.chantier_id===null||lot.chantier_id===site)&&
    nullableTime(lot.deleted_at));
  for(const lot of standardLotIds(s))lots.set(lot,{company_id:null});
  for(const row of [...s.plans,...reserves]){
    check(fitsMobileRow(row));
    if(row.lot_id!=null)check(lots.has(row.lot_id));
    if(row.company_id!=null)check(firms.has(row.company_id));
  }
  check(s.plans.length<=2000&&reserves.length<=2000);
  const active=new Set(),linked=new Set(),used=new Set();
  for(const p of plans.values()){
    check(p.chantier_id===site&&key(p.file_type)&&nullableTime(p.deleted_at)&&nullableTime(p.file_deleted_at)&&
      (p.replaced_by_plan_id===null||(p.replaced_by_plan_id!==p.id&&plans.has(p.replaced_by_plan_id)))&&
      (p.is_latest_revision===null||typeof p.is_latest_revision==='boolean'));
    if(!p.deleted_at&&!p.file_deleted_at&&!p.replaced_by_plan_id&&p.is_latest_revision!==false&&
      ['pdf','image'].includes(p.file_type))active.add(p.id);
    check((p.uri===null&&!!(p.deleted_at||p.file_deleted_at))||safeReference(p.uri));
  }
  for(const a of assets.values())check(exact(a,['id','organization_id','provider','bucket','status','deleted_at','object_key','legacy_url'])&&
    uuid(a.id)&&a.provider==='r2'&&a.bucket==='documents'&&['ready','legacy'].includes(a.status)&&
    a.deleted_at===null&&safeKey(a.object_key)&&safeReference(a.object_key)&&
    (a.legacy_url===null||safeReference(a.legacy_url)));
  for(const link of s.links){
    const a=assets.get(link.asset_id),p=plans.get(link.resource_id);
    check(exact(link,['resource_type','resource_id','asset_id','organization_id','slot'])&&link.organization_id===org&&
      link.resource_type==='site_plans'&&['uri','auto'].includes(link.slot)&&a&&p&&p.uri!==null&&!linked.has(p.id)&&!used.has(a.id));
    check(p.uri.startsWith('btmedia://')?p.uri==='btmedia://'+a.id:
      p.uri===a.legacy_url||p.uri.replace(/^\/?(photos|documents)\//i,'')===a.object_key);
    linked.add(p.id);used.add(a.id);
  }
  check(active.size>0&&active.size<=500&&[...active].every(id=>linked.has(id))&&used.size===assets.size);
  // The journal splits each document, including the complete site scope,
  // into at most 256 pages of 48 KiB. Check the same scope before handoff.
  const scope={allowed:[...active].filter(id=>!locked.has(id)),...(locked.size?{readOnly:[...locked]}:{}),
    companyIds:ids??[],companies:[...firms.keys()],
    pairs:[...lots].map(([id,l])=>[id,l.company_id]),buildings:locations,
    firmNames:s.companies.filter(c=>c.deleted_at===null).map(c=>[c.id,c.name]),
    deletedLots:s.lots.filter(l=>l.deleted_at!==null).map(l=>l.id)};
  check(bytes(scope)<=49152*256);
  return {plans,firms,lots};
}

function checkProgress(s,{plans,firms,lots}) {
  const sources=new Set();
  for(const row of s.progress){
    const {plan_id:plan,source_ref:source,source_hash:hash,document:d}=row;
    check(exact(row,['organization_id','plan_id','source_ref','source_hash','document','updated_at'])&&
      plans.has(plan)&&safeReference(source)&&source===plans.get(plan).uri&&time(row.updated_at)&&
      typeof hash==='string'&&/^[a-f0-9]{32}$/.test(hash)&&!sources.has(pair(plan,source)));
    sources.add(pair(plan,source));
    check(exact(d,['elements','calibrations','billed'])&&Array.isArray(d.elements)&&d.elements.length<=10000&&
      plain(d.calibrations)&&plain(d.billed)&&bytes(d)<=10000000&&bytes(row)<=49152*256);
    for(const [kind,m] of [['calibrations',d.calibrations],['billed',d.billed]]){
      for(const [k,v] of Object.entries(m))check(k.startsWith(plan+':')&&k.length>plan.length+1&&
        Number.isFinite(v)&&v<=1e9&&(kind==='billed'?v>=0:v>0));
    }
    const ids=new Set();
    for(const e of d.elements){
      check(plain(e)&&id(e.id)&&e.id.length<=600&&e.docId===plan&&!ids.has(e.id)&&typeof e.lotId==='string');
      ids.add(e.id);
      const group=JSON.parse(e.lotId);
      check(Array.isArray(group)&&group.length===2&&firms.has(group[0])&&
        (group[1]===null||(lots.has(group[1])&&[null,group[0]].includes(lots.get(group[1]).company_id))));
    }
  }
  for(const op of s.operations){
    check(exact(op,['id','user_id','plan_id','source_ref','changes','created_at'])&&uuid(op.user_id)&&
      sources.has(pair(op.plan_id,op.source_ref))&&time(op.created_at));
    sheetRequest('applyProgress',{operation:op.id,plan:op.plan_id,sourceRef:op.source_ref,changes:op.changes});
    for(const c of op.changes){
      check(exact(c,['target','key','before','after'])&&['elements','calibrations','billed'].includes(c.target)&&
        id(c.key)&&c.key.length<=600);
      if(c.target!=='elements')check(c.key.startsWith(op.plan_id+':')&&c.key.length>op.plan_id.length+1);
      else for(const v of [c.before,c.after])if(v!==null)
        check(plain(v)&&(v.id===undefined||v.id===c.key)&&(v.docId===undefined||v.docId===op.plan_id));
    }
  }
}

// Bind an exceptional handoff to the verified inventory in this operator
// process. A reconstructed or altered payload cannot grant an exception.
const reviewedExports=new WeakMap();
export function matchesReviewedTransfer(original,copy) {
  const verified=reviewedExports.get(original?.sheets);
  return !!verified&&same(verified,copy);
}

// No writer, grant, network callback, lock or publication. Both inventories
// leave together after all checks, or the caller receives one opaque error.
export async function readJournalInventories(db,input,trust,raw) {
  try {
    const scope=structuredClone(input),proof=structuredClone(trust);
    const {sheets,locations}=frozenExport(scope,proof,raw);
    const rows=await verify(db,scope,'both');
    safeJson(rows);
    compareProjection(rows.plans,sheets.plans,r=>r.id,'uri');
    compareProjection(rows.progress,sheets.progress,r=>pair(r.plan_id,r.source_hash),'source_ref');
    compareProjection(rows.changes,sheets.operations,r=>r.id,'source_ref');
    const reserves=reserveInventoryFromRows(scope,rows);
    for(const kind of Object.keys(reserves.expected))
      check(reserves[kind].every(row=>bytes(row)+3<=98304));
    const locked=readOnlyLocationPlans(sheets,reserves,locations);
    const catalog=checkCatalog(scope,sheets,reserves.reserves,locations,locked);
    checkProgress(sheets,catalog);
    const inventory={org:scope.org,site:scope.site,baseline:proof.baseline,reserves,sheets};
    if(locked.size){
      check([...rows.events,...rows.receipts].every(row=>!locked.has(row.plan_id)));
      for(const row of reserves.plans)if(locked.has(row.id))row.disabled=true;
      reviewedExports.set(sheets,structuredClone(inventory));
    }
    return inventory;
  } catch {throw Error('TRANSFER_INTEGRITY');}
}
