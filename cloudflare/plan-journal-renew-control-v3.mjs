// A technical reservation has no user identity and cannot carry a user operation.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
const check=ok=>{if(!ok)throw Error('PLAN_JOURNAL_CLOSED');};
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const nonce=()=>randomBytes(16).toString('hex');
const validRev=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const fields=['org','site','epoch','operation','requestHash','expectedRevision','nonce','previous','priorDigest',
  'previousUntil','businessAt','validUntil'];
const args=grant=>fields.map(k=>grant[k]);
const headKeys=['org','site','epoch','generation','revision','digest'];
const signature='$1::uuid,$2::text,$3::uuid,$4::uuid,$5::text,$6::bigint,$7::text,$8::uuid,$9::text,$10::bigint,$11::bigint,$12::bigint';
const reserveSQL='select plan_journal_api_v3.plan_v3_journal_renew_authorize('+signature+') as proof';
const projectSQL='select plan_journal_api_v3.plan_v3_journal_renew_project('+signature+',$13::uuid,$14::text) as proof';
const readSQL='select plan_journal_api_v3.plan_v3_journal_read($1::uuid,$2::text,$3::text) as proof';
const pin=p=>Object.freeze({org:p.org,site:p.site,epoch:p.baseline});
const sameScope=(p,s)=>uid(s.org)&&id(s.site)&&uid(s.epoch)&&p.org===s.org&&p.site===s.site&&p.epoch===s.epoch;
const next=g=>String(BigInt(g.expectedRevision)+1n);
const receipt=(g,generation=null,digest=null)=>({...g,revision:next(g),state:generation?'projected':'pending',generation,digest});
export function renewalDigest(g){
  return createHash('sha256').update(JSON.stringify(['bt-renew-1',g.org,g.site,g.epoch,g.operation,
    g.expectedRevision,g.nonce,g.previous,g.priorDigest,g.previousUntil,g.businessAt,g.validUntil])).digest('hex');
}
export function validateRenewal(g,scope){
  const now=Date.now();
  check(exact(g,[...fields,'kind'])&&g.kind==='renewCompact'&&sameScope(g,scope)&&uid(g.operation)&&
    validRev(g.expectedRevision)&&validRev(next(g))&&typeof g.nonce==='string'&&/^[0-9a-f]{32}$/.test(g.nonce)&&
    uid(g.previous)&&g.previous!==g.epoch&&![g.previous,g.epoch].includes(g.operation)&&hash(g.priorDigest)&&
    [g.previousUntil,g.businessAt,g.validUntil].every(Number.isSafeInteger)&&g.businessAt<=now&&
    now<g.previousUntil&&g.previousUntil-g.businessAt<=80000&&g.validUntil>g.previousUntil&&
    g.validUntil-g.businessAt<=300000&&g.requestHash===renewalDigest(g));
  return true;
}
async function one(pool,text,params){
  const res=await pool.query(text,params);
  check(res?.command==='SELECT'&&res.rowCount===1&&res.rows?.length===1&&exact(res.rows[0],['proof']));
  return res.rows[0].proof;
}
function fresh(start,at){
  const now=Date.now();
  check(Number.isSafeInteger(at)&&now>=start&&now-start<3000&&at>=start-1500&&at<=now+1500);
}
async function head(pool,scope){
  const start=Date.now(),challenge=nonce();
  const proof=await one(pool,readSQL,[scope.org,scope.site,challenge]);
  check(exact(proof,[...headKeys,'challenge','observedAt'])&&proof.challenge===challenge&&sameScope(proof,scope)&&
    validRev(proof.revision)&&hash(proof.digest)&&uid(proof.generation)&&proof.generation!==scope.epoch);
  fresh(start,proof.observedAt);
  return Object.fromEntries(headKeys.map(k=>[k,proof[k]]));
}
export async function inspectPendingRenewal(projectPool,scope,grant,challenge=nonce()){
  const g=structuredClone(grant);
  validateRenewal(g,scope);
  check(typeof challenge==='string'&&/^[0-9a-f]{32}$/.test(challenge));
  const start=Date.now();
  const p=await one(projectPool,projectSQL,[...args(g),null,'inspect-v1:'+challenge]);
  check(same(p,{grant:g,previous:g.previous,priorDigest:g.priorDigest,challenge,observedAt:p?.observedAt}));
  fresh(start,p.observedAt);
  validateRenewal(g,scope);
  return {head:{org:g.org,site:g.site,epoch:g.epoch,revision:g.expectedRevision,generation:g.previous,digest:g.priorDigest},
    grant:g,challenge,observedAt:p.observedAt};
}
export function createRenewalControl({pilot,readPool,authorizePool,projection,onReserved}){
  const scope=pin(pilot);
  check(readPool!==authorizePool&&[readPool?.query,authorizePool?.query,projection?.confirmRenewal,onReserved]
    .every(f=>typeof f==='function'));
  return Object.freeze({async reserve({generation,previousUntil,validUntil}){
    const prior=await head(readPool,scope);
    check(prior.generation===generation);
    const draft={...scope,operation:randomUUID(),kind:'renewCompact',expectedRevision:prior.revision,
      nonce:nonce(),previous:generation,priorDigest:prior.digest,previousUntil,businessAt:Date.now(),validUntil};
    const grant=Object.freeze({...draft,requestHash:renewalDigest(draft)});
    validateRenewal(grant,scope);
    check(same(await one(authorizePool,reserveSQL,args(grant)),receipt(grant)));
    validateRenewal(grant,scope);
    await onReserved(grant);
    let spent=false;
    const timing=Object.freeze({businessAt:grant.businessAt,validUntil});
    return Object.freeze({grant,timing,async confirm(newGeneration){
      check(!spent&&uid(newGeneration)&&![grant.epoch,generation,grant.operation].includes(newGeneration));
      spent=true;
      validateRenewal(grant,scope);
      const ack=await projection.confirmRenewal({grant,generation:newGeneration});
      check(hash(ack?.digest)&&same(ack,receipt(grant,newGeneration,ack.digest)));
      check(same(await head(readPool,scope),{...scope,generation:newGeneration,revision:next(grant),digest:ack.digest}));
      check(Date.now()<validUntil);
      return ack;
    }});
  }});
}
export function createRenewalProjector({pilot,projectPool,readPool,inspectRenewal}){
  const scope=pin(pilot);
  check(projectPool!==readPool&&[readPool?.query,projectPool?.query,inspectRenewal].every(f=>typeof f==='function'));
  let busy=false;
  return Object.freeze({async confirmRenewal(input){
    check(!busy&&exact(input,['grant','generation']));
    busy=true;
    try{
      const {grant:g,generation}=structuredClone(input);
      validateRenewal(g,scope);
      check(uid(generation)&&![g.epoch,g.previous,g.operation].includes(generation));
      await inspectPendingRenewal(projectPool,scope,g);
      const candidate=await inspectRenewal({grant:structuredClone(g),generation});
      const {digest}=candidate.head;
      const expected={...scope,generation,revision:next(g),digest};
      check(same(candidate.head,expected)&&hash(digest)&&typeof candidate.promote==='function'&&
        typeof candidate.manifest==='string'&&Buffer.byteLength(candidate.manifest)<=1048576&&
        createHash('sha256').update(candidate.manifest).digest('hex')===digest);
      await inspectPendingRenewal(projectPool,scope,g);
      const ack=await one(projectPool,projectSQL,[...args(g),generation,digest]);
      check(same(ack,receipt(g,generation,digest))&&same(await head(readPool,scope),expected));
      check(await candidate.promote(structuredClone(ack))===true&&Date.now()<g.validUntil);
      return ack;
    }finally{busy=false;}
  }});
}
