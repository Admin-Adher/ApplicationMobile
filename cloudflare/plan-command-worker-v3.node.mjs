import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire,stripTypeScriptTypes} from 'node:module';
import {commandStorage} from './plan-storage-client-v3.mjs';
import {gzipSync} from 'node:zlib';
import {fixture,actor,site,org,token,create,plan} from './plan-d1-fixture.mjs';
import {createPlanCommandWorker} from './plan-command-worker-v3.mjs';
import {verifyHeadBatch} from '../vercel-app/lib/plan-head-batch-v3.mjs';
import {layerTuple} from './plan-batch-layers-v3.mjs';

// Load precisely the shared TypeScript decoder without making this test
// depend on an app build or on the Worker package being installed.
function typescript(name,cache) {
  const path=new URL('../lib/copilot/'+name+'.ts',import.meta.url);
  const source=stripTypeScriptTypes(readFileSync(path,'utf8')).replace("'./plan-page-cache'","'"+cache+"'");
  return 'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
}
const {preparedPart}=await import(typescript('prepared-plan',typescript('plan-page-cache')));
const digest=x=>createHash('sha256').update(x).digest('hex');
const secret=()=>randomBytes(32).toString('hex');
const cron=()=>({scheduledTime:Date.now(),cron:'* * * * *'});

async function setup(t,store='kv',additionalActors=[],AwsClient,compact=false,configureManifest){
  const history=[],objects=new Map(),mode={};
  let packedKey;
  const image=Buffer.from([255,216,255,1,255,217]);
  const pack=x=>gzipSync(JSON.stringify(x));
  const parts={image,geometry:pack({pageCount:1,width:100,height:70,features:[],partial:false}),
    detail:pack({pages:[{page:1,text:''}],lines:[]})};
  const x=await fixture(t,({opts})=>{opts.ttlMs=45000;},{additionalActors,compact,configurePrepared(prepared) {
    const m=prepared.manifest;
    m.store=store;m.id=randomUUID();
    for(const [key,body] of Object.entries(parts)){
      m[key]={bytes:body.length,sha256:digest(body)};
      objects.set('private/plan-v2/'+m.id+'/'+key+(key==='image'?'.jpg':'.json.gz'),body);
    }
    packedKey='private/plan-v2/'+m.id+'/packed-v1.bin';
    configureManifest?.(m);
  }});
  const {opts,sql}=x;
  const {issuer,baseline,admissions}=opts.pilot;
  const key=secret();
  const env={PLAN_DB:opts.db,PLAN_WRITES_V3_MODE:'active',
    PLAN_COMMAND_PILOT:JSON.stringify({org,site,baseline,issuer,admissions}),PLAN_COMMAND_SECRET:key,
    PLAN_READER_FINGERPRINT:digest(secret()),PLAN_SYNC_FINGERPRINT:digest(secret()),
    PLAN_AUTH_ISSUER:issuer,PLAN_AUTH_PUBLISHABLE_KEY:'sb_publishable_'+secret(),
    PLAN_ACCOUNTS:{connectionString:'postgresql://account.invalid/db'},
    PLAN_FENCE:{async verifyFence(claim){
      history.push('fence/'+claim.operation);
      const proof=await opts.verifyExternalFence(claim);
      return mode.fence?mode.fence(proof):proof;
    }},
    PLAN_ROSTER:{async listSessions(query){
      history.push('roster');
      const reply={...query,sessions:[{token}],expires:Date.now()+60000};
      return mode.sessions?mode.sessions(reply):reply;
    }},
    PLAN_RENEW_MODE:'active',
    PLAN_OBJECTS:{async head(key){
      history.push('head');
      assert.equal(key,'plans/a');
      return {etag:mode.etag??'one'};
    },async get(path){history.push('r2');return {body:stream(path)};}},
    PLAN_PARTS:{async get(path,type){
      assert.equal(type,'stream');history.push('kv');return stream(path);
    }}};
  function stream(path){
    assert.ok(objects.has(path));
    const data=mode.corrupt?Buffer.from('bad'):objects.get(path);
    return new Response(data).body;
  }
  class Pool {
    constructor(config){
      this.publication=config.connectionString==='postgresql://publish.invalid/db';
      if(!this.publication)assert.equal(config.connectionString,env.PLAN_ACCOUNTS.connectionString);
    }
    async connect(){history.push('connect');return opts.pool.connect();}
    query(){assert.fail('no direct SQL');}
    async end(){history.push('close');}
  }
  const worker=createPlanCommandWorker({Pool,preparedPart,AwsClient,
    createPublicationDirectory({pool,pilot}){
      assert.equal(pool.publication,true);
      return {resolveAll:request=>mode.resolve(request,pilot)};
    },
    async send(url,init){
    if(url instanceof Request)return mode.storage(url,objects);
    history.push('getUser');
    assert.equal(url,issuer+'/user');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.apikey,env.PLAN_AUTH_PUBLISHABLE_KEY);
    assert.equal(init.headers.authorization,'Bearer '+token);
    assert.equal(init.method,'GET');
    return mode.redirect?Response.redirect('https://other.invalid/',307):Response.json(mode.user??{id:actor,is_anonymous:false});
  }});
  const operation=randomUUID();
  function run(patch={},path='create',signingKey=key,input={...create,operation}){
    const body=JSON.stringify({org,site,actor,client:'web',protocol:'2',build:null,credential:digest(token),input});
    const time=String(Date.now()),nonce=randomBytes(16).toString('hex'),route='/private/plan-v3/'+path;
    const sig=createHmac('sha256',signingKey).update(['POST',route,time,nonce,digest(body)].join('\n')).digest('hex');
    return worker.fetch(new Request('https://command.invalid'+route,{method:'POST',body,headers:{
      'content-type':'application/json',authorization:'Bearer '+token,'x-bt-time':time,'x-bt-nonce':nonce,
      'x-bt-sig':sig}}),{...env,...patch});
  }
  const active=()=>sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get()?.gen;
  const claims=()=>sql.prepare("SELECT count(*) n FROM bt_plan_writers").get().n;
  return {...x,env,worker,run,mode,history,active,claims,operation,objects,packedKey,parts};
}

