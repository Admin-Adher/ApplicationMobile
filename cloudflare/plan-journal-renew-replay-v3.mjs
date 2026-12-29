// Private controller only. Replay a compact publication on an independent
// in-memory fork. Never accept a command, actor or image from the Worker.
// The enclosing controller verifies the pending SQL grant around inspection.
// An admitted D1 mirror remains inert until the independent primary agrees.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';
import {createPlanJournalReader} from './plan-journal-projection-v3.mjs';
import {checkpointReplay} from './plan-journal-replay-v3.mjs';
import {stageRenewedPlanJournal} from './plan-journal-publish-v3.mjs';
import {validateRenewal} from './plan-journal-renew-control-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const sha=v=>createHash('sha256').update(v).digest('hex');
const {snapshot,pinOf,sane,binding,collect}=checkpointReplay;

// A fresh publication of identical bytes is still not a renewal. Both
// generations must use the same physical compact payload and baseline,
// with the same actors, control and permissions. Inspect grants even when
// the private manifest does not authorize PDF downloads.
const lineage=`SELECT g.valid_until AS deadline FROM bt_generations g
  JOIN bt_compact_links l ON l.gen=g.gen
  JOIN bt_generations p ON p.gen=? AND p.org=g.org AND p.site=g.site AND p.state='blocked'
  JOIN bt_compact_links old ON old.gen=p.gen AND old.baseline=l.baseline
    AND old.payload=l.payload AND old.owner=l.owner
  JOIN bt_generations b ON b.gen=l.baseline AND b.org=g.org AND b.site=g.site AND b.state='blocked'
  WHERE g.gen=? AND g.org=? AND g.site=? AND l.baseline=? AND g.state='active'
    AND g.expected_plans=p.expected_plans AND g.expected_pins=p.expected_pins
    AND g.site_name=p.site_name AND g.ai=p.ai AND p.valid_until=?
    AND b.valid_until>=g.valid_until AND l.pins IS NULL
    AND (SELECT count(*) FROM bt_grants WHERE gen=p.gen)=?
    AND (SELECT count(*) FROM bt_grants WHERE gen=g.gen)=?
    AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen=g.gen AND
      (a.valid_until<>g.valid_until OR NOT EXISTS(
        SELECT 1 FROM bt_grants u JOIN bt_grants ba ON ba.gen=b.gen AND ba.actor=u.actor
        WHERE u.gen=p.gen AND u.actor=a.actor AND u.valid_until>=p.valid_until
          AND ba.valid_until>=g.valid_until AND u.role=a.role AND ba.role=a.role
          AND u.permissions=a.permissions AND u.control=a.control
          AND json(ba.permissions)=json(a.permissions) AND json(ba.control)=json(a.control))))
    AND NOT EXISTS(SELECT 1 FROM bt_plan_writers w WHERE w.org=g.org AND w.site=g.site AND w.status!='released')`;

async function verifyChain(db,grant,count,previous,generation){
  const {org,site,epoch,previousUntil,validUntil}=grant;
  const row=await db.withSession('first-primary').prepare(lineage)
    .bind(previous,generation,org,site,epoch,previousUntil,count,count).first();
  check(row?.deadline===validUntil&&validUntil>Date.now());
}

async function renew(db,pilot,source,previous,validUntil,actors){
  const {org,site}=pilot;
  const opts={db,pilot,...source};
  const loader=createD1Source({...opts,directory:createAccountDirectory(opts),
    renewFrom:previous,journalCeiling:validUntil});
  // Authorization was checked before the reservation. While SQL is
  // pending, only publish claims can attest the held independent grant.
  // The coordinator rechecks the publication fence and directory under lock.
  const lock=createPlanCoordinator({db,source:loader});
  const writer={verifyFence:async lease=>lease.validUntil===validUntil&&await lock.verifyFence(lease),
    withExclusive:(scope,work)=>
    lock.withExclusive(scope,work,{gen:previous,actors})};
  const result=await createPlanPublisher({db,loader,writer}).publishSite(org,site);
  check(uid(result.gen)&&result.validUntil===validUntil&&result.actors===actors.length);
  return result.gen;
}

