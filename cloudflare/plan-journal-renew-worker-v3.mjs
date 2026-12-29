// A scheduled refresh has no user identity and cannot enter a command
// route. The writer is never a source of approval for its own projection.
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';
import {journalTiming} from './plan-journal-time-v3.mjs';
import {uuid} from './plan-photo-types-v3.mjs';

const check=ok=>{if(!ok)throw Error('PLAN_RENEWAL');};
const live=t=>Number.isSafeInteger(t)&&t>Date.now();
const sha=s=>createHash('sha256').update(s).digest('hex');

// Re-read the complete, live roster and its original private-media policy
// before reserving. No implicit grant revival or change of source payload.
async function inspect({db,pilot},generation,until){
  const {org,site,baseline,admissions}=pilot;
  const actors=admissions.map(a=>a.actor);
  const state=await db.withSession('first-primary').prepare(`
    SELECT l.payload,l.owner,m.revision,m.manifest,b.valid_until AS hard_end
    FROM bt_generations g JOIN bt_compact_links l ON l.gen=g.gen
    JOIN bt_generations b ON b.gen=l.baseline AND b.org=g.org AND b.site=g.site
    JOIN bt_photo_sets p ON p.baseline=b.gen AND p.org=b.org AND p.site=b.site AND p.sealed=1
    JOIN bt_plan_journal_manifests m ON m.gen=g.gen AND m.epoch=b.gen
    WHERE g.gen=? AND g.org=? AND g.site=? AND b.gen=? AND g.state='active'
      AND b.state='blocked' AND g.valid_until=? AND g.valid_until>unixepoch('subsec')*1000
      AND b.valid_until>=g.valid_until
      AND NOT EXISTS(SELECT 1 FROM bt_plan_writers w WHERE w.org=g.org AND w.site=g.site AND w.status!='released')
      AND (SELECT count(*) FROM bt_grants a WHERE a.gen=g.gen)=?
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(
        SELECT 1 FROM bt_grants a JOIN bt_grants r ON r.gen=b.gen AND r.actor=a.actor
        WHERE a.gen=g.gen AND a.actor=j.value AND a.role=r.role AND a.valid_until=g.valid_until
          AND r.valid_until>=a.valid_until AND json(a.permissions)=json(r.permissions)
          AND json(a.control)=json(r.control) AND json_type(a.control,'$.enabled')='true'
          AND json_type(a.control,'$.photos_private')='true' AND json_type(a.control,'$.documents_private')='true'))
  `).bind(generation,org,site,baseline,until,actors.length,JSON.stringify(actors)).first();
  check(state&&live(until)&&uuid(state.payload)&&actors.includes(state.owner)&&
    typeof state.manifest==='string'&&state.manifest.length>0&&state.manifest.length<=1048576&&
    typeof state.revision==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(state.revision));
  return {payload:state.payload,owner:state.owner,digest:sha(state.manifest),revision:state.revision,hardEnd:state.hard_end};
}

export async function renewCompactJournal(opts,row){
  const {db,pilot,renewal}=opts;
  const {org,site,baseline,admissions}=pilot;
  const {gen:generation,expires:previousUntil,hard_end:hardEnd}=row;
  check(pilot.compact===true&&pilot.publication==='directory'&&pilot.accountMode==='projection-v1'&&
    pilot.journal==='independent-v1'&&pilot.journalFence===pilot.journal&&pilot.requirePhotoRegistry===true&&
    typeof renewal?.reserve==='function'&&uuid(generation)&&generation!==baseline&&
    live(previousUntil)&&Number.isSafeInteger(hardEnd)&&hardEnd>=previousUntil);
  // Never prune history or acquire a reservation outside the refresh window.
  if(previousUntil>Date.now()+80000)return;
  check(hardEnd>previousUntil);
  const previous=await inspect(opts,generation,previousUntil);
  check(previous.hardEnd===hardEnd);
  const directory=createAccountDirectory(opts);
  const limit=await createD1Source({...opts,directory}).preflight({
    org,site,baseline,operation:'authorize',nonce:randomBytes(16).toString('hex')});
  check(live(limit)&&same(previous,await inspect(opts,generation,previousUntil)));
  const validUntil=Math.min(hardEnd,limit,Date.now()+300000);
  check(live(previousUntil)&&previousUntil<=Date.now()+80000&&validUntil>previousUntil);
  const permit=await renewal.reserve({generation,previousUntil,validUntil});
  const timing=journalTiming(permit.timing,true),grant=permit.grant;
  check(same(opts.reservation(),grant)&&grant.kind==='renewCompact'&&grant.org===org&&grant.site===site&&
    grant.epoch===baseline&&grant.previous===generation&&grant.priorDigest===previous.digest&&
    grant.expectedRevision===previous.revision&&grant.previousUntil===previousUntil&&
    grant.businessAt===timing.businessAt&&grant.validUntil===timing.validUntil&&timing.validUntil===validUntil&&
    timing.businessAt<previousUntil&&previousUntil-timing.businessAt<=80000&&live(previousUntil)&&
    same(previous,await inspect(opts,generation,previousUntil)));
  const loader=createD1Source({...opts,directory,renewFrom:generation,journalCeiling:validUntil});
  const coordinator=createPlanCoordinator({db,source:loader});
  const pinned={gen:generation,actors:admissions.map(a=>a.actor)};
  // Loss of exclusion or expiration during staging quarantines this exact
  // writer claim. Neither a failed publish nor a lost ack is retried.
  const writer={
    verifyFence:async lease=>lease.validUntil===validUntil&&live(previousUntil)&&
      await coordinator.verifyFence(lease)&&live(previousUntil),
    withExclusive:(scope,fn)=>coordinator.withExclusive(scope,fn,pinned),
  };
  const next=await createPlanPublisher({db,loader,writer}).publishSite(org,site);
  check(uuid(next.gen)&&next.gen!==generation&&next.gen!==baseline&&next.validUntil===validUntil&&
    next.actors===pinned.actors.length&&live(previousUntil));
  const ack=await permit.confirm(next.gen);
  const after=await inspect(opts,next.gen,validUntil);
  check(live(validUntil)&&after.digest===ack.digest&&after.payload===previous.payload&&after.owner===previous.owner&&
    after.hardEnd===hardEnd&&after.revision===String(BigInt(previous.revision)+1n)&&after.digest!==previous.digest);
}
