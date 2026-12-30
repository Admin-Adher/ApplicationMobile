import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createRequire,stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {inspectUploadGuard} from './plan-exclusion-storage-v3.uploads.mjs';
import {publicationHeads,consumeLayerProof} from './plan-head-batch-v3.mjs';
import {verifyHeadBatch} from '../vercel-app/lib/plan-head-batch-v3.mjs';
import {createStorageDriver} from './plan-exclusion-storage-v3.mjs';
import {createDomainGuard} from './plan-exclusion-guard-v3.mjs';
import {inspectStorageHeads} from './plan-exclusion-storage-v3.heads.mjs';
import {layerTuple} from './plan-batch-layers-v3.mjs';

const require=createRequire(new URL('../vercel-app/package.json',import.meta.url));
const {AwsClient}=require('aws4fetch');
const nonce=()=>randomBytes(16).toString('hex');
const digest=x=>createHash('sha256').update(x).digest('hex');
const deny=p=>assert.rejects(p,{message:'PLAN_STORAGE_CLOSED'});

function fixture(t,n=75,dual=false){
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
  const parts=[Buffer.from([255,216,255,1,255,217]),gzipSync('{"pageCount":1,"width":200,"height":200}'),
    gzipSync('{"pages":[{"page":1,"text":"fixture"}]}')];
  const catalog=Array.from({length:n},(_,i)=>{
    const plan='plan-'+String(i).padStart(3,'0'),asset=randomUUID(),etag=nonce();
    const layer={bytes:123,sha256:digest(plan)};
    const [image,geometry,detail]=dual?parts.map(b=>({bytes:b.length,sha256:digest(b)})):[layer,layer,layer];
    return [plan,asset,'docs/plan '+i+(dual&&!i?'':'.pdf'),etag,{version:2,store:'kv',id:randomUUID(),
      image,geometry,detail,binding:digest(JSON.stringify([2,org,site,plan,asset,etag,1]))}];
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
  const inventory=catalog.map(([,a,k,e])=>[digest(k),digest(a),123,e,true]);
  inventory.push([digest('image'),digest('proof'),11,nonce(),false]);
  inventory.sort(([x],[y])=>x<y?-1:1);
  if(dual){
    const shared={PLAN_STORAGE_DUAL_MODE:'eu-v1',PLAN_STORAGE_UPLOAD_MODE:'source-seal-v1',
      PLAN_STORAGE_UPLOAD_SECRET:digest(nonce())};
    Object.assign(server,shared,{BT_EU_ACCOUNT:nonce(),BT_EU_PLANS:'pinned-pdfs',BT_EU_MEDIA:'other-images',
      BT_EU_SCOPE_PIN:digest(JSON.stringify(inventory)),BT_EU_ACCESS_KEY_ID:nonce(),BT_EU_SECRET_ACCESS_KEY:digest(nonce()),
      BT_EU_MODE:'active',PLAN_PDF_EU_MODE:'inventory-v1',PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_LAYERS:'packed-v1',
      PLAN_READER_V3_KV_LAYOUT:'packed-v1',BUILDTRACK_PLAN_PACKED_SECRET:digest(nonce()),
      BUILDTRACK_PLAN_STORE_SECRET:digest(nonce())});
    server.PLAN_STORAGE_DUAL_PIN=digest(JSON.stringify(['eu-v1',server.R2_ACCOUNT_ID,server.R2_BUCKET,'eu',
      server.BT_EU_ACCOUNT,server.BT_EU_PLANS,server.BT_EU_SCOPE_PIN,server.PLAN_SOURCE_R2_PIN,server.PLAN_HEAD_BATCH_PIN]));
    Object.assign(worker,shared,{PLAN_STORAGE_DUAL_PIN:server.PLAN_STORAGE_DUAL_PIN,
      PLAN_STORAGE_DUAL_SCOPE_PIN:server.BT_EU_SCOPE_PIN,PLAN_STORAGE_DUAL_WRITER_ACCOUNT:server.R2_ACCOUNT_ID,
      PLAN_STORAGE_DUAL_WRITER_BUCKET:server.R2_BUCKET,PLAN_STORAGE_UPLOAD_ORIGIN:worker.PLAN_STORAGE_HEAD_ORIGIN,
      PLAN_R2_ACCOUNT_ID:server.BT_EU_ACCOUNT,PLAN_R2_BUCKET:server.BT_EU_PLANS,PLAN_R2_JURISDICTION:'eu'});
  }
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
      if(dual){
        assert.equal(req.headers.get('cf-r2-jurisdiction'),'eu');
        assert.equal(req.url,'https://api.cloudflare.com/client/v4/accounts/'+server.BT_EU_ACCOUNT+
          '/r2/buckets/'+server.BT_EU_PLANS+'/lock');
      }
      return Response.json({success:true,errors:[],result:{rules}});
    }
    assert.equal(req.method,'POST');
    assert.equal(req.headers.has('authorization'),false);
    assert.equal(req.redirect,'manual');
    assert.equal(req.cache,'no-store');
    if(opts.replay)return opts.replay;
    if(req.url.endsWith('/plan-upload-hold')){
      const result=await inspectUploadGuard(req,server,()=>server.PLAN_SOURCE_R2_PIN,inventory);
      opts.lastUpload=result.clone();
      return result;
    }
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
        assert.equal(url.host,(dual?server.BT_EU_ACCOUNT+'.eu':server.R2_ACCOUNT_ID)+'.r2.cloudflarestorage.com');
        assert.equal(url.search,'');
        const row=catalog.find(r=>'/'+(dual?server.BT_EU_PLANS:server.R2_BUCKET)+'/'+r[2]===decodeURIComponent(url.pathname));
        assert.equal(head.headers.get('if-match'),'"'+row[3]+'"');
        opts.during?.();
        return new Response(null,{headers:{etag:'"'+(opts.bad===row[0]?'stale':row[3])+'"','content-length':'123',
          'content-type':'application/pdf',...opts.headers}});
      },inventory);
    if(opts.location)result.headers.set('location','https://other.invalid');
    opts.last=result;
    return result;
  }
  const driver=createStorageDriver(storage,worker,Pool,undefined,send);
  const take={org,site,domain:'storage',resource:'r2-writers',adapter:adapters['r2-writers'],
    installation:randomUUID(),challenge:nonce()};
  return {worker,server,probes,operations,heads,opts,driver,take,db,rules,pending,baseline,inventory,scope,parts};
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

