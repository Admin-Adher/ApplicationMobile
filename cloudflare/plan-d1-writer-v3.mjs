// Named commands only. Nothing here selects the PostgreSQL business writer.
// A definitive commit may still require a later rebuild; never retry the
// mutation merely because the caller cannot yet see a fresh generation.
import {journalTiming} from './plan-journal-time-v3.mjs';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';
import {syncCapacityD1} from './plan-d1-capacity-v3.mjs';
import {createD1Source,verifyBaselineCatalog} from './plan-d1-source-v3.mjs';
import {d1MutationRequest,bindSubject} from './plan-mutations-v3.mjs';
import {commitReserveD1,seedReserveD1} from './plan-journal-v3.mjs';
import {activeProgressD1,commitSheetD1,reserveLocations,readOnlyLocationPlans,seedSheetsD1,sheetRequest} from './plan-d1-sheet-v3.mjs';
import {createAuthorizedPlanWriter} from './plan-authority-v3.mjs';

const check=(ok,message='FORBIDDEN')=>{if(!ok)throw Error(message);};
const live=t=>Number.isSafeInteger(t)&&t>Date.now();
const privilege={create:'canCreate',edit:'canEdit',delete:'canDelete',status:'canEdit',annotatePlan:'canCreate'};
function permitted(subject,kind,payload) {
  const {permissions:p}=subject;
  check(kind==='applyProgress' ? p.canEditOwn===true || (p.canCreate===true&&p.canEdit===true)
    : p[privilege[kind]]===true);
  if(kind==='edit'&&('plan_x' in payload.patch || 'plan_y' in payload.patch))check(p.canMovePins===true);
  if(kind==='edit'&&(Object.hasOwn(payload.patch,'comment')||Object.hasOwn(payload.patch,'lift')))
    check(p.canCreate===true);
}
export function createD1Writer(options) {
  const {db,pool,auth,verifyExternalFence,journal}=options;
  const pilot=structuredClone(options.pilot);
  check((journal===undefined&&pilot.journal===undefined)||
    (pilot.journal==='independent-v1'&&typeof journal?.reserve==='function'),'PLAN_JOURNAL_CLOSED');
  const scope=Object.freeze({org:pilot.org,site:pilot.site});
  const directory=createAccountDirectory({pool,auth,pilot});
  const loader=createD1Source({...options,pilot,directory});
  const coordinator=createPlanCoordinator({db,source:loader});
  const publisher=createPlanPublisher({db,writer:coordinator,loader});
  const rebuild=()=>publisher.publishSite(scope.org,scope.site);
  // Existing membership commands remain account operations. Both invalidate
  // this very same D1 binding and use the D1-only loader after a change.
  const accounts=createAuthorizedPlanWriter({db,pool,auth,pilot,verifyExternalFence,loader});

  async function mutate(session,input,kind,expectedActor) {
    check(input?.org===scope.org&&input.site===scope.site,'SCOPE');
    const sheet=kind==='applyProgress'||kind==='annotatePlan';
    const {org,site,...args}=structuredClone(input);
    const command=sheet?sheetRequest(kind,args):d1MutationRequest(kind,input);
    const credential=Object.freeze({token:session?.token});
    const before=await loader.principal(credential);
    check(expectedActor===undefined||before.user.actor===expectedActor);
    permitted(before.user,kind,command);
    const prove={...scope,operation:'authorize',nonce:randomBytes(16).toString('hex')};
    await loader.preflight(prove);
    const {actor,actorName}=before.user;
    const change=sheet?null:bindSubject(command,{...before.user,allowed:true,reserve:command.reserve,
      plan:kind==='create'?command.plan:undefined});
    // Before invalidating the active site, reject foreign, inaccessible
    // and missing plan references. Read the stored plan for an existing pin.
    const active=await db.withSession('first-primary').prepare(`SELECT c.plan,g.gen
      FROM bt_generations g JOIN bt_catalog c ON c.gen=g.gen JOIN bt_grants a ON a.gen=g.gen
      WHERE g.org=? AND g.site=? AND g.state='active' AND a.actor=?
      AND min(g.valid_until,a.valid_until)>?
      AND EXISTS(SELECT 1 FROM bt_journal_log l WHERE l.org=g.org AND l.site=g.site
        AND l.revision=0 AND l.kind='plans' AND l.ref=c.plan AND json_type(l.body,'$.disabled')='false')
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log target WHERE target.org=g.org AND target.site=g.site
        AND target.revision=0 AND target.kind='plans' AND target.ref=? AND json_type(target.body,'$.disabled')='true')
      AND c.plan=coalesce(?,(
        SELECT json_extract(body,'$.plan_id') FROM bt_journal_log
        WHERE org=g.org AND site=g.site AND kind='reserves' AND ref=? ORDER BY revision DESC LIMIT 1))`)
      .bind(org,site,actor,Date.now(),kind==='edit'?command.patch.relink?.plan??null:null,
        sheet||kind==='create'?command.plan:null,command.reserve??null).first();
    check(active?.plan,'NOT_VISIBLE');
    // Reserve on the independent primary before invalidating the active
    // generation. A concurrent operation or a replay must not take it down.
    const grant=journal&&await journal.reserve({actor,kind,input:structuredClone(args),generation:active.gen});
    if(journal)check(typeof grant?.confirm==='function','PLAN_JOURNAL_CLOSED');
    const timing=journal?journalTiming(grant.timing,true):undefined;
    const ceiling=timing?Math.min(timing.validUntil,timing.businessAt+(options.ttlMs??300000)):Infinity;
    if(journal)check(live(ceiling),'PLAN_JOURNAL_CLOSED');
    const result=await coordinator.mutateSite(scope,async claim=>{
      const after=await loader.principal(credential);
      check(same(before.user,after.user)&&same(before.control,after.control),'AUTHORITY_CHANGED');
      const validUntil=Math.min(before.deadline,after.deadline,await loader.fence(claim),ceiling);
      if(timing)journalTiming(timing);
      check(live(validUntil),'FENCE');
      const held=Object.freeze({...claim,validUntil,...(timing?{timing}:{})});
      const capacity=syncCapacityD1(db,held,pilot.baseline);
      return sheet ? commitSheetD1(db,held,kind,args,after.user,capacity)
        : commitReserveD1(db,held,change,actorName,capacity,after.user);
    },{gen:active.gen,actor});
    if(journal){
      // An uncertain publication or lost receipt is never an acknowledgment.
      // The independent journal stays closed until reconciliation.
      // A fresh publication context belongs to this reservation only. The
      // approved ceiling can shorten, never extend the live D1 lease.
      journalTiming(timing);
      const source=createD1Source({...options,pilot,directory,journalCeiling:ceiling});
      const writer=createPlanCoordinator({db,source});
      const current=await createPlanPublisher({db,writer,loader:source}).publishSite(scope.org,scope.site);
      check(live(current.validUntil)&&current.validUntil<=ceiling,'PLAN_JOURNAL_CLOSED');
      await grant.confirm(current.gen,result);
      return {result,refresh:'published',generation:current.gen};
    }
    try {
      const current=await rebuild();
      return {result,refresh:'published',generation:current.gen};
    } catch {return {result,refresh:'pending'};}
  }
  const action=kind=>(session,body,expectedActor)=>mutate(session,body,kind,expectedActor);
  return Object.freeze({
    async readProgress(session,{org,site,plan,sourceRef},expectedActor) {
      check(!journal,'UNVERIFIED_GENERATION');
      check(org===scope.org&&site===scope.site,'SCOPE');
      const {user,deadline}=await loader.principal(session);
      check(expectedActor===user.actor);
      const fence=await loader.fence({...scope,operation:'authorize',nonce:randomBytes(16).toString('hex')});
      return activeProgressD1(db,user,{plan,sourceRef},Math.min(fence,deadline));
    },
    createReserve:action('create'),editReserve:action('edit'),deleteReserve:action('delete'),
    changeReserveStatus:action('status'),annotatePlan:action('annotatePlan'),applyProgress:action('applyProgress'),
    revokeMembership:accounts.revokeMembership,updateMembership:accounts.updateMembership,
    publishSite:(org,site)=>{check(!journal&&org===scope.org&&site===scope.site,'SCOPE');return rebuild();},
  });
}

