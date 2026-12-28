import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {inspectD1Mutation,readDrainedPlanState,verifyRestoredPlanState} from './plan-d1-recovery-v3.mjs';
import {createPlanPostgresWriter} from './plan-postgres-v3.mjs';
import {createSheetWriter} from './plan-sheet-v3.mjs';
import {fixture,org,site,scope,req,plan,create,edit,status,at} from './plan-d1-fixture.mjs';

// Pause just one claimant after authorization and before SQLite executes
// the exclusive INSERT. Other callers keep their normal primary session.
function pauseNextClaim(db) {
  const waiting=Promise.withResolvers(),resume=Promise.withResolvers();
  const original=db.prepare;
  db.prepare=function(query) {
    const statement=original.call(db,query);
    if(!/INSERT INTO bt_plan_writers/.test(query))return statement;
    db.prepare=original;
    return {bind(...values){
      const bound=statement.bind(...values);
      return {async run(){waiting.resolve();await resume.promise;return bound.run();}};
    }};
  };
  return {paused:waiting.promise,release:resume.resolve};
}

test('a concurrent commit invalidates an earlier preflight before it can acquire the writer',async t=>{
  const {opts,cmd,sql,open}=await fixture(t);
  const gate=pauseNextClaim(opts.db);
  const other={...create,reserve:'other',operation:'other-op'};
  const delayed=cmd.createReserve(req,other);
  await gate.paused;
  const first=await cmd.createReserve(req,create);
  assert.equal(first.result.plan_number,21);
  gate.release();
  await assert.rejects(delayed,/BUSY/);
  assert.equal(sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen,first.generation);
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE status!='released'").get().n,0);
  assert.deepEqual((await open()).visible.pins.map(p=>p.id),['pin']);
  assert.equal((await cmd.createReserve(req,other)).result.plan_number,22);
});

for(const mode of ['before','reserves','sheets'])test('lost writer response, '+mode,async t=>{
  const {opts,cmd,sql,open,service,list}=await fixture(t);
  const {db,pilot}=opts;
  const annotation={plan,operation:randomUUID(),added:[{id:'m',text:'Note'}],removed:[]};
  const action=mode==='sheets'?()=>cmd.annotatePlan(req,annotation):()=>cmd.createReserve(req,create);
  const batch=db.batch;
  db.batch=async statements=>{
    db.batch=batch;
    if(mode!=='before')await batch(statements);
    throw Error('CONNECTION_LOST');
  };
  await assert.rejects(action(),/CONNECTION_LOST/);
  const {nonce}=sql.prepare("SELECT nonce FROM bt_plan_writers WHERE status='uncertain'").get();
  const outcome=mode==='before'?{journal:null,revision:null}:{journal:mode,revision:1};
  assert.deepEqual(await inspectD1Mutation(db,pilot,nonce),outcome);
  await assert.rejects(inspectD1Mutation(db,{...pilot,baseline:randomUUID()},nonce),/NOT_QUARANTINED/);
  await assert.rejects(inspectD1Mutation(db,pilot,'0'.repeat(32)),/NOT_QUARANTINED/);
  assert.equal(await open(),null);
  await assert.rejects(action(),/NOT_VISIBLE/);
  await assert.rejects(service.rebuild(),/BUSY/);
  await assert.rejects(readDrainedPlanState(db,pilot),/NOT_DRAINED/);
  // Only the test operator knows the injected outcome and has drained all retries.
  assert.equal(sql.prepare(`UPDATE bt_plan_writers SET status='released'
    WHERE org=? AND site=? AND status='uncertain' AND nonce=?`).run(org,site,nonce).changes,1);
  await service.rebuild();
  assert.equal((await open()).visible.pins.length,mode==='reserves'?1:0);
  assert.equal(list('site_plans')[0][2].annotations.length,mode==='sheets'?1:0);
  assert.equal((await action()).result.status,'ok');
  if(mode==='sheets') {
    assert.deepEqual(list('site_plans')[0][2].annotations,annotation.added);
    assert.equal(sql.prepare("SELECT count(*) n FROM bt_sheet_parts WHERE kind='operation' AND part=0").get().n,1);
  } else {
    assert.equal((await open()).visible.pins.length,1);
    for(const kind of ['receipts','assignments','reserves'])
      assert.equal(sql.prepare('SELECT count(*) n FROM bt_journal_log WHERE kind=?').get(kind).n,1);
  }
});

