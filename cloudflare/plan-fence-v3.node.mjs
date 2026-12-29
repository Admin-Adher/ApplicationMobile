import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {fixture,org,site,req,create} from './plan-d1-fixture.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {verifyPlanFence} from './plan-fence-v3.mjs';
import {withFenceSession,openFenceSession,guardSession} from './plan-fence-session-v3.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_FENCE_CLOSED'});
const names=['PLAN_CONTROL_GUARD','PLAN_INGRESS_GUARD','PLAN_STORAGE_GUARD'];
const resources={
  control:['d1-ddl','postgres-ddl','cutover','membership-writers','review-writers'],
  ingress:['legacy-routes','legacy-jobs','live-readers-only'],
  storage:['r2-writers','kv-writers','signed-uploads','media-jobs'],
};
async function setup(t) {
  const x=await fixture(t);
  const {baseline}=x.opts.pilot;
  const claim={org,site,baseline,operation:'authorize',nonce:randomBytes(16).toString('hex')};
  const holds={control:randomUUID(),ingress:randomUUID(),storage:randomUUID()};
  const scope={org,site,baseline,login:'isolated_probe',holds};
  const env={PLAN_DB:x.opts.db,PLAN_FENCE_SCOPE:JSON.stringify(scope),
    PLAN_FENCE_PG:{connectionString:'postgres://fixture.invalid'}};
  const log=[],mode={},start=Date.now();
  for(const [i,domain] of Object.keys(holds).entries()){
    env[names[i]]={async inspectExclusion(q) {
      assert.equal(q.domain,domain);
      log.push(q);
      const answer={...q,observed:Date.now(),hold:holds[domain],status:'held',release:'quarantine-and-drain',
        resources:resources[domain],drainedAt:start-60000,protectedThrough:start+3600000,inFlight:0};
      return mode.guard?mode.guard(answer):answer;
    }};
  }
  class Pool {
    async connect(){
      return {async query(sql,params){
        log.push(sql);
        if(sql.includes('private.plan_v3_d1_locked(')){
          assert.deepEqual(params.slice(0,3),[org,site,baseline]);
          assert.equal(params[4],scope.login);
          const row={backend:11,challenge:params[3],observed:String(Date.now())};
          return {rows:mode.pg?mode.pg(row):[row]};
        }
        if(sql==='COMMIT'&&mode.ambiguous)throw Error('private database details');
        return {command:sql};
      },release(discard){log.push({discard});}};
    }
    async end(){log.push('end');mode.afterEnd?.();}
  }
  const verify=(c=claim,bindings=env)=>verifyPlanFence(bindings,c,Pool);
  const service=createPlanService({...x.opts,verifyExternalFence:verify});
  return {...x,env,claim,mode,log,verify,scope,Pool,cmd:service.commands};
}

function sessionBindings(x){
  const lifecycle={starts:0,ends:0};
  const env={...x.env,PLAN_FENCE_SESSION:'rpc-session-v1'};
  class Target {}
  for(const name of names){
    env[name]={openInspection(){
      lifecycle.starts++;
      const stub=guardSession(Target,q=>x.env[name].inspectExclusion(q));
      const dispose=stub[Symbol.dispose].bind(stub);
      stub[Symbol.dispose]=()=>{lifecycle.ends++;dispose();};
      return stub;
    }};
  }
  const command={PLAN_FENCE_SESSION:env.PLAN_FENCE_SESSION,PLAN_FENCE:{
    openSession(){lifecycle.starts++;return openFenceSession(env,x.Pool,Target);}
  }};
  return {env,command,lifecycle};
}

test('one RPC session uses four service openings but still probes every source twice for every step',async t=>{
  const x=await setup(t),{command,lifecycle}=sessionBindings(x);
  let retained;
  await withFenceSession(command,async scoped=>{
    retained=scoped.PLAN_FENCE;
    const service=createPlanService({...x.opts,verifyExternalFence:claim=>retained.verifyFence(claim)});
    assert.equal((await service.commands.createReserve(req,create)).refresh,'published');
    assert.deepEqual(lifecycle,{starts:4,ends:0});
  });
  const calls=x.log.filter(v=>v.domain);
  const transactions=x.log.filter(v=>typeof v==='string'&&v.startsWith('BEGIN')).length;
  assert.ok(transactions>=10);
  assert.equal(calls.length,transactions*6);
  assert.equal(new Set(calls.map(c=>c.challenge)).size,calls.length);
  assert.deepEqual(lifecycle,{starts:4,ends:3});
  await deny(retained.verifyFence(x.claim));
  assert.equal((await x.open()).visible.pins.length,1);
});

