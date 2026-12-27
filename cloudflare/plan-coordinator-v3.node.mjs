import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createPlanCoordinator } from './plan-coordinator-v3.mjs';
import { createPlanPostgresWriter } from './plan-postgres-v3.mjs';
import { createPlanPublisher } from './plan-publisher-v3.mjs';
import { readProjection } from './plan-projection-v3.mjs';

const schema = name=>readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8');
const org='11111111-2222-4333-8444-555555555555', actor='22222222-2222-4333-8444-555555555555';
const site='sample', plan='A', scope={org,site};
const accepted=({nonce})=>({committed:true,nonce,value:42});

function setup(t, prior=false) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  sql.exec(schema('projection'));
  const run=(text,...args)=>sql.prepare(text).run(...args);
  const one=(text,...args)=>sql.prepare(text).get(...args);
  const status=nonce=>one('SELECT status FROM bt_plan_writers WHERE nonce=?',nonce)?.status;
  const claims=()=>sql.prepare('SELECT * FROM bt_plan_writers ORDER BY rowid').all();
  const states=()=>sql.prepare('SELECT state FROM bt_generations ORDER BY rowid').all().map(row=>row.state);
  const stage=(gen,o=org,s=site)=>run(`INSERT INTO bt_generations
    (gen,org,site,site_name,ai,expected_plans,expected_pins) VALUES (?,?,?,'Test',0,1,0)`,gen,o,s);
  if (prior) {
    stage('active');
    run(`INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins) VALUES('active','A','{"id":"A"}','{"id":"A"}',
      '{"resource_id":"A"}','{"version":2}','[]')`);
    run(`INSERT INTO bt_grants VALUES('active',?,'admin','{}','{"enabled":true}',?)`,actor,Date.now()+60000);
    run("INSERT INTO bt_review VALUES('active',?,'A','{}')",actor);
    run("UPDATE bt_generations SET state='active',valid_until=? WHERE gen='active'",Date.now()+60000);
    stage('pending');
    stage('other-org',actor);
    stage('other-site',org,'other');
  }
  sql.exec(schema('coordinator'));
  sql.exec(schema('coordinator'));
  const hooks={};
  const db={
    withSession(policy){assert.equal(policy,'first-primary');return db;},
    prepare(text){
      return {bind(...args){return {
        run(){
          const before=one('SELECT total_changes() AS n').n;
          const meta=run(text,...args);
          if(hooks.d1)meta.changes=one('SELECT total_changes() AS n').n-before;
          hooks.afterStatement?.(text,args);
          return {success:true,meta};
        },
        first(){
          return text.includes('?1') ?
            one(text,Object.fromEntries(args.map((a,i)=>['?'+(i+1),a]))) : one(text,...args);
        },
      };}};
    },
    async batch(statements){
      await hooks.beforeBatch?.();
      sql.exec('BEGIN');
      let results;
      try {
        results=statements.map(stmt=>stmt.run());
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
      hooks.afterBatch?.();
      return results;
    },
  };
  const source={
    legacyWritersFenced:async()=>true,
    describeSite:async()=>({siteName:'Test',ai:false,expectedPlans:1,expectedPins:0,validUntil:Date.now()+60000}),
  };
  const selection={id:plan,uri:'btmedia://a',revision_number:null,uploaded_at:'t'};
  const meta={id:plan,file_type:'pdf',revision_number:null};
  const candidate={provider:'r2',asset_id:'a',object_key:'private/a',status:'ready',
    organization_id:org,resource_type:'site_plans',resource_id:plan};
  const binding=createHash('sha256').update(JSON.stringify([2,org,site,plan,'a','etag',1])).digest('hex');
  const prepared={assetId:'a',version:2,etag:'etag',manifest:{version:2,binding}};
  const loader={
    async exportSite(lease) {
      await hooks.onExport?.(lease);
      return {catalog:[{meta,selection,candidate,prepared,pins:[]}],actors:[actor]};
    },
    async authenticate(){
      return {actor,validUntil:Date.now()+60000,readV2:async (_,compare)=>({
        visible:{org,actor,site:compare ? {id:site} : {id:site,name:'Test'},plan:selection,plans:[meta],pins:[]},
        service:{authority:{user_id:actor,organization_id:org,membership_status:'active',role:'admin',permissions_override:{}},
          control:{enabled:true},project:site,plan,uri:selection.uri,uploaded_at:'t',revision_number:null,
          enabled:false,candidates:[candidate],prepared,
          review:{asset:'a',page:1,memory:{version:0,revisions:[]},examples:[],references:[]}},
      })};
    },
  };
  const writer=createPlanCoordinator({db,source});
  const other=createPlanCoordinator({db,source});
  const publish=()=>createPlanPublisher({db,writer,loader}).publishSite(org,site);
  const read=()=>readProjection(db,{org,site,actor,plan,compare:false});
  return {run,stage,states,status,claims,db,source,loader,hooks,writer,other,publish,read};
}