function upload(x){
  x.pending.media=true;
  const resource='signed-uploads';
  return {...x.take,resource,adapter:x.scope.adapters[resource]};
}
test('EU-only evidence drains the real legacy signer, checks all 75 PDFs and never contacts the writer bucket',async t=>{
  const x=fixture(t,75,true),q=upload(x);
  await deny(x.driver.takeOwnership(q));
  const {started}=x.db.prepare('select started from put_drain').get();
  assert.equal(x.opts.lastUpload.status,204);
  assert.deepEqual(x.operations.map(r=>r.method),['POST','GET','POST','GET']);
  assert.equal(x.heads.length,75);
  assert(x.heads.some(r=>r.url.endsWith('plan%200')));
  let now=started;
  t.mock.method(Date,'now',()=>now);
  for(const ms of [610000,610001,910000]){
    now=started+ms;
    await deny(x.driver.takeOwnership(q));
  }
  now=started+910001;
  const {epoch}=await x.driver.takeOwnership(q);
  const inspection={...q,epoch,baseline:x.baseline,hold:randomUUID()};
  assert.equal((await x.driver.inspectOwnership(inspection)).epoch,epoch);
  assert.equal(x.heads.length,75*6);
  assert(x.heads.every(r=>new URL(r.url).host===x.server.BT_EU_ACCOUNT+'.eu.r2.cloudflarestorage.com'));
  x.opts.replay=x.opts.lastUpload;
  await deny(x.driver.inspectOwnership(inspection));
  assert.equal(x.db.prepare('select closed from originals').get().closed,1);
});

