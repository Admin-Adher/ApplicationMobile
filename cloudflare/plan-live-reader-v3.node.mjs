import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {actor,org,site,token,plan} from './plan-d1-fixture.mjs';
import {photoFixture,url} from './plan-photo-fixture.mjs';
import {createLiveReader} from './plan-live-reader-v3.mjs';
import preview from './plan-reader-v3.mjs';

// Use the actual API signer with the same private wire paths.
const ts=readFileSync(new URL('../vercel-app/lib/plan-reader-v3.ts',import.meta.url),'utf8');
const {signedReaderHeaders}=await import('data:text/javascript;base64,'+
  Buffer.from(stripTypeScriptTypes(ts)).toString('base64'));
const origin='https://reader.fixture.workers.dev';
const key=()=>randomBytes(32).toString('hex');
const paths=['read','media','sync','reserve-report','photo'];
const checked=['auth','primary','fence','primary','end'];
async function setup(t,compact=false){
  for(const name of ['PLAN_LIVE_READS_V3_MODE','BUILDTRACK_PLAN_LIVE_READER_ORIGIN']){
    const value=process.env[name];
    t.after(()=>{if(value===undefined)delete process.env[name];else process.env[name]=value;});
  }
  const x=await photoFixture(t,url,undefined,compact);
  const {opts,flags}=x;
  const {issuer,baseline,admissions}=opts.pilot;
  const calls=[],mode={};
  const env={PLAN_DB:opts.db,PLAN_LIVE_READS_V3_MODE:'active',
    PLAN_COMMAND_PILOT:JSON.stringify({org,site,baseline,issuer,admissions}),
    PLAN_READER_SECRET:key(),PLAN_MEDIA_SECRET:key(),PLAN_PHOTO_SECRET:key(),PLAN_SYNC_SECRET:key(),
    PLAN_AUTH_ISSUER:issuer,PLAN_AUTH_PUBLISHABLE_KEY:'sb_publishable_'+key(),
    PLAN_ACCOUNTS:{connectionString:'postgresql://account.invalid/db'},
    PLAN_FENCE:{async verifyFence(claim){
      assert.equal(claim.operation,'authorize');
      calls.push('fence');
      const proof={...await opts.verifyExternalFence(claim),liveReadersOnly:true};
      if(env.PLAN_JOURNAL_READ_MODE==='primary-v1'){
        delete proof.ddlFenced;
        proof.journalFenced=true;
      }
      return {...proof,...mode.fence};
    }}};
  const secrets=[env.PLAN_READER_SECRET,env.PLAN_MEDIA_SECRET,env.PLAN_SYNC_SECRET,env.PLAN_SYNC_SECRET,env.PLAN_PHOTO_SECRET];
  const inputs=[{plan,compare:false},{plans:[{id:plan,ref:x.list('site_plans')[0][2].uri}]},
    {kind:'reserves',known:{}},{role:'conducteur',permissions:{},generation:null,selection:[['one',1]],format:'global_reserves'},
    {reserve:'one',ref:url,client:'web',protocol:1,build:null}];
  class Pool {
    async connect(){calls.push('primary');return opts.pool.connect();}
    async end(){calls.push('end');}
  }
  const worker=createLiveReader({Pool,async send(target,init){
    assert.equal(target,issuer+'/user');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.authorization,'Bearer '+token);
    calls.push('auth');
    return Response.json({id:actor,is_anonymous:false,...mode.auth});
  }});
  function signed(name='read',patch={},preview=false){
    const i=paths.indexOf(name),path='/private/plan-v3/'+name;
    const body=JSON.stringify({actor,org,site,...inputs[i],...patch});
    if(preview){
      delete process.env.PLAN_LIVE_READS_V3_MODE;
      delete process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN;
    }else{
      process.env.PLAN_LIVE_READS_V3_MODE='active';
      process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN=origin;
    }
    const headers=signedReaderHeaders(origin,secrets[i],path,body,token);
    return new Request(origin+path,{method:'POST',headers,body});
  }
  const send=(request,overrides)=>worker.fetch(request,{...env,...overrides});
  const run=name=>send(signed(name));
  return {...x,env,mode,calls,flags,signed,send,run};
}

