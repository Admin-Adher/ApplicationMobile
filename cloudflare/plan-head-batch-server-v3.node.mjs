import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {createRequire,stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {publicationHeads,consumeLayerProof} from './plan-head-batch-v3.mjs';
import {layerTuple} from './plan-batch-layers-v3.mjs';
import {verifyHeadBatch} from '../vercel-app/lib/plan-head-batch-v3.mjs';

const url='https://preview.invalid/api/plan-head-batch-v3';
const hex=n=>randomBytes(n).toString('hex');
const mac=(secret,body,label='request')=>createHmac('sha256',secret).update(label+'\n').update(body).digest('hex');
const pin=(env,entries)=>createHash('sha256').update(JSON.stringify([1,env.PLAN_READER_V3_ORG,
  env.PLAN_READER_V3_SITE,env.PLAN_HEAD_BATCH_BASELINE,entries])).digest('hex');
function typescript(name,cache){
  const file=new URL('../lib/copilot/'+name+'.ts',import.meta.url);
  const source=stripTypeScriptTypes(readFileSync(file,'utf8')).replace("'./plan-page-cache'","'"+cache+"'");
  return 'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
}
const {preparedPart}=await import(typescript('prepared-plan',typescript('plan-page-cache')));
const digest=x=>createHash('sha256').update(x).digest('hex');

function fixture(n=2){
  const entries=Array.from({length:n},(_,i)=>['plan-'+String(i).padStart(3,'0'),randomUUID(),
    'documents/étage '+i+'.pdf','tag-'+i]);
  const env={PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_BASELINE:randomUUID(),
    PLAN_READER_V3_ORG:randomUUID(),PLAN_READER_V3_SITE:'chantier-école',PLAN_HEAD_BATCH_SECRET:hex(32),
    R2_ACCOUNT_ID:hex(16),R2_ACCESS_KEY_ID:hex(16),R2_SECRET_ACCESS_KEY:hex(32),R2_BUCKET:'sample'};
  env.PLAN_HEAD_BATCH_PIN=pin(env,entries);
  const state={requests:[],inFlight:0,peak:0,clients:0};
  class AwsClient {
    constructor(){state.clients++;}
    sign(target,init){
      return new Request(target,{...init,headers:{...init.headers,
        authorization:'AWS4-HMAC-SHA256 Credential='+env.R2_ACCESS_KEY_ID+'/test'}});
    }
  }
  const io={AwsClient,async send(req,{signal}){
    state.requests.push(req);
    state.inFlight++;
    state.peak=Math.max(state.inFlight,state.peak);
    try{
      assert.ok(!signal.aborted);
      if(state.before)await state.before(req,signal);
      return new Response(null,{status:state.status??200,headers:{
        etag:req.headers.get('if-match'),'content-length':'123',...state.headers}});
    }finally{state.inFlight--;}
  }};
  const payload=()=>[1,Date.now(),hex(16),entries];
  const run=({body=JSON.stringify(payload()),headers={},target=url,method='POST',signal}={})=>{
    const req=new Request(target,{method,signal,headers:{'content-type':'application/json',
      'x-bt-signature':mac(env.PLAN_HEAD_BATCH_SECRET,body),...headers},body});
    return verifyHeadBatch(req,env,io);
  };
  return {env,state,io,entries,payload,run};
}

async function refused(promise){
  const r=await promise;
  assert.equal(r.status,403);
  assert.equal(r.body,null);
  assert.equal(r.headers.get('cache-control'),'private, no-store');
  assert.equal(r.headers.has('x-bt-proof'),false);
  assert.ok([...r.headers.keys()].every(k=>!k.startsWith('access-control-')));
}

test('the proof covers the exact UTF-8 bytes of a complete 100-document set with four concurrent HEADs',async()=>{
  const x=fixture(100),body=JSON.stringify(x.payload());
  x.state.before=()=>new Promise(resolve=>setImmediate(resolve));
  const result=await x.run({body,headers:{'content-length':String(Buffer.byteLength(body))}});
  assert.equal(result.status,204);
  assert.equal(result.body,null);
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  assert.equal(result.headers.get('x-bt-proof'),mac(x.env.PLAN_HEAD_BATCH_SECRET,body,'checked'));
  assert.notEqual(result.headers.get('x-bt-proof'),mac(x.env.PLAN_HEAD_BATCH_SECRET,body));
  assert.equal(result.headers.has('access-control-allow-origin'),false);
  assert.equal(x.state.requests.length,100);
  assert.equal(x.state.peak,4);
  for(const [i,req] of x.state.requests.entries()){
    assert.equal(req.method,'HEAD');
    assert.equal(req.url,'https://'+x.env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/sample/documents/%C3%A9tage%20'+i+'.pdf');
    assert.equal(req.redirect,'manual');
    assert.equal(req.headers.get('if-match'),'"tag-'+i+'"');
    assert.equal(req.headers.has('x-bt-signature'),false);
    assert.equal(req.body,null);
  }
});

test('wrong scope, pin, mixed configuration or shared secrets refuse before any storage access',async()=>{
  for(const change of [e=>delete e.PLAN_HEAD_BATCH_MODE,e=>e.PLAN_HEAD_BATCH_MODE='preview',
    e=>e.PLAN_HEAD_BATCH_PIN=hex(32),e=>delete e.PLAN_HEAD_BATCH_PIN,e=>e.PLAN_READER_V3_ORG=randomUUID(),
    e=>e.PLAN_READER_V3_SITE='other',e=>e.PLAN_HEAD_BATCH_BASELINE=randomUUID(),
    e=>e.PLAN_HEAD_BATCH_SECRET='not-a-secret',e=>e.PLAN_OBJECTS={},e=>e.PLAN_R2_BUCKET='mixed',
    e=>e.BUILDTRACK_PLAN_COMMAND_SECRET=e.PLAN_HEAD_BATCH_SECRET,e=>e.PLAN_HEAD_BATCH_SECRET=e.PLAN_HEAD_BATCH_PIN,
    e=>e.PLAN_HEAD_BATCH_SECRET=e.R2_SECRET_ACCESS_KEY,e=>e.R2_BUCKET='../bucket',e=>delete e.R2_ACCESS_KEY_ID]){
    const x=fixture();
    change(x.env);
    await refused(x.run());
    assert.equal(x.state.clients,0);
    assert.equal(x.state.requests.length,0);
  }
});

test('the independent inventory prevents partial, substituted or unpinned objects even with a valid MAC',async()=>{
  for(const change of [e=>e.pop(),e=>e[0][0]='other',e=>e[0][1]=randomUUID(),
    e=>e[0][2]='documents/other.pdf',e=>e[0][3]='replaced']){
    const x=fixture();
    change(x.entries);
    await refused(x.run());
    assert.equal(x.state.clients,0);
  }
});

test('invalid or ambiguous inventories fail even when their digest matches',async()=>{
  for(const change of [e=>e.length=0,e=>e.reverse(),e=>e[0][0]=e[1][0],e=>e[0][0]='*',
    e=>e[0][1]=e[1][1],e=>e[1][1]='unknown',e=>e[0].push(null),e=>e[0][3]='"tag"',
    ...['../key','https://other.invalid/file','private/plan-v2/data','a?b','a//b'].map(key=>e=>e[0][2]=key)]){
    const x=fixture();
    change(x.entries);
    x.env.PLAN_HEAD_BATCH_PIN=pin(x.env,x.entries);
    await refused(x.run());
    assert.equal(x.state.clients,0);
  }
  await refused(fixture(101).run());
});

test('only the exact private POST contract reaches the storage client',async()=>{
  const x=fixture(),body=JSON.stringify(x.payload());
  for(const target of [url+'/',url+'?',url+'?debug',url+'#test',url.replace('https','http')])
    await refused(x.run({target}));
  await refused(x.run({method:'PUT'}));
  for(const headers of [{origin:'https://third.invalid'},{'sec-fetch-site':'cross-site'},
    {'access-control-request-method':'POST'},{authorization:'Bearer fixture'},{cookie:'test=true'},
    {'content-type':'text/plain'},{'content-encoding':'gzip'},{'content-length':'1'},
    {'x-bt-proof':'unused'},{'x-bt-signature':hex(32)},{'x-bt-signature':mac(x.env.PLAN_HEAD_BATCH_SECRET,body,'checked')}])
    await refused(x.run({body,headers}));
  for(const raw of [' '+body,body+'\n',Buffer.concat([Buffer.from([239,187,191]),Buffer.from(body)]),
    Buffer.from([255]),'{}','[','null','x'.repeat(131073)]){
    await refused(x.run({body:raw}));
  }
  for(const change of [p=>p[0]=2,p=>p[1]=Date.now()+60000,p=>p[1]=Date.now()-15001,
    p=>p[1]=null,p=>p[2]=hex(15),p=>p[2]='X'.repeat(32),p=>p.push('extra')]){
    const tuple=x.payload();
    change(tuple);
    await refused(x.run({body:JSON.stringify(tuple)}));
  }
  assert.equal(x.state.clients,0);
});

test('a late final response, cancellation or failed conditional read cannot create a proof',async()=>{
  for(const patch of [{status:412},{status:302},{headers:{etag:'"changed"'}},
    {headers:{'content-range':'bytes 0-5/8'}},{headers:{'content-encoding':'gzip'}},
    {before:()=>{throw Error('private data');}}]){
    const x=fixture(9);
    Object.assign(x.state,patch);
    await refused(x.run());
    assert.ok(x.state.requests.length>0&&x.state.requests.length<=4);
  }
  const controller=new AbortController(),a=fixture(1);
  a.state.before=()=>controller.abort();
  await refused(a.run({signal:controller.signal}));
  const now=Date.now,b=fixture(1),started=now();
  try{
    b.state.before=()=>{Date.now=()=>started+20000;};
    await refused(b.run());
    assert.equal(b.state.requests.length,1);
  }finally{Date.now=now;}
});

test('the installed Vercel signer performs a conditional HEAD without transport to the network',async t=>{
  const require=createRequire(new URL('../vercel-app/package.json',import.meta.url));
  try{require.resolve('aws4fetch');}catch{return t.skip('Install Vercel dependencies for the signer check');}
  const x=fixture(1);
  x.io.AwsClient=require('aws4fetch').AwsClient;
  assert.equal((await x.run()).status,204);
  const [req]=x.state.requests;
  assert.equal(req.method,'HEAD');
  assert.equal(req.headers.get('if-match'),'"tag-0"');
  assert.match(req.headers.get('authorization'),/SignedHeaders=[^,]*if-match/);
});

test('a previously valid response cannot authorize another publication nonce or survive a stale request',async t=>{
  const {publicationHeads}=await import('./plan-head-batch-v3.mjs');
  const {createHash,randomUUID,randomBytes}=await import('node:crypto');
  const org=randomUUID(),site='school',baseline=randomUUID(),asset=randomUUID(),plan='a';
  const secret=randomBytes(32).toString('hex');
  const digest=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
  const entries=[[plan,asset,'plans/a','one']];
  const cfg={PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_SECRET:secret,
    PLAN_HEAD_BATCH_PIN:digest([1,org,site,baseline,entries])};
  const rows=[{meta:{id:plan,file_type:'pdf'},candidate:{asset_id:asset,object_key:'plans/a',
    resource_id:plan,resource_type:'site_plans',organization_id:org,bucket:'documents',provider:'r2',status:'ready'},
    prepared:{version:2,assetId:asset,etag:'one',manifest:{version:2,store:'kv',
      binding:digest([2,org,site,plan,asset,'one',1])}}}];
  let response,slow=false,now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const verify=publicationHeads({...cfg,PLAN_HEAD_BATCH_ORIGIN:'https://example.vercel.app'},
    {org,site,baseline},async req=>{
      if(!response||slow){
        const {createHmac}=await import('node:crypto');
        const mac=createHmac('sha256',secret).update('checked\n'+await req.text()).digest('hex');
        response=new Response(null,{status:204,headers:{'x-bt-proof':mac}});
      }
      if(slow)now+=15001;
      return response;
    });
  const held=await verify(rows,'10'.repeat(16));
  assert.equal((await held.head('plans/a','one',plan,asset)).etag,'one');
  await assert.rejects(held.head('plans/a','one',plan,asset),/PLAN_HEAD_BATCH/);
  await assert.rejects(verify(rows,'20'.repeat(16)),/PLAN_HEAD_BATCH/);
  slow=true;
  await assert.rejects(verify(rows,'30'.repeat(16)),/PLAN_HEAD_BATCH/);
});

function packedFixture(count=2,replace={}){
  const x=fixture(count),{env,state,io,entries}=x;
  const scope={org:env.PLAN_READER_V3_ORG,site:env.PLAN_READER_V3_SITE,baseline:env.PLAN_HEAD_BATCH_BASELINE};
  Object.assign(env,{PLAN_HEAD_BATCH_LAYERS:'packed-v1',PLAN_READER_V3_KV_LAYOUT:'packed-v1',
    BUILDTRACK_PLAN_PACKED_SECRET:hex(32),BUILDTRACK_PLAN_STORE_SECRET:hex(32)});
  const pack=x=>gzipSync(JSON.stringify(x));
  const parts={image:Buffer.from([255,216,255,1,255,217]),
    geometry:pack({pageCount:1,width:100,height:70,features:[],partial:false}),
    detail:pack({pages:[{page:1,text:''}],lines:[]}),...replace};
  const data=Buffer.concat([parts.image,parts.geometry,parts.detail]);
  const groups=new Set(),catalog=entries.map(row=>{
    const [plan,asset,key,etag]=row;
    const manifest={version:2,store:'kv',id:randomUUID(),
      binding:digest(JSON.stringify([2,scope.org,scope.site,plan,asset,etag,1]))};
    for(const [name,bytes] of Object.entries(parts))manifest[name]={bytes:bytes.length,sha256:digest(bytes)};
    groups.add('private/plan-v2/'+manifest.id+'/packed-v1.bin');
    row.push(layerTuple(manifest));
    return {meta:{id:plan,file_type:'pdf'},candidate:{asset_id:asset,object_key:key,resource_id:plan,
      resource_type:'site_plans',organization_id:scope.org,bucket:'documents',provider:'r2',status:'ready'},
      prepared:{version:2,assetId:asset,etag,manifest}};
  });
  const repin=()=>env.PLAN_HEAD_BATCH_PIN=digest(JSON.stringify([2,scope.org,scope.site,scope.baseline,entries]));
  repin();
  const worker={PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_LAYERS:'packed-v1',PLAN_KV_LAYOUT:'packed-v1',
    PLAN_HEAD_BATCH_PIN:env.PLAN_HEAD_BATCH_PIN,PLAN_HEAD_BATCH_SECRET:env.PLAN_HEAD_BATCH_SECRET,
    PLAN_HEAD_BATCH_ORIGIN:'https://fixture.vercel.app'};
  const nonce=hex(16);
  const payload=()=>[2,Date.now(),nonce,entries,env.PLAN_HEAD_BATCH_PIN];
  const run=()=>x.run({body:JSON.stringify(payload())});
  state.reads=[];
  io.preparedPart=preparedPart;
  io.readPackedPlanKV=async(key,signal)=>{
    assert.ok(groups.has(key)&&!signal.aborted);
    state.reads.push(key);
    return new Response(data);
  };
  return {...x,parts,data,catalog,scope,worker,nonce,payload,run,repin};
}

test('one nonce proves all 75 conditional originals and every decoded packed layer exactly once',async()=>{
  const x=packedFixture(75);
  const verify=publicationHeads(x.worker,x.scope,req=>verifyHeadBatch(req,x.env,x.io));
  const proof=await verify(x.catalog,x.nonce);
  assert.equal(x.state.requests.length,75);
  assert.equal(x.state.reads.length,75);
  assert.equal(new Set(x.state.reads).size,75);
  assert.equal(JSON.stringify(proof),'{}');
  assert.equal(consumeLayerProof({},x.catalog,x.scope,x.nonce),false);
  assert.equal(consumeLayerProof(proof,x.catalog,x.scope,x.nonce),true);
  assert.equal(consumeLayerProof(proof,x.catalog,x.scope,x.nonce),false);
});

test('the detached signed snapshot rejects in-place changes while the sender awaits its response',async()=>{
  const mutations=[
    rows=>rows.pop(),rows=>rows.push(rows[1]),rows=>rows[1]=rows[0],
    ([r])=>r.meta.id='other',([r])=>r.meta.file_type='image',
    ...Object.entries({resource_id:'other',resource_type:'photos',organization_id:randomUUID(),
      bucket:'other',provider:'other',status:'legacy',asset_id:randomUUID(),object_key:'plans/b'})
      .map(([k,v])=>([r])=>r.candidate[k]=v),
    ([r])=>r.prepared.assetId=randomUUID(),([r])=>r.prepared.version=1,([r])=>r.prepared.etag='other',
    ...Object.entries({version:1,store:'r2',id:randomUUID(),binding:hex(32),extra:true})
      .map(([k,v])=>([r])=>r.prepared.manifest[k]=v),
    ...['image','geometry','detail'].flatMap(name=>[
      ([r])=>r.prepared.manifest[name].bytes++,
      ([r])=>r.prepared.manifest[name].sha256=hex(32),
      ([r])=>r.prepared.manifest[name].extra=true,
      ([r])=>delete r.prepared.manifest[name].bytes,
      ([r])=>r.prepared.manifest[name].bytes=String(r.prepared.manifest[name].bytes),
    ]),
  ];
  for(const mutate of mutations){
    const x=packedFixture();
    const original=structuredClone(x.catalog);
    const {promise,resolve}=Promise.withResolvers();
    const verify=publicationHeads(x.worker,x.scope,async req=>{
      await promise;
      return verifyHeadBatch(req,x.env,x.io);
    });
    const pending=verify(x.catalog,x.nonce);
    mutate(x.catalog);
    resolve();
    const proof=await pending;
    assert.throws(()=>consumeLayerProof(proof,x.catalog,x.scope,x.nonce),/PLAN_(HEAD_BATCH|BATCH_LAYERS)/);
    assert.equal(consumeLayerProof(proof,original,x.scope,x.nonce),false);
  }
});

test('the scoped pin and both MACs cover exact canonical bytes regardless of catalog order',async()=>{
  const x=packedFixture(3);
  const {scope,worker,catalog,nonce}=x;
  const verify=publicationHeads(worker,scope,async req=>{
    const raw=await req.clone().text(),[,when]=JSON.parse(raw);
    assert.equal(raw,JSON.stringify([2,when,nonce,x.entries,worker.PLAN_HEAD_BATCH_PIN]));
    assert.equal(req.headers.get('x-bt-signature'),mac(worker.PLAN_HEAD_BATCH_SECRET,raw));
    const reply=await verifyHeadBatch(req,x.env,x.io);
    assert.equal(reply.headers.get('x-bt-proof'),mac(worker.PLAN_HEAD_BATCH_SECRET,raw,'checked'));
    return reply;
  });
  const proof=await verify(catalog.toReversed(),nonce);
  assert.equal(consumeLayerProof(proof,structuredClone(catalog),scope,nonce),true);
});

test('rejects substitution after the reply, crossed nonces, stale evidence and cross-version proofs',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const x=packedFixture();
  let replay;
  const verify=publicationHeads(x.worker,x.scope,async req=>replay??=await verifyHeadBatch(req,x.env,x.io));
  const receipt=()=>verify(x.catalog,x.nonce);
  const changed=structuredClone(x.catalog);
  changed[0].prepared.manifest.detail.sha256=hex(32);
  for(const [catalog,scope,nonce] of [[changed,x.scope,x.nonce],[x.catalog,x.scope,hex(16)],
    [x.catalog,{...x.scope,baseline:randomUUID()},x.nonce]]){
    const proof=await receipt();
    assert.throws(()=>consumeLayerProof(proof,catalog,scope,nonce),/PLAN_HEAD_BATCH/);
    assert.equal(consumeLayerProof(proof,x.catalog,x.scope,x.nonce),false);
  }
  await assert.rejects(verify(x.catalog,hex(16)),/PLAN_HEAD_BATCH/);
  const proof=await receipt();
  now+=15001;
  assert.throws(()=>consumeLayerProof(proof,x.catalog,x.scope,x.nonce),/PLAN_HEAD_BATCH/);
  const other=fixture();
  await refused(other.run({body:JSON.stringify(x.payload())}));
  const y=packedFixture();
  const body=JSON.stringify([1,now,y.nonce,y.entries.map(row=>row.slice(0,4))]);
  const req=new Request(url,{method:'POST',body,headers:{'content-type':'application/json',
    'x-bt-signature':mac(y.env.PLAN_HEAD_BATCH_SECRET,body)}});
  await refused(verifyHeadBatch(req,y.env,y.io));
  assert.equal(y.state.clients,0);
});

test('a signed but unpinned, malformed or mixed layer inventory never reaches storage',async()=>{
  for(const change of [
    x=>x.entries[0][4][4][1]=hex(32),x=>x.entries[0][4][5][0]++,x=>x.entries[0][4][6][1]=hex(32),
    x=>x.entries[0][4][0]=1,x=>x.entries[0][4][1]='r2',x=>x.entries[0][4][3]=hex(32),
    x=>x.entries[0][4][2]=x.entries[1][4][2],x=>x.entries[0][4][6][0]=2000000,
    x=>x.entries[0][4][4][0]=1050001,x=>x.entries[0][4][5].push('extra'),
    x=>x.env.PLAN_HEAD_BATCH_LAYERS='bad',x=>x.env.PLAN_KV_LAYOUT='packed-v1',
    x=>delete x.env.PLAN_READER_V3_KV_LAYOUT,x=>delete x.io.readPackedPlanKV,
    x=>x.env.BUILDTRACK_PLAN_PACKED_SECRET=x.env.BUILDTRACK_PLAN_STORE_SECRET,
    x=>x.env.BUILDTRACK_PLAN_PACKED_SECRET=x.env.PLAN_HEAD_BATCH_SECRET]){
    const x=packedFixture();
    change(x);
    await refused(x.run());
    assert.equal(x.state.clients,0);
  }
  for(const change of [m=>m[3]=hex(32),m=>m[0]=1,m=>m[2]='../a',m=>m[4][0]=0,m=>m[6][0]=2000000]){
    const x=packedFixture();
    change(x.entries[0][4]);
    x.repin();
    await refused(x.run());
    assert.equal(x.state.clients,0);
  }
  const x=packedFixture();
  const verify=publicationHeads(x.worker,x.scope,()=>assert.fail('no network'));
  x.catalog[0].prepared.manifest.review=true;
  await assert.rejects(verify(x.catalog,x.nonce),/PLAN_BATCH_LAYERS/);
  assert.throws(()=>publicationHeads({...x.worker,PLAN_KV_LAYOUT:undefined},x.scope),/PLAN_HEAD_BATCH/);
});

test('missing bytes, any damaged layer, failed decode and cancellation never issue a batch proof',async()=>{
  for(const patch of [
    {status:206},{status:404},{headers:{location:'https://other.invalid'}},
    {headers:{'content-encoding':'gzip'}},{headers:{'content-range':'bytes 0-5/8'}},
    {headers:{'content-length':'12'}}]){
    const x=packedFixture(1);
    x.io.readPackedPlanKV=async()=>new Response(x.data,patch);
    await refused(x.run());
  }
  for(const index of [0,1,2,3,4]){
    const x=packedFixture(1),{image,geometry}=x.parts;
    const damaged=Buffer.from(x.data);
    if(index<3)damaged[[0,image.length,image.length+geometry.length][index]]^=1;
    x.io.readPackedPlanKV=async()=>new Response(index===4?Buffer.concat([damaged,Buffer.alloc(1)]):
      index===3?damaged.subarray(1):damaged);
    await refused(x.run());
  }
  for(const replace of [
    {image:Buffer.from('bad')},{detail:Buffer.from('invalid gzip')},
    {geometry:gzipSync(Buffer.alloc(2000001))},{geometry:gzipSync('{"width":0}')},
    {detail:gzipSync('{"pages":[{"page":2,"text":"wrong"}],"lines":[]}')}]){
    const x=packedFixture(1,replace);
    await refused(x.run());
  }
  const x=packedFixture(1),controller=new AbortController();
  const body=JSON.stringify(x.payload());
  x.io.readPackedPlanKV=async()=>{controller.abort();return new Response(x.data);};
  const req=new Request(url,{method:'POST',signal:controller.signal,body,headers:{'content-type':'application/json',
    'x-bt-signature':mac(x.env.PLAN_HEAD_BATCH_SECRET,body)}});
  await refused(verifyHeadBatch(req,x.env,x.io));
});