test('wrong write destination, scope, credentials, missing pin, old host or inventory cannot start a drain',async t=>{
  const changes=[
    x=>x.server.R2_ACCOUNT_ID=nonce(),x=>x.server.R2_BUCKET='other-writer',
    x=>x.server.BT_EU_ACCOUNT=nonce(),x=>x.server.BT_EU_PLANS=x.server.BT_EU_MEDIA,
    x=>x.server.BT_EU_MODE='preview',x=>x.server.R2_JURISDICTION='eu',
    x=>x.server.PLAN_STORAGE_HEAD_ACCESS_KEY_ID=x.server.BT_EU_ACCESS_KEY_ID,
    x=>x.server.PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY=x.server.R2_SECRET_ACCESS_KEY,
    x=>x.worker.PLAN_STORAGE_UPLOAD_ORIGIN='https://alternate.vercel.app',
    x=>x.worker.PLAN_R2_ACCOUNT_ID=x.server.R2_ACCOUNT_ID,x=>x.worker.PLAN_R2_BUCKET=x.server.R2_BUCKET,
    x=>x.worker.PLAN_R2_JURISDICTION=undefined,x=>x.worker.PLAN_R2_ACCESS_KEY_ID=nonce(),
    x=>x.worker.PLAN_SOURCE_R2_KEYS=digest('other'),x=>x.worker.PLAN_STORAGE_DUAL_SCOPE_PIN=digest('other'),
    x=>x.worker.PLAN_STORAGE_DUAL_WRITER_BUCKET='wrong',x=>x.worker.PLAN_STORAGE_DUAL_WRITER_ACCOUNT=nonce(),
    x=>x.worker.PLAN_STORAGE_DUAL_EXTRA='other',x=>x.server.PLAN_STORAGE_DUAL_MODE='unknown',
    x=>delete x.server.PLAN_STORAGE_DUAL_PIN,x=>delete x.worker.PLAN_STORAGE_DUAL_MODE,
    x=>delete x.server.BT_EU_SECRET_ACCESS_KEY,x=>delete x.worker.PLAN_STORAGE_HEAD_SECRET,
    x=>delete x.server.PLAN_STORAGE_UPLOAD_MODE,x=>delete x.server.PLAN_STORAGE_HEAD_MODE,
    x=>x.inventory.pop(),x=>x.inventory[0][4]=!x.inventory[0][4],x=>x.pending.pending=true,
  ];
  for(const change of changes){
    const x=fixture(t,2,true),q=upload(x);
    change(x);
    await deny(x.driver.takeOwnership(q));
    assert.equal(x.heads.length,0);
    assert.equal(x.db.prepare("select * from sqlite_master where name='put_drain'").get(),undefined);
  }
});

test('a different pinned key set, a changed ETag, a failed lock or a malformed EU HEAD forbids acquisition',async t=>{
  for(const change of [
    x=>x.inventory.find(r=>r[4])[3]=nonce(),
    x=>x.inventory.find(r=>r[4])[4]=false,
    x=>x.inventory.find(r=>!r[4])[4]=true,
    x=>x.rules.pop(),x=>x.opts.headers={'content-length':'122'},
    x=>x.opts.headers={'content-type':'image/jpeg'},x=>x.opts.headers={location:'https://example.invalid'},
    x=>x.opts.during=()=>x.rules[0].id='changed',x=>x.opts.during=()=>x.server.R2_ACCOUNT_ID=nonce(),
    x=>x.opts.during=()=>x.pending.epoch=randomUUID(),
  ]){
    const x=fixture(t,3,true),s=x.server;
    change(x);
    s.BT_EU_SCOPE_PIN=x.worker.PLAN_STORAGE_DUAL_SCOPE_PIN=digest(JSON.stringify(x.inventory));
    s.PLAN_STORAGE_DUAL_PIN=x.worker.PLAN_STORAGE_DUAL_PIN=digest(JSON.stringify(['eu-v1',s.R2_ACCOUNT_ID,s.R2_BUCKET,
      'eu',s.BT_EU_ACCOUNT,s.BT_EU_PLANS,s.BT_EU_SCOPE_PIN,s.PLAN_SOURCE_R2_PIN,s.PLAN_HEAD_BATCH_PIN]));
    await deny(x.driver.takeOwnership(x.take));
    assert.equal(x.db.prepare('select * from originals').get(),undefined);
    assert(x.heads.every(r=>new URL(r.url).host===s.BT_EU_ACCOUNT+'.eu.r2.cloudflarestorage.com'));
  }
});

