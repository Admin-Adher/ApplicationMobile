// Run with Node 24, e.g. node --test cloudflare/plan-reader-acl/client-test.mjs
// All requests terminate at a local Worker with a transaction-backed SQLite fake.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {generateKeyPairSync, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {planIdentity, planReader} from '../../vercel-app/lib/plan-reader-acl.ts';
import worker from './worker.mjs';

const origin='https://buildtrack-plan-acl-v1.example.workers.dev';
const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const identity={actor:'00000000-0000-4000-8000-000000000001',stamp:'b'.repeat(64)};
const other={actor:'00000000-0000-4000-8000-000000000002',stamp:'c'.repeat(64)};
const ref='btmedia://synthetic-asset';
const target=kind=>({kind,plan:'synthetic-drawing',scope:kind==='pdf'?ref:'synthetic-project'});
const pin={plan_id:'synthetic-drawing',title:'synthetic-private-caption'};
function sample() {
  const org='synthetic-organization', site='synthetic-project', id='synthetic-drawing';
  const revision={uri:ref,revision_number:1,uploaded_at:'2030-01-01T00:00:00Z'};
  return {
    visible:{id,actor:identity.actor,org,site:{id:site},plan:{id,...revision},
      plans:[{id,revision_number:1}],pins:[{...pin}]},
    service:{authority:{user_id:identity.actor,organization_id:org,membership_status:'active',
      role:'chef_equipe',is_platform_admin:false},control:{enabled:true},project:site,plan:id,
      ...revision,prepared:{version:2,assetId:'synthetic-asset',manifest:{store:'kv'}},
      candidates:[{asset_id:'synthetic-asset',organization_id:org,object_key:'private/synthetic-object',
        provider:'r2',status:'ready',resource_type:'site_plans',resource_id:id}]},
  };
}

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  db.exec(schema);
  t.after(()=>db.close());
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const config={origin,key:privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),
    seal:randomBytes(32).toString('base64')};
  const server={VERCEL_ENV:'production',BT_PLAN_ACL_V1:JSON.stringify(config)};
  const env={ORIGIN:origin,PUBLIC_KEY:publicKey.export({type:'spki',format:'der'}).toString('base64'),
    READER:{withSession(mode){
      assert.equal(mode,'first-primary');
      return {
        prepare(sql){
          const stmt=db.prepare(sql);
          return {bind:(...args)=>({first:()=>stmt.get(...args),all:()=>stmt.all(...args)})};
        },
        batch(stmts){
          db.exec('BEGIN');
          try{
            const results=stmts.map(stmt=>({success:true,results:stmt.all()}));
            db.exec('COMMIT');
            return results;
          }catch(error){db.exec('ROLLBACK');throw error;}
        },
      };
    }},
  };
  const requests=[], logs=[];
  const state={status:200,data:identity};
  const caller={rpc(name){
    assert.equal(name,'plan_reader_stamp_v1');
    return {abortSignal:async signal=>{signal.throwIfAborted();return state;}};
  }};
  t.mock.method(console,'info',(...args)=>logs.push(args));
  const transport=async(url,options)=>{
    assert.equal(new URL(url).origin,origin);
    assert.equal(options.cache,'no-store');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    const req=new Request(url,options);
    assert.deepEqual([...req.headers.keys()].sort(),['content-type','x-bt-sig','x-bt-time']);
    const result=await worker.fetch(req,env);
    requests.push({path:new URL(url).pathname,body:JSON.parse(options.body),status:result.status,
      response:await result.clone().json()});
    return result;
  };
  const net=t.mock.method(globalThis,'fetch',transport);
  const controller=new AbortController();
  const client=planReader(server);
  const open=(kind='volume',who=identity,where=target(kind))=>client(who,where,caller,controller.signal);
  const live=()=>db.exec("UPDATE reader_mode SET mode='live'");
  return {db,open,live,requests,logs,state,caller,controller,net,transport,server,config};
}

for (const kind of ['pdf','volume','compare']) {
  test(kind+': compare the real round trip before returning a live grant',async t=>{
    const f=fixture(t), pair=sample();
    const first=await f.open(kind);
    assert.equal(first.data,undefined);
    await first.confirm(pair);
    const second=await f.open(kind);
    assert.equal(second.data,undefined);
    await second.confirm(pair);
    f.live();
    const third=await f.open(kind);
    assert.deepEqual(third.data,pair);
    await third.confirm(pair);
    assert.deepEqual(f.requests.map(r=>[r.path,r.status]),[
      ['/v1/read',404],['/v1/publish',200],['/v1/read',200],['/v1/read',200],
    ]);
    const {body,response}=f.requests[1];
    assert.deepEqual(Object.keys(response).sort(),['mode','packet']);
    assert.equal(response.mode,'shadow');
    assert.equal(body.packet,response.packet);
    assert.equal(body.org,body.scope);
    for(const field of ['actor','org','target','scope'])assert.match(body[field],/^[a-f0-9]{64}$/);
    const persisted=f.db.prepare('select * from reader_grants join reader_members using(actor,stamp)').all();
    const observed=JSON.stringify([f.requests,f.logs,persisted]);
    for(const value of [identity.actor,'synthetic-',ref,f.config.key,f.config.seal,'private/synthetic-object']){
      assert.equal(observed.includes(value),false);
    }
    const next=await f.open(kind,{...identity,stamp:other.stamp});
    assert.equal(next.data,undefined);
    assert.equal((await f.open(kind,other)).data,undefined);
    assert.equal((await f.open(kind,identity,{...target(kind),plan:'different'})).data,undefined);
    assert.equal((await f.open(kind,identity,{...target(kind),scope:'different'})).data,undefined);
  });
}

