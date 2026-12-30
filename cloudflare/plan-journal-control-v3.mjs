// The D1 writer can request one grant. It cannot certify the state it wrote.
// Only the separate verifier receives a connection with the projection grant.
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {journalTiming} from './plan-journal-time-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';

const check=v=>{if(!v)throw Error('PLAN_JOURNAL_CLOSED');};
const keys=(v,k)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===k.length&&
  k.every(n=>Object.hasOwn(v,n));
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const nonce=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const rev=v=>typeof v==='string'&&/^(0|[1-9]\d{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const kinds=new Set(['create','edit','delete','status','annotatePlan','applyProgress']);
const next=revision=>String(BigInt(revision)+1n);
const headFields=['org','site','epoch','revision','generation','digest','challenge','observedAt'];
const fields=['org','site','epoch','operation','actor','kind','requestHash','expectedRevision','nonce'];
const sqlArgs='$1::uuid,$2::text,$3::uuid,$4::text,$5::uuid,$6::text,$7::text,$8::bigint,$9::text';
const read='select plan_journal_api_v3.plan_v3_journal_read($1::uuid,$2::text,$3::text) as proof';
const authorize='select plan_journal_api_v3.plan_v3_journal_authorize('+sqlArgs+') as proof';
const project='select plan_journal_api_v3.plan_v3_journal_project('+sqlArgs+',$10::uuid,$11::text) as proof';
const args=q=>fields.map(k=>q[k]);
const pin=({org,site,baseline})=>{
  check(uuid(org)&&id(site)&&uuid(baseline));
  return Object.freeze({org,site,epoch:baseline});
};
const grant=(q,scope)=>keys(q,fields)&&q.org===scope.org&&q.site===scope.site&&q.epoch===scope.epoch&&
  uuid(q.operation)&&uuid(q.actor)&&kinds.has(q.kind)&&hash(q.requestHash)&&rev(q.expectedRevision)&&
  rev(next(q.expectedRevision))&&nonce(q.nonce);
export function checkJournalClaim(pilot,claim){
  const scope=pin(pilot);
  check(keys(claim,['grant','previous','priorDigest'])&&grant(claim.grant,scope)&&
    uuid(claim.previous)&&claim.previous!==scope.epoch&&hash(claim.priorDigest));
}
function receipt(q,generation=null,digest=null){
  return {...q,revision:next(q.expectedRevision),state:generation?'projected':'pending',generation,digest};
}

// Always issue a single autocommit statement on the named primary. Losing
// its acknowledgement is ambiguous. No transaction retry or automatic unlock.
async function one(pool,statement,params){
  const r=await pool.query(statement,params);
  check(r?.command==='SELECT'&&r.rowCount===1&&r.rows?.length===1&&keys(r.rows[0],['proof']));
  return r.rows[0].proof;
}
async function current(pool,scope,generation){
  const challenge=randomBytes(16).toString('hex'),start=Date.now();
  const head=await one(pool,read,[scope.org,scope.site,challenge]);
  const now=Date.now();
  check(keys(head,headFields)&&head.challenge===challenge&&head.org===scope.org&&head.site===scope.site&&
    head.epoch===scope.epoch&&head.generation===generation&&uuid(generation)&&hash(head.digest)&&rev(head.revision)&&
    Number.isSafeInteger(head.observedAt)&&now>=start&&now-start<=5000&&
    head.observedAt>=start-2000&&head.observedAt<=now+2000);
  return head;
}

export function commandDigest(scope,actor,kind,input){
  // Bind the exact validated wire operation. Changing the actor, command,
  // target, version or payload necessarily changes this commitment.
  check(uuid(scope.org)&&id(scope.site)&&uuid(scope.epoch)&&uuid(actor)&&kinds.has(kind)&&uuid(input.operation));
  return createHash('sha256').update(JSON.stringify([1,scope.org,scope.site,scope.epoch,actor,kind,input])).digest('hex');
}
export function createJournalControl({pilot,readPool,authorizePool,projection,onReserved}){
  const scope=pin(pilot),timed=pilot.journal==='independent-v1';
  check(!timed||typeof projection?.approveTiming==='function');
  check(readPool!==authorizePool&&typeof readPool?.query==='function'&&typeof authorizePool?.query==='function'&&
    typeof projection?.confirmGeneration==='function');
  return Object.freeze({async reserve({actor,kind,input,generation}){
    const requestHash=commandDigest(scope,actor,kind,input),operation=input.operation;
    const head=await current(readPool,scope,generation);
    const q=Object.freeze({...scope,operation,actor,kind,requestHash,expectedRevision:head.revision,
      nonce:randomBytes(16).toString('hex')});
    check(grant(q,scope));
    const pending=await one(authorizePool,authorize,args(q));
    check(same(pending,receipt(q)));
    if(onReserved!==undefined)onReserved(q);
    const claim=Object.freeze({grant:q,previous:generation,priorDigest:head.digest});
    let timing;
    if(timed){
      const approval=structuredClone(await projection.approveTiming(claim));
      timing=journalTiming(approval?.timing,true);
      check(same(approval,{...claim,timing}));
    }
    let spent=false;
    // The operator may reconcile a missing acknowledgment separately. An
    // untrusted D1 result is never passed through as the accepted digest.
    return Object.freeze({timing,async confirm(nextGeneration,outcome){
      check(!spent&&uuid(nextGeneration)&&nextGeneration!==generation);
      spent=true;
      if(timed)journalTiming(timing);
      const result=await projection.confirmGeneration({...claim,generation:nextGeneration,
        ...(timed?{timing,result:structuredClone(outcome)}:{})});
      check(hash(result?.digest)&&same(result,receipt(q,nextGeneration,result.digest)));
      const after=await current(readPool,scope,nextGeneration);
      check(after.revision===result.revision&&after.digest===result.digest);
      if(timed)journalTiming(timing);
    }});
  }});
}

// Runs outside the writer. inspectTransition must independently derive the
// approved intent and both roots, including every relevant actor's view,
// from the trusted starting checkpoint and the observed transition.
export function createJournalProjector({pilot,projectPool,inspectTransition,publishManifest}){
  const scope=pin(pilot);
  check(typeof projectPool?.query==='function'&&typeof inspectTransition==='function');
  return Object.freeze({async confirmGeneration(input){
    const request=structuredClone(input);
    check(keys(request,['grant','previous','priorDigest','generation']));
    const {grant:q,previous,priorDigest,generation}=request;
    check(grant(q,scope)&&uuid(previous)&&uuid(generation)&&generation!==previous&&hash(priorDigest));
    const proof=await inspectTransition(Object.freeze({...scope,operation:q.operation,generation}));
    check(hash(proof?.digest)&&same(proof,{...scope,operation:q.operation,actor:q.actor,kind:q.kind,
      requestHash:q.requestHash,expectedRevision:q.expectedRevision,previous,priorDigest,generation,digest:proof.digest}));
    const expected=receipt(q,generation,proof.digest);
    if(publishManifest!==undefined)check(await publishManifest(Object.freeze({...proof}))===true);
    check(same(await one(projectPool,project,[...args(q),generation,expected.digest]),expected));
    return expected;
  }});
}