for(const compact of [false,true])test('all live signers recheck Auth, grants and fence on '+(compact?'compact':'full')+' storage',async t=>{
  const x=await setup(t,compact);
  for(const name of paths){
    const req=x.signed(name);
    assert.equal(req.headers.get('authorization'),'Bearer '+token);
    const replay=req.clone();
    const response=await x.send(req);
    assert.equal(response.status,200,name);
    assert.equal((await response.text()).includes(token),false);
    assert.deepEqual(x.calls.splice(0),checked);
    x.flags.live=false;
    assert.notEqual((await x.send(replay)).status,200,name);
    assert.deepEqual(x.calls.splice(0),['auth','primary','end']);
    x.flags.live=true;
  }
});

test('a separate company roster keeps the supervisor sync path and rejects overlapping accounts',async t=>{
  const x=await setup(t,true);
  const {admissions,...scope}=JSON.parse(x.env.PLAN_COMMAND_PILOT);
  const pin={actor:randomUUID(),companyId:'firm-1',roleVersion:4,expires:Date.now()+60000};
  const roster=p=>({PLAN_SUBCONTRACTOR_SYNC:JSON.stringify({...scope,subcontractors:[p]})});
  assert.equal((await x.send(x.signed('sync'),roster(pin))).status,200);
  assert.deepEqual(x.calls.splice(0),checked);
  const narrow={...pin,scope:'assigned-reserves-v1'};
  assert.equal((await x.send(x.signed('sync'),roster(narrow))).status,200);
  assert.deepEqual(x.calls.splice(0),checked);
  for(const scope of ['all','assigned-reserves-v2',true,null,{role:'admin'}]){
    assert.equal((await x.send(x.signed('sync'),roster({...pin,scope}))).status,503);
  }
  const duplicate={PLAN_SUBCONTRACTOR_SYNC:JSON.stringify({...scope,subcontractors:[pin,narrow]})};
  assert.equal((await x.send(x.signed('sync'),duplicate)).status,503);
  assert.notEqual((await x.send(x.signed('sync'),roster({...pin,actor:admissions[0].actor}))).status,200);
  assert.notEqual((await x.send(x.signed('sync'),{PLAN_ACCOUNT_MODE:'other'})).status,200);
  assert.deepEqual(x.calls,[]);
});

test('legacy signatures, bearer substitution and unsigned configuration cannot enable or downgrade live reads',async t=>{
  const x=await setup(t);
  for(const name of paths){
    const req=x.signed(name),old=x.signed(name,{},true);
    assert.equal(old.headers.has('authorization'),false);
    old.headers.set('authorization','Bearer '+token);
    assert.equal((await x.send(old)).status,403);
    req.headers.set('authorization','Bearer '+token+'x');
    assert.equal((await x.send(req)).status,403);
    const empty=x.signed(name);
    empty.headers.delete('authorization');
    assert.equal((await x.send(empty)).status,403);
  }
  assert.equal((await preview.fetch(x.signed(),x.env)).status,403);
  for(const patch of [{PLAN_LIVE_READS_V3_MODE:undefined},{PLAN_FENCE:undefined},
    {PLAN_SYNC_SECRET:x.env.PLAN_MEDIA_SECRET},{PLAN_AUTH_ISSUER:'https://other.invalid/auth/v1'}]){
    assert.equal((await x.send(x.signed(),patch)).status,503);
  }
  assert.deepEqual(x.calls,[]);
  for(const patch of [{actor:randomUUID()},{site:'other'},{org:randomUUID()}])
    assert.equal((await x.send(x.signed('read',patch))).status,403);
  assert.deepEqual(x.calls,[]);
  const sign=value=>signedReaderHeaders(origin,key(),'/private/plan-v3/read','{}',value);
  assert.throws(()=>sign(undefined));
  process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN='https://elsewhere.fixture.workers.dev';
  assert.throws(()=>sign(token));
  delete process.env.PLAN_LIVE_READS_V3_MODE;
  assert.throws(()=>sign(token));
});

