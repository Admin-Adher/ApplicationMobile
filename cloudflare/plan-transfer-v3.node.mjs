import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyPlanTransfer} from './plan-transfer-v3.mjs';

const manifest=['reserves','events','assignments','counters','receipts','plans','progress','changes'];
const sha=value=>createHash('sha256').update(value).digest('hex');
function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(readFileSync(new URL('./plan-transfer-v3.sql',import.meta.url),'utf8'));
  const batch=randomUUID(),org=randomUUID(),site='demo';
  db.prepare('INSERT INTO bt_transfer(batch,org,site) VALUES(?,?,?)').run(batch,org,site);
  const scope={organization_id:org,chantier_id:site};
  const rows={
    reserves:[{...scope,id:'R',title:'Étage',plan_id:'P'},{...scope,id:'orphan',plan_id:null},
      {...scope,id:'removed',deleted_at:'2026-01-01'},{...scope,id:'archived',archived_at:'2026-01-01'}],
    events:[{...scope,id:'event',reserve_id:'R'}],receipts:[{entity_id:'R',operation_id:'receipt'}],
    plans:[{...scope,id:'P'}],assignments:[{...scope,reserve_id:'R',plan_id:'P'}],
    counters:[{...scope,plan_id:'P'}],progress:[{...scope,plan_id:'P',source_hash:sha('progress')}],changes:[{id:1,plan_id:'P'}],
  };
  const source={batch,org,site,manifest:{}};
  const key=(kind,row)=>({
    assignments:JSON.stringify([row.plan_id,row.reserve_id]).replace(',',', '),
    progress:row.plan_id+':'+row.source_hash,counters:row.plan_id,receipts:row.operation_id,
  })[kind]??String(row.id);
  function addManifest(kind,data=rows[kind]) {
    const texts=data.map(row=>JSON.stringify(row));
    const total=texts.length,bytes=Buffer.byteLength(texts.join('')),fingerprint=sha(texts.map(sha).join(''));
    source.manifest[kind]={total,bytes,fingerprint};
    db.prepare('INSERT INTO bt_transfer_manifest VALUES(?,?,?,?,?)').run(batch,kind,total,bytes,fingerprint);
  }
  function put(kind,row,pos=0,mode='INSERT',ref=key(kind,row)) {
    db.prepare(mode+' INTO bt_transfer_item VALUES (?,?,?,?,?)')
      .run(batch,kind,pos,ref,JSON.stringify(row));
  }
  function load() {
    for(const k of manifest) {
      addManifest(k);
      rows[k].forEach((row,i)=>put(k,row,i));
    }
  }
  const seal=()=>db.prepare("UPDATE bt_transfer SET state='verified',closed=unixepoch() WHERE batch=?").run(batch);
  return {db,rows,seal,load,put,addManifest,source};
}
test('a closed transfer preserves all rows, never issues grants and cannot be overwritten',t=>{
  const {db,load,seal,put,rows}=setup(t);
  load();seal();
  assert.equal(db.prepare("SELECT count(*) n FROM bt_transfer_item WHERE kind='reserves'").get().n,4);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='bt_grants'").get().n,0);
  assert.throws(()=>put('reserves',rows.reserves[0],0,'INSERT OR REPLACE'));
  assert.throws(()=>db.exec("DELETE FROM bt_transfer_item"));
  assert.throws(()=>db.exec("UPDATE bt_transfer_item SET body='{}'"));
  assert.throws(()=>db.exec("UPDATE bt_transfer_manifest SET total=0"));
  assert.throws(()=>db.exec("UPDATE bt_transfer SET state='loading'"));
  db.exec("UPDATE bt_transfer SET state='discarded',closed=unixepoch();DELETE FROM bt_transfer_item;DELETE FROM bt_transfer_manifest;");
  assert.throws(seal);
});
test('rejects a partial import, out-of-scope bodies, links and repeated IDs',t=>{
  const {addManifest,rows,put,seal}=setup(t);
  assert.throws(seal);
  for(const k of manifest)addManifest(k);
  assert.throws(seal);
  for(const fields of [{organization_id:'other'},{chantier_id:'other'}])
    assert.throws(()=>put('reserves',{...rows.reserves[0],...fields}));
  assert.throws(()=>put('plans',{...rows.plans[0],uri:'private'}));
  assert.throws(()=>put('progress',{...rows.progress[0],source_ref:'private'}));
  put('reserves',rows.reserves[0]);
  assert.throws(()=>put('reserves',rows.reserves[0],1));
  assert.throws(()=>put('reserves',rows.reserves[1],4));
});
for(const [kind,key] of [['events','reserve_id'],['receipts','entity_id'],['reserves','plan_id'],['changes','plan_id']]) {
  test('an unresolved '+kind+' reference cannot be sealed',t=>{
    const {rows,seal,load}=setup(t);
    rows[kind][0][key]='missing';
    load();
    assert.throws(seal,/incomplete transfer/);
  });
}

// A binding with only the read surface of a D1 session. Any write or
// reliance on a default replica fails before touching the in-memory DB.
function reader(db,inspect=()=>{}) {
  return {withSession(mode){
    assert.equal(mode,'first-primary');
    return {prepare(sql){
      assert.match(sql,/^WITH /);
      assert.doesNotMatch(sql,/\b(UPDATE|DELETE|REPLACE|INSERT|CREATE|DROP|ALTER|PRAGMA)\b/i);
      return {bind(...args){return {async all(){
        const result={success:true,results:db.prepare(sql).all(...args)};
        await inspect(result,args);
        return result;
      }}}};
    }};
  }};
}
const rejected=p=>assert.rejects(p,err=>err.message==='TRANSFER_INTEGRITY'&&err.cause===undefined);

