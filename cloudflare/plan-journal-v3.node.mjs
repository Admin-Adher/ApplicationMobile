import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {mutationRequest,bindSubject} from './plan-mutations-v3.mjs';
import {commitReserveD1,seedReserveD1,readReserveD1} from './plan-journal-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555';
const sessionId='33333333-2222-4333-8444-555555555555',site='school',plan='A',scope={org,site};
const now='2026-01-02T03:04:05.001Z',name='Tester';
function command(operation,kind,values={},reserve='one',who=actor,where=scope) {
  const request=mutationRequest(kind,{...where,operation,reserve,...values});
  return bindSubject(request,{...where,reserve,plan,actor:who,actorName:name,sessionId,allowed:true});
}
const create=(id='two',op='add-'+id)=>command(op,'create',{plan,fields:{title:id,created_at:now,plan_x:0,plan_y:100}},id);
const edit=(title,operation='edit-'+title)=>command(operation,'edit',{baseVersion:1,patch:{title}});
const status=(id,time=now)=>command('close-'+id,'status',{event:{id,to_status:'closed',actor_name:name,
  reserve_id:'one',occurred_at:time,history_entry:{id:'h-'+id,action:'Done',author:name,createdAt:time}}});
const count=data=>Object.fromEntries(['plans','assignments','reserves','events','receipts'].map(k=>[k,data[k].length]));
function seed(where=scope,id='one') {
  const row={id,organization_id:where.org,chantier_id:where.site,plan_id:plan,plan_number:5,
    plan_x:0.555,plan_y:100,title:'Original',created_at:now,status:'open',version:1,
    comments:[],history:[],archived_at:null,deleted_at:null,closed_at:null,closed_by:null};
  const data={plans:[{id:plan,lastNumber:25}],assignments:[{plan,reserve:id,number:5},
    {plan,reserve:'removed-'+id,number:8}],reserves:[row],receipts:[],events:[]};
  return {...data,expected:count(data)};
}

function setup(t) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  for(const name of ['projection','coordinator','journal','journal'])
    sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  const run=(s,...args)=>sql.prepare(s).run(...args);
  const first=(s,...args)=>sql.prepare(s).get(...args);
  const hooks={};
  const db={
    withSession(policy){assert.equal(policy,'first-primary');return db;},
    prepare(text){
      return {bind(...args){return {
        run:()=>({success:true,meta:run(text,...args)}),
        first:()=>first(text,...args)??null,
        all:()=>({success:true,results:sql.prepare(text).all(...args)}),
      };}};
    },
    async batch(statements){
      await hooks.beforeBatch?.();
      sql.exec('BEGIN');
      let results;
      try {
        results=statements.map(stmt=>stmt.run());
        sql.exec('COMMIT');
      } catch(error) {
        sql.exec('ROLLBACK');
        throw error;
      }
      hooks.afterBatch?.();
      return results;
    },
  };
  const writer=()=>createPlanCoordinator({db,source:{
    legacyWritersFenced:async()=>true,
    describeSite:async()=>({siteName:'Fixture',ai:false,expectedPlans:1,expectedPins:0,validUntil:Date.now()+60000}),
  }});
  const mutate=(fn,s=scope)=>writer().mutateSite(s,fn);
  const init=(data=seed(),s=scope)=>mutate(c=>seedReserveD1(db,c,data),s);
  const send=(change,s=scope)=>mutate(c=>commitReserveD1(db,c,change,name),s);
  const read=(s=scope)=>writer().withExclusive(s,c=>readReserveD1(db,c));
  const size=k=>first('SELECT count(*) n FROM bt_journal_log WHERE kind=?',k).n;
  const state=()=>first('SELECT status FROM bt_plan_writers ORDER BY rowid DESC LIMIT 1').status;
  const revision=()=>first('SELECT max(revision) n FROM bt_journal_commits WHERE sealed=1').n;
  return {db,sql,writer,init,send,read,mutate,hooks,run,first,size,state,revision};
}

test('single fenced bootstrap, bounded chunks, detached records and complete history prior to projection',async t=>{
  const x=setup(t),data=seed();
  for(let n=0;n<1000;n++) {
    data.reserves.push({...data.reserves[0],id:'detached-'+n,plan_id:null,plan_number:null,
      plan_x:null,plan_y:null,title:'☀'.repeat(50)});
  }
  data.expected=count(data);
  assert.deepEqual(await x.init(data),{revision:0,counts:data.expected});
  const view=await x.read();
  assert.equal(view.revision,0);
  assert.equal(view.reserves.length,1001);
  assert.deepEqual(view.reserves.find(r=>r.id==='one'),data.reserves[0]);
  assert.deepEqual(Object.keys(view),['revision','reserves']);
  await assert.rejects(x.init(),/ALREADY_SEEDED/);
  assert.equal(x.size('reserves'),1001);
  assert.equal(x.state(),'uncertain');
});