test('no account mismatch, unavailable interlock or disabled export can grant a read',async t=>{
  const x=await setup(t),role=structuredClone(x.flags.role);
  for(const patch of [{role:'admin'},{company_id:'other'},{role_version:7},{permissions_override:{canEdit:true}}]){
    x.flags.role={...role,...patch};
    assert.notEqual((await x.run('read')).status,200);
  }
  x.flags.role=role;
  role.permissions.canExport=false;
  assert.notEqual((await x.run('reserve-report')).status,200);
  role.permissions.canExport=true;
  for(const field of ['liveReadersOnly','ddlFenced','sourceWritesFenced','membershipsFenced',
    'legacyRoutesFenced','mediaWritersFenced','reviewsFenced','validUntil','nonce','baseline','site','org','operation']){
    x.mode.fence={[field]:false};
    assert.notEqual((await x.run('read')).status,200);
  }
  x.mode.fence={validUntil:Date.now()+25000};
  assert.equal((await (await x.run('media')).json()).validUntil,x.mode.fence.validUntil);
  assert.equal((await (await x.run('photo')).json()).until,x.mode.fence.validUntil);
  x.mode.auth={id:randomUUID()};
  assert.notEqual((await x.run('read')).status,200);
});

test('a concurrent revocation after reading the projection discards the entire response',async t=>{
  const x=await setup(t);
  let queries=0;
  const db={withSession(mode){
    const session=x.opts.db.withSession(mode);
    if(++queries===3)x.sql.prepare("UPDATE bt_generations SET state='blocked' WHERE state='active'").run();
    return session;
  }};
  const result=await x.send(x.signed('read'),{PLAN_DB:db});
  assert.equal(queries,3);
  assert.equal(result.status,503);
  assert.equal(await result.text(),'');
});

// Keep the signed routes and D1 queries real. Only the two independent
// primary transactions are simulated here, with no table or role access.
function projection(x){
  const {session_id}=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
  const {baseline}=x.opts.pilot;
  const row={...x.flags.role,site,baseline,session_id,not_after_ms:Date.now()+90000};
  const statement='select * from plan_v3_live.plan_v3_live_account($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid)';
  const p={row,next:()=>row,queries:[],releases:[],badCommit:false};
  x.env.PLAN_ACCOUNT_MODE='projection-v1';
  x.opts.pool.connect=async()=>{
    const second=p.releases.length===1;
    return {async query(sql,args){
      p.queries.push(sql);
      if(sql===statement){
        assert.deepEqual(args,[org,site,baseline,actor,session_id]);
        const account=second?p.next():row;
        return {rows:account?[structuredClone(account)]:[]};
      }
      if(sql==='COMMIT')return {command:second&&p.badCommit?'ROLLBACK':'COMMIT'};
      assert.match(sql,/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL statement_timeout='5s'|ROLLBACK)$/);
      return {};
    },release(discard){p.releases.push(discard);}};
  };
  p.transaction=['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',"SET LOCAL statement_timeout='5s'",statement,'COMMIT'];
  return p;
}

test('all projected routes recheck the account after reading with one Auth request and no role switch',async t=>{
  const x=await setup(t,true),p=projection(x);
  for(const name of paths){
    const result=await x.run(name);
    assert.equal(result.status,200,name);
    assert.deepEqual(x.calls.splice(0),checked);
    assert.deepEqual(p.queries.splice(0),[...p.transaction,...p.transaction]);
    assert.deepEqual(p.releases.splice(0),[false,false]);
  }
});

