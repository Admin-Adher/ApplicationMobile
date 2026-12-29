import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {privateJournalClient,privateJournalEndpoint} from './plan-journal-channel-v3.mjs';
import {primaryJournalFence} from './plan-journal-fence-v3.mjs';
import {provision,nonce} from './plan-journal-intent-store-fixture.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const key=()=>nonce()+nonce();
const sha=s=>createHash('sha256').update(s).digest('hex');
const origin='https://controller-test-only.vercel.app';
async function setup(t){
  const x=await provision(t);
  const scope=x.settings.scope,{org,site,epoch:baseline}=scope;
  const config={scope,origin,digest:sha(origin),ingress:key(),writer:key(),fence:key()};
  const protection=nonce(),calls=[];
  const services={port:x.controller.port,projector:x.projector,
    fence:primaryJournalFence({scope:{org,site,baseline},readPool:x.settings.readPool,
      projectPool:x.options.projectPool,verifyIntent:x.controller.verifyIntent})};
  const serve=privateJournalEndpoint(config,services);
  const send=async(url,init)=>{
    assert.equal(url,origin+'/api/private/plan-journal-v3');
    assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
    assert.equal(init.headers['x-vercel-protection-bypass'],protection);
    assert.ok(!init.headers.authorization&&!init.headers.cookie);
    calls.push({url,init});
    return serve(new Request(url,init));
  };
  const make=(role,fn=send,patch={})=>privateJournalClient({
    role,scope,origin,digest:config.digest,key:config[role],protection,...patch},fn);
  return {...x,config,serve,calls,make,services,send,ingress:make('ingress'),writer:make('writer'),
    observer:make('fence')};
}
test('three separate callers bind a single intent, pending checks, publication and durable receipt',async t=>{
  const x=await setup(t);
  assert.deepEqual(Object.keys(x.ingress),['record','receipt']);
  assert.deepEqual(Object.keys(x.observer),['observe']);
  assert.deepEqual(Object.keys(x.writer),['approveTiming','confirmGeneration']);
  const receipt=await x.ingress.record(x.entry);
  assert.deepEqual(receipt,{...x.intent,state:'recorded',observedAt:receipt.observedAt});
  await deny(x.ingress.record(x.entry));
  const next=await x.prepare();
  const {org,site,epoch:baseline}=x.ref;
  const {generation,timing,result,...claim}=next;
  assert.deepEqual(await x.writer.approveTiming(claim),{...claim,timing});
  const proof=await x.observer.observe({org,site,baseline,operation:'mutate',nonce:nonce(),
    challenge:nonce(),active:null,grant:x.grant});
  assert.deepEqual(proof.head,x.flags.head);
  const ack=await x.writer.confirmGeneration(next);
  assert.equal(ack.generation,generation);
  const observed=await x.ingress.receipt({...x.ref,challenge:nonce()});
  assert.equal(observed.resultHash,sha(JSON.stringify(result)));
  assert.equal(observed.generation,generation);
  await deny(x.writer.confirmGeneration(next));
  assert.equal(x.flags.projects,1);assert.equal(x.flags.replays,1);
});
test('refuse substitution, another site or capability, oversize and aborted before dispatch',async t=>{
  const x=await setup(t);
  for(const patch of [{origin:'https://other.vercel.app'},{protection:''},{key:x.config.digest},
    {role:'admin'},{origin:'http://localhost',digest:sha('http://localhost')}]){
    assert.throws(()=>x.make('ingress',x.send,patch));
  }
  assert.throws(()=>privateJournalEndpoint({...x.config,fence:x.config.writer},x.services));
  await deny(x.ingress.record({...x.entry,org:randomUUID()}));
  await deny(x.ingress.record({...x.entry,inputJson:'a'.repeat(2060001)}));
  await deny(x.ingress.record(x.entry,AbortSignal.abort()));
  assert.equal(x.calls.length,0);
  await deny(x.make('ingress',x.send,{key:x.config.writer}).record(x.entry));
  assert.equal(x.sql.prepare('select count(*) n from private_records').get().n,0);
});
test('reject altered envelope or application credentials before dispatch',async t=>{
  const x=await setup(t);
  let sample;
  await deny(x.make('ingress',async(url,init)=>{sample={url,init};return new Response(null,{status:503});}).record(x.entry));
  const {url,init}=sample;
  const req=(headers={},body=init.body,link=url)=>new Request(link,{...init,headers:{...init.headers,...headers},body});
  for(const request of [req({'x-bt-call':'receipt'}),req({'x-bt-nonce':nonce()}),
    req({'x-bt-at':String(Date.now()-10000)}),req({authorization:'Bearer fixture'}),req({cookie:'a=b'}),
    req({'content-encoding':'gzip'}),req({},init.body+' '),req({},init.body,url+'?more=1')]){
    const res=await x.serve(request);
    assert.equal(res.status,404);assert.equal(res.body,null);
  }
  assert.equal(x.sql.prepare('select count(*) n from private_records').get().n,0);
});
test('lost or forged acknowledgment cannot grant permission or trigger an automatic retry',async t=>{
  const x=await setup(t);
  const client=x.make('ingress',async(url,init)=>{
    const original=await x.send(url,init);
    assert.equal(original.status,200);
    const data=await original.json();
    return new Response(JSON.stringify({...data,observedAt:data.observedAt+1}),{headers:original.headers});
  });
  await deny(client.record(x.entry));
  assert.equal(x.calls.length,1);
  await deny(x.ingress.record(x.entry));
  assert.equal(x.sql.prepare('select count(*) n from private_records').get().n,1);
});

