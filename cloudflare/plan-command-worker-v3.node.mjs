import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {gzipSync} from 'node:zlib';
import {fixture,actor,site,org,token,create,plan} from './plan-d1-fixture.mjs';
import {createPlanCommandWorker} from './plan-command-worker-v3.mjs';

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

async function setup(t,store='kv',additionalActors=[]){
  const history=[],objects=new Map(),mode={};
  const image=Buffer.from([255,216,255,1,255,217]);
  const pack=x=>gzipSync(JSON.stringify(x));
  const parts={image,geometry:pack({pageCount:1,width:100,height:70,features:[],partial:false}),
    detail:pack({pages:[{page:1,text:''}],lines:[]})};
  const x=await fixture(t,({opts})=>{opts.ttlMs=45000;},{additionalActors,configurePrepared(prepared) {
    const m=prepared.manifest;
    m.store=store;m.id=randomUUID();
    for(const [key,body] of Object.entries(parts)){
      m[key]={bytes:body.length,sha256:digest(body)};
      objects.set('private/plan-v2/'+m.id+'/'+key+(key==='image'?'.jpg':'.json.gz'),body);
    }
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
  const worker=createPlanCommandWorker({Pool,preparedPart,
    createPublicationDirectory({pool,pilot}){
      assert.equal(pool.publication,true);
      return {resolveAll:request=>mode.resolve(request,pilot)};
    },
    async send(url,init){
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
  return {...x,env,worker,run,mode,history,active,claims,operation};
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

async function accountOnly(t) {
  const others=Array.from({length:8},()=>randomUUID());
  const x=await setup(t,'kv',others);
  const patch={PLAN_PUBLICATION_MODE:'directory',PLAN_ROSTER:undefined,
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
