import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createDomainGuard,createExclusionGuard,exclusionRpc} from './plan-exclusion-guard-v3.mjs';
import {verifyPlanFence} from './plan-fence-v3.mjs';
import {guardSession,openFenceSession} from './plan-fence-session-v3.mjs';
import {fixture,org,site} from './plan-d1-fixture.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_EXCLUSION_CLOSED'});
const nonce=()=>randomBytes(16).toString('hex');
const resources={
  control:['d1-ddl','postgres-ddl','cutover','membership-writers','review-writers'],
  ingress:['legacy-routes','legacy-jobs','live-readers-only'],
  storage:['r2-writers','kv-writers','signed-uploads','media-jobs'],
};
async function setup(t,domain='ingress',baseline=randomUUID(),start=true,journal=false){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const storage={
    sql:{exec(q,...args){const rows=db.prepare(q).all(...args);return {toArray:()=>rows};}},
    transactionSync(fn){
      db.exec('BEGIN IMMEDIATE');
      try{const r=fn();db.exec('COMMIT');return r;}
      catch(e){db.exec('ROLLBACK');throw e;}
    },
  };
  const names=journal?resources[domain].filter(k=>k!=='d1-ddl'):resources[domain],adapters=Object.fromEntries(names.map(k=>[k,randomUUID()]));
  const scope={org,site,domain},opts={...scope,adapters,...(journal?{journal:'independent-v1'}:{})};
  const env={PLAN_GUARD_SCOPE:JSON.stringify(opts)};
  const calls=[],writes=[],cfg={},active=new Map(),receipts=new Map();
  for(const name of names){
    const sample=q=>{
      calls.push(q);
      assert.equal(q.adapter,adapters[name]);
      assert.equal(q.resource,name);
      assert.equal(active.get(name),q.hold);
      const result={...q,inFlight:0,observed:Date.now(),protectedThrough:Date.now()+3600000,
        status:'held',release:'quarantine-and-drain'};
      return cfg.inspect?cfg.inspect(result):result;
    };
    env['GUARD_'+name.replaceAll('-','_').toUpperCase()]={
      applyWrite(q,body){
        assert(!active.has(name));
        assert.equal(q.resource,name);
        assert.equal(q.adapter,adapters[name]);
        writes.push({q,body});
        receipts.set(q.token,'committed');
        return cfg.write?cfg.write(q):{...q,outcome:'committed'};
      },
      resolveWrite:q=>cfg.resolve?cfg.resolve(q):{...q,outcome:receipts.get(q.token)},
      blockWrites(q){active.set(name,q.hold);return sample(q);},inspectBlock:sample,
    };
  }
  const call=(method,input)=>exclusionRpc(storage,env,method,input);
  if(start)await call('initialize',scope);
  const closeInput={...scope,baseline,protectedThrough:Date.now()+1800000};
  const close=()=>call('close',closeInput);
  const holdInput=hold=>({...scope,baseline,hold});
  const drain=hold=>call('drain',holdInput(hold));
  const quarantine=hold=>call('quarantine',holdInput(hold));
  const query=()=>({...scope,baseline,operation:'authorize',nonce:nonce(),challenge:nonce()});
  const attempt=()=>({...scope,resource:names[0],request:randomUUID(),body:'test-only'});
  return {storage,scope,env,cfg,db,calls,writes,attempt,call,closeInput,close,drain,quarantine,query,opts};
}

test('no state, missing or aliased bindings, config swaps and undeclared methods fail closed',async t=>{
  const x=await setup(t,'control',randomUUID(),false);
  await deny(x.call('forward',x.attempt()));
  await deny(x.call('inspectExclusion',x.query()));
  await deny(x.call('open',x.scope));
  await x.call('initialize',x.scope);
  await deny(x.call('initialize',x.scope));
  for(const patch of [{GUARD_D1_DDL:null},{GUARD_CUTOVER:x.env.GUARD_D1_DDL},
    {PLAN_GUARD_SCOPE:JSON.stringify({...x.opts,site:'different'})},
    {PLAN_GUARD_SCOPE:JSON.stringify({...x.opts,held:true})}]){
    await deny(exclusionRpc(x.storage,{...x.env,...patch},'forward',x.attempt()));
  }
  for(const patch of [{resource:'other'}, {domain:'ingress'},{site:'*'},{site:'elsewhere'},
    {request:'x'},{org:randomUUID()},{body:''},{adapter:randomUUID()},{body:'a'.repeat(32769)}])
    await deny(x.call('forward',{...x.attempt(),...patch}));
  assert.equal(x.writes.length,0);
});