test('recheck the live principal and epoch before publication',async t=>{
  const f=fixture(t);
  for(const row of [null,other,{...identity,stamp:other.stamp},{...identity,actor:other.actor}]){
    const first=await f.open();
    f.state.data=row;
    await assert.rejects(first.confirm(sample()));
  }
  assert.ok(f.requests.every(r=>r.path==='/v1/read'));
  assert.equal(f.db.prepare('select count(*) n from reader_grants').get().n,0);
});

test('reject revoked, anonymous, invalid or unavailable identity responses',async t=>{
  const {state,caller,controller}=fixture(t);
  const get=()=>planIdentity(caller,controller.signal);
  assert.deepEqual(await get(),identity);
  for(const status of [401,403]){state.status=status;assert.equal(await get(),null);}
  state.status=200;
  state.data=null;
  assert.equal(await get(),null);
  for(const data of [{}, {actor:identity.actor,stamp:'bad'}, {actor:'bad',stamp:identity.stamp}]){
    state.data=data;
    await assert.rejects(get());
  }
  state.error={message:'unavailable'};
  await assert.rejects(get());
  controller.abort();
  await assert.rejects(get(),{name:'AbortError'});
});

test('never publish mismatched authority, revision, association, reference or unsupported role',async t=>{
  const f=fixture(t);
  for(const change of [
    p=>p.service.authority.membership_status='revoked',
    p=>p.service.authority.is_platform_admin=true,
    p=>p.service.authority.role='sous_traitant',
    p=>p.service.authority.user_id=other.actor,
    p=>p.service.candidates[0].organization_id='different',
    p=>p.service.candidates[0].resource_id='different',
    p=>p.service.candidates.push(p.service.candidates[0]),
    p=>p.service.revision_number++,
    p=>p.service.uri+='?not-allowed',
    p=>p.visible.pins[0].plan_id='different',
    p=>p.visible.site.id='different',
    p=>p.service.prepared.assetId='different',
  ]){
    const p=sample();change(p);await (await f.open()).confirm(p);
  }
  const p=sample();p.service.authority.role='magasinier';
  await (await f.open('pdf')).confirm(p);
  assert.ok(f.requests.every(r=>r.path==='/v1/read'));
});

test('shadow comparison rejects diverging content and a denied authority',async t=>{
  const f=fixture(t);
  await (await f.open()).confirm(sample());
  const changed=sample();
  changed.visible.pins[0].title='different';
  await assert.rejects((await f.open()).confirm(changed));
  const denied=sample();denied.service.authority.membership_status='revoked';
  await assert.rejects((await f.open()).confirm(denied));
  assert.equal(f.requests.filter(r=>r.path==='/v1/publish').length,1);
});

test('a live packet cannot be reassigned to another principal, stamp, target or operation',async t=>{
  const f=fixture(t);
  await (await f.open()).confirm(sample());
  const packet=f.requests.at(-1).response.packet;
  f.net.mock.mockImplementation(async()=>Response.json({packet,mode:'live'}));
  await assert.rejects(f.open('volume',other));
  await assert.rejects(f.open('volume',{...identity,stamp:other.stamp}));
  await assert.rejects(f.open('volume',identity,{...target('volume'),plan:'different'}));
  await assert.rejects(f.open('compare'));
  await assert.rejects(f.open('pdf'));
});

test('deny on a stale signature or a late policy change',async t=>{
  const f=fixture(t);
  await (await f.open()).confirm(sample());
  f.live();
  f.net.mock.mockImplementation(async(url,opts)=>{
    const original=Date.now();
    const clock=t.mock.method(Date,'now',()=>original+11_000);
    try{return await f.transport(url,opts);}finally{clock.mock.restore();}
  });
  await assert.rejects(f.open());
  assert.equal(f.requests.at(-1).status,403);
  f.net.mock.mockImplementation(f.transport);
  f.db.exec('UPDATE reader_members SET active=0');
  await assert.rejects(f.open());
  assert.equal(f.requests.at(-1).status,403);
});

test('only an explicit miss can fall through, and cancellation stops a delayed result',async t=>{
  const f=fixture(t);
  for(const respond of [
    ()=>Response.json({miss:true},{status:403}),
    ()=>Response.json({miss:true},{status:503}),
    ()=>Response.json({miss:true,unexpected:'x'},{status:404}),
    ()=>Response.json({packet:'incomplete',mode:'live'}),
    ()=>Response.json({packet:'AQI_',mode:'unknown'}),
    ()=>new Response('not json'),
    ()=>{throw Error('offline');},
  ]){
    f.net.mock.mockImplementation(async()=>respond());
    await assert.rejects(f.open());
  }
  f.net.mock.mockImplementation(async(url,opts)=>{
    const result=await f.transport(url,opts);
    f.controller.abort();
    return result;
  });
  await assert.rejects(f.open(),{name:'AbortError'});
});

test('no automatic preview activation, no arbitrary origin and no malformed configuration',t=>{
  const {server,config}=fixture(t);
  assert.equal(planReader({VERCEL_ENV:'production'}),undefined);
  assert.equal(planReader({...server,VERCEL_ENV:'preview'}),undefined);
  for(const bad of [{origin:origin+'.invalid'},{origin:origin+'/path'},{seal:'bad'},{key:'bad'}]){
    assert.throws(()=>planReader({...server,BT_PLAN_ACL_V1:JSON.stringify({...config,...bad})}));
  }
});