test('a revoked session or live pin discards every projected payload even with identical D1 grants',async t=>{
  const x=await setup(t),p=projection(x);
  const generation=()=>x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const before=generation();
  for(const name of paths){
    p.next=()=>{throw Error('PLAN_V3_LIVE_DENIED');};
    const result=await x.run(name);
    assert.equal(result.status,503,name);
    assert.equal(await result.text(),'');
    assert.equal(generation(),before);
    assert.deepEqual(x.calls.splice(0),checked);
    assert.deepEqual(p.queries.splice(0),[...p.transaction,...p.transaction.slice(0,-1),'ROLLBACK']);
    assert.deepEqual(p.releases.splice(0),[false,true]);
  }
});

test('changed primary rights, principal, effective deadline or uncertain second commit close the read',async t=>{
  const x=await setup(t,true),p=projection(x);
  for(const patch of [null,{session_id:randomUUID()},{actor:randomUUID()},{company_id:'other'},
    {role:'admin'},{role_version:7},{actor_name:'Other reader'},{permissions_override:{canCreate:true}},
    {permissions:{...p.row.permissions,canExport:false}},{not_after_ms:Date.now()-1},
    {not_after_ms:p.row.not_after_ms-1000},{not_after_ms:p.row.not_after_ms+1000}]){
    p.next=()=>patch&&{...p.row,...patch};
    const result=await x.run('reserve-report');
    assert.equal(result.status,503);
    assert.equal(await result.text(),'');
    assert.deepEqual(x.calls.splice(0),checked);
    assert.equal(p.releases.splice(0).length,2);
  }
  p.next=()=>p.row;
  p.badCommit=true;
  assert.equal((await x.run('read')).status,503);
  assert.deepEqual(p.releases,[false,true]);
});

test('a generation replaced during SQL revalidation is still checked before returning any payload',async t=>{
  const x=await setup(t),p=projection(x);
  p.next=()=>{
    x.sql.prepare("UPDATE bt_generations SET state='blocked' WHERE state='active'").run();
    return p.row;
  };
  const result=await x.run('read');
  assert.equal(result.status,503);
  assert.equal(await result.text(),'');
  assert.deepEqual(x.calls,checked);
  assert.deepEqual(p.releases,[false,false]);
});

test('legacy session loss during the D1 read fails closed and rejected requests skip the second SQL read',async t=>{
  const x=await setup(t);
  let reads=0;
  const db={withSession(mode){
    x.calls.push('d1');
    if(++reads===2)x.flags.live=false;
    return x.opts.db.withSession(mode);
  }};
  const result=await x.send(x.signed('read'),{PLAN_DB:db});
  assert.equal(result.status,503);
  assert.equal(await result.text(),'');
  assert.deepEqual(x.calls.splice(0),['auth','primary','fence','d1','d1','primary','end']);
  x.flags.live=true;
  x.mode.fence={membershipsFenced:false};
  assert.notEqual((await x.run('read')).status,200);
  assert.deepEqual(x.calls,['auth','primary','fence','end']);
});

