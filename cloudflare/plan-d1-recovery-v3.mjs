// Offline operator only. Never expose the inventory to a request or logs.
// Suspend both backends and drain retries first. These checks do not
// authorize releasing a nonce, reactivating a route or changing ownership.
import {isDeepStrictEqual as same} from 'node:util';
import {decodeSheetBody} from './plan-d1-sheet-v3.mjs';

const check=(ok,message='RECOVERY_INTEGRITY')=>{if(!ok)throw Error(message);};
const blocked=`NOT EXISTS(SELECT 1 FROM bt_generations g WHERE g.org=w.org AND g.site=w.site
  AND g.state IN ('active','staging'))`;

// A sealed revision can contain a rejection or an idempotent replay. It
// proves the batch committed, never that a particular business change won.
export async function inspectD1Mutation(db,{org,site,baseline},nonce) {
  const row=await db.withSession('first-primary').prepare(`SELECT
    j.revision AS reserves,j.sealed AS reserveSeal,s.revision AS sheets,s.sealed AS sheetSeal
    FROM bt_plan_writers w LEFT JOIN bt_journal_commits j USING(org,site,nonce)
    LEFT JOIN bt_sheet_commits s USING(org,site,nonce)
    WHERE w.org=? AND w.site=? AND w.d1_baseline=? AND w.nonce=? AND w.status='uncertain'
      AND w.operation='mutate' AND ${blocked}`).bind(org,site,baseline,nonce).first();
  check(row,'NOT_QUARANTINED');
  check(row.reserves===null||row.sheets===null);
  if(row.reserves!==null&&row.reserveSeal===1)return {journal:'reserves',revision:row.reserves};
  if(row.sheets!==null&&row.sheetSeal===1)return {journal:'sheets',revision:row.sheets};
  return {journal:null,revision:null};
}

const missingRows=['plans','reserves','events','assignments','receipts'].map(kind=>
  `json_extract(j.counts,'$.${kind}') IS NOT (SELECT count(*) FROM bt_journal_log l
    WHERE l.org=j.org AND l.site=j.site AND l.revision=j.revision AND l.kind='${kind}')`).join(' OR ');

async function stopped(session,{org,site,baseline}) {
  const row=await session.prepare(`SELECT
    (SELECT count(*) FROM bt_plan_writers WHERE org=w.org AND site=w.site) AS claims,
    (SELECT max(revision) FROM bt_journal_commits WHERE org=w.org AND site=w.site) AS reserves,
    (SELECT max(revision) FROM bt_sheet_commits WHERE org=w.org AND site=w.site) AS sheets
    FROM bt_plan_writers w WHERE w.org=? AND w.site=? AND w.d1_seed=1 AND w.d1_baseline=?
      AND ${blocked}
      AND NOT EXISTS(SELECT 1 FROM bt_plan_writers WHERE org=w.org AND site=w.site AND status!='released')
      AND EXISTS(SELECT 1 FROM bt_journal_commits WHERE org=w.org AND site=w.site AND nonce=w.nonce
        AND revision=0 AND sealed=1)
      AND EXISTS(SELECT 1 FROM bt_sheet_commits WHERE org=w.org AND site=w.site AND revision=0 AND sealed=1)
      AND (SELECT count(*)=max(revision)+1 FROM bt_journal_commits WHERE org=w.org AND site=w.site)
      AND (SELECT count(*)=max(revision)+1 FROM bt_sheet_commits WHERE org=w.org AND site=w.site)
      AND NOT EXISTS(SELECT 1 FROM bt_journal_commits j WHERE j.org=w.org AND j.site=w.site
        AND (j.sealed!=1 OR ${missingRows}))
      AND NOT EXISTS(SELECT 1 FROM bt_sheet_commits s WHERE s.org=w.org AND s.site=w.site
        AND (s.sealed!=1 OR s.pages!=(SELECT count(*) FROM bt_sheet_parts p
          WHERE p.org=s.org AND p.site=s.site AND p.revision=s.revision)
          OR s.documents!=(SELECT count(*) FROM bt_sheet_parts p
          WHERE p.org=s.org AND p.site=s.site AND p.revision=s.revision AND p.part=0)))`)
    .bind(org,site,baseline).first();
  check(row,'NOT_DRAINED');
  return row;
}

