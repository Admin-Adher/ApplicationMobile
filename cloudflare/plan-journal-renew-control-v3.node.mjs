import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {privateJournalClient,privateJournalEndpoint} from './plan-journal-channel-v3.mjs';
import {primaryJournalFence} from './plan-journal-fence-v3.mjs';
import {createRenewalControl,createRenewalProjector,validateRenewal,renewalDigest} from './plan-journal-renew-control-v3.mjs';
const token=()=>randomBytes(32).toString('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
const row=proof=>({command:'SELECT',rowCount:1,rows:[{proof}]});
const reject=async()=>{throw Error('wrong capability');};
function setup(){
  const scope={org:randomUUID(),site:'fixture',epoch:randomUUID()};
  const pilot={org:scope.org,site:scope.site,baseline:scope.epoch};
  const origin='https://controller-test-only.vercel.app',digest=sha(origin);
  const channel={scope,origin,digest,ingress:token(),writer:token(),fence:token(),renewal:'journal-v1'};
  const s={head:{...scope,revision:'0',generation:randomUUID(),digest:token()},calls:0,opened:0,promoted:0};
  const readPool={async query(_,inputs){assert.ok(!s.pending);return row({...s.head,challenge:inputs[2],observedAt:Date.now()});}};
  const authorizePool={async query(sql,v){
    assert.match(sql,/journal_renew_authorize/);assert.ok(!s.pending);
    const [org,site,epoch,operation,requestHash,expectedRevision,nonce,previous,priorDigest,previousUntil,businessAt,validUntil]=v;
    s.pending={org,site,epoch,operation,kind:'renewCompact',requestHash,expectedRevision,nonce,previous,priorDigest,previousUntil,businessAt,validUntil};
    return row({...s.pending,state:'pending',revision:'1',generation:null,digest:null});
  }};
  const projectPool={async query(sql,v){
    assert.match(sql,/journal_renew_project/);
    const grant=s.pending;assert.ok(grant);
    if(v[12]===null){
      s.calls++;
      return row({grant,previous:grant.previous,priorDigest:grant.priorDigest,challenge:v[13].slice(11),
        observedAt:Date.now(),...s.extra});
    }
    s.head={...scope,generation:v[12],digest:v[13],revision:'1'};s.pending=null;
    return row({...grant,generation:v[12],digest:v[13],revision:'1',state:'projected'});
  }};
  const fence=primaryJournalFence({scope:pilot,readPool,projectPool,renewal:channel.renewal,verifyIntent:reject});
  const technical=createRenewalProjector({pilot,readPool,projectPool,async inspectRenewal({grant,generation}){
    s.opened++;assert.deepEqual(grant,s.pending);
    const manifest=JSON.stringify(['bt-plan-views-v1',scope.org,scope.site,scope.epoch,'1',generation,[[token(),token()]]]);
    const head={...scope,generation,digest:sha(manifest),revision:'1'};
    if(s.onStage)s.onStage();
    return {head,manifest,async promote(ack){assert.deepEqual(s.head,head);assert.equal(ack.digest,head.digest);s.promoted++;return true;}};
  }});
  const routes={port:{record:reject,receipt:reject},projector:{...technical,approveTiming:reject,confirmGeneration:reject},fence};
  const serve=privateJournalEndpoint(channel,routes);
  const client=(role,renewal,send=serve)=>privateJournalClient({scope,origin,digest,key:channel[role],protection:token(),role,renewal},
    (url,init)=>send(new Request(url,init)));
  const projection=client('writer',channel.renewal);
  const control=createRenewalControl({pilot,readPool,authorizePool,projection,onReserved:g=>{s.grant=g;}});
  const reserve=()=>control.reserve({generation:s.head.generation,previousUntil:Date.now()+60000,validUntil:Date.now()+250000});
  return {s,scope,reserve,projection,channel,client,routes,pilot};
}
test('only an opted-in writer can renew, with two pending checks, primary readback and one private promotion',async()=>{
  const {s,scope,reserve,client,pilot,channel}=setup();
  assert.equal(client('writer').confirmRenewal,undefined);
  assert.equal(client('ingress',channel.renewal).confirmRenewal,undefined);
  const ticket=await reserve();
  const claims={...pilot,nonce:token().slice(0,32),challenge:token().slice(0,32),grant:ticket.grant,active:null};
  const witness=client('fence',channel.renewal);
  await assert.rejects(witness.observe({...claims,operation:'mutate'}));
  const p=await witness.observe({...claims,operation:'publish'});
  assert.deepEqual(p.head,s.head);
  const next=randomUUID();
  await ticket.confirm(next);await assert.rejects(ticket.confirm(next));
  assert.equal(s.head.generation,next);assert.equal(s.calls,3);assert.equal(s.opened,1);
  assert.equal(s.promoted,1);assert.equal(s.head.epoch,scope.epoch);
});
test('stale grants, collisions, altered scope and missing channel configuration cannot certify a view',async()=>{
  const {scope,reserve,projection,client,channel,routes,s}=setup();
  const {grant:g}=await reserve();
  for(const delta of [{actor:randomUUID()},{operation:g.previous},{operation:g.epoch},{previousUntil:Date.now()-1},
      {kind:'edit'},{previousUntil:g.businessAt+80001},{validUntil:g.businessAt+300001},{expectedRevision:'01'},{org:randomUUID()}]){
    const p={...g,...delta};p.requestHash=renewalDigest(p);assert.throws(()=>validateRenewal(p,scope));
  }
  for(const generation of [g.epoch,g.operation,g.previous])await assert.rejects(projection.confirmRenewal({grant:g,generation}));
  const disabled=privateJournalEndpoint({...channel,renewal:undefined},routes);
  await assert.rejects(client('writer',channel.renewal,disabled).confirmRenewal({grant:g,generation:randomUUID()}));
  assert.equal(s.opened,0);assert.equal(s.promoted,0);
});
test('a change during replay blocks confirmation, promotion and retries',async()=>{
  const {reserve,s}=setup(),ticket=await reserve();
  s.onStage=()=>{s.extra={previous:randomUUID()};};
  const next=randomUUID();
  await assert.rejects(ticket.confirm(next));await assert.rejects(ticket.confirm(next));
  assert.equal(s.calls,2);assert.equal(s.opened,1);assert.equal(s.promoted,0);assert.ok(s.pending);
});