test('journal mode binds real signed Vercel reads to one live Worker generation and two primary proofs',async t=>{
  const {createRequire}=await import('node:module');
  const pg=createRequire(new URL('../vercel-app/package.json',import.meta.url))('pg');
  const {readPlanProjection}=await import('../vercel-app/lib/plan-reader-v3.ts');
  const {buildPlanJournalManifest}=await import('./plan-journal-projection-v3.mjs');
  const {readProjection}=await import('./plan-projection-v3.mjs');
  const x=await setup(t,true),p=projection(x);
  const generation=x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const epoch=x.opts.pilot.baseline,revision='0';
  const views=[];
  for(const compare of [false,true]){
    const query={actor,org,site,plan,compare};
    views.push({query,payload:JSON.stringify(await readProjection(x.opts.db,query))});
  }
  const {manifest,head}=buildPlanJournalManifest({org,site,epoch,revision,generation},views);
  x.env.PLAN_JOURNAL_READ_MODE='primary-v1';
  assert.equal((await x.run('read')).status,503);
  x.sql.exec(readFileSync(new URL('./plan-journal-projection-v3.sql',import.meta.url),'utf8'));
  assert.equal((await x.run('read')).status,503);
  const insert=x.sql.prepare('INSERT OR REPLACE INTO bt_plan_journal_manifests(gen,epoch,revision,manifest) VALUES(?,?,?,?)');
  assert.throws(()=>insert.run(generation,epoch,'1',manifest));
  insert.run(generation,epoch,revision,manifest);
  assert.throws(()=>insert.run(generation,epoch,revision,manifest));
  assert.throws(()=>x.sql.exec('UPDATE bt_plan_journal_manifests SET manifest=manifest'));
  assert.throws(()=>x.sql.exec('DELETE FROM bt_plan_journal_manifests'));
  assert.equal(await readProjection(x.opts.db,views[0].query,Date.now(),randomUUID()),null);
  for(const name of paths.slice(1))assert.equal((await x.run(name)).status,503);
  for(const cfg of [{PLAN_JOURNAL_READ_MODE:'unknown'},{PLAN_JOURNAL_READ_PG:'invalid'},
    {PLAN_JOURNAL_READ_MINIMUM:'invalid'},{PLAN_ACCOUNT_MODE:undefined}]){
    assert.equal((await x.send(x.signed(),cfg)).status,503);
  }
  const ref='x'.repeat(20);
  const config={host:'db.'+ref+'.supabase.co',user:'bt_journal_reader',password:key(),ca:null};
  const env={PLAN_LIVE_READS_V3_MODE:'active',BUILDTRACK_PLAN_LIVE_READER_ORIGIN:origin,
    PLAN_READER_V3_MODE:'active',PLAN_READER_V3_SITE:site,PLAN_READER_V3_ORG:org,
    BUILDTRACK_PLAN_READER_ORIGIN:origin,BUILDTRACK_PLAN_READER_SECRET:x.env.PLAN_READER_SECRET,
    NEXT_PUBLIC_SUPABASE_URL:'https://'+ref+'.supabase.co',PLAN_JOURNAL_READ_MODE:'primary-v1',
    PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(head),PLAN_JOURNAL_READ_PG:JSON.stringify(config)};
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k];
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
    process.env[k]=v;
  }
  let changed=false,legacy=false,fail=false;
  const calls=[];
  t.mock.method(pg.Pool.prototype,'query',async function({values:[o,s,challenge]}){
    assert.equal(this.options.ssl.rejectUnauthorized,true);
    assert.equal(this.options.host,config.host);
    assert.equal(this.options.user,config.user);
    assert.equal(o,org);assert.equal(s,site);
    calls.push('primary');
    if(fail)throw Error('journal denied');
    return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge,observedAt:Date.now()}}]};
  });
  t.mock.method(globalThis,'fetch',async(target,options)=>{
    calls.push('worker');
    assert.equal(target,origin+'/private/plan-v3/read');
    assert.ok(!JSON.stringify(options).includes(config.password));
    if(legacy)return Response.json(JSON.parse(views[0].payload));
    const reply=await x.send(new Request(target,options));
    if(!changed)return reply;
    const envelope=await reply.json();
    return Response.json({...envelope,payload:envelope.payload+' '});
  });
  const read=(compare=false)=>readPlanProjection(actor,site,plan,compare,new AbortController().signal,token);
  for(const k of ['PLAN_JOURNAL_READ_MODE','PLAN_JOURNAL_READ_PG','PLAN_JOURNAL_READ_MINIMUM','PLAN_LIVE_READS_V3_MODE']){
    delete process.env[k];
    assert.equal(await read(),null);
    process.env[k]=env[k];
  }
  for(const patch of [{host:'localhost'},{user:'postgres'},{ssl:false}]){
    process.env.PLAN_JOURNAL_READ_PG=JSON.stringify({...config,...patch});
    assert.equal(await read(),null);
  }
  process.env.PLAN_JOURNAL_READ_PG=env.PLAN_JOURNAL_READ_PG;
  assert.deepEqual(calls,[]);
  for(const {query,payload} of views){
    p.releases.length=0;
    assert.deepEqual(await read(query.compare),JSON.parse(payload));
    assert.deepEqual(calls.splice(0),['primary','worker','primary']);
    assert.deepEqual(p.releases,[false,false]);
  }
  changed=true;
  assert.equal(await read(),null);
  assert.deepEqual(calls.splice(0),['primary','worker']);
  changed=false;legacy=true;
  assert.equal(await read(),null);
  assert.deepEqual(calls.splice(0),['primary','worker']);
  legacy=false;fail=true;
  assert.equal(await read(),null);
  assert.deepEqual(calls,['primary']);
});

