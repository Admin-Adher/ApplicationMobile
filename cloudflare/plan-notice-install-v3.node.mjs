import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './plan-d1-fixture.mjs';
import {compactNoticeBatch} from './plan-notice-install-v3.mjs';

// Node's sqlite driver treats explicit ?NNN parameters as named binds.
function apply(db,batch){
  db.exec('BEGIN');
  try{
    for(const {sql,params} of batch){
      const step=db.prepare(sql);
      if(params.length)step.run(Object.fromEntries(params.map((v,i)=>['?'+(i+1),v])));
      else step.run();
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}
const count=db=>db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name GLOB 'bt_notice_*'").get().n;
const checks=db=>db.prepare('SELECT count(*) n FROM bt_compact_install').get().n;

test('a fresh or full writer cannot install the compact notification ledger, even before its first publication',async t=>{
  const reject=({opts,sql})=>{
    assert.throws(()=>apply(sql,compactNoticeBatch(opts.pilot)),/no such table/);
    assert.equal(count(sql),0);
  };
  const full=await fixture(t,reject,{beforePublish:reject});
  reject(full);
});

test('the compact ledger requires the blocked scope and stays empty until a separate reviewed import',async t=>{
  let ran=false;
  const x=await fixture(t,null,{compact:true,beforePublish({opts,sql}){
    for(const patch of [{org:randomUUID()},{site:'another'},{baseline:randomUUID()}]){
      assert.throws(()=>apply(sql,compactNoticeBatch({...opts.pilot,...patch})),/CHECK/);
    }
    assert.throws(()=>compactNoticeBatch({...opts.pilot,site:'*'}));
    assert.equal(count(sql),0);
    assert.equal(checks(sql),2);
    const batch=compactNoticeBatch(opts.pilot);
    assert.equal(batch.length,68);
    assert.throws(()=>apply(sql,batch.filter((_,i)=>i!==batch.length-2)),/CHECK/);
    assert.equal(count(sql),0);
    assert.equal(checks(sql),2);
    apply(sql,batch);
    assert.equal(count(sql),66);
    assert.equal(checks(sql),4);
    assert.throws(()=>apply(sql,batch),/CHECK/);
    assert.equal(checks(sql),4);
    ran=true;
  }});
  assert.equal(ran,true);
  for(const name of ['claims','policies','relay_uses','provider_calls','provider_reports']){
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_'+name).get().n,0);
  }
  assert.deepEqual(x.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('even a valid compact database is refused after the first derived publication',async t=>{
  const x=await fixture(t,null,{compact:true});
  assert.throws(()=>apply(x.sql,compactNoticeBatch(x.opts.pilot)),/CHECK/);
  assert.equal(count(x.sql),0);
});
