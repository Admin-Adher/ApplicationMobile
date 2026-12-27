// Operator-only verifier of an offline inventory. No reader binding, grant,
// mutation or publication. Input counts and fingerprints must be obtained
// independently from the same frozen source, never from this D1 database.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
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
  // Internal, bounded by the independent manifest. Do not retain sheet
  // history or hand any body to a caller while verification is in progress.
  const rows=inventory?{reserves:[],events:[],assignments:[],counters:[],receipts:[],plans:[]}:null;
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