test('the real publisher can publish, revoke on mutation and rebuild under fresh claims',async t=>{
  const x=setup(t);
  let used;
  x.hooks.onExport=async lease=>{
    used=lease;
    assert.ok(Object.isFrozen(lease));
    assert.equal(await x.writer.verifyFence(lease),true);
    assert.equal(await x.writer.verifyFence({...lease}),false);
    assert.equal(await x.other.verifyFence(lease),false);
  };
  await x.publish();
  assert.equal(await x.writer.verifyFence(used),false);
  assert.equal((await x.read()).visible.actor,actor);
  const result=await x.writer.mutateSite(scope,async claim=>{
    assert.equal(await x.read(),null);
    assert.ok(Object.isFrozen(claim));
    return accepted(claim);
  });
  assert.equal(result,42);
  await x.publish();
  assert.equal((await x.read()).visible.plan.id,plan);
  const claims=x.claims();
  assert.deepEqual(claims.map(x=>x.status),['released','released','released']);
  assert.equal(new Set(claims.map(x=>x.nonce)).size,3);
  assert.deepEqual(x.states(),['blocked','active']);
});

test('both active and historic staging are blocked atomically before an authorized change',async t=>{
  const x=setup(t,true);
  await x.writer.mutateSite(scope,claim=>{
    assert.deepEqual(x.states(),['blocked','blocked','staging','staging']);
    assert.throws(()=>x.stage('rogue'),/nonce/);
    return accepted(claim);
  });
  assert.deepEqual(x.states(),['blocked','blocked','staging','staging']);
  await x.publish();
  assert.equal((await x.read()).visible.actor,actor);
});