test('rejects omissions, wrong scope, missing counters or assignments and duplicate numbers before sealing',async t=>{
  for(const bad of [
    d=>{d.expected.events=1;},d=>{delete d.receipts;},d=>{d.reserves[0].organization_id=actor;},
    d=>{d.reserves[0].plan_number=7;},d=>{delete d.plans[0].lastNumber;},
    d=>{d.plans[0].lastNumber=7;},d=>{d.assignments[1].number=5;},
  ]) {
    const x=setup(t),data=seed();
    bad(data);
    await assert.rejects(x.init(data),/INVENTORY|journal append/);
    assert.equal(x.revision(),null);
    assert.equal(x.size('reserves'),0);
  }
  const empty=setup(t);
  await assert.rejects(empty.send(create()),/NOT_SEEDED/);
});

test('held mutation invalidates the active grant before a D1 edit; rebuild sees the new version',async t=>{
  const x=setup(t);
  await x.init();
  await x.writer().withExclusive(scope,async()=>{
    x.run("INSERT INTO bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins) VALUES ('g',?,?,'Test',0,1,0)",org,site);
    x.run(`INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins) VALUES ('g','A','{"id":"A"}',
      '{"id":"A"}','{"resource_id":"A"}','{"version":2}','[]')`);
    x.run(`INSERT INTO bt_grants VALUES('g',?,'admin','{}','{"enabled":true}',?)`,actor,Date.now()+60000);
    x.run("INSERT INTO bt_review VALUES('g',?,'A','{}')",actor);
    x.run("UPDATE bt_generations SET state='active',valid_until=? WHERE gen='g'",Date.now()+60000);
  });
  const result=await x.mutate(c=>{
    assert.equal(x.first("SELECT state FROM bt_generations WHERE gen='g'").state,'blocked');
    return commitReserveD1(x.db,c,edit('Changed'),name);
  });
  assert.deepEqual(result,{status:'ok',reserve_id:'one',version:2});
  const snapshot=await x.read();
  assert.deepEqual(snapshot,{revision:1,reserves:[{...seed().reserves[0],title:'Changed',version:2}]});
  assert.equal(x.size('reserves'),2);
  assert.equal((await x.send(edit('Conflict'))).status,'version_conflict');
  assert.equal(x.size('reserves'),2);
  assert.equal(x.size('receipts'),2);
});

test('numbers advance past gaps and hard deletions, soft deletes survive and no replay reallocates',async t=>{
  const x=setup(t);
  await x.init();
  assert.equal((await x.send(create('removed-one'))).status,'conflict');
  const first=await x.send(create());
  assert.equal(first.plan_number,26);
  assert.deepEqual(await x.send(create()),first);
  await x.send(command('trash','delete',{baseVersion:1,deletedAt:now},'two'));
  assert.equal((await x.send(create('three'))).plan_number,27);
  const row=(await x.read()).reserves.find(r=>r.id==='two');
  assert.deepEqual([row.deleted_at,row.deleted_by,row.version,row.plan_number],[now,actor,2,26]);
  assert.equal(x.size('assignments'),4);
  assert.equal(x.size('receipts'),4);
  assert.equal((await x.send(create('two','new-operation'))).status,'conflict');
});

test('replays match the old actor, site, reserve and hash including imported receipts',async t=>{
  const x=setup(t),data=seed();
  const original=edit('Changed','pending');
  data.receipts.push({operation:original.operation,actor,reserve:'one',requestHash:original.requestHash,
    receipt:{status:'version_conflict',reserve_id:'one',current_version:17,message:'private'}});
  data.expected=count(data);
  await x.init(data);
  assert.deepEqual(await x.send(original),{status:'version_conflict',reserve_id:'one',current_version:17});
  const other={org,site:'different'};
  await x.init(seed(other,'foreign'),other);
  for(const [cmd,s] of [[edit('Other','pending'),scope],[{...original,actor:org},scope],
    [{...original,reserve:'two'},scope],[{...original,site:other.site},other]]) {
    assert.equal((await x.send(cmd,s)).status,'duplicate_operation_mismatch');
  }
  assert.equal(x.size('receipts'),1);
  assert.equal(x.size('reserves'),2);
});

test('latest event includes imported microseconds; collisions fail and a history-only delta is durable',async t=>{
  const x=setup(t),data=seed();
  data.events.push({organization_id:org,reserve_id:'one',id:'existing',to_status:'open',
    occurred_at:'2026-01-02T03:04:05.001001Z',created_at:'2026-01-02T03:04:05.002Z'});
  data.expected=count(data);
  await x.init(data);
  assert.equal((await x.send(status('existing'))).status,'duplicate_operation_mismatch');
  const old=await x.send(status('late'));
  assert.equal(old.version,2);
  assert.equal((await x.read()).reserves[0].status,'open');
  const close=status('close','2026-01-03T03:04:05.001Z');
  assert.equal((await x.send(close)).version,4);
  assert.equal((await x.send(close)).version,4);
  const [row]=(await x.read()).reserves;
  assert.equal(row.status,'closed');
  assert.deepEqual(row.history.map(h=>h.id),['h-late','h-close']);
  assert.equal(x.size('events'),3);
});

