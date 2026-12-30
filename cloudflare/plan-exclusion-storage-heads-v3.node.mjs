import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {createStorageDriver} from './plan-exclusion-storage-v3.mjs';
import {inspectStorageHeads} from './plan-exclusion-storage-v3.heads.mjs';
import {layerTuple} from './plan-batch-layers-v3.mjs';

const require=createRequire(new URL('../vercel-app/package.json',import.meta.url));
const {AwsClient}=require('aws4fetch');
const nonce=()=>randomBytes(16).toString('hex');
const digest=x=>createHash('sha256').update(x).digest('hex');
const deny=p=>assert.rejects(p,{message:'PLAN_STORAGE_CLOSED'});

function fixture(t,n=75){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const storage={
    sql:{exec(q,...args){const result=db.prepare(q).all(...args);return {toArray:()=>result};}},
    transactionSync(fn){
      db.exec('BEGIN IMMEDIATE');
      try{const r=fn();db.exec('COMMIT');return r;}
      catch(e){db.exec('ROLLBACK');throw e;}
    },
  };
  const names=['r2-writers','kv-writers','signed-uploads','media-jobs'];
  const org=randomUUID(),site='pilot',baseline=randomUUID(),epoch=randomUUID();
  const adapters=Object.fromEntries(names.map(k=>[k,randomUUID()]));
  const scope={org,site,baseline,login:'source_probe',adapters};
  const catalog=Array.from({length:n},(_,i)=>{
    const plan='plan-'+String(i).padStart(3,'0'),asset=randomUUID(),etag=nonce();
    const layer={bytes:123,sha256:digest(plan)};
    return [plan,asset,'docs/plan '+i+'.pdf',etag,{version:2,store:'kv',id:randomUUID(),
      image:layer,geometry:layer,detail:layer,binding:digest(JSON.stringify([2,org,site,plan,asset,etag,1]))}];
  });
  const entries=catalog.map(([p,a,k,e,m])=>[p,a,k,e,layerTuple(m)]);
  const groups=catalog.map(r=>r[4].id).sort().join(','),keys=catalog.map(r=>digest(r[2])).sort().join(',');
  const both={PLAN_HEAD_BATCH_PIN:digest(JSON.stringify([2,org,site,baseline,entries])),
    PLAN_SOURCE_R2_KEYS:keys,PLAN_SOURCE_R2_PIN:digest(keys),
    PLAN_STORAGE_HEAD_MODE:'source-heads-v1',PLAN_STORAGE_HEAD_SECRET:digest(nonce())};
  const worker={...both,PLAN_STORAGE_SCOPE:JSON.stringify(scope),PLAN_STORAGE_MODE:'source-locks-v1',
    PLAN_STORAGE_PG:{connectionString:'postgres://unit.invalid'},PLAN_R2_ACCOUNT_ID:nonce(),
    PLAN_R2_BUCKET:'documents-demo',PLAN_R2_LOCK_TOKEN:nonce(),PLAN_SOURCE_KV_GROUPS:groups,
    PLAN_SOURCE_KV_PIN:digest(groups),PLAN_STORAGE_HEAD_ORIGIN:'https://buildtrack-mobile.vercel.app'};
  const server={...both,VERCEL_ENV:'production',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    PLAN_HEAD_BATCH_BASELINE:baseline,R2_ACCOUNT_ID:worker.PLAN_R2_ACCOUNT_ID,R2_BUCKET:worker.PLAN_R2_BUCKET,
    PLAN_STORAGE_HEAD_ACCESS_KEY_ID:nonce(),PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY:digest(nonce()),
    R2_ACCESS_KEY_ID:nonce(),R2_SECRET_ACCESS_KEY:digest(nonce()),PLAN_HEAD_BATCH_SECRET:digest(nonce())};
  const rules=catalog.map(([id,,prefix])=>({id,prefix,enabled:true,condition:{type:'Indefinite'}}));
  const pending={catalog,epoch,pending:false,media:false},probes=[],operations=[],heads=[],opts={};
  class Pool{
    async query(sql,args){
      probes.push(args[3]);
      return {rows:[{source:{...structuredClone(pending),challenge:args[3]}}]};
    }
    end(){}
  }
  async function send(req){
    operations.push(req);
    if(req.method==='GET'){
      assert.equal(req.headers.get('authorization'),'Bearer '+worker.PLAN_R2_LOCK_TOKEN);
      return Response.json({success:true,errors:[],result:{rules}});
    }
    assert.equal(req.method,'POST');
    assert.equal(req.headers.has('authorization'),false);
    assert.equal(req.redirect,'manual');
    assert.equal(req.cache,'no-store');
    if(opts.replay)return opts.replay;
    const result=await inspectStorageHeads(opts.change?.(req)??req,server,()=>server.PLAN_SOURCE_R2_PIN,AwsClient,
      async(head,{signal})=>{
        heads.push(head);
        assert.equal(head.method,'HEAD');
        assert.equal(head.body,null);
        assert.equal(head.redirect,'manual');
        assert.equal(head.cache,'no-store');
        assert(!signal.aborted);
        assert(head.headers.get('authorization').startsWith('AWS4-HMAC-SHA256 Credential='+server.PLAN_STORAGE_HEAD_ACCESS_KEY_ID+'/'));
        const url=new URL(head.url);
        assert.equal(url.host,server.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com');
        assert.equal(url.search,'');
        const row=catalog.find(r=>'/'+server.R2_BUCKET+'/'+r[2]===decodeURIComponent(url.pathname));
        assert.equal(head.headers.get('if-match'),'"'+row[3]+'"');
        opts.during?.();
        return new Response(null,{headers:{etag:'"'+(opts.bad===row[0]?'stale':row[3])+'"','content-length':'123'}});
      });
    if(opts.location)result.headers.set('location','https://other.invalid');
    opts.last=result;
    return result;
  }
  const driver=createStorageDriver(storage,worker,Pool,undefined,send);
  const take={org,site,domain:'storage',resource:'r2-writers',adapter:adapters['r2-writers'],
    installation:randomUUID(),challenge:nonce()};
  return {worker,server,probes,operations,heads,opts,driver,take,db,rules,pending,baseline};
}

test('75 immutable PDFs require three Worker requests and 75 actual conditional AWS signatures per observation',async t=>{
  const {driver,take,probes,operations,heads,opts,baseline}=fixture(t);
  const {epoch}=await driver.takeOwnership(take);
  assert.deepEqual(operations.map(r=>r.method),['GET','POST','GET']);
  assert.equal(new Set(heads.map(r=>r.url)).size,75);
  assert.equal(heads.length,75);
  assert.equal(new Set(probes).size,2);
  assert.equal(opts.last.status,204);
  assert.equal(opts.last.body,null);
  assert.deepEqual([...opts.last.headers.keys()],['cache-control','cross-origin-resource-policy','x-storage-head-ack']);
  const q={...take,epoch,baseline,hold:randomUUID(),challenge:nonce()};
  assert.deepEqual(await driver.inspectOwnership(q),{...q,inFlight:0});
  assert.equal(heads.length,150);
  assert.equal(operations.length,6);
  assert.equal(new Set(probes).size,4);
  assert.notEqual(operations[1].headers.get('x-storage-head-proof'),operations[4].headers.get('x-storage-head-proof'));
});

test('missing markers, reused credentials, scope drift or a changed body never reach R2',async t=>{
  for(const change of [
    ({server:s})=>{delete s.PLAN_STORAGE_HEAD_MODE;},
    ({worker:w})=>{delete w.PLAN_STORAGE_HEAD_MODE;},
    ({worker:w})=>{w.PLAN_R2_ACCESS_KEY_ID=nonce();w.PLAN_R2_SECRET_ACCESS_KEY=digest(nonce());},
    ({worker:w})=>{w.PLAN_STORAGE_HEAD_ORIGIN='https://alternate.invalid';},
    ({server:s})=>{s.PLAN_STORAGE_HEAD_SECRET=s.PLAN_HEAD_BATCH_SECRET;},
    ({server:s})=>{s.R2_SECRET_ACCESS_KEY=s.PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY;},
    ({server:s})=>{s.PLAN_HEAD_BATCH_PIN=digest(nonce());},
    ({server:s})=>{s.PLAN_SOURCE_R2_PIN=digest(nonce());},
    ({server:s})=>{s.R2_BUCKET='different';},
    ({server:s})=>{s.PLAN_HEAD_BATCH_BASELINE=randomUUID();},
    ({server:s})=>{s.VERCEL_ENV='preview';},
    ({opts})=>{opts.change=req=>new Request(req,{body:'[]'});},
    ({opts})=>{opts.change=req=>{req.headers.set('content-encoding','gzip');return req;};},
    ({opts})=>{opts.change=req=>{req.headers.set('x-storage-head-proof',digest(nonce()));return req;};},
    ({pending:p})=>{p.catalog[0][4].geometry.sha256=digest(nonce());},
  ]){
    const fixtureData=fixture(t,2);
    change(fixtureData);
    await deny(fixtureData.driver.takeOwnership(fixtureData.take));
    assert.equal(fixtureData.heads.length,0);
    assert(!fixtureData.operations.some(r=>r.method==='HEAD'));
  }
});

test('a stale final PDF, changed lock or SQL drift rejects the entire observation',async t=>{
  for(const change of [
    ({opts})=>{opts.bad='plan-074';},
    ({opts,rules})=>{opts.during=()=>{rules[0].id='changed';};},
    ({opts,pending})=>{opts.during=()=>{pending.epoch=randomUUID();};},
  ]){
    const f=fixture(t);
    change(f);
    await deny(f.driver.takeOwnership(f.take));
    assert.equal(f.db.prepare('select * from originals').get(),undefined);
    // Other concurrent signatures can still be in flight when the
    // mismatching response cancels the observation.
    if(f.opts.bad)assert(f.heads.some(r=>r.url.endsWith('/plan%2074.pdf')));
    else assert.equal(f.heads.length,75);
  }
});

test('a replay cannot revalidate the lock and quarantines existing ownership',async t=>{
  const {driver,take,baseline,db,opts}=fixture(t,2);
  const {epoch}=await driver.takeOwnership(take);
  opts.replay=opts.last;
  await deny(driver.inspectOwnership({...take,epoch,baseline,hold:randomUUID(),challenge:nonce()}));
  assert.equal(db.prepare('select closed from originals').get().closed,1);
});

test('refuses a Location even with an authentic signed batch acknowledgement',async t=>{
  const {driver,take,opts,operations}=fixture(t,2);
  opts.location=true;
  await deny(driver.takeOwnership(take));
  assert.equal(opts.last.status,204);
  assert.deepEqual(operations.map(r=>r.method),['GET','POST']);
});
