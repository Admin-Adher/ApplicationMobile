// Private ingress / verifier only. Never bind this object or its key to
// the D1 writer. Inject distinct capabilities, not the whole controller.
// storage.transaction(fn, signal) commits durably and serializably before
// resolving. Its transaction exposes get(key) -> string|null, count(prefix)
// -> integer and create(key,value) -> true (insert only). No expiry, deletes
// or overwrites. Reserve physical space for all four records per admitted ID.
import {createCipheriv,createDecipheriv,createHash,KeyObject,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {commandDigest} from './plan-journal-control-v3.mjs';
import {createPrimaryVerifiedPlanProjector} from './plan-journal-transition-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const safe=fn=>async(...args)=>{try{return await fn(...args);}catch{deny();}};
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&
  ks.every(k=>Object.hasOwn(v,k));
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[0-9a-f]+$/.test(v);
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const rev=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<9223372036854775807n;
const scopeKeys=['org','site','epoch'],refKeys=[...scopeKeys,'operation'];
const fields=[...refKeys,'actor','kind','requestHash','expectedRevision','previous','priorDigest','intentNonce'];
const budget={create:65536,edit:65536,status:65536,delete:4096,annotatePlan:65536,applyProgress:1024000};
const refOf=({org,site,epoch,operation})=>({org,site,epoch,operation});
const prior=i=>({org:i.org,site:i.site,epoch:i.epoch,revision:i.expectedRevision,generation:i.previous,digest:i.priorDigest});
const grant=(i,nonce)=>({...refOf(i),actor:i.actor,kind:i.kind,requestHash:i.requestHash,
  expectedRevision:i.expectedRevision,nonce});
const limit=phase=>phase==='intent'?1048576:8192;
const deadline=(timing,now=Date.now())=>check(Number.isSafeInteger(timing.businessAt)&&
  Number.isSafeInteger(timing.validUntil)&&timing.businessAt<=now&&timing.validUntil>now&&
  timing.validUntil>timing.businessAt&&timing.validUntil-timing.businessAt<=300000);

// Even a non-cooperative storage driver cannot hold the request open.
// Cancellation never proves absence of a commit and never triggers retry.
async function bounded(signal,ms,work){
  check(signal===undefined||signal instanceof AbortSignal);
  const local=AbortSignal.timeout(ms),active=signal?AbortSignal.any([signal,local]):local;
  active.throwIfAborted();
  let stop;
  const cancelled=new Promise((_,reject)=>{
    stop=()=>reject(Error('PLAN_JOURNAL_CLOSED'));
    active.addEventListener('abort',stop,{once:true});
  });
  try{
    const value=await Promise.race([work(active),cancelled]);
    active.throwIfAborted();
    return value;
  }finally{active.removeEventListener('abort',stop);}
}

// Bind tenant, epoch, operation and record type as authenticated data. The
// backing store sees an opaque ID and sizes, never the replay body or result.
function codec(key){
  check(key instanceof KeyObject&&key.type==='secret'&&key.symmetricKeySize===32);
  return function(ref,phase){
    const aad=Buffer.from(JSON.stringify(['bt-plan-intent-v1',ref.org,ref.site,ref.epoch,ref.operation,phase]));
    const name=phase+':'+sha(ref.operation),max=limit(phase);
    function seal(value){
      const raw=Buffer.from(JSON.stringify(value));
      check(raw.length<=max);
      const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv,{authTagLength:16});
      c.setAAD(aad);
      return Buffer.concat([iv,c.update(raw),c.final(),c.getAuthTag()]).toString('base64');
    }
    function open(value){
      check(typeof value==='string'&&value.length<=4*Math.ceil((max+28)/3));
      const data=Buffer.from(value,'base64');
      check(data.length>28&&data.length<=max+28&&data.toString('base64')===value);
      const c=createDecipheriv('aes-256-gcm',key,data.subarray(0,12),{authTagLength:16});
      c.setAAD(aad);c.setAuthTag(data.subarray(-16));
      const raw=Buffer.concat([c.update(data.subarray(12,-16)),c.final()]).toString('utf8');
      const body=JSON.parse(raw);
      check(JSON.stringify(body)===raw);
      return body;
    }
    return {name,seal,open};
  };
}