test('a concurrent writer cannot enter; release, foreign scopes, invalidation failure or expiry fail closed',async t=>{
  const x=setup(t);
  await x.init();
  let original;
  await x.mutate(async c=>{
    original=c;
    await assert.rejects(x.send(create()),/BUSY/);
    await assert.rejects(commitReserveD1(x.db,{...c,validUntil:Date.now()-1},create(),name),/FENCE/);
    await assert.rejects(commitReserveD1(x.db,c,{...create(),org:actor},name),/SCOPE/);
    return commitReserveD1(x.db,c,create(),name);
  });
  await assert.rejects(commitReserveD1(x.db,original,edit('Late'),name),/FENCE/);
  await assert.rejects(readReserveD1(x.db,original),/FENCE/);
  assert.equal(x.size('receipts'),1);
});

test('a cumulative history or edit overflow keeps the old mobile row, event cursor and permanent number',async t=>{
  const x=setup(t),data=seed();
  const row=data.reserves[0],rev='0/1234567890/(1234567890,12345)';
  row.description='';
  row.description='é'.repeat(Math.floor((96*1024-Buffer.byteLength(JSON.stringify([[row.id,rev,row]])))/2));
  await x.init(data);
  const old=await x.read();
  for(const cmd of [status('large'),edit('Too much space'),command('new','create',{plan,
    fields:{title:'New',description:'é'.repeat(50000),plan_x:0,plan_y:0,created_at:now}},'two')]) {
    assert.equal((await x.send(cmd)).status,'invalid_payload');
    assert.equal((await x.send(cmd)).status,'invalid_payload');
    assert.equal(x.state(),'released');
  }
  assert.equal(x.size('events'),0);
  assert.deepEqual((await x.read()).reserves,old.reserves);
  assert.equal((await x.send(create())).plan_number,26);
});

test('rolling the writer nonce between read and batch prevents a stale commit',async t=>{
  const x=setup(t);
  await x.init();
  x.hooks.beforeBatch=()=>{
    x.run("UPDATE bt_plan_writers SET status='released' WHERE status='held'");
    x.run("INSERT INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,'mutate')",'f'.repeat(32),org,site);
  };
  await assert.rejects(x.send(create()),/CLAIM_UNCERTAIN|journal fence/);
  assert.equal(x.revision(),0);
  assert.equal(x.size('receipts'),0);
  assert.equal(x.state(),'held');
});

test('a single claim and base revision cannot append two concurrent deltas',async t=>{
  const x=setup(t);
  await x.init();
  await assert.rejects(x.mutate(async c=>{
    x.hooks.beforeBatch=async()=>{
      delete x.hooks.beforeBatch;
      const earlier=await commitReserveD1(x.db,c,edit('Winner'),name);
      assert.equal(earlier.committed,true);
    };
    return commitReserveD1(x.db,c,create(),name);
  }),/journal fence/);
  assert.equal(x.size('receipts'),1);
  assert.equal(x.size('assignments'),2);
  assert.equal(x.revision(),1);
  assert.equal(x.state(),'uncertain');
});

test('an aborted batch or silently skipped receipt rolls back the row, number and journal head',async t=>{
  for(const failure of ["ABORT,'interrupted'","IGNORE"]) {
    const x=setup(t);
    await x.init();
    x.sql.exec(`CREATE TRIGGER stop_receipt BEFORE INSERT ON bt_journal_log
      WHEN NEW.kind='receipts' BEGIN SELECT RAISE(${failure}); END`);
    await assert.rejects(x.send(create()),/interrupted|incomplete journal/);
    assert.equal(x.size('receipts'),0);
    assert.equal(x.size('reserves'),1);
    assert.equal(x.size('assignments'),2);
    assert.equal(x.revision(),0);
    assert.equal(x.state(),'uncertain');
  }
});

test('lost D1 acknowledgement quarantines the writer; no automatic deletion or replacement can hide receipts',async t=>{
  const x=setup(t);
  await x.init();
  x.hooks.afterBatch=()=>{throw Error('response lost');};
  await assert.rejects(x.send(create()),/response lost/);
  assert.equal(x.revision(),1);
  assert.equal(x.state(),'uncertain');
  assert.equal(x.size('receipts'),1);
  await assert.rejects(x.send(create()),/BUSY/);
  for(const q of ["DELETE FROM bt_journal_log","DELETE FROM bt_journal_commits",
    "UPDATE bt_journal_log SET body='{}'","UPDATE bt_journal_commits SET sealed=0",
    "INSERT OR REPLACE INTO bt_journal_log SELECT * FROM bt_journal_log",
    "INSERT OR REPLACE INTO bt_journal_commits SELECT * FROM bt_journal_commits"])
    assert.throws(()=>x.run(q),/journal/);
});
