import assert from 'node:assert/strict';
import {generateKeySync,createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {actor,org,site,req,create} from './plan-d1-fixture.mjs';
import {createPlanIntentStore} from './plan-journal-intent-store-v3.mjs';
import {privateStore,nonce,result} from './plan-journal-intent-store-fixture.mjs';
import {commandDigest,createJournalControl} from './plan-journal-control-v3.mjs';
import {createIsolatedPlanProjector} from './plan-journal-replay-v3.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {createJournalPhotoRegistry} from './plan-journal-photo-v3.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
const pin=({head,sourceGeneration,imageDigest})=>({head,sourceGeneration,imageDigest});
const active=x=>x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;

export function checkpointOf(source,prior){
  const image=source.sql.serialize();
  return {...prior,sourceGeneration:active(source),image,imageDigest:sha(image)};
}

// Synthetic private checkpoint repository. Immutable pending rows never
// replace the accepted image until both the store and the primary agree.
export function setupReplay(t,fixture,connections){
  const {source,target,pilot,scope,prior}=fixture;
  const state={current:checkpointOf(source,prior),staged:new Map(),promoted:0,opened:0,held:true,
    pending:null,primary:prior.head,sqlWrites:0};
  const {storage}=privateStore(t);
  const reader=connections?.reader??{async query(query,args){
    if(state.pending)throw Error('PENDING');
    const challenge=(args??query.values).at(-1);
    return result({...state.primary,challenge,observedAt:Date.now()});
  }};
  const writer=connections?.writer??{async query(_,args){
    const [org,site,epoch,operation,actor,kind,requestHash,expectedRevision,nonce]=args;
    assert.equal(state.pending,null);
    assert.equal(expectedRevision,state.primary.revision);
    const grant={org,site,epoch,operation,actor,kind,requestHash,expectedRevision,nonce};
    state.pending={grant,previous:state.primary.generation,priorDigest:state.primary.digest};
    return result({...grant,state:'pending',revision:String(BigInt(expectedRevision)+1n),generation:null,digest:null});
  }};
  const projectPool=connections?.projector??{async query(query,args){
    const {grant}=state.pending;
    if(query.includes('NULL::uuid')){
      const challenge=args.at(-1).slice('inspect-v1:'.length);
      return result({...state.pending,challenge,observedAt:Date.now()});
    }
    const {head}=state.staged.get(grant.operation);
    assert.deepEqual(args.slice(-2),[head.generation,head.digest]);
    state.sqlWrites++;
    state.primary=head;state.pending=null;
    if(state.lostSql)throw Error('ACK_LOST');
    return result({...grant,...head,state:'projected'});
  }};
  const intentStore=createPlanIntentStore({scope,key:generateKeySync('aes',{length:256}),
    storage,readPool:reader,maxOperations:10,ttlMs:90000});
  const rows=[[sha('test-sheet'),sha('synthetic'),32,'c'.repeat(32),true]];
  const photoRegistry=createJournalPhotoRegistry({rows,scopePin:sha(JSON.stringify(rows)),
    account:'a'.repeat(32),bucket:'test-pictures',plans:'test-plans'});
  const {auth,pool,publicationDirectory,readPreparedV2,verifyExternalFence}=source.opts;
  const options={pilot,db:target.opts.db,projectPool,intentStore,
    source:{auth,pool,publicationDirectory,readPreparedV2,verifyExternalFence},
    photoRegistry,async readPhotoEvidence(){
      return {heads:new Map(),inventory:{assets:[],links:[],expected:{links:0,assets:0,photos:0}}};
    },
    async sessionFor(key){
      assert.equal(key.actor,actor);
      state.opened++;
      return state.badSession?new Request('https://invalid.invalid',{method:'POST'}):req;
    },
    async readCheckpoint(){return state.read?.(state.current)??state.current;},
    async readStagedCheckpoint({operation}){
      const staged=state.staged.get(operation);
      return state.damaged?{...staged,image:new Uint8Array([0])}:staged;
    },
    async verifyHeld({ref,prior,candidate}){
      return state.held&&same(prior,pin(state.current))&&
        (!candidate||same(candidate,pin(state.staged.get(ref.operation))));
    },
    async stageCheckpoint({ref,prior,checkpoint}){
      assert.deepEqual(prior,pin(state.current));
      assert.ok(!state.staged.has(ref.operation));
      state.staged.set(ref.operation,checkpoint);
      if(state.revoke)state.held=false;
      return true;
    },
    async promoteCheckpoint({ref,prior,candidate,ack}){
      const staged=state.staged.get(ref.operation);
      assert.deepEqual(candidate,pin(staged));
      assert.deepEqual(prior,pin(state.current));
      assert.equal(ack.digest,staged.head.digest);
      assert.equal(ack.state,'projected');
      state.promoted++;
      state.current=staged;
      return true;
    }};
  const projection=createIsolatedPlanProjector(options);
  const journal=createJournalControl({pilot,readPool:reader,authorizePool:writer,projection});
  const service=createPlanService({...target.opts,pilot,journal});
  async function send(input,kind='create',method='createReserve'){
    const {head}=state.current;
    const ref={...scope,operation:input.operation};
    const requestHash=commandDigest(scope,actor,kind,input);
    const entry={...ref,actor,kind,requestHash,expectedRevision:head.revision,
      previous:head.generation,priorDigest:head.digest,intentNonce:nonce(),inputJson:JSON.stringify(input)};
    await intentStore.port.record(entry);
    const outcome=await service.commands[method](req,input,actor);
    assert.equal(outcome.refresh,'published');
    const proof=await intentStore.port.receipt({...ref,challenge:nonce()});
    assert.equal(proof.digest,state.current.head.digest);
    assert.equal(proof.generation,active(target));
    assert.equal(proof.resultHash,sha(JSON.stringify(outcome.result)));
    return outcome.result;
  }
  return {state,send,options,target,source,intentStore};
}

export async function exercisePrivateReplay(t,fixture,connections){
  const x=setupReplay(t,fixture,connections);
  const initial=x.state.current;
  const input={...create,operation:randomUUID(),reserve:'real-cross'};
  const outcome=await x.send(input);
  assert.equal(outcome.status,'ok');assert.equal(x.state.promoted,1);
  assert.notEqual(x.state.current.imageDigest,initial.imageDigest);
  assert.equal(sha(x.source.sql.serialize()),initial.imageDigest);
  assert.equal(x.state.current.head.revision,String(BigInt(initial.head.revision)+1n));
  assert.equal(x.state.current.head.generation,active(x.target));
}