// Seek by primary reference and part to bound each response. Even an
// individual progress document may need several pages.
async function* current(session,{org,site},kind,sheet=false) {
  const table=sheet?'bt_sheet_parts':'bt_journal_log';
  const columns=sheet?'part,parts,payload,digest':'body,0 AS part';
  const next=sheet?'(l.ref,l.part)>(?,?)':'l.ref>?';
  const order=sheet?'l.ref,l.part':'l.ref';
  const query=session.prepare(`SELECT l.ref,${columns} FROM ${table} l
    WHERE l.org=? AND l.site=? AND l.kind=? AND ${next}
      AND l.revision=(SELECT max(n.revision) FROM ${table} n WHERE n.org=l.org AND n.site=l.site
        AND n.kind=l.kind AND n.ref=l.ref) ORDER BY ${order} LIMIT 8`);
  let ref='',part=-1;
  for(;;) {
    const page=await query.bind(org,site,kind,ref,...(sheet?[part]:[])).all();
    check(page?.success&&Array.isArray(page.results));
    for(const row of page.results) {
      ref=row.ref;part=row.part;
      yield row;
    }
    if(page.results.length<8)return;
  }
}

const refs={
  counters:p=>p.id,reserves:r=>r.id,events:e=>e.id,receipts:r=>r.operation,
  assignments:a=>JSON.stringify([a.plan,a.reserve]),plans:p=>p.id,
  progress:p=>JSON.stringify([p.plan_id,p.source_ref]),operations:o=>o.id,
};
const sheets={plans:'plan',progress:'progress',operations:'operation'};

export async function readDrainedPlanState(db,{org,site,baseline}) {
  const scope={org,site,baseline},session=db.withSession('first-primary');
  const before=await stopped(session,scope);
  const state={...scope};
  for(const [key,ref] of Object.entries(refs)) {
    const rows=state[key]=[],kind=sheets[key]??(key==='counters'?'plans':key);
    let parts=[];
    for await(const row of current(session,scope,kind,!!sheets[key])) {
      if(sheets[key]) {
        parts.push(row);
        if(parts.length<row.parts)continue;
      }
      const body=sheets[key]?decodeSheetBody(parts):JSON.parse(row.body);
      check(ref(body)===row.ref);
      rows.push(body);
      parts=[];
    }
    check(!parts.length);
  }
  // Numbers assigned to deleted or subsequently moved pins stay consumed.
  const counters=new Map(state.counters.map(row=>[row.id,row]));
  check(counters.size>0&&state.plans.length===counters.size&&state.plans.every(p=>counters.has(p.id)));
  for(const a of state.assignments) {
    const counter=counters.get(a.plan);
    check(counter&&Number.isSafeInteger(a.number)&&a.number>0);
    counter.lastNumber=Math.max(counter.lastNumber,a.number);
  }
  check(same(before,await stopped(session,scope)),'RECOVERY_CHANGED');
  return state;
}

// Compare an independently re-read, normalized restoration inventory.
// Preserve nested array order, explicit nulls, receipts and soft deletes.
export async function verifyRestoredPlanState(db,scope,restored) {
  const state=await readDrainedPlanState(db,scope);
  check(restored?.org===state.org&&restored.site===state.site&&restored.baseline===state.baseline,'RESTORE_SCOPE');
  const counts={};
  for(const [key,ref] of Object.entries(refs)) {
    const rows=restored[key],expected=new Map(state[key].map(row=>[ref(row),row]));
    check(Array.isArray(rows)&&expected.size===rows.length,'RESTORE_MISMATCH');
    for(const row of rows) {
      const id=row&&ref(row);
      check(same(expected.get(id),row)&&expected.delete(id),'RESTORE_MISMATCH');
    }
    counts[key]=rows.length;
  }
  return counts;
}