// Only the PDF grant deadline and generation-bound photo seals may vary.
// Bind both passes to identical independently observed photo evidence.
function contents(views){
  return views.map(({query,payload,mediaUntil})=>[query,mediaUntil!==undefined,
    query.photos===true?JSON.parse(payload).entries.map(([key])=>key):sha(payload)]);
}
async function replay({prior,grant,generation,actors,pilot,source,photoRegistry,readPhotoEvidence,held}){
  const sql=new DatabaseSync(':memory:',{allowExtension:false});
  try{
    sql.deserialize(prior.image);
    sql.enableDefensive(true);
    sql.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON');
    sane(sql);
    const db=binding(sql),previous=prior.sourceGeneration;
    const {digest,...old}=prior.head;
    const keys=new Set(JSON.parse(prior.manifest).at(-1).map(pair=>pair[0]));
    const evidence=new Map();
    const providers={photoRegistry,async readPhotoEvidence(input){
      const value=structuredClone(await readPhotoEvidence(input));
      if(input.scope.generation===old.generation)evidence.set(input.actor,structuredClone(value));
      else check(evidence.has(input.actor)&&same(evidence.get(input.actor),value));
      return value;
    }};
    const current=sql.prepare("SELECT valid_until AS deadline FROM bt_generations WHERE gen=? AND state='active'").get(previous);
    check(current?.deadline===grant.previousUntil&&grant.previousUntil>Date.now());
    const before=await collect(sql,db,old,previous,actors,keys,providers);
    check(before.manifest===prior.manifest&&digest===before.head.digest);
    const shape=contents(before.views);
    before.views.length=0;
    await held();
    const local=await renew(db,pilot,source,previous,grant.validUntil,actors);
    check(![old.epoch,previous,old.generation,generation].includes(local));
    await verifyChain(db,grant,actors.length,previous,local);
    const scope={...old,generation,revision:String(BigInt(old.revision)+1n)};
    const {head,manifest,views}=await collect(sql,db,scope,local,actors,keys,providers);
    check(same(contents(views),shape));
    sane(sql);
    const image=sql.serialize();
    return {checkpoint:{head,manifest,sourceGeneration:local,imageDigest:sha(image),image},
      photoViews:views.filter(v=>v.query.photos===true)};
  }finally{sql.close();}
}

