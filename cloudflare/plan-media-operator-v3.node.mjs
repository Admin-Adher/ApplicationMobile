import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runOperator,previewTransport,verifyOperatorPhotos} from '../vercel-app/scripts/plan-media-operator-v3.mjs';
import {actor,org,site,at,fixture,req} from './plan-d1-fixture.mjs';
import {assertPublishedPhotoCoverage,preparePlanPhotos} from './plan-photo-import-v3.mjs';
import worker from './plan-photo-v3.mjs';

const origin='https://fixture.supabase.co',sha='a'.repeat(40);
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

function excluded(x){
  const r=x.data.reserves[x.copy.expected.active];
  r.archived_at=null;r.deleted_at=at;
  Object.assign(x.data.reserves.at(-1),{deleted_at:null,archived_at:at});
  x.copy.copies[2].excludeDeleted=true;
}
function recover(x,baseline=randomUUID(),patch={}){
  const c={...x.copy,mode:'verify-legacy-photos',baseline,...patch};
  return verifyOperatorPhotos({...env,BUILDTRACK_PLAN_MEDIA_OPERATOR:JSON.stringify(c)},
    ['--verify-legacy-photos'],async()=>x.resources);
}

test('two restored copies, one deleted-only exclusion and three pending local references cannot supply a partial seed',async()=>{
  const x=setup(true);
  excluded(x);
  x.data.reserves[x.copy.expected.active-1].photo_uri='file://device/unavailable';
  const original=structuredClone(x.data);
  const copied=await x.run(x.copy);
  assert.equal(copied.newCopies,2);
  assert.equal(copied.verifiedCopies,2);
  assert.equal(copied.excludedDeleted,1);
  delete x.io.createOnly;
  const {report,seed}=await recover(x);
  assert.equal(report.failed,0);
  assert.equal(report.verifiedCopies,2);
  assert.equal(report.newCopies,0);
  assert.equal(report.excludedDeleted,1);
  assert.equal(report.pairsDeleted,1);
  assert.equal(report.pendingFiles,3);
  assert.equal(report.eligiblePairs,813);
  assert.equal(report.eligiblePairs+report.pendingFiles,report.pairsActive);
  assert.equal(report.readyToSeed,0);
  assert.equal(report.notReady,1);
  assert.equal(seed,null);
  assert.ok(counts(report));
  assert.equal(x.events.get,4);
  assert.equal(x.created.size,2);
  assert.deepEqual(original,x.data);
});

test('verification cannot create a missing copy or accept changed bytes, source identity, or an active exclusion',async()=>{
  for(const testCase of ['missing','bytes','source','exclusion','expired','cli']){
    const x=setup();
    excluded(x);
    assert.equal((await x.run(x.copy)).newCopies,2);
    let writes=0;
    x.io.createOnly=async()=>{writes++;throw Error('must never be called');};
    if(testCase==='missing')x.created.delete([...x.created.keys()][0]);
    if(testCase==='bytes')x.io.get=async()=>{
      const altered=bytes.slice();altered[4]++;
      return new Response(altered,{headers:image().headers});
    };
    if(testCase==='source')[...x.storage.values()][0].version=randomUUID();
    if(testCase==='exclusion') {
      x.data.reserves[x.copy.expected.active].deleted_at=null;
      x.copy.expected.active++;
    }
    if(testCase==='cli'){
      const c={...x.copy,mode:'verify-legacy-photos',baseline:randomUUID()};
      assert.equal((await x.run(c)).failed,1);
      continue;
    }
    const {report,seed}=await recover(x,randomUUID(),testCase==='expired'?{expiry:0}:{});
    assert.equal(report.failed,1);
    assert.equal(report.notReady,1);
    assert.equal(report.readyToSeed,0);
    if(testCase==='missing')assert.equal(report.copyMissing,1);
    assert.equal(seed,null);
    assert.equal(writes,0);
  }
});

const install=sql=>sql.exec(readFileSync(new URL('./plan-photo-v3.sql',import.meta.url),'utf8'));