test('one committed intent before I/O, restart, duplicate request and concurrent drain',async t=>{
  const x=await setup(t),deferred=Promise.withResolvers();
  x.cfg.write=q=>deferred.promise.then(()=>({...q,outcome:'committed'}));
  const a=x.attempt(),task=x.call('forward',a);
  assert.equal(x.writes.length,1);
  assert.equal(x.db.prepare("SELECT count(*) n FROM attempts WHERE outcome='pending'").get().n,1);
  await deny(x.call('forward',a));
  await deny(x.call('forward',{...x.attempt(),resource:'legacy-jobs'}));
  const {hold}=await x.close();
  assert.equal((await x.close()).hold,hold);
  await deny(x.drain(hold));
  await deny(x.call('forward',x.attempt()));
  await deny(x.call('inspectExclusion',x.query()));
  deferred.resolve();
  assert.deepEqual(await task,{request:a.request,outcome:'committed'});
  assert.equal((await x.drain(hold)).phase,'held');
  assert.equal(x.writes.length,1);
  assert.equal(x.calls.length,resources.ingress.length*2);
  assert.equal(JSON.stringify(x.db.prepare('SELECT * FROM attempts').all()).includes(a.body),false);
  await deny(x.call('forward',a));
  await deny(x.close());
});

test('uncertain writes stay blocked across retries, timeouts and expiry until a matching durable receipt',async t=>{
  const x=await setup(t,'storage'),a=x.attempt();
  x.cfg.write=()=>{throw Error('private backend error');};
  await deny(x.call('forward',a));
  const {body,...lookup}=a;
  await deny(x.call('forward',x.attempt()));
  const {hold}=await x.close();
  await deny(x.drain(hold));
  for(const patch of [{outcome:'missing'},{token:nonce()},{resource:'kv-writers'},
    {request:randomUUID()},{adapter:randomUUID()},{challenge:nonce()}]){
    x.cfg.resolve=q=>({...q,outcome:'declined',...patch});
    await deny(x.call('reconcile',lookup));
    await deny(x.drain(hold));
  }
  delete x.cfg.resolve;
  assert.deepEqual(await x.call('reconcile',lookup),{request:a.request,outcome:'committed'});
  assert.equal(x.writes.length,1);
  await deny(x.call('reconcile',lookup));
  await x.drain(hold);
  t.mock.timers.enable({apis:['Date'],now:x.closeInput.protectedThrough});
  await deny(x.call('inspectExclusion',x.query()));
  await deny(x.call('forward',x.attempt()));
  await deny(x.call('initialize',x.scope));
});

test('hold issuance requires actual resource shutdown, no signed work and fresh independent rechecks',async t=>{
  const x=await setup(t,'storage'),{hold}=await x.close();
  x.cfg.inspect=v=>v.resource==='signed-uploads'?{...v,inFlight:1}:v;
  await deny(x.drain(hold));
  await deny(x.call('inspectExclusion',x.query()));
  await deny(x.call('forward',x.attempt()));
  delete x.cfg.inspect;
  const {drainedAt}=await x.drain(hold);
  const first=await x.call('inspectExclusion',x.query());
  assert.equal(first.hold,hold);
  assert.equal(first.drainedAt,drainedAt);
  assert.deepEqual(first.resources,resources.storage);
  for(const delta of [{status:'released'},{inFlight:1},{release:'timed'},{hold:randomUUID()},
    {challenge:nonce()},{adapter:randomUUID()},{protectedThrough:Date.now()-1},{observed:Date.now()-60000},
    {secret:'rejected'},{baseline:randomUUID()},{org:randomUUID()},{domain:'ingress'}]){
    x.cfg.inspect=v=>v.resource==='media-jobs'?{...v,...delta}:v;
    await deny(x.call('inspectExclusion',x.query()));
  }
  x.cfg.inspect=()=>{throw Error('backend failure');};
  await deny(x.call('inspectExclusion',x.query()));
  delete x.cfg.inspect;
  assert.equal((await x.call('inspectExclusion',x.query())).hold,hold);
  assert.equal(new Set(x.calls.map(v=>v.challenge)).size,x.calls.length);
});