test('an idle handler opens no session, and loss of a live hold permanently closes an active one',async t=>{
  const x=await setup(t),{command,lifecycle}=sessionBindings(x);
  await withFenceSession(command,async()=>42);
  assert.equal(lifecycle.starts,0);
  await withFenceSession(command,async scoped=>{
    const verify=()=>scoped.PLAN_FENCE.verifyFence(x.claim);
    await verify();
    x.mode.guard=r=>r.domain==='storage'?{...r,inFlight:1}:r;
    await deny(verify());
    delete x.mode.guard;
    await deny(verify());
  });
  assert.deepEqual(lifecycle,{starts:4,ends:3});
});

test('partial session setup disposes earlier inspectors and never retries through legacy bindings',async t=>{
  const x=await setup(t),{env,command,lifecycle}=sessionBindings(x);
  env.PLAN_STORAGE_GUARD={openInspection:()=>{throw Error('private data');}};
  const run=c=>withFenceSession(c,scoped=>scoped.PLAN_FENCE.verifyFence(x.claim));
  await deny(run({...command,PLAN_FENCE_SESSION:'bad'}));
  await deny(run(command));
  assert.deepEqual(lifecycle,{starts:3,ends:2});
  assert.deepEqual(x.log,[]);
  assert.equal(await withFenceSession(x.env,async arg=>arg===x.env),true);
});

test('online verification checks each independent hold twice while the primary transaction is open',async t=>{
  const {claim,verify,log}=await setup(t);
  const proof=await verify();
  for(const [k,v] of Object.entries(claim))assert.equal(proof[k],v);
  assert.ok(proof.validUntil>Date.now()&&proof.validUntil<=Date.now()+300000);
  for(const f of ['ddlFenced','legacyRoutesFenced','sourceWritesFenced','mediaWritersFenced',
    'membershipsFenced','reviewsFenced','liveReadersOnly'])assert.equal(proof[f],true);
  assert.match(log[0],/^BEGIN .*READ WRITE/);
  const probes=log.filter(x=>x.domain);
  assert.equal(new Set(probes.map(p=>p.challenge)).size,6);
  assert.deepEqual(log.slice(-3),['COMMIT',{discard:false},'end']);
});

test('missing bindings, fake switches, aliases and foreign claims fail before contacting the primary',async t=>{
  const {claim,verify,log,env,scope}=await setup(t);
  for(const key of [...names,'PLAN_FENCE_PG','PLAN_DB','PLAN_FENCE_SCOPE'])
    await deny(verify(claim,{...env,[key]:true}));
  await deny(verify(claim,{...env,PLAN_STORAGE_GUARD:env.PLAN_CONTROL_GUARD}));
  await deny(verify(claim,{...env,PLAN_FENCE_SCOPE:JSON.stringify({...scope,ddlFenced:true})}));
  for(const delta of [{org:randomUUID()},{site:'*'},{baseline:randomUUID()},{operation:'release'},
    {nonce:'old'},{sourceWritesFenced:true}])await deny(verify({...claim,...delta}));
  assert.deepEqual(log,[]);
});

test('a stale, changed, incomplete or expired exclusion or a lost commit never issues proof',async t=>{
  const {verify,mode,log}=await setup(t);
  for(const drift of [{challenge:'old'},{observed:Date.now()-60000},{hold:randomUUID()},{status:'released'},
    {release:'timeout'},{resources:[]},{drainedAt:Date.now()+1000},{protectedThrough:Date.now()+10},
    {inFlight:1},{nonce:'wrong'},{site:'other'},{liveReadersOnly:true}]){
    let n=0;
    mode.guard=p=>p.domain==='storage'&&++n===2?{...p,...drift}:p;
    await deny(verify());
    assert.deepEqual(log.slice(-3),['ROLLBACK',{discard:true},'end']);
  }
  mode.guard=()=>{throw Error('private external details');};
  await deny(verify());
  delete mode.guard;
  for(const change of [()=>[],r=>[r,r],r=>[{...r,backend:12}],r=>[{...r,challenge:'stale'}]]){
    let n=0;
    mode.pg=r=>++n===2?change(r):[r];
    await deny(verify());
  }
  delete mode.pg;
  mode.ambiguous=true;
  await deny(verify());
});