test('a failed invalidation rolls back acquisition and never enters the mutation',async t=>{
  const x=setup(t,true);
  x.run(`CREATE TRIGGER stop_invalidation BEFORE UPDATE ON bt_generations
    WHEN OLD.gen='pending' BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  let writes=0;
  await assert.rejects(x.writer.mutateSite(scope,()=>{writes++;}),/interrupted/);
  assert.equal(writes,0);
  assert.deepEqual(x.states(),['active','staging','staging','staging']);
  assert.deepEqual(x.claims(),[]);
});

test('two instances serialize publication and writes per tenant/site while unrelated work proceeds',async t=>{
  const x=setup(t);
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  x.hooks.onExport=async()=>{started.resolve();await resume.promise;};
  const pending=x.publish();
  await started.promise;
  await assert.rejects(x.other.mutateSite(scope,accepted),/BUSY/);
  await assert.rejects(x.other.withExclusive(scope,()=>{}),/BUSY/);
  assert.equal(await x.other.mutateSite({org:actor,site},accepted),42);
  assert.equal(await x.other.mutateSite({org,site:'different'},accepted),42);
  assert.deepEqual(x.states(),['staging']);
  resume.resolve();
  await pending;
  const writing=Promise.withResolvers(), finish=Promise.withResolvers();
  const update=x.other.mutateSite(scope,async claim=>{
    writing.resolve();await finish.promise;return accepted(claim);
  });
  await writing.promise;
  assert.equal(await x.read(),null);
  await assert.rejects(x.publish(),/BUSY/);
  await assert.rejects(x.writer.mutateSite(scope,accepted),/BUSY/);
  finish.resolve();
  assert.equal(await update,42);
});

test('an expired publication deadline never permits takeover, including after quarantine',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const x=setup(t);
  const entered=Promise.withResolvers(), resume=Promise.withResolvers();
  const pending=x.writer.withExclusive(scope,async lease=>{entered.resolve(lease);await resume.promise;});
  const lease=await entered.promise;
  t.mock.timers.tick(86400000);
  assert.equal(await x.writer.verifyFence(lease),false);
  await assert.rejects(x.other.mutateSite(scope,accepted),/BUSY/);
  resume.resolve();
  await assert.rejects(pending,/FENCE/);
  assert.equal(x.status(lease.nonce),'uncertain');
  await assert.rejects(x.publish(),/BUSY/);
});

test('missing or ambiguous external fences authorize neither publication nor mutation',async t=>{
  const x=setup(t);
  const disabled=createPlanCoordinator({db:x.db});
  await assert.rejects(disabled.mutateSite(scope,accepted),/DISABLED/);
  await assert.rejects(disabled.withExclusive(scope,()=>{}),/DISABLED/);
  assert.deepEqual(x.claims(),[]);
  for (const proof of [false,null,1,'true',undefined]) for(const publish of [false,true]) {
    const y=setup(t,true);
    let calls=0;
    y.source.legacyWritersFenced=()=>proof;
    y.source.describeSite=()=>{calls++;};
    const action=publish?y.publish():y.writer.mutateSite(scope,()=>{calls++;});
    await assert.rejects(action,/FENCE/);
    assert.equal(calls,0);
    assert.equal(y.claims()[0].status,'uncertain');
    assert.deepEqual(y.states(),['blocked','blocked','staging','staging']);
  }
});

test('a lost fence aborts before seal or quarantines a just-committed generation',async t=>{
  for (const timing of ['onExport','afterBatch']) {
    const x=setup(t);
    x.hooks[timing]=()=>{x.source.legacyWritersFenced=()=>false;};
    await assert.rejects(x.publish(),/FENCE/);
    assert.equal(x.claims()[0].status,'uncertain');
    assert.deepEqual(x.states(),['blocked']);
    assert.equal(await x.read(),null);
  }
});

test('a missing terminal receipt, wrong nonce, rejection or lost final fence keeps the lock',async t=>{
  for (const attempt of [
    ()=>undefined,()=>({committed:true,nonce:'other'}),c=>({committed:false,nonce:c.nonce}),
    ()=>{throw Error('TIMEOUT');},(c,x)=>{x.source.legacyWritersFenced=()=>false;return accepted(c);},
  ]) {
    const x=setup(t);
    await x.publish();
    await assert.rejects(x.writer.mutateSite(scope,c=>attempt(c,x)),/MUTATION_UNCERTAIN|TIMEOUT|FENCE/);
    assert.equal(x.claims().at(-1).status,'uncertain');
    assert.equal(await x.read(),null);
    await assert.rejects(x.other.mutateSite(scope,accepted),/BUSY/);
    await assert.rejects(x.publish(),/BUSY/);
  }
});

test('lost acquisition and batch responses never lead to a retry or stale read',async t=>{
  const x=setup(t,true);
  let writes=0;
  x.hooks.afterStatement=text=>{if(text.includes('INSERT INTO bt_plan_writers')) throw Error('LOST');};
  await assert.rejects(x.writer.mutateSite(scope,()=>{writes++;}),/LOST/);
  assert.equal(writes,0);
  assert.equal(x.claims()[0].status,'held');
  assert.deepEqual(x.states(),['blocked','blocked','staging','staging']);
  delete x.hooks.afterStatement;
  await assert.rejects(x.other.mutateSite(scope,accepted),/BUSY/);
  const y=setup(t);
  y.hooks.afterBatch=()=>{throw Error('LOST');};
  await assert.rejects(y.publish(),/LOST/);
  assert.equal(y.claims()[0].status,'uncertain');
  assert.deepEqual(y.states(),['blocked']);
  assert.equal(await y.read(),null);
});

test('a late batch loses its exact reservation if the claim is quarantined after verification',async t=>{
  const x=setup(t);
  x.hooks.beforeBatch=()=>{
    assert.deepEqual(x.states(),['staging']);
    assert.throws(()=>x.run("UPDATE bt_plan_writers SET status='released'"),/unfenced generation/);
    x.run("UPDATE bt_plan_writers SET status='uncertain' WHERE status='held'");
    assert.deepEqual(x.states(),['blocked']);
  };
  await assert.rejects(x.publish(),/CLAIM_UNCERTAIN/);
  assert.equal(await x.read(),null);
  await assert.rejects(x.other.mutateSite(scope,accepted),/BUSY/);
});

test('the previous nonce cannot be reused, reassigned or used to release a new owner after recovery',async t=>{
  const x=setup(t);
  await assert.rejects(x.writer.mutateSite(scope,()=>null),/MUTATION_UNCERTAIN/);
  const {nonce}=x.claims()[0];
  const replace=()=>x.run("INSERT OR REPLACE INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,'publish')",nonce,org,site);
  assert.throws(replace,/claim unavailable/);
  assert.throws(()=>x.run("UPDATE bt_plan_writers SET site='other',status='released'"),/invalid claim/);
  assert.throws(()=>x.run('DELETE FROM bt_plan_writers'),/permanent/);
  // Simulate out-of-band reconciliation after the original adapter stopped.
  x.run("UPDATE bt_plan_writers SET status='released' WHERE nonce=? AND org=? AND site=? AND status='uncertain'",nonce,org,site);
  assert.throws(replace,/claim unavailable/);
  await x.other.mutateSite(scope,current=>{
    assert.notEqual(current.nonce,nonce);
    assert.equal(x.run("UPDATE bt_plan_writers SET status='released' WHERE nonce=? AND status='held'",nonce).changes,0);
    assert.equal(x.status(current.nonce),'held');
    return accepted(current);
  });
});

test('D1 includes trigger writes in the change count for staging, invalidation and quarantine',async t=>{
  const x=setup(t);
  x.hooks.d1=true;
  await x.publish();
  assert.ok(await x.read());
  assert.equal(await x.writer.mutateSite(scope,accepted),42);
  assert.equal(await x.read(),null);
  await x.publish();
  x.source.legacyWritersFenced=()=>false;
  await assert.rejects(x.publish(),/FENCE/);
  assert.equal(x.claims().at(-1).status,'uncertain');
  assert.equal(await x.read(),null);
  await assert.rejects(x.publish(),/BUSY/);
});

const sessionId='33333333-2222-4333-8444-555555555555';
function transitionFixture(t) {
  const x=setup(t);
  const edit={org,site,reserve:'pin',operation:'op',baseVersion:1,patch:{title:'new'}};
  const options={};
  let nonce;
  const events=[];
  const gate=(q,params)=>{
    assert.match(q,/plan_v3_locked.* and private.plan_v3_authority_locked/);
    assert.deepEqual(params,[org,site]);
    return {rows:options.absent?[]:[{locked:!options.policyChanged}]};
  };
  const conn={
    async query(q,params){
      events.push(q);
      assert.equal(await x.read(),null,'previous version must be invalidated before any write');
      if(q.startsWith('select private.plan_v3_locked')) {
        const response=gate(q,params);
        return options.drift?{rows:[{locked:false}]}:response;
      }
      if(q.startsWith('select private.plan_v3_actor_live')) {
        assert.deepEqual(params,[org,site,actor,sessionId]);
        return {rows:[{live:!options.revoked}]};
      }
      if(q.startsWith('select private.plan_v3_admit_create')) {
        nonce=x.claims().at(-1).nonce;
        assert.deepEqual(params.slice(0,7),[org,site,'pin',plan,nonce,actor,'op']);
        assert.match(params[7],/^[a-f0-9]{64}$/);
        assert.equal(params[7],options.approved.requestHash);
        return {rows:[{nonce:options.admission??nonce}]};
      }
      if(q.startsWith('select private.plan_v3_admit')) {
        nonce=x.claims().at(-1).nonce;
        assert.deepEqual(params,[org,site,'pin',nonce]);
        return {rows:options.other?[]:[{nonce}]};
      }
      if(q.startsWith("select set_config('request.jwt.claim.sub'")) {
        assert.equal(params[0],actor);
        assert.deepEqual(JSON.parse(params[1]),{sub:actor,role:'authenticated',session_id:sessionId});
      }
      if(q.startsWith('insert into public.reserves')) {
        assert.match(q,/on conflict \(id\) do nothing/i);
        assert.match(q,/auth_user_has_permission\('canCreate'\)/);
        assert.match(q,/p.deleted_at is null/);
        assert.ok(events.includes('SET LOCAL ROLE authenticated'));
        assert.deepEqual(params,[org,site,'pin',plan,JSON.stringify(options.approved.fields),actor]);
        if(options.dbCode) throw Object.assign(Error('rejected'),{code:options.dbCode});
        return {rows:options.noInsert?[]:[{id:'pin',organization_id:org,chantier_id:site,plan_id:plan,version:'1',plan_number:25}]};
      }
      if(q.startsWith('select public.append_reserve_status_event')) {
        assert.equal(events.at(-3),'SET LOCAL ROLE authenticated');
        assert.equal(params[1],options.approved.requestHash);
        assert.deepEqual(params,['op',params[1],JSON.stringify(options.approved.event),actor]);
        return {rows:[{result:{status:options.outcome??'ok',reserve_id:'pin',version:7}}]};
      }
      if(q.startsWith('select 1 as matched')) {
        assert.deepEqual(params,[org,'pin','event-id',actor,'op',options.approved.requestHash,'closed']);
        return {rows:options.collision?[]:[{matched:1}]};
      }
      if(q.startsWith('select public.apply_reserve_patch')) {
        assert.ok(nonce);
        assert.equal(events.at(-3),'SET LOCAL ROLE authenticated');
        const digest=createHash('sha256').update('{"base_version":1,"fn":"apply_reserve_patch","patch":{"title":"new"},"reserve_id":"pin"}').digest('hex');
        if(options.approved?.kind==='delete') {
          const patch={deleted_at:options.approved.deletedAt,deleted_by:actor};
          const hash=createHash('sha256').update(JSON.stringify({base_version:1,fn:'apply_reserve_patch',patch,reserve_id:'pin'})).digest('hex');
          assert.deepEqual(params,['op',hash,'pin',1,JSON.stringify(patch),actor]);
        } else assert.deepEqual(params,['op',digest,'pin',1,'{"title":"new"}',actor]);
        if(options.raise) throw Error('SQL');
        return {rows:[{result:{status:options.conflict?'version_conflict':'ok',reserve_id:'pin'}}]};
      }
      if(q==='COMMIT') {
        if(options.lost) throw Error('CONNECTION');
        return {command:'COMMIT'};
      }
    },
    release(destroy){ events.push(destroy?'discard':'release'); },
  };
  const pool={query:gate,connect:async()=>conn};
  const approved=kind=>async(session,change)=>{
    assert.equal(session,'verified');
    assert.equal(change.kind,kind);
    assert.ok(Object.isFrozen(change));
    options.approved=change;
    return {actor,actorName:'Test',sessionId,org,site,reserve:'pin',plan:options.wrongPlan?'other':plan,allowed:!options.denied};
  };
  const authority={
    authorizeCreate:approved('create'),authorizeStatus:approved('status'),authorizeDelete:approved('delete'),
    authorizeEdit:async(session,change)=>{
      assert.equal(session,'verified');
      assert.ok(Object.isFrozen(change.patch));
      return {actor,sessionId,org,site,reserve:'pin',allowed:!options.denied};
    },
    accessAndMediaFenced:async()=>!options.incomplete,
  };
  const loader={...x.loader,describeSite:x.source.describeSite};
  const pg=createPlanPostgresWriter({db:x.db,pool,authority,loader});
  return {...x,options,edit,events,pg,authority,write:(data=edit)=>pg.editReserve('verified',data)};
}

test('the legacy bridge reopens only a newly published version after the database commit',async t=>{
  const x=transitionFixture(t);
  const first=await x.publish();
  const result=await x.write();
  assert.equal(result.refresh,'published');
  assert.equal(result.result.status,'ok');
  assert.notEqual(result.generation,first.gen);
  assert.deepEqual(x.events.slice(-2),['COMMIT','release']);
  assert.deepEqual(x.states(),['blocked','active']);
  assert.equal((await x.read()).visible.actor,actor);
});

test('unauthorized edits or a requested plan transfer never invalidate the current version',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  x.options.denied=true;
  await assert.rejects(x.write(),/FORBIDDEN/);
  await assert.rejects(x.write({...x.edit,patch:{plan_id:'other'}}),/EDIT/);
  assert.deepEqual(x.events,[]);
  assert.deepEqual(x.states(),['active']);
});

for(const mode of ['absent','incomplete','other','raise','lost']) {
  test('the SQL writer stays closed on '+mode,async t=>{
    const x=transitionFixture(t);
    await x.publish();
    x.options[mode]=true;
    await assert.rejects(x.write());
    assert.equal(await x.read(),null);
    assert.equal(x.claims().at(-1).status,'uncertain');
    if(mode==='absent' || mode==='incomplete') assert.deepEqual(x.events,[]);
    else assert.deepEqual(x.events.slice(-2),['ROLLBACK','discard']);
  });
}

test('a failed refresh reports the committed change without inviting a replay',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  x.hooks.onExport=()=>{throw Error('offline');};
  const response=await x.write();
  assert.equal(response.result.status,'ok');
  assert.equal(response.refresh,'pending');
  assert.equal(x.events.filter(q=>q==='COMMIT').length,1);
  assert.equal(await x.read(),null);
});

test('a version conflict preserves the original application outcome',async t=>{
  const x=transitionFixture(t);
  x.options.conflict=true;
  const result=await x.write();
  assert.equal(result.result.status,'version_conflict');
  assert.equal(result.refresh,'published');
});

test('malformed text, coordinates and caller digests fail before any D1 change',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  for(const patch of [{title:'a\0b'},{title:'\ud800'},{plan_y:-1},{plan_x:Infinity},{plan_x:0.00000001},
      {plan_y:'25'},{description:'x'.repeat(65537)},{title:{}},{}]) {
    await assert.rejects(x.write({...x.edit,patch}),/EDIT/);
  }
  await assert.rejects(x.write({...x.edit,requestHash:'invented'}),/DIGEST/);
  assert.deepEqual(x.states(),['active']);
  assert.deepEqual(x.events,[]);
});

const instant='2026-01-03T08:00:00.000Z';
const common={org,site,reserve:'pin',operation:'op'};
const opening={...common,plan,fields:{title:'Fixture',created_at:instant,plan_x:0,plan_y:100,companies:['A']}};
const closing={...common,event:{id:'event-id',reserve_id:'pin',to_status:'closed',from_status:'open',
  actor_id:actor,actor_name:'Test',occurred_at:instant,closed_at:instant.slice(0,10),closed_by:'Test',
  history_entry:{id:'history',createdAt:instant,author:'Test',action:'Closed'}}};
const trash={...common,baseVersion:1,deletedAt:instant};

test('a new pin uses one scoped insert under RLS, a permanent plan number and a fresh projection',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  const response=await x.pg.createReserve('verified',opening);
  assert.deepEqual(response.result,{status:'ok',reserve_id:'pin',version:1,plan_number:25});
  assert.equal(response.refresh,'published');
  assert.deepEqual(x.states(),['blocked','active']);
  assert.ok(Object.isFrozen(x.options.approved.fields.companies));
  assert.equal(x.events.filter(q=>q.startsWith('insert into')).length,1);
  assert.deepEqual(x.events.slice(-2),['COMMIT','release']);
  x.options.admission='replay';
  const again=await x.pg.createReserve('verified',opening);
  assert.deepEqual(again.result,{status:'ok',reserve_id:'pin',replayed:true});
  assert.equal(x.events.filter(q=>q.startsWith('insert into')).length,1);
});

test('a lost creation race or RLS refusal rolls back the admission journal and never upserts',async t=>{
  for(const [option,status] of [
    [{noInsert:true},'conflict'],[{dbCode:'42501'},'forbidden'],[{dbCode:'23505'},'conflict'],
    [{admission:'duplicate_operation_mismatch'},'duplicate_operation_mismatch'],[{admission:'conflict'},'conflict'],
  ]) {
    const x=transitionFixture(t);
    Object.assign(x.options,option);
    const response=await x.pg.createReserve('verified',opening);
    assert.equal(response.result.status,status);
    assert.equal(response.refresh,'published');
    assert.deepEqual(x.events.slice(-3),['ROLLBACK TO SAVEPOINT before_reserve_change','COMMIT','release']);
    assert.equal(x.events.some(q=>q.startsWith('insert into')),!option.admission);
  }
});

test('the status event uses the mobile canonical hash, signed-in actor, history and collision check',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  const canonical=JSON.stringify({event:{actor_id:actor,actor_name:'Test',closed_at:'2026-01-03',closed_by:'Test',
    from_status:'open',history_entry:{action:'Closed',author:'Test',createdAt:instant,id:'history'},
    id:'event-id',occurred_at:instant,reserve_id:'pin',to_status:'closed'},fn:'append_reserve_status_event'});
  const requestHash=createHash('sha256').update(canonical).digest('hex');
  const response=await x.pg.changeReserveStatus('verified',{...closing,requestHash});
  assert.deepEqual(response.result,{status:'ok',version:7,reserve_id:'pin'});
  assert.ok(Object.isFrozen(x.options.approved.event.history_entry));
  assert.equal(response.refresh,'published');
  assert.deepEqual(x.states(),['blocked','active']);
  assert.ok(x.events.some(q=>q.includes('from public.reserve_status_events')));
  x.options.collision=true;
  const collision=await x.pg.changeReserveStatus('verified',closing);
  assert.equal(collision.result.status,'duplicate_operation_mismatch');
  assert.deepEqual(x.events.slice(-3),['ROLLBACK TO SAVEPOINT before_reserve_change','COMMIT','release']);
});

test('soft deletion binds the actor to a versioned patch and preserves conflicts',async t=>{
  for(const conflict of [false,true]) {
    const x=transitionFixture(t);
    x.options.conflict=conflict;
    await x.publish();
    const response=await x.pg.deleteReserve('verified',trash);
    assert.equal(response.result.status,conflict?'version_conflict':'ok');
    assert.equal(response.refresh,'published');
    assert.ok(x.events.some(q=>q.includes('apply_reserve_patch')));
    assert.ok(!x.events.some(q=>q.includes('delete from')));
  }
});

test('operation-specific decisions, exact identity and strict inputs precede invalidation',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  const bad=[
    x.pg.createReserve('verified',{...opening,fields:{...opening.fields,plan_id:'other'}}),
    x.pg.createReserve('verified',{...opening,fields:{...opening.fields,plan_y:123}}),
    x.pg.createReserve('verified',{...opening,fields:{...opening.fields,status:'closed'}}),
    x.pg.createReserve('verified',{...opening,fields:{...opening.fields,photos:['url']}}),
    x.pg.changeReserveStatus('verified',{...closing,event:{...closing.event,actor_id:org}}),
    x.pg.changeReserveStatus('verified',{...closing,event:{...closing.event,closed_by:'someone else'}}),
    x.pg.changeReserveStatus('verified',{...closing,event:{...closing.event,to_status:'unknown'}}),
    x.pg.changeReserveStatus('verified',{...closing,event:{...closing.event,reserve_id:'other'}}),
    x.pg.changeReserveStatus('verified',{...closing,event:{...closing.event,occurred_at:'2026-02-31T12:00:00.000Z'}}),
    x.pg.changeReserveStatus('verified',{...closing,requestHash:'bad'}),
    x.pg.deleteReserve('verified',{...trash,deletedAt:null}),
    x.pg.deleteReserve('verified',{...trash,deletedBy:'someone else'}),
  ];
  await Promise.all(bad.map(op=>assert.rejects(op,/EDIT|FORBIDDEN|DIGEST/)));
  x.options.wrongPlan=true;
  await assert.rejects(x.pg.createReserve('verified',opening),/FORBIDDEN/);
  delete x.authority.authorizeDelete;
  await assert.rejects(x.pg.deleteReserve('verified',trash),/FORBIDDEN/);
  delete x.authority.authorizeStatus;
  await assert.rejects(x.pg.changeReserveStatus('verified',closing),/FORBIDDEN/);
  assert.deepEqual(x.states(),['active']);
  assert.deepEqual(x.events,[]);
});

test('a changed private policy inside the same transaction prevents admission',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  x.options.drift=true;
  await assert.rejects(x.pg.createReserve('verified',opening),/FENCE/);
  assert.deepEqual(x.events.slice(-2),['ROLLBACK','discard']);
  assert.ok(!x.events.some(q=>q.includes('plan_v3_admit')));
  assert.equal(x.claims().at(-1).status,'uncertain');
  assert.equal(await x.read(),null);
});

test('the verified session is mandatory and a revocation before admission cannot write',async t=>{
  const x=transitionFixture(t);
  await x.publish();
  x.authority.authorizeStatus=()=>({actor,org,site,allowed:true,reserve:'pin',actorName:'Test'});
  await assert.rejects(x.pg.changeReserveStatus('verified',closing),/FORBIDDEN/);
  assert.deepEqual(x.states(),['active']);
  x.options.revoked=true;
  const refused=await x.pg.deleteReserve('verified',trash);
  assert.equal(refused.result.status,'forbidden');
  assert.equal(refused.refresh,'published');
  assert.ok(!x.events.some(q=>q.includes('plan_v3_admit') || q.includes('apply_reserve_patch')));
  assert.deepEqual(x.events.slice(-2),['COMMIT','release']);
});