test('EU media requires an independent grant derived from the verified full PDF view',async t=>{
  const {createPlanJournalReader,buildPlanJournalManifest}=await import('./plan-journal-projection-v3.mjs');
  const x=await setup(t,true);
  projection(x);
  const grant=x.sql.prepare(`SELECT g.gen AS generation,min(g.valid_until,a.valid_until) AS deadline
    FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen WHERE g.state='active' AND a.actor=?`).get(actor);
  const query={actor,org,site,plan,compare:false},payload=JSON.stringify(await x.open());
  const scope={org,site,epoch:x.opts.pilot.baseline,revision:'0',generation:grant.generation};
  const source={query,payload,mediaUntil:grant.deadline};
  const {head,manifest}=buildPlanJournalManifest(scope,[source]);
  const {head:plain,manifest:unapproved}=buildPlanJournalManifest(scope,[{query,payload}]);
  assert.throws(()=>buildPlanJournalManifest(scope,[{...source,query:{...query,compare:true}}]));
  const altered=JSON.parse(payload);
  altered.service.prepared.etag='other';
  assert.throws(()=>buildPlanJournalManifest(scope,[{...source,payload:JSON.stringify(altered)}]));
  x.sql.exec(readFileSync(new URL('./plan-journal-projection-v3.sql',import.meta.url),'utf8'));
  x.sql.prepare('INSERT INTO bt_plan_journal_manifests(gen,epoch,revision,manifest) VALUES(?,?,?,?)')
    .run(scope.generation,scope.epoch,scope.revision,manifest);
  x.env.PLAN_JOURNAL_READ_MODE='primary-v1';
  x.env.PLAN_PDF_EU_MODE='inventory-v1';
  const reply=await x.run('media');
  assert.equal(reply.status,200);
  const envelope=await reply.json();
  const data=JSON.parse(envelope.payload);
  const input={org,actor,site,plans:[{id:plan,ref:JSON.parse(payload).visible.plan.uri}]};
  const read=(item,request=input,minimum=head)=>createPlanJournalReader({minimum,pool:{
    async query({values}){return {command:'SELECT',rowCount:1,
      rows:[{proof:{...minimum,challenge:values[2],observedAt:Date.now()}}]};},
  }}).readMedia(request,()=>item,new AbortController().signal);
  assert.deepEqual(await read(envelope),data);
  await assert.rejects(read({...envelope,manifest:unapproved},input,plain));
  for(const edit of [{org:randomUUID()},{site:'other'},{actor:randomUUID()},
      {plans:[{id:'other',ref:input.plans[0].ref}]},{plans:[...input.plans,...input.plans]}]){
    await assert.rejects(read(envelope,{...input,...edit}));
  }
  for(const change of [
    d=>d.role='admin',d=>d.control.details={minimum_android_build:1},d=>d.permissions={canEdit:false},
    d=>d.validUntil=d.grantUntil+1,d=>d.grantUntil++,d=>d.generation=randomUUID(),
    d=>d.assets[0].candidate.object_key='different.pdf',d=>d.assets[0].revision='b'.repeat(64),
    d=>d.assets[0].candidate.extra=true,d=>d.assets[0].ref='documents/another.pdf',
  ]){
    const changed=structuredClone(data);
    change(changed);
    await assert.rejects(read({...envelope,payload:JSON.stringify(changed)}),{message:'PLAN_JOURNAL_CLOSED'});
  }
  assert.equal((await x.send(x.signed('media'),{PLAN_PDF_EU_MODE:'active'})).status,503);
});

