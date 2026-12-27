import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runOperator,previewTransport} from '../vercel-app/scripts/plan-media-operator-v3.mjs';

const origin='https://fixture.supabase.co',org=randomUUID(),site='site',sha='a'.repeat(40);
const env={VERCEL:'1',VERCEL_ENV:'preview',VERCEL_TARGET_ENV:'preview',VERCEL_GIT_COMMIT_SHA:sha};
const modified='Sat, 03 Jan 2026 08:03:00 GMT',type='image/jpeg';
const bytes=new Uint8Array([255,216,255,1,2,3,4,5,6,7,8,9,255,217]);
const head={ok:true,size:bytes.length,etag:'one',lastModified:modified,contentType:type};
const image=()=>new Response(bytes,{headers:{etag:'"one"','content-type':type,'last-modified':modified}});
const base={organization_id:org,chantier_id:site,deleted_at:null};
const counts=n=>Object.values(n).every(v=>Number.isSafeInteger(v)&&v>=0);

function setup(size=false){
  const reserves=[],site_plans=[],tenant_media_objects=[],tenant_media_links=[];
  const data={reserves,site_plans,tenant_media_objects,tenant_media_links};
  const files=new Map(),storage=new Map(),copies=[],created=new Map();
  const events={io:0,get:0,opened:0,active:0,parallel:0,reads:0,queries:0};
  const add=(resource_type,row,legacy=false)=>{
    const plan=resource_type==='site_plans',key='test/'+row.id+(plan?'.pdf':'.jpg');
    const id=randomUUID();
    const ref=legacy?origin+'/storage/v1/object/public/photos/'+key:'btmedia://'+id;
    const asset={id,organization_id:org,object_key:key,bucket:plan?'documents':'photos',deleted_at:null,
      provider:legacy?'supabase':'r2',legacy_url:legacy?ref:null,status:'legacy',
      actual_size:null,etag:null,content_type:null};
    if(plan)row.uri=ref;
    else{row.photos.push({id:randomUUID(),uri:ref});row.photo_uri=ref;}
    tenant_media_objects.push(asset);
    for(const slot of plan?['uri']:['auto','photo_uri','photos:1'])
      tenant_media_links.push({resource_type,resource_id:row.id,asset_id:id,slot,organization_id:org});
    if(legacy){
      const pin={asset:id,id:randomUUID(),version:randomUUID(),etag:'one'};
      copies.push(pin);
      storage.set(key,{id:pin.id,version:pin.version,etag:'"one"',bucketId:'photos',name:key,contentType:type,size:bytes.length});
    }else files.set(key,{...head,contentType:plan?'application/pdf':undefined});
  };
  const nPlans=size?75:2,nRows=size?942:12,nActive=size?892:9;
  for(let i=0;i<nPlans;i++){
    const p={...base,id:randomUUID(),is_latest_revision:true,file_deleted_at:null,replaced_by_plan_id:null,file_type:'pdf'};
    site_plans.push(p);add('site_plans',p);
  }
  site_plans.push({...site_plans[0],id:randomUUID(),is_latest_revision:false});
  for(let i=0;i<nRows;i++){
    const r={...base,id:randomUUID(),plan_id:site_plans[i%nPlans].id,
      photos:[],photo_uri:null,archived_at:i>=nActive&&i<nRows-1?'yesterday':null,deleted_at:i===nRows-1?'today':null};
    reserves.push(r);
    if(i<2||i===nActive)add('reserves',r,true);
    else if(i<(size?813:6))add('reserves',r);
    if(i>=nActive-3&&i<nActive)r.photo_uri='file:///not-on-server/'+i;
  }
  const expected={reserves:nRows,active:nActive,plans:nPlans,pdfs:nPlans,photos:size?814:7,legacy:3,local:3};
  const audit={org,site,sha,expiry:Date.now()+600000,mode:'audit',expected};
  const copy={...audit,mode:'copy-legacy-photos',copies};
  const client={
    from(name){
      let rows=data[name];
      const q={
        select(cols,opts){assert.equal(opts.count,'exact');assert.ok(!cols.includes('*'));return q;},
        eq(k,v){rows=rows.filter(r=>r[k]===v);return q;},
        in(k,v){assert.ok(v.length<=48);rows=rows.filter(r=>v.includes(r[k]));return q;},
        order(){return q;},
        range(a,b){q.a=a;q.b=b;return q;},
        async abortSignal(signal){
          signal.throwIfAborted();events.queries++;
          return {data:structuredClone(rows.slice(q.a,Math.min(q.b+1,q.a+80))),count:rows.length,error:null};
        },
      };
      return q;
    },
    storage:{from(bucket){assert.equal(bucket,'photos');return {async info(k){
      return storage.has(k)?{data:structuredClone(storage.get(k))}:{error:{status:404}};
    }};}},
  };
  const io={
    async read(host,source){assert.equal(host,origin);assert.ok(storage.has(source.key));events.reads++;return image();},
    async head(k){return created.has(k)?head:{ok:false,status:404};},
    async createOnly(k,b){assert.ok(!created.has(k));created.set(k,b);return 200;},
    async get(k,etag){events.get++;assert.ok(created.has(k));assert.equal(etag,'one');return image();},
  };
  const resources={origin,client,copyIO(){events.io++;return io;},async head(k,s){
    events.active++;events.parallel=Math.max(events.parallel,events.active);
    await new Promise(resolve=>setImmediate(resolve));events.active--;
    s.throwIfAborted();
    if(files.get(k) instanceof Error)throw files.get(k);
    return files.get(k);
  }};
  const run=(c=audit,args=['--'+c.mode],other={})=>runOperator(
    {...env,BUILDTRACK_PLAN_MEDIA_OPERATOR:JSON.stringify(c),...other},args,async()=>{
      events.opened++;return resources;
    });
  return {run,audit,copy,data,events,files,storage,created,resources,io};
}
test('requires a current preview grant pinned to this commit and exactly one explicit operation',async()=>{
  const {run,audit,copy,events}=setup();
  for(const other of [{VERCEL:'0'},{VERCEL_ENV:'production'},{VERCEL_TARGET_ENV:'production'},
    {VERCEL_GIT_COMMIT_SHA:'b'.repeat(40)},{BUILDTRACK_PLAN_MEDIA_OPERATOR:''},
    {BUILDTRACK_PLAN_MEDIA_OPERATOR:JSON.stringify(audit).replace('"org":','"org":"x","org":')}])
    assert.equal((await run(audit,undefined,other)).failed,1);
  for(const c of [{...audit,expiry:Date.now()-1},{...audit,expiry:Date.now()+3700000},
    {...audit,copies:[]},{...audit,unknown:true},{...copy,copies:copy.copies.slice(0,2)},
    {...copy,copies:[copy.copies[0],copy.copies[0],copy.copies[2]]}])assert.equal((await run(c)).failed,1);
  assert.equal((await run(copy,['--audit'])).failed,1);
  assert.equal((await run(audit,[])).failed,1);
  assert.equal(events.opened,0);
  const script=fileURLToPath(new URL('../vercel-app/scripts/plan-media-operator-v3.mjs',import.meta.url));
  const child=spawnSync(process.execPath,[script,'--audit'],{env:{},encoding:'utf8'});
  assert.equal(child.status,1);assert.equal(child.stderr,'');assert.ok(counts(JSON.parse(child.stdout)));
});
test('read all 942 rows including archived and deleted, deduplicate slots and bound 811+75 HEADs',async()=>{
  const {run,events}=setup(true),r=await run();
  assert.ok(counts(r));assert.equal(r.failed,0);assert.equal(r.completed,1);assert.equal(r.notReady,1);
  assert.equal(r.reserves,942);assert.equal(r.active,892);assert.equal(r.archived,49);assert.equal(r.deleted,1);
  assert.equal(r.local,3);assert.equal(r.localActive,3);assert.equal(r.planRows,76);assert.equal(r.revisions,1);
  assert.equal(r.photos,814);assert.equal(r.photoHeads,811);assert.equal(r.planHeads,75);
  assert.equal(r.photoVerified,811);assert.equal(r.photoUnknownType,811);assert.equal(r.planVerified,75);
  assert.equal(r.sourceVerified,3);assert.equal(events.parallel,4);assert.equal(events.io+events.reads,0);
});
test('only numeric aggregates survive missing or malformed media, transient failures and private source errors',async()=>{
  const {run,files,storage}=setup(),[a,b,c,d,e]=files.keys();
  files.set(a,{ok:false,status:404});files.set(b,{...head,contentType:'text/html'});
  files.set(c,{...head,size:0});files.set(d,new Error('SECRET'));files.set(e,{ok:false,status:404});
  storage.delete([...storage.keys()][0]);
  const r=await run();
  assert.equal(r.planMissing,1);assert.equal(r.planMismatch,1);assert.equal(r.photoErrors,1);
  assert.equal(r.photoMissing,1);assert.equal(r.photoMismatch,1);assert.equal(r.sourceMissing,1);
  assert.ok(counts(r));assert.ok(!JSON.stringify(r).includes('SECRET'));
});
test('only pinned copies create private destinations, previous verified copies are reused',async()=>{
  const {run,copy,created,data,events}=setup(),original=structuredClone(data);
  const a=await run(copy),b=await run(copy);
  assert.equal(a.failed+b.failed,0);assert.equal(a.newCopies,3);assert.equal(b.newCopies,0);
  assert.equal(a.verifiedCopies+b.verifiedCopies,6);assert.equal(events.get,6);assert.equal(created.size,3);
  assert.deepEqual(original,data);assert.equal(a.notReady,1);assert.ok(counts(a));
});
test('reject inventory drift, wrong storage IDs, versions, ETags, revocation after GET, and changed source rows',async()=>{
  for(const field of ['asset','id','version','etag']){
    const {copy,run,events}=setup();copy.copies[1][field]=randomUUID();
    const r=await run(copy);assert.equal(r.failed,1);assert.equal(r.wrongPins,1);assert.equal(events.io,0);
  }
  const x=setup();x.copy.expected.photos++;assert.equal((await x.run(x.copy)).failed,1);assert.equal(x.events.io,0);
  const y=setup();y.io.read=async(host,source)=>{y.storage.get(source.key).version=randomUUID();return image();};
  assert.equal((await y.run(y.copy)).failed,1);assert.equal(y.created.size,0);
  const z=setup();z.resources.head=async()=>{z.data.reserves[0].photo_uri='other';return head;};
  assert.equal((await z.run(z.copy)).drift,1);assert.equal(z.events.io,0);
});
test('transport permits only source reads, R2 HEAD and explicit conditional copy requests',async()=>{
  const {audit,copy}=setup(),r2='https://account.r2.cloudflarestorage.com/bucket/';
  const dest=r2+'photos/plan-v3/'+org+'/'+copy.copies[0].asset+'/'+'c'.repeat(64)+'.jpg';
  const send=async(req,options)=>{assert.equal(options.redirect,'error');return 200;};
  const make=c=>previewTransport(c,new AbortController().signal,origin,'account','bucket',()=>{},send);
  const a=make(audit),b=make(copy);
  assert.equal(await a(r2+'item',{method:'HEAD'}),200);
  assert.equal(await a(origin+'/rest/v1/reserves'),200);
  for(const f of [a,b]){
    await assert.rejects(f(origin+'/rest/v1/reserves',{method:'POST'}));
    await assert.rejects(f(origin+'/storage/v1/object/public/photos/one'));
    await assert.rejects(f(r2+'item',{method:'DELETE'}));
    await assert.rejects(f(r2+'item',{method:'HEAD',headers:{authorization:'Bearer secret'}}));
    await assert.rejects(f('https://other.invalid/private',{method:'HEAD'}));
    await assert.rejects(f(dest,{method:'PUT'}));
  }
  const put={method:'PUT',headers:{'if-none-match':'*'}};
  await assert.rejects(a(dest,put));assert.equal(await b(dest,put),200);
});
test('a pinned deleted-only exclusion is checked without downloading or copying the object',async()=>{
  for(const deleted of [false,true]){
    const {copy,run,data,events,created}=setup();
    copy.copies[0].excludeDeleted=true;
    if(deleted){data.reserves[0].deleted_at='today';copy.expected.active--;}
    const r=await run(copy);
    assert.equal(r.failed,deleted?0:1);
    assert.equal(events.reads,deleted?2:0);
    assert.equal(created.size,deleted?2:0);
    if(deleted){
      assert.equal(r.excludedDeleted,1);
      assert.equal(r.verifiedCopies,2);
      assert.ok([...created.keys()].every(k=>!k.includes(copy.copies[0].asset)));
      assert.equal(data.reserves[0].deleted_at,'today');
    }
  }
});