test('only the exact held D1 owner can mutate or publish, and a release during verification is detected',async t=>{
  const {verify,claim,mode,sql}=await setup(t);
  await deny(verify({...claim,operation:'mutate'}));
  await deny(verify({...claim,operation:'publish'}));
  sql.prepare("INSERT INTO bt_plan_writers(nonce,org,site,operation,d1_baseline) VALUES (?,?,?,'publish',?)")
    .run(claim.nonce,org,site,claim.baseline);
  await deny(verify());
  await deny(verify({...claim,operation:'mutate'}));
  await deny(verify({...claim,operation:'publish',nonce:'f'.repeat(32)}));
  await verify({...claim,operation:'publish'});
  mode.guard=r=>{
    if(r.domain==='storage')sql.prepare("UPDATE bt_plan_writers SET status='uncertain' WHERE status='held'").run();
    return r;
  };
  await deny(verify({...claim,operation:'publish'}));
  await deny(verify());
});

test('the real D1 writer can commit, refresh, reauthorize and quarantine after an interlock loss',async t=>{
  const x=await setup(t);
  assert.equal((await x.cmd.createReserve(req,create)).refresh,'published');
  assert.equal((await x.open()).visible.pins.length,1);
  await x.verify();
  x.mode.guard=r=>r.operation==='mutate'?{...r,status:'released'}:r;
  await deny(x.cmd.createReserve(req,create));
  assert.equal(await x.open(),null);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE status='uncertain'").get().n,1);
});

test('an otherwise valid replacement hold, replayed observation or delayed teardown is rejected',async t=>{
  const {verify,mode}=await setup(t);
  let first;
  mode.guard=r=>{
    if(r.domain!=='control')return r;
    if(!first){first=r;return r;}
    return {...r,protectedThrough:r.protectedThrough+60000};
  };
  await deny(verify());
  first=undefined;
  mode.guard=r=>r.domain==='ingress'?(first??=r):r;
  await deny(verify());
  delete mode.guard;
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  mode.afterEnd=()=>t.mock.timers.tick(10000);
  await deny(verify());
});

test('a signed server witness replaces only the SQL probe and detects a restored authority between inspections',async t=>{
  const x=await setup(t);
  const {answerFenceProbe}=await import('./plan-fence-epoch-v3.mjs');
  const {login,...scope}=x.scope,{holds,...target}=scope;
  const secret=randomBytes(32).toString('hex');
  const env={...x.env,PLAN_FENCE_MODE:'epoch-v1',PLAN_FENCE_SECRET:secret,
    PLAN_FENCE_SCOPE:JSON.stringify(scope),PLAN_FENCE_ORIGIN:'https://buildtrack-mobile.vercel.app'};
  delete env.PLAN_FENCE_PG;
  const api={PLAN_FENCE_MODE:'epoch-v1',PLAN_FENCE_SECRET:secret,PLAN_FENCE_TARGET:JSON.stringify(target)};
  const calls=[];
  let epoch=randomUUID()+'/11',replay,old,redirect;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,env.PLAN_FENCE_ORIGIN+'/api/cron/plan-fence-proof');
    assert.equal(init.redirect,'manual');
    assert.equal(init.cache,'no-store');
    assert.equal(init.body,undefined);
    assert.ok(!JSON.stringify(init.headers).includes(secret));
    if(replay)return old;
    const result=await answerFenceProbe(new Request(url,init),api,async p=>{
      assert.equal(p.p_org,org);assert.equal(p.p_site,site);assert.equal(p.p_baseline,target.baseline);
      calls.push(p.p_challenge);
      return {challenge:p.p_challenge,epoch,observed:Date.now()};
    });
    old=result;
    if(redirect){
      // Even a valid receipt cannot authorize a redirect or its destination.
      const headers=new Headers(result.headers);
      if(redirect!=='url'&&redirect!=='followed')headers.set('location','https://untrusted.invalid/');
      const altered=new Response(null,{status:typeof redirect==='number'?redirect:204,headers});
      if(redirect==='followed')Object.defineProperty(altered,'redirected',{value:true});
      if(redirect==='url')Object.defineProperty(altered,'url',{value:'https://untrusted.invalid/'});
      return altered;
    }
    return result;
  });
  const verify=(extra={})=>verifyPlanFence({...env,...extra},x.claim);
  assert.equal((await verify()).liveReadersOnly,true);
  assert.equal(x.log.filter(p=>p.domain).length,6);
  assert.equal(new Set(calls).size,2);
  replay=true;await deny(verify());replay=false;
  x.mode.guard=r=>{epoch=randomUUID()+'/12';return r;};
  await deny(verify());
  delete x.mode.guard;
  await deny(verify({PLAN_FENCE_PG:x.env.PLAN_FENCE_PG}));
  await deny(verify({PLAN_FENCE_ORIGIN:'https://invalid.vercel.app'}));
  await deny(verify({PLAN_FENCE_SECRET:randomBytes(32).toString('hex')}));
  await deny(verify({PLAN_FENCE_MODE:'unrecognized'}));
  await deny(verify({PLAN_FENCE_MODE:undefined}));
  await deny(verify({PLAN_FENCE_SCOPE:JSON.stringify({...scope,site:'different'})}));
  assert.equal(calls.length,4);
  for(redirect of [301,302,303,307,308,204,'url','followed']){
    const before=calls.length;
    await deny(verify());
    assert.equal(calls.length,before+1);
  }
  redirect=undefined;
  const {command}=sessionBindings({...x,env});
  await withFenceSession(command,async scoped=>{
    assert.equal((await scoped.PLAN_FENCE.verifyFence(x.claim)).liveReadersOnly,true);
    x.mode.guard=r=>({...r,inFlight:1});
    await deny(scoped.PLAN_FENCE.verifyFence(x.claim));
  });
  assert.equal(calls.length,new Set(calls).size);
});