test('rollback quarantines during a live probe with no reopen, late proof or secret leakage',async t=>{
  const x=await setup(t,'control'),{hold}=await x.close();
  await x.drain(hold);
  const gate=Promise.withResolvers();
  x.cfg.inspect=async v=>{await gate.promise;return v;};
  const reading=x.call('inspectExclusion',x.query());
  await deny(x.quarantine(randomUUID()));
  await x.quarantine(hold);
  gate.resolve();
  await deny(reading);
  assert.equal((await x.quarantine(hold)).phase,'quarantined');
  await deny(x.call('forward',x.attempt()));
  await deny(x.call('initialize',x.scope));
  await deny(x.call('inspectExclusion',x.query()));
  await deny(x.call('close',{...x.closeInput,baseline:randomUUID()}));
  await deny(x.drain(hold));
});

test('the three SQLite gates satisfy the reader contract only when all domains have drained before seed',async t=>{
  const x=await fixture(t),{baseline}=x.opts.pilot;
  const holds={},login='isolated_probe',env={PLAN_DB:x.opts.db,PLAN_FENCE_PG:{connectionString:'postgres://fixture.invalid'}};
  const guards=[];
  const now=Date.now();
  t.mock.timers.enable({apis:['Date'],now:now-60000});
  for(const domain of Object.keys(resources)){
    const g=await setup(t,domain,baseline);
    const {hold}=await g.close();
    await g.drain(hold);
    holds[domain]=hold;
    guards.push([g,hold]);
    const api=createExclusionGuard(g.storage,g.env);
    env['PLAN_'+domain.toUpperCase()+'_GUARD']={inspectExclusion:q=>api.inspectExclusion(q),
      openInspection:()=>guardSession(class {},q=>api.inspectExclusion(q))};
  }
  t.mock.timers.tick(60000);
  class Pool {
    async connect(){
      return {async query(sql,params){
        if(sql.includes('private.plan_v3_d1_locked('))
          return {rows:[{backend:5,challenge:params[3],observed:String(Date.now())}]};
        return {command:sql};
      },release(){}};
    }
    async end(){}
  }
  env.PLAN_FENCE_SCOPE=JSON.stringify({org,site,baseline,login,holds});
  const query={org,site,baseline,operation:'authorize',nonce:nonce()};
  const proof=await verifyPlanFence(env,query,Pool);
  assert.equal(proof.sourceWritesFenced,true);
  assert.equal(proof.liveReadersOnly,true);
  const session=await openFenceSession({...env,PLAN_FENCE_SESSION:'rpc-session-v1'},Pool,class {});
  assert.equal((await session.verifyFence(query)).sourceWritesFenced,true);
  await guards[1][0].quarantine(guards[1][1]);
  await assert.rejects(session.verifyFence(query),{message:'PLAN_FENCE_CLOSED'});
  session[Symbol.dispose]();
  await assert.rejects(verifyPlanFence(env,query,Pool),{message:'PLAN_FENCE_CLOSED'});
});