for(const store of ['kv','r2'])test('the private command entry publishes checked '+store+' layers after a signed edit',async t=>{
  const x=await setup(t,store);
  const result=await x.run();
  assert.equal(result.status,200);
  const ack=await result.json();
  assert.equal(ack.operation,x.operation);
  assert.equal(ack.refresh,'published');
  assert.equal(ack.result.plan_number,21);
  assert.equal(x.list('reserves').length,1);
  assert.equal(x.history.filter(s=>s===store).length,3);
  assert.equal(x.history.filter(s=>s==='getUser').length,3);
  assert.equal(x.history.filter(s=>s==='connect').length,3);
  assert.equal(x.history.at(-1),'close');
  assert.equal(x.history.includes('roster'),false);
  assert.equal(x.history.includes('head'),true);
  assert.ok(x.history.includes('fence/publish'));
  assert.deepEqual(await (await x.run()).json(),ack);
  assert.equal(x.list('reserves').length,1);
  const current=x.active();
  const progress=await x.run({},'read-progress',x.env.PLAN_COMMAND_SECRET,
    {plan,sourceRef:x.list('site_plans')[0][2].uri});
  assert.equal(progress.status,200);
  assert.equal(x.active(),current);
});

test('missing bindings, secret reuse and unsigned or unknown paths never enter the writer',async t=>{
  const x=await setup(t),{env,history}=x;
  const claims=x.claims();
  for(const key of ['PLAN_FENCE','PLAN_OBJECTS','PLAN_DB','PLAN_COMMAND_SECRET','PLAN_COMMAND_PILOT',
    'PLAN_PARTS','PLAN_ACCOUNTS','PLAN_AUTH_PUBLISHABLE_KEY','PLAN_AUTH_ISSUER','PLAN_WRITES_V3_MODE']){
    const result=await x.run({[key]:null});
    assert.equal(result.status,503);assert.equal(await result.text(),'');
  }
  for(const patch of [
    {PLAN_SYNC_FINGERPRINT:digest(env.PLAN_COMMAND_SECRET)},
    {PLAN_READER_FINGERPRINT:env.PLAN_SYNC_FINGERPRINT},
    {PLAN_COMMAND_PILOT:env.PLAN_COMMAND_PILOT.replace('{','{"site":"override",')},
    {PLAN_AUTH_ISSUER:'https://other.invalid/auth/v1'},
    {PLAN_AUTH_PUBLISHABLE_KEY:'service_role'},
  ])assert.equal((await x.run(patch)).status,503);
  assert.equal((await x.run({},'publish')).status,403);
  assert.equal((await x.run({},'create',secret())).status,403);
  assert.ok(history.every(s=>s==='close'));
  assert.equal(x.claims(),claims);
});

test('missing account, stale session and every invalid barrier stop before a claim',async t=>{
  const x=await setup(t),claims=x.claims();
  x.mode.redirect=true;
  assert.equal((await x.run()).status,503);
  x.mode.redirect=false;
  x.mode.user={id:randomUUID(),is_anonymous:false};
  assert.equal((await x.run()).status,503);
  delete x.mode.user;x.flags.live=false;
  assert.equal((await x.run()).status,503);
  x.flags.live=true;
  for(const k of ['membershipsFenced','mediaWritersFenced','sourceWritesFenced','reviewsFenced',
    'ddlFenced','legacyRoutesFenced','nonce','operation','baseline','site','org','validUntil']){
    x.mode.fence=p=>({...p,[k]:k==='validUntil'?Date.now()-1:false});
    assert.equal((await x.run()).status,503);
  }
  assert.equal(x.claims(),claims);
  assert.ok(x.active());
});

test('multi-user activation never silently falls back to one bearer or an incomplete directory',async t=>{
  const x=await setup(t),claims=x.claims(),cfg=JSON.parse(x.env.PLAN_COMMAND_PILOT);
  cfg.admissions.push({...cfg.admissions[0],actor:randomUUID()});
  const PLAN_COMMAND_PILOT=JSON.stringify(cfg);
  assert.equal((await x.run({PLAN_COMMAND_PILOT,PLAN_ROSTER:null})).status,503);
  assert.equal((await x.run({PLAN_COMMAND_PILOT})).status,503);
  x.mode.sessions=r=>({...r,sessions:cfg.admissions.map(pin=>({...pin,role:'admin',permissions:{}}))});
  assert.equal((await x.run({PLAN_COMMAND_PILOT})).status,503);
  x.mode.sessions=r=>({...r,sessions:[{token},{token}]});
  assert.equal((await x.run({PLAN_COMMAND_PILOT})).status,503);
  assert.equal(x.claims(),claims);
  assert.ok(x.active());
});

