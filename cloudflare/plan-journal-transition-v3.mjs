// Private verifier only. No HTTP entry point or fallback to the writer.
// readTimedCommand retrieves the original authenticated command from independent
// ingress. replay must run against a separate, locked checkpoint with its
// own authorized reducer inputs, timestamps, deadlines and media inventory.
// A missing command or unverifiable transition leaves the reservation pending.
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {journalTiming} from './plan-journal-time-v3.mjs';
import {commandDigest,checkJournalClaim} from './plan-journal-control-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {createVerifiedPlanProjector} from './plan-journal-publish-v3.mjs';
import {syncSelection} from './plan-journal-sync-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const sha=s=>createHash('sha256').update(s).digest('hex');
const query=`SELECT plan_journal_api_v3.plan_v3_journal_project(
    $1::uuid,$2::text,$3::uuid,$4::text,$5::uuid,$6::text,$7::text,$8::bigint,$9::text,NULL::uuid,$10::text) AS proof
  WHERE NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off'
    AND current_setting('transaction_isolation')='read committed'`;

// Compare the exact receipt including the nonce BEFORE staging. A mismatch
// after staging leaves only an inert row, never a new primary receipt.
async function inspect(pool,{org,site,epoch,operation},claim){
  const challenge=randomBytes(16).toString('hex'),start=Date.now();
  const {actor,kind,requestHash,expectedRevision,nonce}=claim.grant;
  const r=await pool.query(query,[org,site,epoch,operation,actor,kind,requestHash,expectedRevision,nonce,
    'inspect-v1:'+challenge]);
  const now=Date.now(),observedAt=r?.rows?.[0]?.proof?.observedAt;
  check(r?.command==='SELECT'&&r.rowCount===1&&Number.isSafeInteger(observedAt)&&
    same(r.rows,[{proof:{...claim,challenge,observedAt}}])&&now>=start&&now-start<=5000&&
    observedAt>=start-2000&&observedAt<=now+2000);
}

// A named mutation cannot change the approved audience, catalog or
// permission to fetch a PDF. Photo contents may change inside actor views.
function checkpoint(scope,actors,prior,output){
  const {priorManifest,views}=output;
  check(typeof priorManifest==='string'&&Buffer.byteLength(priorManifest)<=1048576&&
    sha(priorManifest)===prior.digest);
  const old=JSON.parse(priorManifest);
  check(Array.isArray(old)&&same(old.slice(0,-1),['bt-plan-views-v1',prior.org,prior.site,
    prior.epoch,prior.revision,prior.generation])&&JSON.stringify(old)===priorManifest);
  const photos=[];
  function* collect(){
    for(const entry of views){
      const view=structuredClone(entry);
      check(actors.has(view.query.actor));
      if(view.query.photos===true)photos.push(view);
      yield view;
    }
  }
  const candidate=buildPlanJournalManifest(scope,collect());
  const keys=JSON.parse(candidate.manifest).at(-1).map(pair=>pair[0]);
  check(same(keys,old.at(-1).map(pair=>pair[0])));
  const covered=new Set(keys);
  for(const actor of actors)for(const kind of ['reserves','site_plans'])
    check(covered.has(syncSelection(scope,{actor,org:scope.org,site:scope.site,kind})));
  return {...candidate,photoViews:photos};
}

export function createPrimaryVerifiedPlanProjector({pilot,db,projectPool,readTimedCommand,replay,verifyHeld}){
  const pinned=structuredClone(pilot);
  const {org,site,baseline:epoch,admissions}=pinned;
  check(uid(org)&&id(site)&&uid(epoch)&&pinned.enabled===true&&pinned.dataStore==='d1'&&
    pinned.syncLists===true&&pinned.journal==='independent-v1'&&Array.isArray(admissions)&&
    admissions.length>0&&admissions.every(x=>uid(x.actor))&&
    [readTimedCommand,replay,verifyHeld,projectPool?.query,db?.withSession].every(f=>typeof f==='function'));
  const actors=new Set(admissions.map(x=>x.actor));
  check(actors.size===admissions.length);

  // Both phases independently read the immutable ingress record and primary
  // reservation. The writer never selects the instant, duration or input.
  async function approved(claim,admission){
    checkJournalClaim(pinned,claim);
    const {grant:{nonce,...intent},previous,priorDigest}=claim;
    const {operation}=intent;
    check(uid(operation)&&uid(previous)&&actors.has(intent.actor));
    const ref=Object.freeze({org,site,epoch,operation});
    await inspect(projectPool,ref,claim);
    const prior=Object.freeze({org,site,epoch,revision:intent.expectedRevision,
      generation:previous,digest:priorDigest});
    check(await verifyHeld(prior)===true);
    const wire=await readTimedCommand(ref);
    check(typeof wire==='string'&&Buffer.byteLength(wire)<=1048576);
    const {actor,kind,input,timing:raw}=JSON.parse(wire);
    const timing=journalTiming(raw,admission);
    check(JSON.stringify({actor,kind,input,timing})===wire&&actor===intent.actor&&kind===intent.kind&&
      input.operation===operation&&commandDigest(ref,actor,kind,input)===intent.requestHash);
    return {ref,prior,intent,timing,input};
  }

  return Object.freeze({
    async approveTiming(input){
      try{
        const claim=structuredClone(input);
        const {timing}=await approved(claim,true);
        return Object.freeze({...claim,timing});
      }catch{deny();}
    },
    async confirmGeneration(input){
      try{
        const {timing:raw,result,...request}=structuredClone(input);
        const timing=journalTiming(raw);
        const {generation,...claim}=request;
        check(uid(generation)&&generation!==epoch&&result&&Object.getPrototypeOf(result)===Object.prototype);
        let ref;
        const verifier=createVerifiedPlanProjector({pilot:pinned,db,projectPool,ceiling:timing.validUntil,
          async deriveTransition(){
            const command=await approved(claim,false);
            check(same(timing,command.timing));
            ref=command.ref;
            const {prior,intent}=command;
            const output=await replay(Object.freeze({...ref,generation,actor:intent.actor,
              kind:intent.kind,input:command.input,timing}));
            journalTiming(timing);
            check(same(output.result,result));
            const scope={org,site,epoch,revision:String(BigInt(prior.revision)+1n),generation};
            return {intent:{...intent,previous:prior.generation,priorDigest:prior.digest,generation},
              checkpoint:checkpoint(scope,actors,prior,output)};
          },
          async verifyHeld(head){
            check(await verifyHeld(head)===true);
            await inspect(projectPool,ref,claim);
            journalTiming(timing);
            return true;
          }});
        return await verifier.confirmGeneration(request);
      }catch{deny();}
    }});
}