async function domainSetup(t,domain){
  const x=await setup(t,domain,randomUUID(),false);
  const receipts=new Map(),history=[],cfg={},env={PLAN_GUARD_SCOPE:x.env.PLAN_GUARD_SCOPE};
  const names=resources[domain];
  for(const name of names){
    const epoch=randomUUID();
    env['GUARD_'+name.replaceAll('-','_').toUpperCase()]={
      takeOwnership(q){
        assert.equal(q.resource,name);
        assert.equal(q.adapter,x.opts.adapters[name]);
        return {...q,epoch,inFlight:cfg.block===name?1:0};
      },
      inspectOwnership(q){
        assert.equal(q.resource,name);
        assert.equal(q.epoch,epoch);
        return {...q,inFlight:cfg.block===name?1:0};
      },
      execute(q,body){
        assert.equal(q.resource,name);
        assert.equal(q.epoch,epoch);
        history.push({q,body});
        if(cfg.execute)return cfg.execute(q);
        receipts.set(q.token,{outcome:'committed',expires:null});
        return {...q,...receipts.get(q.token)};
      },
      resolve(q){
        assert.equal(q.epoch,epoch);
        if(cfg.resolve)return cfg.resolve(q);
        return {...q,...receipts.get(q.token)};
      }
    };
  }
  const restart=()=>createDomainGuard(x.storage,env);
  const g=restart();
  const open=async()=>{
    for(const resource of names)await g.enrollResource({...x.scope,resource});
    g.initialize(x.scope);
  };
  return {...x,g,open,restart,history,receipts,driver:cfg,bindings:env};
}
for(const [domain,names] of Object.entries(resources))for(const resource of names){
  test(resource+' rechecks its enforcing system on drain, resume and every read',async t=>{
    const x=await domainSetup(t,domain);
    const driver=x.bindings['GUARD_'+resource.replaceAll('-','_').toUpperCase()];
    const inspect=driver.inspectOwnership;
    delete driver.inspectOwnership;
    assert.throws(x.restart);
    driver.inspectOwnership=inspect;
    await x.open();
    const {hold}=x.g.close(x.closeInput),q={...x.scope,baseline:x.closeInput.baseline,hold};
    x.driver.block=resource;
    await assert.rejects(x.g.drain(q));
    delete x.driver.block;
    await x.g.drain(q);
    let last;
    driver.inspectOwnership=p=>last??=inspect(p);
    const after=x.restart();
    assert.equal((await after.inspectExclusion(x.query())).hold,hold);
    await assert.rejects(after.inspectExclusion(x.query()));
    driver.inspectOwnership=p=>({...inspect(p),epoch:randomUUID()});
    await assert.rejects(x.restart().inspectExclusion(x.query()));
    driver.inspectOwnership=()=>{throw Error('offline')};
    await assert.rejects(after.inspectExclusion(x.query()));
    driver.inspectOwnership=inspect;
    assert.equal((await after.inspectExclusion(x.query())).hold,hold);
  });
}
test('a parked legacy queue must revalidate its primary even after local enrollment and restart',async t=>{
  const x=await domainSetup(t,'ingress');
  await x.open();
  const {hold}=x.g.close(x.closeInput),q={...x.scope,baseline:x.closeInput.baseline,hold};
  x.driver.block='legacy-jobs';
  await assert.rejects(x.g.drain(q));
  delete x.driver.block;
  await x.g.drain(q);
  assert.equal((await x.g.inspectExclusion(x.query())).hold,hold);
  x.driver.block='legacy-jobs';
  await assert.rejects(x.restart().inspectExclusion(x.query()));
  delete x.driver.block;
  x.bindings.GUARD_LEGACY_JOBS.inspectOwnership=q=>({...q,epoch:randomUUID(),inFlight:0});
  await assert.rejects(x.g.inspectExclusion(x.query()));
});
test('producer custody is mandatory. A scoped writer cannot self-enroll, bypass, retry or change the epoch',async t=>{
  const x=await domainSetup(t,'control');
  assert.throws(()=>x.g.initialize(x.scope));
  x.driver.block='d1-ddl';
  await assert.rejects(x.g.enrollResource({...x.scope,resource:'d1-ddl'}));
  await assert.rejects(x.g.enrollResource({...x.scope,resource:'r2-writers'}));
  await assert.rejects(x.g.forward(x.attempt()));
  assert.throws(()=>x.g.close(x.closeInput));
  delete x.driver.block;
  await x.open();
  const a=x.attempt(),g=x.restart();
  assert.equal((await g.forward(a)).outcome,'committed');
  await assert.rejects(g.forward(a));
  await assert.rejects(g.enrollResource({...x.scope,resource:'d1-ddl'}));
  const {hold}=g.close(x.closeInput);
  await g.drain({...x.scope,baseline:x.closeInput.baseline,hold});
  await assert.rejects(g.forward(x.attempt()));
  const session=guardSession(class {},q=>g.inspectExclusion(q));
  assert.equal((await session.inspectExclusion(x.query())).hold,hold);
  g.quarantine({...x.scope,baseline:x.closeInput.baseline,hold});
  await assert.rejects(session.inspectExclusion(x.query()));
  session[Symbol.dispose]();
  await assert.rejects(session.inspectExclusion(x.query()));
  assert.equal(x.history.length,1);
});