export function createRenewalVerifier({pilot,db,projectPool,readPool,source,
  readCheckpoint,readStagedCheckpoint,verifyHeld,stageCheckpoint,promoteCheckpoint,
  photoRegistry,readPhotoEvidence}){
  const fixed=structuredClone(pilot);
  const {org,site,baseline:epoch,admissions}=fixed;
  const scope=Object.freeze({org,site,epoch});
  check(uid(org)&&id(site)&&uid(epoch)&&fixed.journal==='independent-v1'&&fixed.dataStore==='d1'&&
    fixed.journalFence===fixed.journal&&fixed.accountMode==='projection-v1'&&
    fixed.enabled===true&&fixed.syncLists===true&&fixed.compact===true&&fixed.publication==='directory'&&
    fixed.requirePhotoRegistry===true&&Array.isArray(admissions)&&admissions.length>0&&
    [readCheckpoint,readStagedCheckpoint,verifyHeld,stageCheckpoint,promoteCheckpoint,
      db?.withSession,readPool?.query,projectPool?.query,source?.pool?.connect,source?.auth?.getUser,
      source?.publicationDirectory?.resolveAll,source?.readPreparedV2,source?.verifyExternalFence]
      .every(f=>typeof f==='function')&&source.db===undefined&&source.journal===undefined&&
    source.sessionsForSite===undefined&&source!==db&&new Set([source.pool,readPool,projectPool,db]).size===4&&
    ['serialize','deserialize','enableDefensive'].every(k=>typeof DatabaseSync.prototype[k]==='function'));
  const actors=admissions.map(a=>a.actor).sort();
  check(actors.every(uid)&&new Set(actors).size===actors.length);
  const {pool,auth,publicationDirectory,readPreparedV2,verifyExternalFence,ttlMs}=source;
  const independent={pool,auth,publicationDirectory,readPreparedV2,verifyExternalFence,ttlMs};

  async function inspect(request){
    const {grant,generation}=request;
    check(same(request,{grant,generation})&&uid(generation)&&![epoch,grant.previous].includes(grant.operation)&&
      ![epoch,grant.previous,grant.operation].includes(generation));
    validateRenewal(grant,scope);
    const ref=Object.freeze({...scope,operation:grant.operation});
    const prior=snapshot(await readCheckpoint({...ref}));
    check(same(prior.head,{...scope,generation:grant.previous,revision:grant.expectedRevision,
      digest:grant.priorDigest})&&prior.sourceGeneration!==generation);
    const held=async(candidate=null,committed=false)=>{
      check(await verifyHeld(structuredClone({ref,prior:pinOf(prior),candidate:candidate&&pinOf(candidate)}))===true);
      if(!committed)validateRenewal(grant,scope);
      check(grant.validUntil>Date.now());
    };
    await held();
    const {checkpoint,photoViews}=await replay({prior,grant,generation,actors,pilot:fixed,
      source:independent,photoRegistry,readPhotoEvidence,held});
    const {head,manifest}=checkpoint;
    const mirror=async record=>{
      const row=await db.withSession('first-primary').prepare(
        'SELECT manifest FROM bt_plan_journal_manifests WHERE gen=? AND epoch=? AND revision=?')
        .bind(record.head.generation,epoch,record.head.revision).first();
      check(row?.manifest===record.manifest);
    };
    const chain=async()=>{
      await verifyChain(db,grant,actors.length,grant.previous,generation);
      await mirror(prior);
    };
    await held();
    await chain();
    check(await stageCheckpoint(structuredClone({ref,prior:pinOf(prior),checkpoint}))===true);
    const verifyStaged=async()=>{
      const staged=snapshot(await readStagedCheckpoint({...ref}));
      check(same(pinOf(staged),pinOf(checkpoint))&&staged.manifest===manifest);
    };
    await verifyStaged();
    const result=await stageRenewedPlanJournal({db,candidate:{head,manifest,photoViews},validUntil:grant.validUntil,
      async verifyHeld(observed){
        check(same(head,observed));
        await chain();
        await held(checkpoint);
        return true;
      }});
    check(same(head,result));
    let spent=false;
    return Object.freeze({head,manifest,async promote(receipt){
      try{
        check(!spent);
        spent=true;
        const ack=structuredClone(receipt);
        check(same(ack,{...grant,state:'projected',revision:head.revision,generation,digest:head.digest}));
        await held(checkpoint,true);
        await verifyStaged();
        await chain();
        await mirror(checkpoint);
        const reader=createPlanJournalReader({minimum:head,pool:readPool});
        check(same(await reader.readHead(new AbortController().signal),head));
        await held(checkpoint,true);
        check(await promoteCheckpoint(structuredClone({ref,prior:pinOf(prior),candidate:pinOf(checkpoint),ack}))===true);
        const active=snapshot(await readCheckpoint({...ref}));
        check(same(pinOf(active),pinOf(checkpoint))&&active.manifest===manifest);
        busy=false;
        return true;
      }catch{deny();}
    }});
  }
  // The durable lock is authoritative. The local handle also stays occupied
  // until promotion; a missing acknowledgement needs reconciliation.
  let busy=false;
  return Object.freeze({async inspectRenewal(input){
    check(!busy);
    busy=true;
    try{return await inspect(structuredClone(input));}catch{busy=false;deny();}
  }});
}