test('only signed progress reads need just the requesting live session on a multi-user site',async t=>{
  const x=await setup(t),claims=x.claims(),before=x.active(),cfg=JSON.parse(x.env.PLAN_COMMAND_PILOT);
  cfg.admissions.push({...cfg.admissions[0],actor:randomUUID()});
  const patch={PLAN_COMMAND_PILOT:JSON.stringify(cfg),PLAN_ROSTER:null};
  const input={plan,sourceRef:x.list('site_plans')[0][2].uri};
  const read=(key=x.env.PLAN_COMMAND_SECRET)=>x.run(patch,'read-progress',key,input);
  assert.equal((await read(secret())).status,403);
  assert.equal((await read()).status,200);
  assert.ok(x.history.includes('getUser')&&x.history.includes('connect'));
  x.flags.live=false;
  assert.equal((await read()).status,503);
  x.flags.live=true;
  x.mode.fence=p=>({...p,membershipsFenced:false});
  assert.equal((await read()).status,503);
  delete x.mode.fence;
  assert.equal((await x.run(patch)).status,503);
  await assert.rejects(x.worker.scheduled(cron(),{...x.env,...patch}),/PLAN_RENEWAL/);
  assert.equal(x.claims(),claims);
  assert.equal(x.active(),before);
  assert.equal(x.history.includes('roster'),false);
});

for(const mode of ['etag','corrupt'])test('a stale prepared object leaves a committed edit pending without publication '+mode,async t=>{
  const x=await setup(t);
  x.mode[mode]='changed';
  const response=await x.run();
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.result.status,'ok');assert.equal(result.refresh,'pending');
  assert.equal(x.active(),undefined);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='receipts'").get().n,1);
  await assert.rejects(x.worker.scheduled(cron(),x.env),/PLAN_RENEWAL/);
});

test('renewal checks the exact live roster, renews only near expiry and never extends baseline grants',async t=>{
  const x=await setup(t),before=x.active(),claims=x.claims();
  for(const patch of [{expires:0},{nonce:'other'},{site:'other'},{sessions:[]},{baseline:randomUUID()}]){
    x.mode.sessions=r=>({...r,...patch});
    await assert.rejects(x.worker.scheduled(cron(),x.env),/PLAN_RENEWAL/);
  }
  assert.equal(x.claims(),claims);
  assert.equal(x.active(),before);
  delete x.mode.sessions;
  await x.worker.scheduled(cron(),x.env);
  const next=x.active();
  assert.ok(next&&next!==before);
  assert.equal(x.history.includes('head'),true);
  await x.worker.scheduled(cron(),x.env);
  assert.equal(x.active(),next);
  const expiry=x.sql.prepare('SELECT max(valid_until) n FROM bt_grants WHERE gen=?');
  assert.ok(expiry.get(next).n<=expiry.get(x.opts.pilot.baseline).n);
});

test('revocation racing a renewal blocks the claim before a new grant or publication',async t=>{
  const x=await setup(t),before=x.active(),claims=x.claims();
  x.mode.sessions=reply=>{
    x.sql.prepare("UPDATE bt_generations SET state='blocked' WHERE gen=?").run(before);
    return reply;
  };
  await assert.rejects(x.worker.scheduled(cron(),x.env),/PLAN_RENEWAL/);
  assert.equal(x.claims(),claims);
  assert.equal(x.active(),undefined);
});

async function accountOnly(t,compact=false) {
  const others=Array.from({length:8},()=>randomUUID());
  const x=await setup(t,'kv',others,undefined,compact);
  const patch={...(compact?{PLAN_PROJECTION_MODE:'compact'}:{}),PLAN_PUBLICATION_MODE:'directory',PLAN_ROSTER:undefined,
    PLAN_PUBLICATION_ACCOUNTS:{connectionString:'postgresql://publish.invalid/db'}};
  const calls=[],approvedUntil=Date.now()+210000;
  x.mode.fence=p=>({...p,liveReadersOnly:true});
  x.mode.resolve=({org:o,site:s,baseline,nonce},pilot)=>{
    assert.deepEqual([o,s,baseline],[org,site,x.opts.pilot.baseline]);
    assert.match(nonce,/^[a-f0-9]{32}$/);
    calls.push(nonce);
    const results=pilot.admissions.map(pin=>({...pin,org,site,role:'conducteur',actorName:'Reader',
      permissionsOverride:{},permissions:x.flags.role.permissions,approvedUntil,expires:Date.now()+59000}));
    return x.mode.change?x.mode.change(results,calls.length):results;
  };
  return {...x,patch,calls,approvedUntil};
}

test('one live caller publishes for nine approved accounts without impersonating offline users',async t=>{
  const x=await accountOnly(t);
  const r=await x.run(x.patch);
  assert.equal(r.status,200);
  assert.equal((await r.json()).refresh,'published');
  assert.equal(x.history.includes('roster'),false);
  assert.equal(x.history.filter(k=>k==='getUser').length,2);
  assert.equal(x.calls.length,4);
  assert.notEqual(x.calls[0],x.calls[1]);
  assert.equal(new Set(x.calls.slice(1)).size,1);
  const grants=x.sql.prepare('SELECT actor,valid_until FROM bt_grants WHERE gen=?').all(x.active());
  assert.equal(grants.length,9);
  assert.ok(grants.every(g=>g.valid_until===x.approvedUntil));
  x.flags.live=false;
  const before=x.active();
  assert.equal((await x.run(x.patch)).status,503);
  assert.equal(x.active(),before);
  assert.equal(x.calls.length,4);
});