// A shared D1 publisher may only serve accounts that had the full site
// inventory in their separately verified baseline. Compare every body, not
// only visible pins or the number of records. Reject a partial import
// before acquiring either destructive invalidation lock.
async function verifyImport(db,pilot,data,inventory) {
  const locked=readOnlyLocationPlans(data.sheets,data.reserves,reserveLocations(data.sheets));
  if(locked.size||Object.hasOwn(pilot,'readOnlyLocations')){
    check(locked.size>0&&same(pilot.readOnlyLocations,data.sheets.readOnlyLocations)&&
      data.reserves.plans.every(p=>!locked.has(p.id)||p.disabled===true),'INVENTORY');
    // Keep transfer verification confined to the offline operator path.
    const {matchesReviewedTransfer}=await import('./plan-transfer-v3.mjs');
    check(matchesReviewedTransfer(inventory,data),'INVENTORY');
  }
  const {org,site,baseline,admissions}=pilot;
  const session=db.withSession('first-primary');
  const expected={site_plans:data.sheets.plans,reserves:data.reserves.reserves};
  for(const {actor} of admissions) {
    const query=session.prepare(`SELECT p.kind,p.rows_json FROM bt_generations g
      JOIN bt_grants a ON a.gen=g.gen JOIN bt_sync_pages p ON p.gen=a.gen AND p.actor=a.actor
      WHERE g.gen=? AND g.org=? AND g.site=? AND g.state='active' AND a.actor=?
      AND min(g.valid_until,a.valid_until)>? ORDER BY p.kind,p.page`);
    const pages=await query.bind(baseline,org,site,actor,Date.now()).all();
    check(pages.success&&Array.isArray(pages.results),'BASELINE');
    for(const [kind,rows] of Object.entries(expected)) {
      const parts=pages.results.filter(p=>p.kind===kind);
      const inventory=new Map(rows.map(row=>[row.id,row]));
      check(parts.length>0&&inventory.size===rows.length,'INVENTORY');
      for(const page of parts)for(const [id,,body] of JSON.parse(page.rows_json)) {
        check(inventory.has(id)&&same(inventory.get(id),body),'INVENTORY');
        inventory.delete(id);
      }
      check(inventory.size===0,'INVENTORY');
    }
  }
  await verifyBaselineCatalog(session,pilot,data);
}