// Simulate a later independently complete export. Both active photos and
// the deleted-only row remain linked to the exact original references.
async function complete(t,onSeed,retain=false) {
  const x=setup();
  excluded(x);
  const {reserves,tenant_media_links:links,tenant_media_objects:assets,site_plans:plans}=x.data;
  const owners=[reserves[0],reserves[1],reserves[x.copy.expected.active]];
  const rows=['one','two','deleted'];
  const retained=assets.find(a=>a.bucket==='photos'&&a.provider==='r2');
  if(retain){owners.push(reserves[2]);rows.push('independent');}
  const photos=owners.map(r=>r.photo_uri);
  const ctx=await fixture(t,({opts})=>{opts.pilot.requirePhotoRegistry=true;},{
    photoRef:photos[0],
    configurePhotoRows(records,pins){
      pins.push({...pins[0],id:rows[1],plan_number:2});
      records.push({...records[0],...pins[1],photo_uri:photos[1],photos:[{uri:photos[1]}]});
      records.push({...records[0],id:rows[2],deleted_at:at,photo_uri:photos[2],photos:[{uri:photos[2]}],
        plan_id:null,plan_number:null,plan_x:null,plan_y:null});
      if(retain)records.push({...records[2],id:rows[3],deleted_at:null,photo_uri:photos[3],photos:[{uri:photos[3]}]});
    },
    async afterImport({opts,inventory,sql}){
      install(sql);
      const full=inventory.reserves.reserves;
      const sheet=inventory.sheets.plans[0];
      const doc=inventory.sheets.assets[0];
      const l=links.filter(link=>link.resource_type==='reserves'&&owners.some(r=>r.id===link.resource_id));
      for(const link of l)link.resource_id=rows[owners.findIndex(r=>r.id===link.resource_id)];
      l.push({organization_id:org,asset_id:doc.id,resource_type:'site_plans',resource_id:sheet.id,slot:'uri'});
      links.splice(0,links.length,...l);
      assets.splice(0,assets.length,...assets.filter(a=>a.provider==='supabase'||(retain&&a===retained)),
        {...doc,etag:null,content_type:'application/pdf',actual_size:null});
      plans.splice(0,plans.length,sheet);
      x.files.set(doc.object_key,{...head,contentType:'application/pdf'});
      const fields=['id','organization_id','chantier_id','plan_id','archived_at','deleted_at','photo_uri','photos'];
      reserves.splice(0,reserves.length,...full.map(r=>Object.fromEntries(fields.map(k=>[k,r[k]]))));
      x.copy.expected={reserves:rows.length,active:rows.length-1,plans:1,pdfs:1,photos:rows.length,legacy:3,local:0};
      const source=structuredClone(x.data);
      assert.equal((await x.run(x.copy)).newCopies,2);
      delete x.io.createOnly;
      const verify=()=>recover(x,opts.pilot.baseline);
      const target={...opts,bucket:{head:async k=>retain&&k===retained.object_key?x.files.get(k):x.io.head(k)}};
      await onSeed({sql,full,target,verify,x,retained});
      assert.deepEqual(x.data,source);
    },
  });
  return {ctx,photos};
}

