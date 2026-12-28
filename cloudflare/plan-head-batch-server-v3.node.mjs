import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {verifyHeadBatch} from '../vercel-app/lib/plan-head-batch-v3.mjs';

const url='https://preview.invalid/api/plan-head-batch-v3';
const hex=n=>randomBytes(n).toString('hex');
const mac=(secret,body,label='request')=>createHmac('sha256',secret).update(label+'\n').update(body).digest('hex');
const pin=(env,entries)=>createHash('sha256').update(JSON.stringify([1,env.PLAN_READER_V3_ORG,
  env.PLAN_READER_V3_SITE,env.PLAN_HEAD_BATCH_BASELINE,entries])).digest('hex');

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