// Offline operator entry point only; never included in the command table.
// Acquire separate nonces for the two imports. Both sources must come
// from one trusted frozen export. A failure leaves every projection closed.
export async function importD1Journals(options,inventory) {
  const pilot=structuredClone(options.pilot);
  const {db}=options;
  const source=createD1Source({...options,pilot,directory:createAccountDirectory({...options,pilot})});
  const scope={org:pilot.org,site:pilot.site};
  const data=structuredClone(inventory);
  const defer=Object.hasOwn(options,'deferredCovers'),photoSeed=options.deferredCovers;
  check(data.org===scope.org&&data.site===scope.site&&data.baseline===pilot.baseline,'SCOPE');
  const plans=new Set(data.sheets.plans.map(row=>row.id));
  check(plans.size===data.reserves.plans.length&&data.reserves.plans.every(row=>plans.has(row.id)),'INVENTORY');
  await verifyImport(db,pilot,data,inventory);
  let deferred;
  if(defer){
    const {deferredCoverImport}=await import('./plan-photo-deferred-v3.mjs');
    deferred=await deferredCoverImport(photoSeed,db,pilot,data.reserves.reserves);
  }
  // Only the offline operator has this connection. Hold the source's
  // shared cutover lock across both imports, never a request-time read.
  // This transaction cannot undo D1 commits. A partial seed must remain
  // blocked and be reconciled by the operator before any publication.
  const gate=options.cutoverPool;
  check(gate && gate!==options.pool && typeof gate.connect==='function','CUTOVER');
  const conn=await gate.connect();
  let discard=true;
  try {
    await conn.query('BEGIN READ WRITE');
    await conn.query("SET LOCAL statement_timeout='5s'");
    const {rows}=await conn.query(
      'select private.plan_v3_d1_locked($1::uuid,$2::text,$3::uuid) as locked',
      [scope.org,scope.site,pilot.baseline]);
    check(rows?.length===1 && rows[0]?.locked===true,'CUTOVER');
    for(const [seed,records] of [[seedReserveD1,data.reserves],[seedSheetsD1,data.sheets]]) {
      deferred?.live();
      const coordinator=createPlanCoordinator({db,source,seedD1:seed===seedReserveD1});
      await coordinator.mutateSite(scope,async c=>{
        const until=await source.fence(c);
        deferred?.live();
        const validUntil=deferred?Math.min(deferred.expiry,until):until;
        if(deferred&&seed===seedReserveD1)records.reserves=await deferred.persist(c,validUntil);
        return seed(db,{...c,validUntil},records);
      });
    }
    deferred?.live();
    check((await conn.query('COMMIT'))?.command==='COMMIT','COMMIT_UNKNOWN');
    discard=false;
  } catch(error) {
    try {await conn.query('ROLLBACK');} catch { /* discard below */ }
    throw error;
  } finally {conn.release(discard);}
  deferred?.finish();
}