async function lookup(ctx,reserve,ref){
  const key=randomBytes(32).toString('hex'),path='/private/plan-v3/photo';
  const nonce=randomBytes(16).toString('hex'),time=String(Date.now());
  const body=JSON.stringify({actor,org,site,reserve,ref,client:'web',protocol:1,build:null});
  const digest=createHash('sha256').update(body).digest('hex');
  const sig=createHmac('sha256',key).update(['POST',path,time,nonce,digest].join('\n')).digest('hex');
  return worker.fetch(new Request('https://worker.invalid'+path,{method:'POST',body,headers:{
    'Content-Type':'application/json','x-bt-nonce':nonce,'x-bt-time':time,'x-bt-sig':sig,
  }}),{PLAN_DB:ctx.opts.db,PLAN_PHOTO_SECRET:key});
}
test('recover both active copies into a blocked D1 baseline and authorize only their exact owners after publication',async t=>{
  const {ctx,photos}=await complete(t,async({sql,full,target,verify,x})=>{
    const {report,seed}=await verify();
    assert.equal(report.failed,0);
    assert.equal(report.readyToSeed,1);
    assert.equal(report.eligibleAssets,2);
    assert.equal(report.pairsDeleted,1);
    assert.equal(report.verifiedCopies,2);
    assert.equal(report.newCopies,0);
    assert.equal(typeof seed,'function');
    await assert.rejects(seed({...target,pilot:{...target.pilot,baseline:randomUUID()}},full),/PHOTO_SCOPE/);
    const changed=structuredClone(full);changed[0].photo_uri=changed[1].photo_uri;
    await assert.rejects(seed(target,changed),/PHOTO_ROWS/);
    assert.deepEqual(await seed(target,full),{photos:2,assets:2});
    await assert.rejects(seed(target,full),/PHOTO_SCOPE/);
    const items=sql.prepare('SELECT reserve,ref,object_key FROM bt_photo_items ORDER BY reserve').all();
    assert.deepEqual(items.map(i=>i.reserve),['one','two']);
    for(const [i,p] of items.entries()){
      assert.equal(p.ref,full[i].photo_uri);
      assert.equal(x.created.has(p.object_key),true);
    }
    assert.equal(sql.prepare('SELECT sealed FROM bt_photo_sets').get().sealed,1);
    for(const [uri,reason] of [['file:///pending',/PHOTO_REFERENCE/],[full[1].photo_uri,/PHOTO_LINK/]]){
      const current=structuredClone(full);
      current[0].photo_uri=uri;
      await assert.rejects(assertPublishedPhotoCoverage(target.db,target.pilot,current,[full[0].plan_id]),reason);
    }
  });
  assert.equal((await lookup(ctx,'one',photos[0])).status,200);
  assert.equal((await lookup(ctx,'two',photos[1])).status,200);
  assert.equal((await lookup(ctx,'one',photos[1])).status,403);
  assert.equal((await lookup(ctx,'deleted',photos[2])).status,403);
  assert.equal((await lookup(ctx,'one','file:///unavailable')).status,403);
});

test('a missing seal prevents a strict publication, even after both copies were verified',async t=>{
  await assert.rejects(complete(t,async({sql,full,target,verify})=>{
    const a=await verify();
    await assert.rejects(a.seed({...target,bucket:{head:async()=>({...head,etag:'changed'})}},full),/PHOTO_HEAD/);
    const b=await verify();
    let calls=0;
    const verifyExternalFence=async c=>({...await target.verifyExternalFence(c),mediaWritersFenced:++calls===1});
    await assert.rejects(b.seed({...target,verifyExternalFence},full),/PHOTO_FENCE/);
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_sets').get().n,0);
  }),/PHOTO_UNSEALED/);
});