test('packed publication requires a dedicated EU-domain proof and no legacy, direct or mixed source',async t=>{
  const x=fixture(t,75,true),server=x.server,requests=[];
  const settings={PLAN_STORAGE_DUAL_MODE:'eu-v1',PLAN_STORAGE_DUAL_PIN:server.PLAN_STORAGE_DUAL_PIN,
    PLAN_HEAD_BATCH_PIN:server.PLAN_HEAD_BATCH_PIN,PLAN_HEAD_BATCH_SECRET:server.PLAN_HEAD_BATCH_SECRET,
    PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_ORIGIN:x.worker.PLAN_STORAGE_HEAD_ORIGIN,
    PLAN_HEAD_BATCH_LAYERS:'packed-v1',PLAN_KV_LAYOUT:'packed-v1'};
  const catalog=x.pending.catalog.map(([plan,asset,object_key,etag,manifest])=>({
    meta:{id:plan,file_type:'pdf'},candidate:{asset_id:asset,object_key,resource_id:plan,resource_type:'site_plans',
      organization_id:x.scope.org,bucket:'documents',provider:'r2',status:'ready'},
    prepared:{version:2,assetId:asset,etag,manifest}}));
  const io={AwsClient,inventory:x.inventory,readPackedPlanKV:async()=>new Response(Buffer.concat(x.parts)),
    preparedPart:r=>r.part.pageCount===1,async send(req){
      requests.push(req);
      assert.equal(req.method,'HEAD');
      assert.equal(new URL(req.url).host,server.BT_EU_ACCOUNT+'.eu.r2.cloudflarestorage.com');
      assert(req.headers.get('authorization').includes('Credential='+server.BT_EU_ACCESS_KEY_ID+'/'));
      return new Response(null,{headers:{etag:req.headers.get('if-match'),'content-length':'123','content-type':'application/pdf'}});
    }};
  const verify=opts=>publicationHeads(opts,x.scope,req=>verifyHeadBatch(req,server,io));
  const challenge=nonce(),receipt=await verify(settings)(catalog,challenge);
  assert.equal(consumeLayerProof(receipt,catalog,x.scope,challenge),true);
  assert.equal(requests.length,75);
  const old={...settings};
  delete old.PLAN_STORAGE_DUAL_MODE;
  delete old.PLAN_STORAGE_DUAL_PIN;
  await assert.rejects(verify(old)(catalog,nonce()));
  await assert.rejects(verify({...settings,PLAN_STORAGE_DUAL_PIN:digest(nonce())})(catalog,nonce()));
  for(const delta of [{PLAN_STORAGE_DUAL_MODE:undefined},{PLAN_HEAD_BATCH_ORIGIN:'https://alt.vercel.app'},
    {PLAN_R2_ACCOUNT_ID:nonce()},{PLAN_HEAD_BATCH_MODE:undefined}]){
    assert.throws(()=>verify({...settings,...delta}));
  }
  assert.throws(()=>verify({PLAN_JOURNAL_MODE:'independent-v1'}));
  io.inventory.pop();
  await assert.rejects(verify(settings)(catalog,nonce()));
  assert.equal(requests.length,75);
});