export function createPlanIntentStore({scope,key,storage,readPool,maxOperations,ttlMs=300000}){
  const pin=Object.freeze(structuredClone(scope));
  const encode=codec(key);
  check(exact(pin,scopeKeys)&&uid(pin.org)&&id(pin.site)&&uid(pin.epoch)&&
    Number.isSafeInteger(ttlMs)&&ttlMs>0&&ttlMs<=300000&&
    Number.isSafeInteger(maxOperations)&&maxOperations>0&&maxOperations<=100000&&
    typeof storage?.transaction==='function'&&!storage.withSession&&!storage.prepare&&
    typeof readPool?.query==='function'&&readPool!==storage);
  const scopeRef=x=>{
    check(exact(x,refKeys)&&uid(x.operation)&&same(x,{...pin,operation:x.operation}));
    return Object.freeze({...x});
  };
  const transact=(work,signal)=>bounded(signal,1800,active=>storage.transaction(work,active));
  async function load(ref,phase,signal){
    const {name,open}=encode(ref,phase);
    return open(await transact(tx=>tx.get(name),signal));
  }
  async function append(ref,phase,value,signal){
    const {name,seal,open}=encode(ref,phase);
    await transact(async tx=>{
      const existing=await tx.get(name);
      if(existing!==null){
        // Internal phases may resume an identical receipt. Never issue two
        // dispatch permits, even for an identical authenticated request.
        check(phase!=='intent'&&same(open(existing),value));
        return;
      }
      if(phase==='intent'){
        const count=await tx.count('intent:');
        check(Number.isSafeInteger(count)&&count>=0&&count<maxOperations);
      }
      check(await tx.create(name,seal(value))===true);
    },signal);
    check(same(await load(ref,phase,signal),value));
  }
  async function primary(head,signal){
    signal?.throwIfAborted();
    const challenge=randomBytes(16).toString('hex'),start=Date.now();
    const r=await bounded(signal,1100,()=>readPool.query({text:`SELECT plan_journal_api_v3.plan_v3_journal_read(
      $1::uuid,$2::text,$3::text) AS proof WHERE NOT pg_is_in_recovery()
      AND current_setting('transaction_read_only')='off'
      AND current_setting('transaction_isolation')='read committed'`,
      values:[pin.org,pin.site,challenge],query_timeout:1000}));
    const now=Date.now(),observedAt=r?.rows?.[0]?.proof?.observedAt;
    check(r?.command==='SELECT'&&r.rowCount===1&&same(r.rows,[{proof:{...head,challenge,observedAt}}])&&
      now>=start&&now-start<=1100&&Number.isSafeInteger(observedAt)&&observedAt>=start-1500&&observedAt<=now+1500);
    signal?.throwIfAborted();
    return observedAt;
  }
  function validate(intent,input){
    check(exact(intent,fields)&&uid(intent.actor)&&uid(intent.previous)&&intent.previous!==pin.epoch&&
      rev(intent.expectedRevision)&&hex(intent.priorDigest,64)&&hex(intent.intentNonce,32)&&
      typeof intent.kind==='string'&&Object.hasOwn(budget,intent.kind)&&
      input&&Object.getPrototypeOf(input)===Object.prototype&&input.operation===intent.operation&&
      Buffer.byteLength(JSON.stringify(input))<=budget[intent.kind]&&
      commandDigest(pin,intent.actor,intent.kind,input)===intent.requestHash);
    return scopeRef(refOf(intent));
  }
  const record=safe(async(entry,signal)=>{
    check(exact(entry,[...fields,'inputJson'])&&typeof entry.inputJson==='string'&&
      Buffer.byteLength(entry.inputJson)<=1024000);
    const {inputJson,...intent}=entry,input=JSON.parse(inputJson);
    check(inputJson===JSON.stringify(input));
    const ref=validate(intent,input),businessAt=await primary(prior(intent),signal);
    const timing={businessAt,validUntil:businessAt+ttlMs};
    deadline(timing);
    await append(ref,'intent',{intent,input,timing},signal);
    deadline(timing);
    return {...intent,state:'recorded',observedAt:Date.now()};
  });
  async function admitted(ref,signal){
    const row=await load(ref,'intent',signal);
    check(same(validate(row.intent,row.input),ref));
    const link=sha(JSON.stringify([row.intent,row.timing]));
    return {...row,link};
  }
  const command=timed=>safe(async key=>{
    const ref=scopeRef(key),{intent:{actor,kind},input,timing}=await admitted(ref);
    deadline(timing);
    return JSON.stringify({actor,kind,input,...(timed?{timing}:{})});
  });
  const readCommand=command(false),readTimedCommand=command(true);
  // Only call after the existing primary fence has inspected the SQL grant.
  // The SQL nonce and the independent ingress nonce have different owners.
  const verifyIntent=safe(async proof=>{
    const {grant:g,head}=structuredClone(proof),ref=scopeRef(refOf(g));
    const {intent,timing,link}=await admitted(ref);
    deadline(timing);
    check(hex(g.nonce,32)&&same(g,grant(intent,g.nonce))&&same(head,prior(intent)));
    await append(ref,'grant',{link,nonce:g.nonce});
    deadline(timing);
    return true;
  });
  async function bound(ref,signal){
    const row=await admitted(ref,signal),g=await load(ref,'grant',signal);
    check(hex(g.nonce,32)&&g.link===row.link);
    return {...row,grant:grant(row.intent,g.nonce)};
  }
  // Recover a lost SQL or store acknowledgement only against the exact
  // live head. Never replay a mutation or a projection during recovery.
  const recover=safe(async(key,signal)=>{
    const ref=scopeRef(key),{intent,grant:g,link}=await bound(ref,signal);
    const stage=await load(ref,'stage',signal);
    const {head,resultJson}=stage;
    check(stage.link===link&&stage.nonce===g.nonce&&head.org===pin.org&&head.site===pin.site&&
      head.epoch===pin.epoch&&head.revision===String(BigInt(intent.expectedRevision)+1n)&&
      uid(head.generation)&&head.generation!==intent.previous&&head.generation!==pin.epoch&&hex(head.digest,64)&&
      typeof resultJson==='string'&&JSON.stringify(JSON.parse(resultJson))===resultJson);
    const ack={...g,revision:head.revision,generation:head.generation,digest:head.digest,state:'projected'};
    const receipt={ack,link,resultHash:sha(resultJson)};
    await primary(head,signal);
    await append(ref,'receipt',receipt,signal);
    return {intent,ack,resultHash:receipt.resultHash};
  });
  const receipt=safe(async(query,signal)=>{
    check(exact(query,[...refKeys,'challenge'])&&hex(query.challenge,32));
    const {challenge,...ref}=query;
    const {intent,ack:{generation,revision,digest},resultHash}=await recover(ref,signal);
    check(challenge!==intent.intentNonce);
    return {...intent,state:'projected',challenge,generation,revision,digest,resultHash,observedAt:Date.now()};
  });
  function projector({pilot,db,projectPool,replay,verifyHeld}){
    check(projectPool!==readPool&&db!==storage&&typeof replay==='function'&&typeof verifyHeld==='function'&&
      pilot.org===pin.org&&pilot.site===pin.site&&pilot.baseline===pin.epoch);
    const admission=createPrimaryVerifiedPlanProjector({pilot,db,projectPool,readCommand,readTimedCommand,replay,verifyHeld});
    const approveTiming=safe(async input=>{
      const claim=structuredClone(input),ref=scopeRef(refOf(claim.grant));
      const proof=await admission.approveTiming(claim);
      const {intent,timing}=await admitted(ref);
      check(same(proof,{...claim,timing})&&claim.previous===intent.previous&&claim.priorDigest===intent.priorDigest);
      await verifyIntent({grant:claim.grant,head:prior(intent)});
      return proof;
    });
    return Object.freeze({approveTiming,confirmGeneration:safe(async input=>{
      const request=structuredClone(input),ref=scopeRef(refOf(request.grant));
      const row=await bound(ref);
      check(same(row.grant,request.grant)&&request.previous===row.intent.previous&&
        request.priorDigest===row.intent.priorDigest);
      deadline(row.timing);
      let resultJson;
      const verifier=createPrimaryVerifiedPlanProjector({pilot,db,projectPool,readCommand,readTimedCommand,
        async replay(event){
          const output=await replay(event);
          check(output?.result&&Object.getPrototypeOf(output.result)===Object.prototype&&
            typeof output.result.status==='string');
          resultJson=JSON.stringify(output.result);
          check(Buffer.byteLength(resultJson)<=3072&&same(JSON.parse(resultJson),output.result)&&
            (request.result===undefined||JSON.stringify(request.result)===resultJson));
          return output;
        },
        async verifyHeld(head){
          deadline(row.timing);
          check(await verifyHeld(head)===true);
          if(resultJson!==undefined){
            check(head.generation===request.generation&&head.revision===String(BigInt(row.intent.expectedRevision)+1n));
            await append(ref,'stage',{link:row.link,nonce:row.grant.nonce,head,resultJson});
          }
          deadline(row.timing);
          return true;
        }});
      const ack=await verifier.confirmGeneration(request);
      check(same((await recover(ref)).ack,ack));
      return ack;
    })});
  }
  return Object.freeze({port:Object.freeze({record,receipt}),readCommand,readTimedCommand,verifyIntent,projector,recover});
}
