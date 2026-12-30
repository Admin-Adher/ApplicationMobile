// The D1 owner is not a trusted attestor. Keep the eleven other resource
// holds, and require a second, independent proof for the precise phase.
// Never label this as a D1 schema lock. A failed check cannot select legacy.
import {inspectPendingRenewal,validateRenewal} from './plan-journal-renew-control-v3.mjs';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_FENCE_CLOSED');};
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s);
const revision=r=>typeof r==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(r)&&BigInt(r)<=9223372036854775807n;
const keys=(o,list)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===list.length&&
  list.every(k=>Object.hasOwn(o,k));
const grantKeys=['org','site','epoch','actor','operation','kind','expectedRevision','requestHash','nonce'];
const kinds=['create','edit','delete','status','annotatePlan','applyProgress'];
const validGrant=(p,c)=>keys(p,grantKeys)&&p.org===c.org&&p.site===c.site&&p.epoch===c.baseline&&
  uuid(p.actor)&&uuid(p.operation)&&kinds.includes(p.kind)&&revision(p.expectedRevision)&&
  BigInt(p.expectedRevision)<9223372036854775807n&&hex(p.requestHash,64)&&hex(p.nonce,32);

function validate(q){
  check(keys(q,['org','site','baseline','operation','nonce','challenge','active','grant'])&&
    uuid(q.org)&&id(q.site)&&uuid(q.baseline)&&hex(q.nonce,32)&&hex(q.challenge,32));
  if(q.operation==='authorize')check(uuid(q.active)&&q.grant===null);
  else if(q.grant?.kind==='renewCompact'){
    check(q.operation==='publish'&&q.active===null);
    validateRenewal(q.grant,{org:q.org,site:q.site,epoch:q.baseline});
  }else check(['mutate','publish'].includes(q.operation)&&q.active===null&&validGrant(q.grant,q));
}
function head(q,p){
  check(keys(p,['org','site','epoch','revision','generation','digest'])&&p.org===q.org&&p.site===q.site&&
    p.epoch===q.baseline&&revision(p.revision)&&uuid(p.generation)&&hex(p.digest,64));
  if(q.operation==='authorize')check(p.generation===q.active);
  else {
    check(p.revision===q.grant.expectedRevision);
    if(q.grant.kind==='renewCompact')check(p.generation===q.grant.previous&&p.digest===q.grant.priorDigest);
  }
  return p;
}

// Private verifier only. current reads the primary with a fresh challenge.
// pending must match every field of the frozen intent, including its nonce,
// against the primary. No pending state can certify an ordinary read.
export function createJournalFenceWitness({scope,current,pending}){
  const pin=Object.freeze(structuredClone(scope));
  check(keys(pin,['org','site','baseline'])&&uuid(pin.org)&&id(pin.site)&&uuid(pin.baseline)&&
    typeof current==='function'&&typeof pending==='function');
  return Object.freeze({async observe(input){
    const q=structuredClone(input);
    validate(q);
    check(q.org===pin.org&&q.site===pin.site&&q.baseline===pin.baseline);
    const start=Date.now();
    const r=await (q.operation==='authorize'?current:pending)(structuredClone(q));
    check(keys(r,['head','grant','challenge','observedAt'])&&r.challenge===q.challenge&&same(r.grant,q.grant)&&
      Number.isSafeInteger(r.observedAt)&&r.observedAt>=start-2000&&r.observedAt<=Date.now()+2000&&
      Date.now()>=start&&Date.now()-start<3000);
    return {...q,head:head(q,r.head),observed:r.observedAt};
  }});
}
export async function independentFence(binding,claim,active,grant){
  const start=Date.now();
  const q={...claim,active:claim.operation==='authorize'?active:null,grant,challenge:randomBytes(16).toString('hex')};
  validate(q);
  const proof=await binding.observe(structuredClone(q));
  check(keys(proof,[...Object.keys(q),'head','observed'])&&
    same(proof,{...q,head:proof.head,observed:proof.observed})&&Number.isSafeInteger(proof.observed)&&
    proof.observed>=start-2000&&proof.observed<=Date.now()+2000&&Date.now()>=start&&Date.now()-start<3500);
  return structuredClone(head(q,proof.head));
}
export function fenceKind(proof,mode){
  return mode===undefined?proof?.ddlFenced===true&&!Object.hasOwn(proof,'journalFenced'):
    mode==='independent-v1'&&proof?.journalFenced===true&&!Object.hasOwn(proof,'ddlFenced');
}

// Both pools belong to the separate private verifier, never to the D1
// command service. The projection connection only observes a pending grant;
// it cannot turn this particular call into an approval.
export function primaryJournalFence({scope,readPool,projectPool,verifyIntent,renewal}){
  check(readPool!==projectPool&&[readPool?.query,projectPool?.query,verifyIntent].every(f=>typeof f==='function'));
  async function one(pool,sql,params){
    const r=await pool.query(sql,params);
    check(r?.command==='SELECT'&&r.rowCount===1&&r.rows?.length===1&&keys(r.rows[0],['proof']));
    return r.rows[0].proof;
  }
  return createJournalFenceWitness({scope,async current(q){
    const {observedAt,challenge,...p}=await one(readPool,
      'select plan_journal_api_v3.plan_v3_journal_read($1::uuid,$2::text,$3::text) as proof',
      [q.org,q.site,q.challenge]);
    return {head:p,grant:null,challenge,observedAt};
  },async pending(q){
    const a=q.grant;
    if(a.kind==='renewCompact'){
      check(renewal==='journal-v1');
      return await inspectPendingRenewal(projectPool,{org:q.org,site:q.site,epoch:q.baseline},a,q.challenge);
    }
    const r=await one(projectPool,`select plan_journal_api_v3.plan_v3_journal_project(
      $1::uuid,$2::text,$3::uuid,$4::text,$5::uuid,$6::text,$7::text,$8::bigint,$9::text,NULL::uuid,$10::text) as proof`,
      [q.org,q.site,q.baseline,a.operation,a.actor,a.kind,a.requestHash,a.expectedRevision,a.nonce,'inspect-v1:'+q.challenge]);
    check(keys(r,['grant','previous','priorDigest','challenge','observedAt'])&&same(r.grant,a)&&
      r.challenge===q.challenge);
    const p=head(q,{org:q.org,site:q.site,epoch:q.baseline,revision:a.expectedRevision,
      generation:r.previous,digest:r.priorDigest});
    check(await verifyIntent(structuredClone({grant:a,head:p}))===true);
    return {head:p,grant:a,challenge:r.challenge,observedAt:r.observedAt};
  }});
}