test('common origin guard denies old signatures and direct reads of every pilot document but keeps other sites',async t=>{
  const x=fixture(t,3,true);
  const src=stripTypeScriptTypes(readFileSync(new URL('../vercel-app/lib/r2.ts',import.meta.url),'utf8'))
    .replace("import { r2Client } from './r2-signing';",
      "export const envFixture={}; const process={env:envFixture}; export let calls=0; "+
      "const r2Client=()=>{calls++;return {sign:async req=>({url:req.url})};};")
    .replace("'../../cloudflare/plan-exclusion-storage-v3.dual.mjs'",JSON.stringify(new URL('./plan-exclusion-storage-v3.dual.mjs',import.meta.url).href));
  const r2=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
  Object.assign(r2.envFixture,x.server);
  assert.equal(r2.uploadGuardPin(),x.worker.PLAN_SOURCE_R2_PIN);
  for(const [,,key,etag] of x.pending.catalog){
    await assert.rejects(r2.presignR2Read(key),/R2_READ_GUARD/);
    await assert.rejects(r2.presignR2Upload(key,'application/pdf'),/R2_WRITE_GUARD/);
    assert.equal((await r2.headR2Object(key)).ok,false);
    assert.equal((await r2.deleteR2Object(key)).ok,false);
    await assert.rejects(r2.getPinnedR2Photo(key,etag,new AbortController().signal),/R2_READ_GUARD/);
  }
  await assert.rejects(r2.presignR2Read('extra/../docs/plan 0'),/R2_READ_GUARD/);
  assert.equal(r2.calls,0);
  assert.equal((await r2.presignR2Read('unrelated/document.pdf')).expiresIn,600);
  assert.equal((await r2.presignR2Upload('unrelated/new.pdf','application/pdf')).expiresIn,600);
  assert.equal(r2.calls,2);
  r2.envFixture.R2_PUBLIC_BASE_URL='https://old.invalid';
  const base='https://'+x.server.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/'+x.server.R2_BUCKET+'/';
  for(const name of ['docs/plan%200','docs/%70lan%200','docs%2Fplan%200','docs/plan%25200','docs/plan%201.pdf']){
    assert.equal(r2.legacyR2UrlAllowed(new URL(base+name+'?X-Amz-Expires=60')),false);
  }
  assert.equal(r2.legacyR2UrlAllowed(new URL('https://old.invalid/direct/path')),false);
  assert.equal(r2.legacyR2UrlAllowed(new URL(base+'other/plan%200')),true);
  delete r2.envFixture.PLAN_STORAGE_DUAL_PIN;
  assert.equal(r2.legacyR2UrlAllowed(new URL(base+'other/plan%200')),false);
  await assert.rejects(r2.presignR2Read(x.pending.catalog[0][2]));
  assert.equal(r2.calls,2);
});

// Real domain gate, resource ledgers and custody driver, with synthetic
// PostgreSQL rows and provider responses. The KV adapter remains separate.
async function domain(t,n){
  const x=fixture(t,n,true),{org,site,adapters}=x.scope,scope={org,site,domain:'storage'};
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const storage={
    sql:{exec(q,...args){const rows=db.prepare(q).all(...args);return {toArray:()=>rows};}},
    transactionSync(fn){
      db.exec('BEGIN IMMEDIATE');
      try{const r=fn();db.exec('COMMIT');return r;}
      catch(e){db.exec('ROLLBACK');throw e;}
    }
  };
  const env={PLAN_GUARD_SCOPE:JSON.stringify({...scope,adapters})},calls=[];
  for(const resource of Object.keys(adapters)){
    const kv=resource==='kv-writers';
    env['GUARD_'+resource.replaceAll('-','_').toUpperCase()]={
      takeOwnership:q=>kv?{...q,epoch:randomUUID(),inFlight:0}:x.driver.takeOwnership(q),
      inspectOwnership(q,round){
        assert.equal(q.resource,resource);
        if(kv){assert.equal(round,undefined);return {...q,inFlight:0};}
        assert.match(round,/^[a-f0-9]{32}$/);
        calls.push({q,round});
        return x.driver.inspectOwnership(q,round);
      },
      execute(){assert.fail();},resolve(){assert.fail();}
    };
  }
  const gate=createDomainGuard(storage,env);
  x.pending.media=true;
  const enroll=resource=>gate.enrollResource({...scope,resource});
  await assert.rejects(enroll('signed-uploads'));
  const {started}=x.db.prepare('select started from put_drain').get();
  t.mock.method(Date,'now',()=>started+910001);
  for(const resource of Object.keys(adapters))await enroll(resource);
  gate.initialize(scope);
  const baseline=x.baseline;
  const {hold}=gate.close({...scope,baseline,protectedThrough:Date.now()+3600000});
  const clear=()=>{x.heads.length=x.operations.length=x.probes.length=calls.length=0;};
  clear();
  const drain=()=>gate.drain({...scope,baseline,hold});
  const inspect=()=>gate.inspectExclusion({...scope,baseline,operation:'authorize',nonce:nonce(),challenge:nonce()});
  return {...x,calls,clear,drain,inspect};
}