test('full journal sync omits no bodies, rejects hints at the Worker and binds photo proofs to the signed nonce',async t=>{
  const {buildPlanJournalManifest,createPlanJournalReader}=await import('./plan-journal-projection-v3.mjs');
  const {readProjection}=await import('./plan-projection-v3.mjs');
  const {photoSelection}=await import('./plan-journal-photo-v3.mjs');
  const {fullSyncProjection}=await import('./plan-sync-reader-v3.mjs');
  const {stageInitialPlanJournal}=await import('./plan-journal-publish-v3.mjs');
  const x=await setup(t,true),p=projection(x);
  const generation=x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const epoch=x.opts.pilot.baseline,scope={org,site,epoch,revision:'0',generation};
  const query={actor,org,site,photos:true};
  const photoViews=[{query,payload:JSON.stringify({selection:photoSelection(scope,query),generation,entries:[]})}];
  const views=[...photoViews];
  for(const compare of [false,true]){
    const query={actor,org,site,plan,compare};
    views.push({query,payload:JSON.stringify(await readProjection(x.opts.db,query))});
  }
  for(const kind of ['reserves','site_plans']){
    const query={actor,org,site,kind};
    views.push({query,payload:await fullSyncProjection(x.opts.db,query,generation)});
  }
  for(const name of ['projection','photo-mirror'])
    x.sql.exec(readFileSync(new URL('./plan-journal-'+name+'-v3.sql',import.meta.url),'utf8'));
  const source={...buildPlanJournalManifest(scope,views),photoViews};
  const params={db:x.opts.db,verifyHeld:async()=>true,collectSource:()=>source};
  await assert.rejects(stageInitialPlanJournal({...params,collectSource:()=>buildPlanJournalManifest(scope,views.slice(1,-1))}));
  const head=await stageInitialPlanJournal(params);
  const calls=[];
  const primary=createPlanJournalReader({minimum:head,pool:{async query({values}){
    calls.push(values[2]);
    return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge:values[2],observedAt:Date.now()}}]};
  }}});
  Object.assign(x.env,{PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_SYNC_MODE:'complete-v1',
    PLAN_JOURNAL_PHOTO_MODE:'eu-v1'});
  for(const kind of ['reserves','site_plans']){
    const request={org,site,actor,kind};
    const response=await x.send(x.signed('sync',{kind}));
    assert.equal(response.status,200);
    assert.ok(Number(response.headers.get('x-bt-journal-until'))>Date.now());
    assert.equal(response.headers.get('x-bt-journal-export'),'1');
    const envelope=await response.json();
    const read=data=>primary.read(request,()=>data,new AbortController().signal);
    const value=await read(envelope);
    assert.deepEqual(value.data.items,x.list(kind));
    const delta=JSON.parse(envelope.payload);delta.data.items[0][2]=null;
    await assert.rejects(read({...envelope,payload:JSON.stringify(delta)}));
    await assert.rejects(read({...envelope,generation:randomUUID()}));
  }
  assert.notEqual((await x.send(x.signed('sync',{known:{one:x.list('reserves')[0][1]}}))).status,200);
  assert.equal((await x.send(x.signed('sync'),{PLAN_SUBCONTRACTOR_SYNC:'active'})).status,503);
  assert.equal((await x.send(x.signed('photo'),{PLAN_JOURNAL_SYNC_MODE:undefined})).status,503);
  const req=x.signed('photo'),response=await x.send(req);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('x-bt-photo-nonce'),req.headers.get('x-bt-nonce'));
  const {decision,candidate}=await response.json();
  assert.equal(decision.plan,plan);assert.equal(decision.gen,generation);
  const index=await primary.read(query,()=>candidate,new AbortController().signal);
  assert.deepEqual(index.entries,[]); // A Worker grant alone cannot fill an empty primary-approved index.
  assert.equal(new Set(calls).size,calls.length);
  p.next=()=>null;p.releases.length=0;
  assert.notEqual((await x.run('photo')).status,200);
});