test('retain a verified independent R2 photo without a pin, Worker permission or reserve write',async t=>{
  const {ctx,photos}=await complete(t,async({sql,full,target,verify,x,retained})=>{
    const {report,seed}=await verify();
    assert.ok(counts(report));
    assert.equal(report.readyToSeed,1);
    assert.equal(report.eligiblePairs,3);
    assert.equal(report.pairsActive,3);
    assert.equal(report.pairsOnPlans,2);
    assert.equal(report.pairsUnassigned,1);
    assert.equal(report.unassignedPairs,1);
    assert.equal(report.unassignedAssets,1);
    assert.equal(report.excludedDeleted,1);
    assert.equal(x.created.size,2);
    const {baseline}=target.pilot;
    const row=full[3];
    sql.exec('SAVEPOINT incomplete');
    sql.prepare('INSERT INTO bt_photo_sets (baseline,org,site,expected) VALUES (?,?,?,0)').run(baseline,org,site);
    const add=(id,uri)=>sql.prepare('INSERT INTO bt_unassigned_photos VALUES (?,?,?,?,?,?,?,?,?)')
      .run(baseline,id,uri,retained.id,retained.object_key,head.etag,modified,head.size,type);
    for(const r of full.slice(0,3))assert.throws(()=>add(r.id,r.photo_uri),/invalid unassigned/);
    assert.throws(()=>add(row.id,full[0].photo_uri),/invalid unassigned/);
    assert.throws(()=>sql.exec('UPDATE bt_photo_sets SET sealed=1'),/incomplete unassigned/);
    assert.throws(()=>sql.prepare('INSERT INTO bt_photo_items VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(baseline,row.id,full[0].plan_id,row.photo_uri,retained.id,retained.object_key,head.etag,modified,head.size,type),
      /invalid photo link/);
    sql.exec('ROLLBACK TO incomplete; RELEASE incomplete');
    const seen=[];
    const bucket={head:async k=>{seen.push(k);return target.bucket.head(k);}};
    assert.deepEqual(await seed({...target,bucket},full),{photos:3,assets:3});
    assert.equal(seen.length,3);
    assert.equal(seen.filter(k=>k===retained.object_key).length,1);
    const item=sql.prepare('SELECT * FROM bt_unassigned_photos').get();
    assert.deepEqual({...item},{baseline,reserve:row.id,ref:row.photo_uri,asset:retained.id,object_key:retained.object_key,
      etag:head.etag,modified,bytes:head.size,format:'application/octet-stream'});
    assert.equal(sql.prepare('SELECT expected FROM bt_photo_sets WHERE sealed=1').get().expected,2);
    assert.deepEqual(sql.prepare('SELECT reserve FROM bt_photo_items ORDER BY reserve').all().map(r=>r.reserve),['one','two']);
    for(const q of ['DELETE FROM bt_unassigned_photos','UPDATE bt_unassigned_photos SET etag=42',
      'INSERT OR REPLACE INTO bt_unassigned_photos SELECT * FROM bt_unassigned_photos'])assert.throws(()=>sql.exec(q));
    await assert.rejects(seed(target,full),/PHOTO_SCOPE/);
    const check=rows=>assertPublishedPhotoCoverage(target.db,target.pilot,rows,[full[0].plan_id]);
    await check(full);
    await assert.rejects(check(full.slice(0,3)),/PHOTO_COUNT/);
    for(const [patch,reason] of [
      [{photo_uri:null,photos:[]},/PHOTO_COUNT/],[{photo_uri:full[0].photo_uri},/PHOTO_LINK/],
      [{photos:[{uri:'file:///pending'}]},/PHOTO_REFERENCE/],[{plan_id:'retired'},/PHOTO_PLAN/],
      [{plan_id:full[0].plan_id},/PHOTO_LINK/],[{id:'other'},/PHOTO_LINK/],
    ])await assert.rejects(check([...full.slice(0,3),{...row,...patch}]),reason);
  },true);
  assert.equal((await lookup(ctx,'one',photos[0])).status,200);
  assert.equal((await lookup(ctx,'independent',photos[3])).status,403);
  assert.equal((await lookup(ctx,'one',photos[3])).status,403);
  assert.equal((await lookup(ctx,'deleted',photos[2])).status,403);
  assert.deepEqual((await ctx.open()).visible.pins.map(p=>p.id),['one','two']);
  await assert.rejects(ctx.cmd.editReserve(req,{reserve:'independent',operation:randomUUID(),
    baseVersion:1,patch:{title:'Change'}}),/NOT_VISIBLE/);
  await ctx.service.rebuild();
  assert.equal((await lookup(ctx,'independent',photos[3])).status,403);
});

test('never accept a changed R2 object between verification and seal, even without initial tags',async t=>{
  await complete(t,async({sql,full,target,verify,retained})=>{
    assert.equal(retained.etag,null);
    assert.equal(retained.actual_size,null);
    assert.equal(retained.content_type,null);
    for(const [independent,patch] of [[true,{etag:'replaced'}],[true,{size:head.size+1}],
      [true,{contentType:'image/png'}],[true,{lastModified:'Sun, 04 Jan 2026 08:03:00 GMT'}],
      [false,{lastModified:'Sun, 04 Jan 2026 08:03:00 GMT'}]]){
      const {seed}=await verify();
      const bucket={head:async k=>{
        const current=await target.bucket.head(k);
        return (k===retained.object_key)===independent?{...current,...patch}:current;
      }};
      await assert.rejects(seed({...target,bucket},full),/PHOTO_HEAD/);
      assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_sets').get().n,0);
    }
    const {seed}=await verify();
    assert.deepEqual(await seed(target,full),{photos:3,assets:3});
  },true);
});

test('reject a lost plan photo during publication but preserve explicit soft deletion',async t=>{
  await complete(t,async({full,target,verify})=>{
    const {seed}=await verify();
    await seed(target,full);
    const check=rows=>assertPublishedPhotoCoverage(target.db,target.pilot,rows,[full[0].plan_id]);
    const [row,...rest]=full;
    await assert.rejects(check([{...row,photos:[],photo_uri:null},...rest]),/PHOTO_COUNT/);
    await assert.rejects(check(rest),/PHOTO_COUNT/);
    await check([{...row,photo_uri:null},...rest]);
    await check([{...row,deleted_at:at},...rest]);
    await check([{...row,archived_at:at},...rest]);
  },true);
});

test('count private iOS and drawing URIs as local and never substitute an unrelated photo',async()=>{
  const x=setup();
  excluded(x);
  const rows=x.data.reserves;
  rows[6].photo_uri='assets-library://asset/one?id=local';
  rows[6].photos=[{uri:rows[6].photo_uri}];
  rows[7].photo_uri='btlocal://'+randomUUID();
  rows[7].plan_id=null;
  rows[8].photo_uri='content://device/photo?id=2';
  const audit=await x.run();
  assert.equal(audit.localActive,3);
  assert.equal(audit.localUnassigned,1);
  assert.equal(audit.invalid,0);
  assert.equal((await x.run(x.copy)).newCopies,2);
  const {report,seed}=await recover(x);
  assert.equal(report.failed,0);
  assert.equal(report.pendingFiles,3);
  assert.equal(report.pendingUnassigned,1);
  assert.equal(report.readyToSeed,0);
  assert.equal(seed,null);
  assert.ok(counts(report));
});

test('reject missing R2 proof and roll back both registries when retention fails',async t=>{
  await assert.rejects(complete(t,async({sql,full,target,verify,retained})=>{
    for(const bad of [{ok:false,status:404},{...head,contentType:'text/html'}]){
      const {seed}=await verify();
      const bucket={head:k=>k===retained.object_key?bad:target.bucket.head(k)};
      await assert.rejects(seed({...target,bucket},full),/PHOTO_HEAD/);
    }
    const {seed}=await verify();
    sql.exec("CREATE TRIGGER reject_retention BEFORE INSERT ON bt_unassigned_photos BEGIN SELECT RAISE(ABORT,'no space'); END");
    await assert.rejects(seed(target,full),/no space/);
    for(const table of ['bt_photo_sets','bt_photo_items','bt_unassigned_photos'])
      assert.equal(sql.prepare('SELECT count(*) n FROM '+table).get().n,0);
    assert.equal(sql.prepare("SELECT count(*) n FROM bt_generations WHERE state='active'").get().n,0);
  },true),/PHOTO_UNSEALED/);
});

test('an older seal without independent evidence blocks publication even after the schema upgrade',async t=>{
  await assert.rejects(complete(t,async({sql,target,verify,full})=>{
    sql.exec(`DROP TRIGGER bt_unassigned_photo_finish;
      CREATE TRIGGER skip_retention BEFORE INSERT ON bt_unassigned_photos BEGIN SELECT RAISE(IGNORE); END`);
    const {seed}=await verify();
    await seed(target,full);
    sql.exec('DROP TRIGGER skip_retention');
    install(sql);
    assert.equal(sql.prepare('SELECT expected FROM bt_photo_sets WHERE sealed=1').get().expected,2);
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_items').get().n,2);
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_unassigned_photos').get().n,0);
  },true),/PHOTO_LINK/);
});

test('count unresolved independent references, prohibit a partial handoff and never infer their plan',async()=>{
  for(const plan_id of [null,'unknown']){
    const x=setup();
    excluded(x);
    x.data.reserves[2].plan_id=plan_id;
    x.data.reserves[6].plan_id=plan_id;
    const audit=await x.run();
    assert.equal(audit.pairsActive,9);
    assert.equal(audit.pairsOnPlans,7);
    assert.equal(audit.pairsUnassigned,plan_id===null?2:0);
    assert.equal(audit.pairsUnknownPlan,plan_id===null?0:2);
    assert.equal(audit.localUnassigned,plan_id===null?1:0);
    assert.equal((await x.run(x.copy)).newCopies,2);
    delete x.io.createOnly;
    const {report,seed}=await recover(x);
    assert.equal(report.failed,Number(plan_id!==null));
    if(plan_id===null){
      assert.equal(report.pendingFiles,3);
      assert.equal(report.pendingUnassigned,1);
      assert.equal(report.unassignedPairs,1);
      assert.equal(report.unassignedAssets,1);
    }
    assert.equal(report.readyToSeed,0);
    assert.equal(report.notReady,1);
    assert.equal(seed,null);
    assert.ok(counts(report));
  }
});

test('check both independent slots and reject a stale count, wrong owner, missing link or local URI',()=>{
  const x=setup();
  const pilot={org,site,baseline:randomUUID(),enabled:true,dataStore:'d1',syncLists:true};
  const row={...x.data.reserves[2],plan_id:null};
  const links=x.data.tenant_media_links.filter(l=>l.resource_id===row.id);
  const assets=x.data.tenant_media_objects.filter(a=>a.id===links[0].asset_id);
  const inventory={assets,links,expected:{photos:1,assets:1,links:links.length}};
  const run=(r,data=inventory)=>preparePlanPhotos(pilot,[r],['a'],data);
  for(const r of [row,{...row,photos:null},{...row,photo_uri:null}])assert.equal(run(r).length,1);
  assert.throws(()=>run(row,{...inventory,expected:{...inventory.expected,photos:0}}),/PHOTO_COUNT/);
  assert.throws(()=>run(row,{...inventory,links:links.map(l=>({...l,slot:'photos:2'}))}),/PHOTO_LINK/);
  assert.throws(()=>run({...row,id:'other'}),/PHOTO_INVENTORY/);
  assert.throws(()=>run({...row,plan_id:undefined}),/PHOTO_PLAN/);
  for(const uri of ['file:///missing','content://missing','ph://missing','blob:unavailable','data:image/png,123',
    'assets-library://asset/one?id=local','btlocal://'+randomUUID(),'  FiLe:///unavailable'])
    for(const patch of [{},{archived_at:at},{deleted_at:at}])
      assert.throws(()=>run({...row,...patch,photos:[{uri}]}),/PHOTO_REFERENCE/);
});

test('read-only preview limits verification to pinned reads, even with a write-capable bucket',async()=>{
  const {copy}=setup(),sent=[];
  const scope={...copy,mode:'verify-legacy-photos',baseline:randomUUID()};
  scope.copies[2].excludeDeleted=true;
  const r2='https://account.r2.cloudflarestorage.com/bucket/';
  const path=asset=>r2+'photos/plan-v3/'+org+'/'+asset+'/'+'c'.repeat(64)+'.jpg';
  const fetch=previewTransport(scope,new AbortController().signal,origin,'account','bucket',()=>{},async (req,opts)=>{
    assert.equal(opts.redirect,'error');assert.equal(opts.cache,'no-store');
    sent.push(req.method);return 200;
  });
  const a=path(copy.copies[0].asset),gone=path(copy.copies[2].asset);
  const old=origin+'/storage/v1/object/authenticated/photos/demo.jpg';
  const pinned={headers:{'if-match':'"tag"'}};
  const data=origin+'/rest/v1/reserves?organization_id=eq.';
  for(const name of [a,old]){
    await assert.rejects(fetch(name));
    await assert.rejects(fetch(name,{method:'PUT',headers:{'if-none-match':'*'}}));
    await assert.rejects(fetch(name,{method:'DELETE'}));
    assert.equal(await fetch(name,pinned),200);
  }
  await assert.rejects(fetch(gone,pinned));
  await assert.rejects(fetch(path(randomUUID()),pinned));
  await assert.rejects(fetch(a,{headers:{...pinned.headers,apikey:'private'}}));
  await assert.rejects(fetch(data+randomUUID()));
  await assert.rejects(fetch(data+org,{method:'POST'}));
  await assert.rejects(fetch(origin+'/storage/v1/object/public/photos/demo.jpg',pinned));
  assert.equal(await fetch(data+org),200);
  assert.equal(await fetch(a,{method:'HEAD'}),200);
  assert.deepEqual(sent,['GET','GET','GET','HEAD']);
});

test('preview inventory is closed without a scoped verification grant, returns counts only',async()=>{
  const operator=new URL('../vercel-app/scripts/plan-media-operator-v3.mjs',import.meta.url).href;
  const code='const m=await import('+JSON.stringify(operator)+');console.log(JSON.stringify(await m.verifyPreviewInventory()))';
  for(const input of [{},{...env,BUILDTRACK_PLAN_MEDIA_OPERATOR:JSON.stringify(setup().copy)}]){
    const child=spawnSync(process.execPath,['--input-type=module','-e',code],{env:input,encoding:'utf8'});
    assert.equal(child.status,0);assert.equal(child.stderr,'');
    const report=JSON.parse(child.stdout);
    assert.ok(counts(report));assert.equal(report.failed,1);assert.equal(report.progress,1);
    assert.equal(report.readyToSeed,0);
  }
});

async function withDeferred(){
  const x=setup();
  excluded(x);
  const deferredCovers=[];
  for(const [i,row] of x.data.reserves.entries()){
    Object.assign(row,{version:i+1,photo_annotations:null});
    if(!row.photo_uri?.startsWith('file:'))continue;
    row.photo_uri='file:///data/user/0/com.buildtrack.app/files/photos/reserve_'+(1000000000000+i)+'_abcde.jpeg';
    deferredCovers.push({reserve:row.id,plan:row.plan_id,version:row.version,uri:row.photo_uri});
  }
  assert.equal((await x.run(x.copy)).newCopies,2);
  delete x.io.createOnly;
  return {x,deferredCovers};
}

test('explicit private verification separates exactly the approved covers without writing or hiding pending files',async()=>{
  const {x,deferredCovers}=await withDeferred();
  const original=structuredClone(x.data);
  const {report,seed}=await recover(x,randomUUID(),{deferredCovers});
  assert.equal(report.failed,0,JSON.stringify(report));
  assert.equal(report.notReady,0);
  assert.equal(report.readyToSeed,1);
  assert.equal(typeof seed,'function');
  assert.equal(report.newCopies,0);
  assert.equal(report.deferredCovers,3);
  assert.equal(report.pendingFiles,3);
  assert.equal(report.eligiblePairs+report.pendingFiles,report.pairsActive);
  assert.ok(counts(report));
  assert.deepEqual(original,x.data);
  assert.equal((await recover(x)).seed,null);
  for(const mode of [x.audit,x.copy])assert.equal((await x.run({...mode,deferredCovers})).failed,1);
});

test('missing, duplicated, outdated or overbroad cover approvals cannot make an inventory ready',async()=>{
  for(const alter of [
    a=>a.pop(),a=>{a[2]=a[1];},a=>a[0].version++,a=>{a[0].plan=randomUUID();},
    a=>{a[0].uri+='x';},a=>{a[0].extra=true;},a=>{a[0].uri='https://invalid.example/img';},
    (a,x)=>{x.data.reserves.find(r=>r.id===a[0].reserve).photo_annotations=[{}];},
  ]){
    const {x,deferredCovers}=await withDeferred();
    alter(deferredCovers,x);
    const {report,seed}=await recover(x,randomUUID(),{deferredCovers});
    assert.equal(seed,null);
    assert.equal(report.notReady,1);
    assert.equal(report.readyToSeed,0);
    assert.equal(report.newCopies,0);
    assert.ok(counts(report));
  }
});
