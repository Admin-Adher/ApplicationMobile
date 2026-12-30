// Trusted server only. Never bundle into the reader Worker or accept source
// adapters, callbacks, claims or grants from a request. D1 serializes these
// callers only. The authoritative source must independently enforce a durable
// fence on ALL legacy writes for the whole operation, including queued jobs.
// Leave the pilot disabled until that condition holds across every route.
import { randomBytes } from 'node:crypto';
import {siteLiftTargetSql} from './plan-site-lift-v3.mjs';

const acquire = `
  INSERT INTO bt_plan_writers(nonce,org,site,operation)
  SELECT ?,?,?,? WHERE NOT EXISTS (
    SELECT 1 FROM bt_plan_writers WHERE org=? AND site=? AND status!='released'
  )`;
// This form is available only on the isolated writer binding. A database
// without the D1 owner migration must fail before either journal changes.
const acquireD1 = `
  INSERT INTO bt_plan_writers(nonce,org,site,operation,d1_baseline,d1_seed)
  SELECT ?,?,?,?,?,? WHERE NOT EXISTS (
    SELECT 1 FROM bt_plan_writers WHERE org=? AND site=? AND status!='released'
  )`;
// A concurrent publisher can replace or close the generation between a
// command's preflight and its claim. Validate that same grant in the INSERT,
// before the invalidation trigger fires. Imports have no reader grant.
const acquireGrantedD1 = acquireD1 + ` AND EXISTS (
    SELECT 1 FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
    WHERE g.org=? AND g.site=? AND g.gen=? AND a.actor=? AND g.state='active'
      AND min(g.valid_until,a.valid_until)>unixepoch('subsec')*1000
  )`;
// A scoped text lift must never borrow a reader's site-wide grant. Recheck
// the exact sealed assignment in the INSERT that blocks the live generation.
// Neither a previously matching revision nor a withdrawn grant is sufficient.
const acquireAssignedLiftD1 = acquireD1 + ` AND EXISTS (
    SELECT 1 FROM bt_generations g JOIN bt_catalog c ON c.gen=g.gen
    JOIN bt_journal_log r ON r.org=g.org AND r.site=g.site AND r.kind='reserves'
    JOIN bt_journal_commits j ON j.org=r.org AND j.site=r.site AND j.revision=r.revision AND j.sealed=1
    WHERE g.org=? AND g.site=? AND g.gen=? AND g.state='active'
      AND min(g.valid_until,?)>unixepoch('subsec')*1000
      AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen IN(g.gen,?) AND a.actor=?)
      AND c.plan=? AND r.ref=? AND r.revision=?
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
        AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision)
      AND json_extract(r.body,'$.plan_id')=c.plan
      AND json_extract(r.body,'$.deleted_at') IS NULL AND json_extract(r.body,'$.archived_at') IS NULL
      AND json_extract(r.body,'$.version')=? AND json_extract(r.body,'$.status')=?
      AND ((json_type(r.body,'$.company')='text' AND trim(json_extract(r.body,'$.company'))=?)
        OR (json_type(r.body,'$.companies')='array' AND EXISTS(
          SELECT 1 FROM json_each(r.body,'$.companies') k WHERE k.type='text' AND k.value IN (?,?))))
      AND EXISTS(SELECT 1 FROM bt_journal_log p WHERE p.org=r.org AND p.site=r.site AND p.revision=0
        AND p.kind='plans' AND p.ref=c.plan AND json_type(p.body,'$.disabled')='false')
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log used WHERE used.kind IN ('receipts','events') AND used.ref=?)
  )`;