test('missing pins, expired proofs and unsafe reader modes stop before the first invalidation',async t=>{
  const x=await accountOnly(t),before=x.active(),claims=x.claims();
  for(const options of [
    {PLAN_PUBLICATION_MODE:'other'},{PLAN_PUBLICATION_ACCOUNTS:x.env.PLAN_ACCOUNTS},
    {PLAN_PUBLICATION_ACCOUNTS:undefined},{PLAN_ROSTER:x.env.PLAN_ROSTER},
    {PLAN_FENCE:{verifyFence:x.opts.verifyExternalFence}},
  ])assert.equal((await x.run({...x.patch,...options})).status,503);
  for(const change of [r=>r.slice(1),r=>r.map(()=>r[0]),...
    [{companyId:'other'},{roleVersion:6},{actor:randomUUID()},{role:'admin'},{token},
      {expires:Date.now()-1},{approvedUntil:0},{permissionsOverride:{canExport:false}}]
    .map(p=>r=>[{...r[0],...p},...r.slice(1)])]){
    x.mode.change=change;
    assert.equal((await x.run(x.patch)).status,503);
  }
  assert.equal(x.active(),before);
  assert.equal(x.claims(),claims);
});

test('approval drift during the last publication check quarantines the committed write',async t=>{
  const x=await accountOnly(t);
  x.mode.change=(r,i)=>i===3?[{...r[0],actorName:'changed'},...r.slice(1)]:r;
  const result=await (await x.run(x.patch)).json();
  assert.equal(result.result.status,'ok');
  assert.equal(result.refresh,'pending');
  assert.equal(x.active(),undefined);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE status='uncertain'").get().n,1);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='receipts'").get().n,1);
});