test('independent primary replaces only D1 DDL and binds both observations to the active generation',async t=>{
  const x=await setup(t);
  const {createJournalFenceWitness}=await import('./plan-journal-fence-v3.mjs');
  const scope={org,site,baseline:x.scope.baseline};
  let tag='a',miss=false;
  const challenges=new Set();
  const witness=createJournalFenceWitness({scope,pending:async()=>assert.fail('read only'),async current(q){
    assert(!challenges.has(q.challenge));challenges.add(q.challenge);
    const digest=tag.repeat(64);if(miss)tag='b';
    return {head:{org,site,epoch:scope.baseline,revision:'0',generation:q.active,digest},
      grant:null,challenge:q.challenge,observedAt:Date.now()};
  }});
  const env={...x.env,PLAN_FENCE_SCOPE:JSON.stringify({...x.scope,journal:'independent-v1'}),PLAN_JOURNAL_FENCE:witness};
  await deny(x.verify(x.claim,env));
  x.mode.guard=answer=>({...answer,resources:answer.resources.filter(k=>k!=='d1-ddl')});
  const result=await x.verify(x.claim,env);
  assert(result.journalFenced);assert.equal('ddlFenced' in result,false);
  assert(challenges.size>=3);
  await deny(x.verify(x.claim,{...env,PLAN_JOURNAL_FENCE:undefined}));
  await deny(x.verify(x.claim,{...env,PLAN_FENCE_SCOPE:x.env.PLAN_FENCE_SCOPE}));
  await deny(x.verify({...x.claim,operation:'mutate'},env));
  await deny(x.verify({...x.claim,operation:'publish'},env));
  miss=true;await deny(x.verify(x.claim,env));miss=false;
  for(const name of Object.values(resources).flat().filter(k=>k!=='d1-ddl')){
    x.mode.guard=answer=>({...answer,resources:answer.resources.filter(k=>k!=='d1-ddl'&&k!==name)});
    await deny(x.verify(x.claim,env));
  }
});

test('pending mutation and publication require the same primary grant and the independent authenticated intent',async()=>{
  const {primaryJournalFence,independentFence}=await import('./plan-journal-fence-v3.mjs');
  const scope={org,site,baseline:randomUUID()},generation=randomUUID();
  const grant={org,site,epoch:scope.baseline,operation:randomUUID(),actor:randomUUID(),kind:'create',
    requestHash:'f'.repeat(64),expectedRevision:'2',nonce:randomBytes(16).toString('hex')};
  let genuine=true,stale=false;
  const witness=primaryJournalFence({scope,readPool:{query:async()=>assert.fail('read in pending state')},
    projectPool:{async query(sql,args){
      assert.match(sql,/NULL::uuid/);assert.match(args[9],/^inspect-v1:[0-9a-f]{32}$/);
      return {rowCount:1,command:'SELECT',rows:[{proof:{grant,previous:generation,priorDigest:'e'.repeat(64),
        challenge:args[9].slice(11),observedAt:Date.now()-(stale?3000:0)}}]};
    }},verifyIntent:async ({grant:g,head})=>genuine&&g.operation===grant.operation&&head.generation===generation});
  for(const operation of ['mutate','publish']){
    const q={...scope,operation,nonce:randomBytes(16).toString('hex')};
    const run=p=>independentFence(witness,q,null,p);
    assert.equal((await run(grant)).generation,generation);
    for(const wrong of [{nonce:'1'.repeat(32)},{actor:randomUUID()},{operation:randomUUID()},
      {expectedRevision:'1'},{requestHash:'a'.repeat(64)},{kind:'status'},{extra:'unsafe'}])await deny(run({...grant,...wrong}));
    genuine=false;await deny(run(grant));genuine=true;
    stale=true;await deny(run(grant));stale=false;
  }
});