// Separate acquisition for a reserve that was never numbered on a plan.
// No catalog row, synthetic plan or staff credential is used as a witness.
const acquireSiteLiftD1 = acquireD1 + ` AND EXISTS (
    SELECT 1 FROM bt_generations g
    JOIN bt_journal_log r ON r.org=g.org AND r.site=g.site AND r.kind='reserves'
    JOIN bt_journal_commits j ON j.org=r.org AND j.site=r.site AND j.revision=r.revision AND j.sealed=1
    WHERE g.org=? AND g.site=? AND g.gen=? AND g.state='active'
      AND min(g.valid_until,?)>unixepoch('subsec')*1000
      AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen IN(g.gen,?) AND a.actor=?)
      AND r.ref=? AND r.revision=? AND ${siteLiftTargetSql}
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
        AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision)
      AND json_extract(r.body,'$.deleted_at') IS NULL AND json_extract(r.body,'$.archived_at') IS NULL
      AND json_extract(r.body,'$.version')=? AND json_extract(r.body,'$.status')=?
      AND ((json_type(r.body,'$.company')='text' AND trim(json_extract(r.body,'$.company'))=?)
        OR (json_type(r.body,'$.companies')='array' AND EXISTS(
          SELECT 1 FROM json_each(r.body,'$.companies') k WHERE k.type='text' AND k.value IN (?,?))))
      AND NOT EXISTS(SELECT 1 FROM bt_journal_log used WHERE used.kind IN ('receipts','events') AND used.ref=?)
  )`;
// A scheduled refresh may only rebuild an existing live roster, never
// revive an expired generation or replace a missing grant during a race.
const acquireRenewalD1 = acquireD1 + ` AND EXISTS (
    SELECT 1 FROM bt_generations g WHERE g.org=? AND g.site=? AND g.gen=?
      AND g.state='active' AND g.valid_until>unixepoch('subsec')*1000
      AND (SELECT count(*) FROM bt_grants a WHERE a.gen=g.gen)=?
      AND NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE NOT EXISTS(
        SELECT 1 FROM bt_grants a WHERE a.gen=g.gen AND a.actor=p.value
          AND a.valid_until>unixepoch('subsec')*1000))
  )`;
const owned = `
  SELECT 1 AS held FROM bt_plan_writers w
  WHERE nonce=? AND org=? AND site=? AND operation=? AND status='held'
    AND (operation='publish' OR NOT EXISTS (
      SELECT 1 FROM bt_generations g WHERE g.org=w.org AND g.site=w.site
        AND g.state IN ('active','staging')
    ))`;
const update = `
  UPDATE bt_plan_writers SET status=?
  WHERE nonce=? AND org=? AND site=? AND operation=? AND status='held'`;

function check(ok,reason) {
  if (!ok) throw Error(reason);
}