test('verifies all eight independent digests and returns just counts, including archives and deleted rows',async t=>{
  const {db,load,seal,source}=setup(t);
  load();seal();
  db.exec('PRAGMA query_only=ON');
  const result=await verifyPlanTransfer(reader(db),source);
  assert.deepEqual(result,{reserves:4,events:1,assignments:1,counters:1,receipts:1,plans:1,progress:1,changes:1});
  assert.ok(Object.isFrozen(result));
});

test('bounds reads on 942 synthetic reserves and an oversized UTF-8 body, including a zero-count family',async t=>{
  const {db,rows,source,load,seal}=setup(t);
  rows.changes=[];
  for(let i=4;i<942;i++)rows.reserves.push({...rows.reserves[0],id:'synthetic-'+i,title:'🧱 étage '+i});
  rows.reserves[28].title='é'.repeat(530000);
  load();seal();
  const pages=[];
  let headers=0;
  const result=await verifyPlanTransfer(reader(db,({results},args)=>{
    if(args[1]===source.batch)headers++;
    if(args[1]!=='reserves')return;
    pages.push(results.length);
    assert.ok(results.length<=64);
    if(results.length>1)assert.ok(results.reduce((sum,row)=>sum+Buffer.byteLength(row.body+row.ref),0)<=1048576);
  }),source);
  assert.equal(headers,2);
  assert.ok(pages.length>=15&&pages.includes(1));
  assert.equal(pages.reduce((x,y)=>x+y),942);
  assert.equal(result.reserves,942);
  assert.equal(result.changes,0);
});

test('rejects any unknown, missing or different independent family, count, byte length or digest',async t=>{
  const {db,source,load,seal}=setup(t);
  load();seal();
  for(const kind of manifest) {
    for(const field of ['total','bytes','fingerprint','missing']){
      const wrong=structuredClone(source);
      if(field==='missing')delete wrong.manifest[kind];
      else if(field==='fingerprint')wrong.manifest[kind].fingerprint=sha('wrong');
      else wrong.manifest[kind][field]++;
      await rejected(verifyPlanTransfer(reader(db),wrong));
    }
  }
  for(const patch of [{batch:randomUUID()},{site:'wrong'},{org:randomUUID()},
    {manifest:{...source.manifest,unknown:source.manifest.plans}},{manifest:null}])
    await rejected(verifyPlanTransfer(reader(db),{...source,...patch}));
});

test('recalculates every digest even if metadata and byte lengths still agree',async t=>{
  for(const changed of manifest) {
    const {db,source,rows,addManifest,put,seal}=setup(t);
    for(const kind of manifest) {
      rows[kind][0].note='A';
      addManifest(kind);
      if(kind===changed)rows[kind][0].note='B';
      rows[kind].forEach((row,i)=>put(kind,row,i));
    }
    seal();
    await rejected(verifyPlanTransfer(reader(db),source));
  }
});

test('validates storage keys independently from the body fingerprint',async t=>{
  for(const wrong of ['events','assignments','counters','receipts','progress','changes']) {
    const {db,source,rows,addManifest,put,seal}=setup(t);
    for(const kind of manifest) {
      addManifest(kind);
      rows[kind].forEach((row,i)=>put(kind,row,i,'INSERT',kind===wrong?'wrong':undefined));
    }
    seal();
    await rejected(verifyPlanTransfer(reader(db),source));
  }
});

test('rejects out-of-site secondary rows or unresolved assignment even with matching source digests',async t=>{
  for(const [kind,patch] of [['events',{chantier_id:'other'}],['receipts',{organization_id:randomUUID()}],
    ['changes',{chantier_id:'another'}],['assignments',{reserve_id:'missing'}]]) {
    const {db,source,load,seal,rows}=setup(t);
    Object.assign(rows[kind][0],patch);
    load();seal();
    await rejected(verifyPlanTransfer(reader(db),source));
  }
});

test('refuses open, discarded and mid-read discarded batches and does a fresh primary closing check',async t=>{
  const {db,source,load,seal}=setup(t);
  load();
  await rejected(verifyPlanTransfer(reader(db),source));
  seal();
  let discarded=false;
  await rejected(verifyPlanTransfer(reader(db,(_,args)=>{
    if(args[1]==='changes') {
      db.exec("UPDATE bt_transfer SET state='discarded',closed=unixepoch()");
      discarded=true;
    }
  }),source));
  assert.ok(discarded);
  await rejected(verifyPlanTransfer(reader(db),source));
});

test('rejects malformed, repeated, incomplete and inconsistent D1 results without leaking raw errors',async t=>{
  const {db,source,load,seal}=setup(t);
  load();seal();
  for(const corrupt of [
    p=>{p.success=false;},
    p=>{p.results=[];},
    p=>{p.results[0].pos=1;},
    p=>{p.results[1]=p.results[0];},
    p=>{p.results[0].ref='wrong';},
    p=>{p.results[0].body='{"private"';},
    p=>{p.results[0].distinct_keys=0;},
    ()=>{throw Error('private data from binding');},
  ])await rejected(verifyPlanTransfer(reader(db,(page,args)=>{
    if(args[1]==='reserves')corrupt(page);
  }),source));
  let reads=0;
  await rejected(verifyPlanTransfer(reader(db,(page,args)=>{
    if(args[1]===source.batch&&++reads===2)page.results.forEach(row=>row.closed++);
  }),source));
  assert.equal(reads,2);
});