test('optional cleanup retires only expired derived views and keeps the baseline, claims and journals',async t=>{
  const x=await setup(t),old=x.active(),base=x.opts.pilot.baseline;
  const count=table=>x.sql.prepare('SELECT count(*) n FROM '+table).get().n;
  const state=g=>x.sql.prepare('SELECT state FROM bt_generations WHERE gen=?').get(g)?.state;
  assert.equal((await x.run()).status,200);
  const current=x.active(),claims=x.claims(),journal=count('bt_journal_log');
  const prune=()=>x.worker.scheduled(cron(),{...x.env,PLAN_PRUNE_MODE:'active'});
  await prune();
  assert.equal(state(old),'blocked');
  x.sql.function('unixepoch',arg=>Date.now()/1000+60);
  await x.worker.scheduled(cron(),x.env);
  assert.equal(state(old),'blocked');
  await prune();
  assert.equal(state(old),undefined);
  assert.equal(state(base),'blocked');
  assert.equal(x.active(),current);
  assert.equal(x.claims(),claims);
  assert.equal(count('bt_journal_log'),journal);
  assert.deepEqual(x.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

// The root-only test job need not install the isolated Worker package.
// Run the full signing exercise whenever either private package is present.
const require=createRequire(import.meta.url);
let signer;
try{
  signer=require.resolve('aws4fetch',{paths:[
    new URL('./plan-command-runtime/',import.meta.url).pathname,
    new URL('../vercel-app/',import.meta.url).pathname,
  ]});
}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
const cross=()=>({PLAN_OBJECTS:undefined,PLAN_R2_ACCOUNT_ID:secret().slice(0,32),
  PLAN_R2_ACCESS_KEY_ID:secret().slice(0,32),PLAN_R2_SECRET_ACCESS_KEY:secret(),PLAN_R2_BUCKET:'plans-test'});

for(const jurisdiction of [undefined,'eu'])
test('the private command signs one original HEAD and three exact R2 layer reads ('+(jurisdiction??'default')+')', {skip:!signer},async t=>{
  const {AwsClient}=require(signer),x=await setup(t,'r2',[],AwsClient);
  const config={...cross(),PLAN_R2_JURISDICTION:jurisdiction},seen=new Set();
  x.mode.storage=async(req,objects)=>{
    const u=new URL(req.url);
    assert.equal(u.origin,'https://'+config.PLAN_R2_ACCOUNT_ID+
      (jurisdiction?'.eu.r2.cloudflarestorage.com':'.r2.cloudflarestorage.com'));
    assert.equal(u.search,'');
    assert.equal(req.redirect,'manual');
    assert.equal(req.cache,'no-store');
    assert.match(req.headers.get('authorization'),/\/auto\/s3\/aws4_request, SignedHeaders=.*Signature=[a-f0-9]{64}$/);
    assert.ok(!req.headers.has('cookie'));
    assert.ok(u.pathname.startsWith('/plans-test/'));
    const key=u.pathname.slice('/plans-test/'.length);
    seen.add(key);
    if(req.method==='HEAD'){
      assert.equal(key,'plans/a');
      assert.equal(req.headers.get('if-match'),'"one"');
      return new Response(null,{headers:{etag:'"one"','content-length':'24000000'}});
    }
    assert.equal(req.method,'GET');
    assert.ok(objects.has(key));
    const data=objects.get(key);
    return new Response(data,{headers:{etag:'"layer"','content-length':String(data.length)}});
  };
  const ack=await (await x.run(config)).json();
  assert.equal(ack.refresh,'published');
  assert.equal(seen.size,4);
  assert.equal(x.history.includes('r2'),false);
  assert.equal(x.history.includes('kv'),false);
});

test('EU originals use a conditional HEAD and KV only, and never retry in the default jurisdiction', {skip:!signer},async t=>{
  const {AwsClient}=require(signer),x=await setup(t,'kv',[],AwsClient);
  const config={...cross(),PLAN_R2_JURISDICTION:'eu'};
  const seen=[];
  x.mode.storage=async req=>{
    seen.push([req.method,req.url,req.headers.get('if-match')]);
    return new Response(null,{headers:{etag:'"one"','content-length':'32768'}});
  };
  assert.equal((await (await x.run(config)).json()).refresh,'published');
  assert.deepEqual(seen,[['HEAD','https://'+config.PLAN_R2_ACCOUNT_ID+'.eu.r2.cloudflarestorage.com/plans-test/plans/a','"one"']]);
  assert.equal(x.history.filter(s=>s==='kv').length,3);
  const calls=[];
  const reader=commandStorage(config,AwsClient,async req=>{
    calls.push(req.url);
    return new Response(null,{status:404});
  });
  await assert.rejects(reader.head('plans/a','one'),/PLAN_STORAGE/);
  assert.deepEqual(calls,[seen[0][1]]);
});

test('incomplete or dual bucket configuration and unapproved operations never send a request',async t=>{
  class NoSigner {sign(){assert.fail('no signing');}}
  const env=cross(),send=()=>assert.fail('no network');
  const x=await setup(t);
  const before=x.claims();
  for(const value of ['','EU','eu.','eu/','other.invalid',null,false,1,['eu']])
    assert.throws(()=>commandStorage({...env,PLAN_R2_JURISDICTION:value},NoSigner,send),/PLAN_STORAGE/);
  assert.equal((await x.run({PLAN_R2_JURISDICTION:'eu'})).status,503);
  for(const field of Object.keys(env).slice(1)){
    assert.throws(()=>commandStorage({...env,[field]:undefined},NoSigner,send));
    assert.equal((await x.run({[field]:env[field]})).status,503);
  }
  assert.equal(before,x.claims());
  for(const patch of [{PLAN_OBJECTS:{}},{PLAN_R2_BUCKET:'other/path'},{PLAN_R2_ACCOUNT_ID:'account.invalid'},
    {PLAN_R2_BUCKET:'../test'},{PLAN_R2_SECRET_ACCESS_KEY:'secret'},{PLAN_COMMAND_SECRET:env.PLAN_R2_SECRET_ACCESS_KEY}])
    assert.throws(()=>commandStorage({...env,...patch},NoSigner,send));
  const adapter=commandStorage(env,NoSigner,send),folder='private/plan-v2/'+randomUUID()+'/';
  for(const k of ['https://other.invalid/file','a/../b','a//b','danger?data','unsafe#path',folder+'image.jpg'])
    await assert.rejects(adapter.head(k,'one'),/PLAN_STORAGE/);
  for(const k of ['plans/a',folder+'file',folder+'detail.json.gz?x',folder+'image.jpg/other'])
    await assert.rejects(adapter.get(k,20),/PLAN_STORAGE/);
  await assert.rejects(adapter.get(folder+'image.jpg',1050001),/PLAN_STORAGE/);
});

test('R2 redirects, partial objects, weak or mismatched tags and malformed lengths fail closed',async()=>{
  const env=cross();
  const AwsClient=signer?require(signer).AwsClient:class {
    sign(url,init){
      return new Request(url,{...init,headers:{...init.headers,authorization:'AWS4-HMAC-SHA256 Credential='+env.PLAN_R2_ACCESS_KEY_ID+'/test'}});
    }
  };
  const key='private/plan-v2/'+randomUUID()+'/geometry.json.gz';
  for(const patch of [{status:302},{status:206},{status:404},{headers:{'content-length':'0'}},
    {headers:{'content-encoding':'gzip'}},{headers:{location:'https://other.invalid'}},
    {headers:{'content-range':'bytes 0-5/8'}},{headers:{etag:'W/"one"'}}]){
    const client=commandStorage(env,AwsClient,async()=>new Response('data',{status:patch.status,
      headers:{etag:'"one"','content-length':'4',...patch.headers}}));
    await assert.rejects(client.get(key,4),/PLAN_STORAGE/);
  }
  const client=commandStorage(env,AwsClient,async req=>new Response(req.method==='GET'?'data':null,
    {headers:{etag:'"another"','content-length':'4'}}));
  await assert.rejects(client.get(key,12),/PLAN_STORAGE/);
  await assert.rejects(client.head('plans/original','one'),/PLAN_STORAGE/);
});

function batchFixture(x){
  const cfg=JSON.parse(x.env.PLAN_COMMAND_PILOT);
  const c=JSON.parse(x.sql.prepare("SELECT candidate FROM bt_catalog LIMIT 1").get().candidate);
  const entries=[[plan,c.asset_id,c.object_key,'one']];
  const pin=digest(JSON.stringify([1,org,site,cfg.baseline,entries]));
  const key=secret();
  const env={PLAN_OBJECTS:undefined,PLAN_HEAD_BATCH_MODE:'active',
    PLAN_HEAD_BATCH_PIN:pin,PLAN_HEAD_BATCH_SECRET:key,PLAN_HEAD_BATCH_ORIGIN:'https://fixture.vercel.app'};
  const mac=(label,body)=>createHmac('sha256',key).update(label+'\n'+body).digest('hex');
  const requests=[];
  x.mode.storage=async req=>{
    assert.equal(req.method,'POST');
    assert.equal(req.url,env.PLAN_HEAD_BATCH_ORIGIN+'/api/plan-head-batch-v3');
    assert.equal(req.redirect,'manual');
    assert.equal(req.headers.has('authorization'),false);
    assert.equal(req.headers.has('cookie'),false);
    const body=await req.text();
    const [version,when,nonce,rows]=JSON.parse(body);
    assert.equal(version,1);
    assert.ok(Math.abs(Date.now()-when)<15000);
    assert.match(nonce,/^[a-f0-9]{32}$/);
    assert.deepEqual(rows,entries);
    assert.equal(req.headers.get('x-bt-signature'),mac('request',body));
    requests.push(body);
    const proof=mac('checked',body);
    return new Response(null,{status:204,headers:{'x-bt-proof':proof}});
  };
  return {env,requests};
}
test('a pinned external version check still requires the live fence and three local KV layers',async t=>{
  const x=await setup(t);
  const {env,requests}=batchFixture(x);
  const before=x.claims();
  for(const patch of [{PLAN_OBJECTS:x.env.PLAN_OBJECTS},{PLAN_R2_BUCKET:'sample'},{PLAN_R2_JURISDICTION:'eu'},
    {PLAN_HEAD_BATCH_SECRET:x.env.PLAN_COMMAND_SECRET},{PLAN_HEAD_BATCH_PIN:undefined},
    {PLAN_HEAD_BATCH_MODE:'off'},{PLAN_HEAD_BATCH_ORIGIN:'https://a.vercel.app/other'}]){
    assert.equal((await x.run({...env,...patch})).status,503);
  }
  assert.equal(x.claims(),before);
  x.mode.fence=p=>({...p,mediaWritersFenced:false});
  assert.equal((await x.run(env)).status,503);
  assert.equal(requests.length,0);
  delete x.mode.fence;
  const response=await x.run(env);
  assert.equal((await response.json()).refresh,'published');
  assert.equal(requests.length,1);
  assert.equal(x.history.filter(s=>s==='kv').length,3);
  assert.equal(x.history.includes('head'),false);
  assert.equal(x.history.includes('r2'),false);
});
test('wrong inventory or proof, non-KV layers and corrupt KV cannot reopen a changed generation',async t=>{
  for(const fail of ['pin','proof','redirect','r2','kv']){
    const x=await setup(t,fail==='r2'?'r2':'kv');
    const {env,requests}=batchFixture(x);
    if(fail==='pin')env.PLAN_HEAD_BATCH_PIN=secret();
    if(fail==='kv')x.mode.corrupt=true;
    const valid=x.mode.storage;
    x.mode.storage=async req=>{
      const response=await valid(req);
      if(fail==='proof')response.headers.set('x-bt-proof',req.headers.get('x-bt-signature'));
      if(fail==='redirect')response.headers.set('location','https://other.invalid');
      return response;
    };
    const result=await (await x.run(env)).json();
    assert.equal(result.refresh,'pending');
    assert.equal(x.active(),undefined);
    assert.equal(requests.length,fail==='pin'||fail==='r2'?0:1);
    assert.equal(x.history.filter(s=>s==='kv').length,fail==='kv'?3:0);
  }
});

const packedLayout={PLAN_KV_LAYOUT:'packed-v1'};
const packedBytes=({parts})=>Buffer.concat([parts.image,parts.geometry,parts.detail]);

async function delegated(t){
  const x=await accountOnly(t,true);
  const row=x.sql.prepare('SELECT candidate,prepared FROM bt_catalog LIMIT 1').get();
  const c=JSON.parse(row.candidate),p=JSON.parse(row.prepared),baseline=x.opts.pilot.baseline;
  const rows=[[plan,c.asset_id,c.object_key,p.etag,layerTuple(p.manifest)]];
  const settings={PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_LAYERS:'packed-v1',
    PLAN_HEAD_BATCH_PIN:digest(JSON.stringify([2,org,site,baseline,rows])),PLAN_HEAD_BATCH_SECRET:secret()};
  const server={...settings,PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,PLAN_HEAD_BATCH_BASELINE:baseline,
    PLAN_READER_V3_KV_LAYOUT:'packed-v1',BUILDTRACK_PLAN_STORE_SECRET:secret(),BUILDTRACK_PLAN_PACKED_SECRET:secret(),
    R2_ACCOUNT_ID:secret().slice(0,32),R2_ACCESS_KEY_ID:secret().slice(0,32),R2_SECRET_ACCESS_KEY:secret(),
    R2_BUCKET:'sample'};
  class AwsClient {
    sign(target,init){
      return new Request(target,{...init,headers:{...init.headers,
        authorization:'AWS4-HMAC-SHA256 Credential='+server.R2_ACCESS_KEY_ID+'/test'}});
    }
  }
  const io={AwsClient,preparedPart,async send(req){
    assert.equal(req.method,'HEAD');
    assert.equal(req.headers.get('if-match'),'"one"');
    x.history.push('server/head');
    return new Response(null,{headers:{etag:'"one"','content-length':'123'}});
  },async readPackedPlanKV(key,signal){
    assert.ok(!signal.aborted);
    assert.equal(key,x.packedKey);
    x.history.push('server/kv');
    return new Response(packedBytes(x));
  }};
  x.mode.storage=async req=>verifyHeadBatch(req,server,io);
  const patch={...x.patch,...settings,...packedLayout,PLAN_OBJECTS:undefined,
    PLAN_HEAD_BATCH_ORIGIN:'https://fixture.vercel.app'};
  return {...x,patch};
}

test('a signed layer batch renews and publishes the compact catalog without a second KV read',async t=>{
  const x=await delegated(t),before=x.active();
  await x.worker.scheduled(cron(),{...x.env,...x.patch});
  const renewed=x.active();
  assert.ok(renewed&&renewed!==before);
  assert.equal((await (await x.run(x.patch)).json()).refresh,'published');
  assert.ok(x.active()&&x.active()!==renewed);
  assert.equal(x.history.filter(k=>k==='server/head').length,2);
  assert.equal(x.history.filter(k=>k==='server/kv').length,2);
  assert.ok(!x.history.includes('kv')&&!x.history.includes('head'));
  assert.ok(x.history.lastIndexOf('fence/publish')>x.history.lastIndexOf('server/kv'));
  assert.ok((await x.open()).visible.pins.some(p=>p.id===create.reserve));
});

test('a failed signed batch or loss of exclusion never retries local storage or republishes the edit',async t=>{
  for(const failure of ['integrity','proof','fence']){
    const x=await delegated(t),call=x.mode.storage;
    if(failure==='integrity')x.parts.image[3]^=1;
    x.mode.storage=async req=>{
      const response=await call(req);
      if(failure==='proof')response.headers.delete('x-bt-proof');
      if(failure==='fence')x.mode.fence=()=>null;
      return response;
    };
    const result=await (await x.run(x.patch)).json();
    assert.equal(result.refresh,'pending');
    assert.equal(x.active(),undefined);
    assert.equal(x.list('reserves'),null);
    assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='receipts'").get().n,1);
    assert.equal(x.history.filter(k=>k==='server/kv').length,1);
    assert.ok(!x.history.includes('kv')&&!x.history.includes('head'));
  }
});

test('packed KV uses one exact key for both compact renewal and publication after pinned HEADs',async t=>{
  const x=await accountOnly(t,true),batch=batchFixture(x);
  const patch={...x.patch,...batch.env,...packedLayout};
  x.objects.set(x.packedKey,packedBytes(x));
  const previous=x.active();
  await x.worker.scheduled(cron(),{...x.env,...patch});
  const renewed=x.active();
  assert.ok(renewed&&renewed!==previous);
  assert.equal(x.history.filter(k=>k==='kv').length,1);
  assert.equal((await (await x.run(patch)).json()).refresh,'published');
  assert.ok(x.active()&&x.active()!==renewed);
  assert.equal(batch.requests.length,2);
  assert.equal(x.history.filter(k=>k==='kv').length,2);
  assert.ok((await x.open()).visible.pins.some(p=>p.id===create.reserve));
});

test('missing, short, oversized and individually corrupted packed KV values have no fallback',async t=>{
  for(const reason of ['missing','short','long','image','geometry','detail']){
    const x=await setup(t);
    const data=packedBytes(x);
    // Alter only a JPEG payload byte or a gzip timestamp. The original
    // three keys remain available and their bytes are still correct.
    const a=x.parts.image.length,b=a+x.parts.geometry.length;
    if(reason==='image')data[3]^=1;
    if(reason==='geometry')data[a+4]^=1;
    if(reason==='detail')data[b+4]^=1;
    x.objects.set(x.packedKey,reason==='missing'?null:reason==='short'?data.subarray(0,-1):
      reason==='long'?Buffer.concat([data,Buffer.of(0)]):data);
    assert.equal((await (await x.run(packedLayout)).json()).refresh,'pending',reason);
    assert.equal(x.history.filter(k=>k==='kv').length,1);
    assert.equal(x.active(),undefined);
  }
  const x=await setup(t,'kv',[],undefined,false,m=>{m.detail.bytes=2000000;});
  assert.equal((await (await x.run(packedLayout)).json()).refresh,'pending');
  assert.ok(!x.history.includes('kv')&&!x.history.includes('head'));
});

test('packed mode rejects a corrupt renewal and leaves raw R2 layer reads unchanged',async t=>{
  const x=await accountOnly(t,true);
  x.objects.set(x.packedKey,packedBytes(x).subarray(1));
  await assert.rejects(x.worker.scheduled(cron(),{...x.env,...x.patch,...packedLayout}),/PLAN_RENEWAL/);
  assert.equal(x.active(),undefined);
  assert.equal(x.history.filter(k=>k==='kv').length,1);
  const r2=await setup(t,'r2');
  assert.equal((await (await r2.run(packedLayout)).json()).refresh,'published');
  assert.equal(r2.history.filter(k=>k==='r2').length,3);
  assert.ok(!r2.history.includes('kv'));
});

test('unknown KV layouts fail before mutation or renewal, omission still requires the three original keys',async t=>{
  const x=await setup(t),old=x.active(),claims=x.claims();
  for(const PLAN_KV_LAYOUT of [null,false,'','legacy','packed-v2','packed-v1 ']){
    assert.equal((await x.run({PLAN_KV_LAYOUT})).status,503);
    await assert.rejects(x.worker.scheduled(cron(),{...x.env,PLAN_KV_LAYOUT}),/PLAN_RENEWAL/);
  }
  assert.equal(x.claims(),claims);
  assert.equal(x.active(),old);
  assert.deepEqual(x.history,[]);
  x.objects.set(x.packedKey,packedBytes(x));
  x.objects.set(x.packedKey.replace('packed-v1.bin','image.jpg'),null);
  assert.equal((await (await x.run()).json()).refresh,'pending');
  assert.equal(x.history.filter(k=>k==='kv').length,3);
});

test('compact directory renewal creates fresh grants, shares bytes, and never shares reviews',async t=>{
  const x=await accountOnly(t,true);
  const old=x.active(),env={...x.env,...x.patch};
  const count=table=>x.sql.prepare('SELECT count(*) n FROM '+table).get().n;
  const pages=count('bt_data_pages');
  const grants=gen=>x.sql.prepare('SELECT count(*) n FROM bt_grants WHERE gen=?').get(gen).n;
  assert.equal(grants(old),9);
  assert.equal(count('bt_fixed_review'),9);
  await x.worker.scheduled(cron(),env);
  const next=x.active();
  assert.ok(next&&next!==old);
  assert.equal(grants(next),9);
  assert.equal(count('bt_data_pages'),pages);
  assert.equal(count('bt_fixed_review'),9);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_review WHERE gen=?").get(next).n,9);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_sync_pages WHERE gen=?").get(next).n,18);
  assert.equal(x.sql.prepare("SELECT payload FROM bt_compact_links WHERE gen=?").get(next).payload,old);
  assert.equal(x.history.filter(k=>k==='head').length,1);
  assert.equal(x.history.filter(k=>k==='kv').length,3);
  assert.equal(x.calls.length,4);
  assert.ok(await x.open());
  assert.throws(()=>x.sql.prepare('DELETE FROM bt_generations WHERE gen=?').run(old),/protected/);
  const nextApproval=Date.now()+360000;
  x.mode.change=rows=>rows.map(r=>({...r,approvedUntil:nextApproval}));
  const res=await x.run(x.patch);
  assert.equal(res.status,200);
  assert.equal((await res.json()).refresh,'published');
  assert.equal(count('bt_data_pages'),pages+2);
  assert.ok((await x.open()).visible.pins.some(p=>p.id===create.reserve));
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='receipts'").get().n,1);
  x.sql.function('unixepoch',arg=>Date.now()/1000+230);
  for(let i=0;i<2;i++)await x.worker.scheduled(cron(),{...env,PLAN_PRUNE_MODE:'active'});
  assert.equal(count('bt_compact_links'),1);
  assert.equal(count('bt_data_pages'),pages);
  assert.deepEqual(x.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('compact mode refuses a session roster, stale approvals and invalid storage at renewal',async t=>{
  for(const reason of ['sessions','approvals','asset','revoked','changed']){
    const x=await accountOnly(t,true),current=x.active(),old=x.claims();
    const env={...x.env,...x.patch};
    if(reason==='sessions')delete env.PLAN_PUBLICATION_MODE;
    if(reason==='asset')x.mode.corrupt=true;
    if(reason==='approvals')x.mode.change=rows=>rows.slice(1);
    if(reason==='changed')x.mode.change=(rows,n)=>n===3?[{...rows[0],actorName:'changed'},...rows.slice(1)]:rows;
    if(reason==='revoked')x.mode.change=(rows,n)=>{
      if(n===1)x.sql.prepare("UPDATE bt_generations SET state='blocked' WHERE gen=?").run(current);
      return rows;
    };
    await assert.rejects(x.worker.scheduled(cron(),env),/PLAN_RENEWAL/);
    if(reason==='sessions'||reason==='approvals'){
      assert.equal(x.claims(),old);
      assert.equal(x.active(),current);
    }else{
      assert.equal(x.active(),undefined);
      assert.equal(await x.open(),null);
    }
    assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_compact_links").get().n,1);
  }
});

test('compact snapshots reject altered pins, grants, reused payloads and in-place extensions',async t=>{
  const x=await accountOnly(t,true);
  const old=x.active(),base=x.opts.pilot.baseline;
  const {sql}=x;
  const run=(q,...args)=>sql.prepare(q).run(...args);
  const reject=fn=>assert.throws(fn,e=>e.code==='ERR_SQLITE_ERROR'&&(e.errcode&255)===19);
  reject(()=>run("UPDATE bt_generations SET valid_until=valid_until+1 WHERE gen=?",old));
  reject(()=>run("DELETE FROM bt_grants WHERE gen=?",old));
  reject(()=>run("DELETE FROM bt_compact_links WHERE gen=?",old));
  reject(()=>run("DELETE FROM bt_compact_complete WHERE baseline=?",base));
  reject(()=>run("DELETE FROM bt_data_pages WHERE gen=?",old));
  reject(()=>run("UPDATE bt_fixed_review SET review='{}' WHERE gen=?",base));
  reject(()=>run("DELETE FROM bt_generations WHERE gen=?",base));
  const owner=sql.prepare('SELECT owner FROM bt_compact_links WHERE gen=?').get(old).owner;
  const stage=(count,omit=false)=>{
    const gen=randomUUID();
    run("INSERT INTO bt_plan_writers(nonce,org,site,operation,d1_baseline) VALUES (?,?,?,'publish',?)",secret().slice(0,32),org,site,base);
    run(`INSERT INTO bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins)
      SELECT ?,org,site,site_name,ai,expected_plans,? FROM bt_generations WHERE gen=?`,gen,count,old);
    run('INSERT INTO bt_grants SELECT ?,actor,role,permissions,control,valid_until FROM bt_grants WHERE gen=? AND (?=0 OR actor=?)',gen,old,Number(omit),owner);
    return gen;
  };
  const make=(gen,payload,pins)=>run('INSERT INTO bt_compact_links VALUES(?,?,?,?,?)',gen,base,payload,owner,pins);
  for(const pin of [
    JSON.stringify([JSON.stringify({id:'a',plan_id:plan})]),
    JSON.stringify([{plan_id:plan}]),
    JSON.stringify([{plan_id:plan,id:'a'},{plan_id:plan,id:'a'}]),
    JSON.stringify([{plan_id:'wrong',id:'a'}]),
    '[{"id":"a","plan_id":'+JSON.stringify(plan)+',"plan_id":"wrong"}]',
    '[{"id":"a","id":null,"plan_id":'+JSON.stringify(plan)+'}]',
  ]){
    sql.exec('SAVEPOINT bad');
    const gen=stage(JSON.parse(pin).length);
    run('INSERT INTO bt_data_pages SELECT ?,actor,kind,page,rows_json,page_count,row_count FROM bt_data_pages WHERE gen=?',gen,old);
    assert.throws(()=>make(gen,gen,'['+pin+']'),/invalid compact pins/);
    sql.exec('ROLLBACK TO bad; RELEASE bad');
  }
  for(const reason of ['missing','other','blocked']){
    sql.exec('SAVEPOINT bad');
    const gen=stage(0,reason==='missing');
    if(reason==='blocked')run("UPDATE bt_generations SET state='blocked' WHERE gen=?",old);
    reject(()=>make(gen,reason==='other'?randomUUID():old,null));
    sql.exec('ROLLBACK TO bad; RELEASE bad');
  }
  assert.equal(x.active(),old);
});