test('fail closed on incomplete, conflicting or misplaced capability bindings',async t=>{
  const {configuredJournalPort,attachJournalPort}=await import('./plan-journal-channel-v3.mjs');
  const x=await setup(t);
  const {scope}=x.config;
  const env={PLAN_CHANNEL_ROLE:'ingress',PLAN_CHANNEL_ORIGIN:origin,PLAN_CHANNEL_PIN:sha(origin),
    PLAN_CHANNEL_KEY:x.config.ingress,PLAN_CHANNEL_PROTECTION:nonce(),PLAN_JOURNAL_MODE:'independent-v1',
    PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(scope)};
  assert.equal(configuredJournalPort({},'ingress'),undefined);
  assert.throws(()=>configuredJournalPort(env,'writer'));
  for(const name of Object.keys(env)){
    const missing={...env};delete missing[name];
    assert.throws(()=>configuredJournalPort(missing,'ingress'));
  }
  for(const patch of [{PLAN_INTENT_PG:'stub'},{PLAN_JOURNAL_PROJECT_PG:'stub'},
    {BUILDTRACK_PLAN_COMMAND_SECRET:env.PLAN_CHANNEL_KEY},{PLAN_CHANNEL_MORE:'no'}]){
    assert.throws(()=>configuredJournalPort({...env,...patch},'ingress'));
  }
  const link=async(url,init)=>x.serve(new Request(url,init));
  assert.equal((await configuredJournalPort(env,'ingress',link).record(x.entry)).state,'recorded');
  const pin={org:scope.org,site:scope.site,baseline:scope.epoch};
  const command={...env,PLAN_CHANNEL_ROLE:'writer',PLAN_CHANNEL_KEY:x.config.writer,PLAN_COMMAND_PILOT:JSON.stringify(pin)};
  const guard={...env,PLAN_CHANNEL_ROLE:'fence',PLAN_CHANNEL_KEY:x.config.fence,
    PLAN_FENCE_SCOPE:JSON.stringify({...pin,journal:'independent-v1'})};
  const writer=attachJournalPort(command,'writer',link);
  assert.throws(()=>attachJournalPort(writer,'writer',link));
  assert.deepEqual(Object.keys(writer.PLAN_JOURNAL_PROJECTION),['approveTiming','confirmGeneration']);
  assert.deepEqual(Object.keys(attachJournalPort(guard,'fence',link).PLAN_JOURNAL_FENCE),['observe']);
});