export function createPlanCoordinator({db, source, seedD1=false}) {
  const baseline=source?.d1Baseline;
  if(seedD1 || baseline!==undefined)
    check(typeof baseline==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(baseline),'BASELINE');
  const leases = new WeakMap();
  const key = c => [c.nonce,c.org,c.site,c.operation];
  async function confirmed(claim) {
    if (await source.legacyWritersFenced(claim) !== true) return false;
    const row = await db.withSession('first-primary').prepare(owned).bind(...key(claim)).first();
    return row?.held === 1;
  }
  async function verifyFence(lease) {
    const claim = leases.get(lease);
    return !!claim && await confirmed(claim) && lease.validUntil > Date.now();
  }
  async function transition(claim,status) {
    const result = await db.prepare(update).bind(status,...key(claim)).run();
    check(result.success && Number.isSafeInteger(result.meta.changes) && result.meta.changes>0,'CLAIM_UNCERTAIN');
  }

  async function run(operation,scope,fn,grant) {
    const {org,site} = scope ?? {};
    check(typeof org==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(org) &&
      typeof site==='string' && site.length && site.length<=255 && site.trim()===site &&
      !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(site),'SCOPE');
    check(typeof fn==='function' && typeof source?.legacyWritersFenced==='function' &&
      (operation==='mutate' || typeof source.describeSite==='function'),'DISABLED');
    const claim = Object.freeze({org,site,operation,nonce:randomBytes(16).toString('hex')});
    // A lost acquisition response must not start any external call. Claims
    // left held by a lost response or process crash require reconciliation.
    let statement;
    if(grant!==undefined&&operation==='publish') {
      check(baseline!==undefined&&!seedD1&&grant?.gen&&Array.isArray(grant.actors)&&
        grant.actors.length&&new Set(grant.actors).size===grant.actors.length,'DISABLED');
      statement=db.prepare(acquireRenewalD1).bind(...key(claim),baseline,0,org,site,
        org,site,grant.gen,grant.actors.length,JSON.stringify(grant.actors));
    } else if(grant?.siteLift) {
      const {reserve,revision,baseVersion,fromStatus,name,companyId,operation:op,deadline}=grant.siteLift;
      check(operation==='mutate'&&baseline!==undefined&&!seedD1&&grant.gen&&grant.actor&&name&&companyId&&
        !grant.assignedLift&&!Object.hasOwn(grant.siteLift,'plan')&&
        ['open','in_progress','waiting'].includes(fromStatus)&&Number.isSafeInteger(deadline)&&
        deadline>Date.now(),'DISABLED');
      statement=db.prepare(acquireSiteLiftD1).bind(...key(claim),baseline,0,org,site,
        org,site,grant.gen,deadline,baseline,grant.actor,reserve,revision,baseVersion,fromStatus,
        name,companyId,name,op);
    } else if(grant?.assignedLift) {
      const {plan,reserve,revision,baseVersion,fromStatus,name,companyId,operation:op,deadline}=grant.assignedLift;
      check(baseline!==undefined&&!seedD1&&grant.gen&&grant.actor&&name&&companyId&&
        ['open','in_progress','waiting'].includes(fromStatus)&&Number.isSafeInteger(deadline)&&
        deadline>Date.now(),'DISABLED');
      statement=db.prepare(acquireAssignedLiftD1).bind(...key(claim),baseline,0,org,site,
        org,site,grant.gen,deadline,baseline,grant.actor,plan,reserve,revision,baseVersion,fromStatus,
        name,companyId,name,op);
    } else if(grant!==undefined) {
      check(baseline!==undefined&&!seedD1&&grant?.gen&&grant.actor,'DISABLED');
      statement=db.prepare(acquireGrantedD1).bind(...key(claim),baseline,0,org,site,org,site,grant.gen,grant.actor);
    } else if(baseline!==undefined) {
      statement=db.prepare(acquireD1).bind(...key(claim),baseline,Number(seedD1),org,site);
    } else {
      statement=db.prepare(acquire).bind(...key(claim),org,site);
    }
    const result = await statement.run();
    // At most one claim matches. Some adapters include trigger changes.
    check(result.success && Number.isSafeInteger(result.meta.changes) && result.meta.changes>=0,'CLAIM_UNCERTAIN');
    check(result.meta.changes>0,'BUSY');
    let lease;
    try {
      check(await confirmed(claim),'FENCE');
      let value;
      if (operation==='publish') {
        // Only the immutable reservation header is read before staging.
        const {siteName,ai,expectedPlans,expectedPins,validUntil} = await source.describeSite(claim);
        lease = Object.freeze({...claim,siteName,ai,expectedPlans,expectedPins,validUntil});
        leases.set(lease,claim);
        check(Number.isSafeInteger(validUntil) && await verifyFence(lease),'FENCE');
        value = await fn(lease);
        check(await verifyFence(lease),'FENCE');
      } else {
        // The authorized mutation adapter must await a durable, terminal
        // source receipt for this nonce. An enqueue or timeout is not final.
        const receipt = await fn(claim);
        check(receipt?.committed===true && receipt.nonce===claim.nonce,'MUTATION_UNCERTAIN');
        check(await confirmed(claim),'FENCE');
        value = receipt.value;
      }
      await transition(claim,'released');
      return value;
    } catch (error) {
      // No automatic unlock on failure. The nonce predicate also prevents a
      // delayed acknowledgement from touching a later owner's generation.
      await transition(claim,'uncertain');
      throw error;
    } finally {
      if (lease) leases.delete(lease);
    }
  }

  return Object.freeze({
    withExclusive:(scope,fn,grant)=>run('publish',scope,fn,grant),
    verifyFence,
    mutateSite:(scope,fn,grant)=>run('mutate',scope,fn,grant),
  });
}

// Recovery is operator-only. Stop and drain the original writer, including
// source retries. For the exact org, site and nonce, transition a held row
// to uncertain and verify all active/staging rows are blocked. Reconcile the
// authoritative outcome and restore all source fences before transitioning
// that same uncertain nonce to released. Never replay a mutation on timeout,
// delete a claim, unseal old data or attempt takeover based on elapsed time.
// Rebuild independently from current authenticated reads after recovery.