test('each storage round checks all 75 documents exactly once while retaining all per-resource vetoes',async t=>{
  const x=await domain(t,75);
  const validate=()=>{
    assert.equal(x.heads.length,150);
    assert.equal(x.calls.length,6);
    assert.equal(new Set(x.calls.map(c=>c.q.challenge)).size,6);
    const rounds=new Set(x.calls.map(c=>c.round));
    assert.equal(rounds.size,2);
    for(const round of rounds)
      assert.deepEqual(x.calls.filter(c=>c.round===round).map(c=>c.q.resource).sort(),
        ['media-jobs','r2-writers','signed-uploads']);
    assert.equal(new Set(x.probes).size,12);
    assert.equal(x.operations.filter(r=>r.method==='GET').length,12);
    assert.equal(x.operations.filter(r=>r.url.endsWith('/plan-upload-hold')).length,2);
    const batches=x.operations.filter(r=>r.url.endsWith('/plan-storage-heads'));
    assert.equal(batches.length,2);
    assert.notEqual(batches[0].headers.get('x-storage-head-proof'),batches[1].headers.get('x-storage-head-proof'));
    return rounds;
  };
  await x.drain();
  const drain=validate();
  x.clear();
  const result=await Promise.all([x.inspect(),x.inspect()]);
  assert(result.every(r=>r.inFlight===0&&r.status==='held'&&r.resources.length===4));
  const live=validate();
  assert.equal(new Set([...live,...drain]).size,4);
});

test('a failed shared HEAD or a replay quarantines every participating resource',async t=>{
  for(const fault of [x=>x.opts.bad='plan-001',x=>x.opts.during=()=>x.rules[0].id='changed']){
    const x=await domain(t,2);
    await x.drain();
    const probes=x.calls.slice(-3);
    fault(x);
    const round=nonce();
    const settled=await Promise.allSettled(probes.map(({q})=>x.driver.inspectOwnership({...q,challenge:nonce()},round)));
    assert(settled.every(r=>r.status==='rejected'));
    assert.equal(x.db.prepare('select count(*) n from originals where closed=1').get().n,3);
  }
  const x=await domain(t,2);
  await x.drain();
  x.opts.replay=x.opts.last;
  await assert.rejects(x.inspect());
});

test('a missing participant or duplicate challenge never yields a standalone or cross-round proof',async t=>{
  for(const duplicate of [true,false]){
    const x=await domain(t,2);
    await x.drain();
    const probes=x.calls.slice(-3);
    x.clear();
    const round=nonce(),challenge=nonce();
    const results=await Promise.allSettled(probes.map(({q})=>x.driver.inspectOwnership(
      {...q,challenge:duplicate?challenge:nonce()},duplicate?round:nonce())));
    assert(results.every(r=>r.status==='rejected'));
    assert.equal(x.heads.length,0);
    assert.equal(x.db.prepare('select count(*) n from originals where closed=1').get().n,3);
  }
});