test('restoration keeps counters, deleted rows, events and both operation ledgers across all six commands',async t=>{
  const {cmd,opts:{db,pilot},list,sql}=await fixture(t);
  const sourceRef=list('site_plans')[0][2].uri;
  const mark={plan,operation:randomUUID(),added:[{id:'m',text:'Note'}],removed:[]};
  const change={plan,operation:randomUUID(),sourceRef,
    changes:[{target:'calibrations',key:plan+':1',before:null,after:0.2}]};
  await cmd.createReserve(req,create);
  await cmd.editReserve(req,edit);
  const closed=await cmd.changeReserveStatus(req,status);
  await cmd.deleteReserve(req,{reserve:'pin',operation:'del',baseVersion:closed.result.version,deletedAt:at});
  await cmd.annotatePlan(req,mark);
  assert.equal((await cmd.applyProgress(req,change)).result.status,'ok');
  assert.equal((await cmd.applyProgress(req,change)).result.replayed,true);
  for(let i=0;i<8;i++)await cmd.createReserve(req,{...create,operation:'add-'+i,reserve:'pin-'+i});
  await assert.rejects(readDrainedPlanState(db,pilot),/NOT_DRAINED/);
  sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
  const inventory=await readDrainedPlanState(db,pilot);
  await assert.rejects(readDrainedPlanState(db,{...pilot,baseline:randomUUID()}),/NOT_DRAINED/);
  assert.equal(inventory.reserves.find(p=>p.id==='pin').deleted_at,at);
  assert.equal(inventory.assignments.find(a=>a.reserve==='pin').number,21);
  assert.equal(inventory.counters[0].lastNumber,29);
  assert.equal(inventory.events[0].id,status.event.id);
  assert.deepEqual(inventory.plans[0].annotations,mark.added);
  assert.equal(inventory.progress[0].document.calibrations[plan+':1'],0.2);
  assert.deepEqual(inventory.operations.map(o=>o.id).sort(),[mark.operation,change.operation].sort());
  // Exercise an independent write/read cycle, including different row ordering.
  const copy=new DatabaseSync(':memory:');
  t.after(()=>copy.close());
  copy.exec('CREATE TABLE restored(family TEXT, body TEXT)');
  const restored={...scope,baseline:pilot.baseline};
  for(const [key,rows] of Object.entries(inventory))if(Array.isArray(rows)){
    for(const row of rows)copy.prepare('INSERT INTO restored VALUES(?,?)').run(key,JSON.stringify(row));
    restored[key]=copy.prepare('SELECT body FROM restored WHERE family=? ORDER BY rowid DESC')
      .all(key).map(r=>JSON.parse(r.body));
  }
  assert.deepEqual(await verifyRestoredPlanState(db,pilot,restored),{
    counters:1,reserves:9,assignments:9,events:1,receipts:12,plans:1,progress:1,operations:2});
  for(const key of Object.keys(restored))if(Array.isArray(restored[key])){
    const altered=structuredClone(restored);
    altered[key][0].unexpected=true;
    await assert.rejects(verifyRestoredPlanState(db,pilot,altered),/RESTORE_MISMATCH/);
  }
  restored.receipts[0]=restored.receipts[1];
  await assert.rejects(verifyRestoredPlanState(db,pilot,restored),/RESTORE_MISMATCH/);
  assert.throws(()=>sql.prepare("INSERT INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,'mutate')")
    .run(randomUUID().replaceAll('-',''),org,site),/writer source/);
});

test('a D1 loader for account administration cannot enable PostgreSQL business commands',async t=>{
  const {opts,open,sql}=await fixture(t);
  const fail=()=>assert.fail('stale business adapter reached authorization or the old source');
  const loader={d1Baseline:opts.pilot.baseline,describeSite:fail,authenticate:fail,exportSite:fail};
  const old=createPlanPostgresWriter({...opts,loader,authority:{authorizeEdit:fail,authorizeCreate:fail,
    authorizeDelete:fail,authorizeStatus:fail}});
  for(const [command,payload] of [['createReserve',create],['editReserve',edit],['changeReserveStatus',status],
    ['deleteReserve',{reserve:'pin',operation:'del',baseVersion:1,deletedAt:at}]])
    await assert.rejects(old[command](null,{...scope,...payload}),/DISABLED/);
  assert.throws(()=>createSheetWriter({...opts,loader},fail),/DISABLED/);
  assert.throws(()=>createSheetWriter({...opts,pilot:{...opts.pilot,dataStore:'postgres'},loader},fail),/DISABLED/);
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE status!='released'").get().n,0);
  assert.deepEqual((await open()).visible.pins,[]);
});

test('a concurrent release during export or a damaged source copy cannot produce a restoration inventory',async t=>{
  const {opts:{db,pilot},cmd,sql}=await fixture(t);
  await cmd.createReserve(req,create);
  sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
  const original=db.prepare;
  db.prepare=function(query){
    if(query.includes('FROM bt_journal_log l')&&query.includes('LIMIT 8')) {
      db.prepare=original;
      const nonce=randomUUID().replaceAll('-','');
      sql.prepare(`INSERT INTO bt_plan_writers(nonce,org,site,operation,d1_baseline)
        VALUES(?,?,?,'publish',?)`).run(nonce,org,site,pilot.baseline);
      sql.prepare("UPDATE bt_plan_writers SET status='released' WHERE nonce=?").run(nonce);
    }
    return original.call(db,query);
  };
  await assert.rejects(readDrainedPlanState(db,pilot),/RECOVERY_CHANGED/);
  // Corrupt an isolated copy only. Neither operation is possible with
  // the normal immutability triggers installed.
  sql.exec(`BEGIN; DROP TRIGGER bt_sheet_freeze;
    UPDATE bt_sheet_parts SET payload='AAAA' WHERE kind='plan'`);
  await assert.rejects(readDrainedPlanState(db,pilot),/SNAPSHOT/);
  sql.exec(`ROLLBACK; BEGIN; DROP TRIGGER bt_journal_no_erase;
    DELETE FROM bt_journal_log WHERE kind='receipts'`);
  await assert.rejects(readDrainedPlanState(db,pilot),/NOT_DRAINED/);
  sql.exec('ROLLBACK');
  assert.equal((await readDrainedPlanState(db,pilot)).receipts.length,1);
});