test('progress requires projected live rights on the same PDF and the exact independent document',async t=>{
  const {createPlanJournalReader,buildPlanJournalManifest}=await import('./plan-journal-projection-v3.mjs');
  const {progressViewFromMirror}=await import('./plan-journal-progress-v3.mjs');
  const x=await setup(t,true),p=projection(x);
  const generation=x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const scope={org,site,epoch:x.opts.pilot.baseline,revision:'0',generation};
  const source=await progressViewFromMirror(x.opts.db,{actor,org,site,plan,compare:false},await x.open());
  const {head,manifest}=buildPlanJournalManifest(scope,[source]);
  x.sql.exec(readFileSync(new URL('./plan-journal-projection-v3.sql',import.meta.url),'utf8'));
  x.sql.prepare('INSERT INTO bt_plan_journal_manifests(gen,epoch,revision,manifest) VALUES(?,?,?,?)')
    .run(generation,scope.epoch,scope.revision,manifest);
  Object.assign(x.env,{PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_SYNC_MODE:'complete-v1',
    PLAN_JOURNAL_PROGRESS_MODE:'sheet-v1'});
  const request=(patch={},config={})=>{
    const route='/private/plan-v3/read-progress',body=JSON.stringify({...source.query,...patch});
    process.env.PLAN_LIVE_READS_V3_MODE='active';
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN=origin;
    return x.send(new Request(origin+route,{method:'POST',body,
      headers:signedReaderHeaders(origin,x.env.PLAN_READER_SECRET,route,body,token)}),config);
  };
  const reply=await request();
  assert.equal(reply.status,200);
  assert.deepEqual(p.releases,[false,false]);
  assert.ok(Number(reply.headers.get('x-bt-journal-until'))>Date.now());
  const envelope=await reply.json();
  assert.equal(envelope.payload,source.payload);
  const read=(item,query=source.query)=>createPlanJournalReader({minimum:head,pool:{
    async query({values}){return {command:'SELECT',rowCount:1,
      rows:[{proof:{...head,challenge:values[2],observedAt:Date.now()}}]};},
  }}).read(query,()=>item,new AbortController().signal);
  const document={elements:[],calibrations:{},billed:{}};
  assert.deepEqual((await read(envelope)).document,document);
  for(const field of ['PLAN_ACCOUNT_MODE','PLAN_JOURNAL_PROGRESS_MODE','PLAN_JOURNAL_READ_MODE','PLAN_JOURNAL_SYNC_MODE'])
    assert.notEqual((await request({},{[field]:undefined})).status,200);
  for(const edit of [{org:randomUUID()},{site:'other'},{actor:randomUUID()},{plan:'other'},
      {sourceRef:'other'},{compare:false}]){
    assert.notEqual((await request(edit)).status,200);
    await assert.rejects(read(envelope,{...source.query,...edit}));
  }
  await assert.rejects(read({...envelope,generation:randomUUID()}));
  await assert.rejects(read({...envelope,payload:envelope.payload.replace('"parts":null','"parts":{}')}));
  p.releases.length=0;
  p.next=()=>null;
  assert.notEqual((await request()).status,200);
});