test('a queued job and a signed upload survive restart. Expiration alone never acknowledges delivery',async t=>{
  const x=await domainSetup(t,'storage');
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await x.open();
  const expires=Date.now()+10000;
  x.driver.execute=q=>({...q,outcome:q.resource==='signed-uploads'?'issued':'queued',
    expires:q.resource==='signed-uploads'?expires:null});
  for(const resource of ['media-jobs','signed-uploads']){
    const result=await x.g.forward({...x.attempt(),resource});
    assert.equal(result.outcome,'committed');
  }
  const {hold}=x.g.close(x.closeInput);
  const q={...x.scope,baseline:x.closeInput.baseline,hold};
  const g=x.restart();
  await assert.rejects(g.drain(q));
  await assert.rejects(g.inspectExclusion(x.query()));
  x.receipts.set(x.history[0].q.token,{outcome:'committed',expires:null});
  await assert.rejects(g.drain(q));
  t.mock.timers.tick(10001);
  await assert.rejects(g.drain(q));
  await assert.rejects(g.forward(x.attempt()));
  x.receipts.set(x.history[1].q.token,{outcome:'committed',expires:null});
  await g.drain(q);
  assert.equal((await g.inspectExclusion(x.query())).hold,hold);
  assert.equal(x.history.length,2);
  assert.equal(x.db.prepare("SELECT count(*) n FROM r_media_jobs_effects WHERE state='committed'").get().n,1);
});
test('a dropped reply is resolved against the same effect with no redispatch or permissive fallback',async t=>{
  const x=await domainSetup(t,'ingress');
  await x.open();
  const a=x.attempt(),{body,...query}=a;
  x.driver.execute=q=>{
    x.receipts.set(q.token,{outcome:'committed',expires:null});
    throw Error('private');
  };
  await assert.rejects(x.g.forward(a),{message:'PLAN_RESOURCE_CLOSED'});
  const g=x.restart();
  const {hold}=g.close(x.closeInput);
  const q={...x.scope,baseline:x.closeInput.baseline,hold};
  await assert.rejects(g.drain(q));
  x.driver.resolve=p=>({...p,token:nonce(),outcome:'committed',expires:null});
  await assert.rejects(g.reconcile(query));
  await assert.rejects(g.drain(q));
  delete x.driver.resolve;
  assert.equal((await g.reconcile(query)).outcome,'committed');
  await g.drain(q);
  assert.equal(x.history.length,1);
  assert.equal((await g.inspectExclusion(x.query())).hold,hold);
});

test('explicit independent control still drains four producers and cannot be changed in place',async t=>{
  const x=await setup(t,'control',randomUUID(),true,true);
  const {hold}=await x.close();
  await x.drain(hold);
  const proof=await x.call('inspectExclusion',x.query());
  assert.deepEqual(proof.resources,['postgres-ddl','cutover','membership-writers','review-writers']);
  assert.equal(x.calls.length,12);
  await deny(exclusionRpc(x.storage,{...x.env,GUARD_D1_DDL:x.env.GUARD_CUTOVER},'inspectExclusion',x.query()));
  const old=await setup(t,'control',x.closeInput.baseline,false);
  await deny(exclusionRpc(x.storage,old.env,'inspectExclusion',x.query()));
});
