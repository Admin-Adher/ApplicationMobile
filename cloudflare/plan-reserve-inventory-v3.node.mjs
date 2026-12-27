import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {readReserveInventory,verifyPlanTransfer} from './plan-transfer-v3.mjs';
import {reserveInventoryFromRows} from './plan-reserve-inventory-v3.mjs';
import {seedReserveD1} from './plan-journal-v3.mjs';

const org=randomUUID(),site='fixture',actor=randomUUID();
const where={organization_id:org,chantier_id:site};
const sha=x=>createHash('sha256').update(x).digest('hex');
const instant='2024-02-29T02:03:04';
const stamp=instant+'+00:00';
const schema=(sql,name)=>sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
const plan=id=>({...where,id,file_type:'pdf',deleted_at:null,file_deleted_at:null,replaced_by_plan_id:null,is_latest_revision:true});
const document=(id,i)=>({...where,id,status:'open',version:2,created_at:stamp,plan_id:i===0?'A':null,
  plan_x:i===0?0:null,plan_y:i===0?99.9:null,plan_number:i===0?6:null,archived_at:i===1?stamp:null,
  deleted_at:i===2?stamp:null,title:'Réserve fictive '+i,history:[{action:'Création',index:i}]});
function fixture(size=4) {
  return {
    reserves:Array.from({length:size},(_,i)=>document('R'+i,i)),
    plans:[plan('A'),plan('B'),{...plan('C'),replaced_by_plan_id:'A'},{...plan('D'),file_deleted_at:stamp},
      {...plan('E'),is_latest_revision:false},{...plan('F'),deleted_at:stamp},{...plan('G'),file_type:'other'}],
    counters:[{...where,plan_id:'A',last_number:98},{...where,plan_id:'C',last_number:3}],
    assignments:[{...where,plan_id:'A',reserve_id:'R0',plan_number:6},
      {...where,plan_id:'C',reserve_id:'R0',plan_number:2},{...where,plan_id:'A',reserve_id:'R2',plan_number:7}],
    events:['','.1','.02','.003','.0041','.00412','.004129'].map((fraction,i)=>({...where,id:i===0?'old':i,
      to_status:'open',reserve_id:'R0',occurred_at:instant+fraction+'+00:00',created_at:instant+'.999999+00:00',extra:'é'})),
    receipts:[{operation_id:'operation',actor_id:actor,entity_type:'reserve',entity_id:'R0',
      request_hash:sha('request'),result:{status:'ok',reserve_id:'R0',version:2,plan_number:6}}],
    progress:[{...where,plan_id:'B',source_hash:sha('progress')}],changes:[{id:23,plan_id:'B'}],
  };
}
const key=(kind,row)=>({assignments:JSON.stringify([row.plan_id,row.reserve_id]).replace(',',', '),
  counters:row.plan_id,receipts:row.operation_id,progress:row.plan_id+':'+row.source_hash})[kind]??String(row.id);
function inventory(rows) {
  const manifest={};
  for(const [kind,items] of Object.entries(rows)){
    const encoded=items.map(x=>JSON.stringify(x));
    manifest[kind]={total:items.length,bytes:Buffer.byteLength(encoded.join('')),fingerprint:sha(encoded.map(sha).join(''))};
  }
  return {batch:randomUUID(),org,site,manifest};
}
function source(t,rows=fixture(),inspect=()=>{}) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  schema(sql,'transfer');
  const scope=inventory(rows),{batch}=scope;
  sql.prepare('INSERT INTO bt_transfer(batch,org,site) VALUES (?,?,?)').run(batch,org,site);
  const add=sql.prepare('INSERT INTO bt_transfer_item VALUES (?,?,?,?,?)');
  for(const [kind,items] of Object.entries(rows)) {
    const {total,bytes,fingerprint}=scope.manifest[kind];
    sql.prepare('INSERT INTO bt_transfer_manifest VALUES (?,?,?,?,?)').run(batch,kind,total,bytes,fingerprint);
    items.forEach((row,i)=>add.run(batch,kind,i,key(kind,row),JSON.stringify(row)));
  }
  sql.exec("UPDATE bt_transfer SET state='verified',closed=unixepoch(); PRAGMA query_only=ON");
  const reads=[];
  const db={withSession(mode){
    assert.equal(mode,'first-primary');
    return {prepare(query){
      assert.match(query,/^WITH /);
      return {bind(...args){return {all(){
        const results=sql.prepare(query).all(...args);
        const kind=args[1]===batch?'header':args[1];
        reads.push(kind);
        inspect(kind,results,reads);
        return {success:true,results};
      }}}};
    }};
  }};
  return {db,scope,reads};
}
function target(t) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  for(const name of ['projection','coordinator','journal'])schema(sql,name);
  const db={
    withSession(mode){assert.equal(mode,'first-primary');return db;},
    prepare(text){
      const q=sql.prepare(text);
      return {bind(...args){return {
        run:()=>({success:true,meta:q.run(...args)}),first:()=>q.get(...args)??null,
        all:()=>({success:true,results:q.all(...args)}),
      };}};
    },
    batch(statements){
      sql.exec('BEGIN');
      try{
        const results=statements.map(stmt=>stmt.run());
        sql.exec('COMMIT');
        return results;
      }catch(error){sql.exec('ROLLBACK');throw error;}
    },
  };
  const writer=createPlanCoordinator({db,source:{legacyWritersFenced:async()=>true}});
  return {sql,seed:records=>writer.mutateSite({org,site},c=>seedReserveD1(db,c,records))};
}

test('single verified scan to a fenced SQLite test seed: 942 synthetic rows, no grants or publication',async t=>{
  const rows=fixture(942),x=source(t,rows),y=target(t);
  const data=await readReserveInventory(x.db,x.scope);
  assert.equal(x.reads[0],'header');
  assert.equal(x.reads.at(-1),'header');
  assert.equal(x.reads.filter(key=>key==='header').length,2);
  assert.equal(x.reads.filter(key=>key==='reserves').length,Math.ceil(rows.reserves.length/64));
  assert.deepEqual(data.expected,{plans:7,reserves:942,assignments:3,events:7,receipts:1});
  assert.deepEqual(data.reserves,rows.reserves);
  assert.deepEqual(data.plans,rows.plans.map(({id},i)=>({id,lastNumber:[98,0,3,0,0,0,0][i],disabled:i>=2})));
  assert.deepEqual(data.assignments,[{plan:'A',reserve:'R0',number:6},{plan:'C',reserve:'R0',number:2},
    {plan:'A',reserve:'R2',number:7}]);
  assert.deepEqual(data.receipts,[{operation:'operation',actor,reserve:'R0',requestHash:sha('request'),receipt:rows.receipts[0].result}]);
  assert.deepEqual(data.events.map(e=>e.id),['old','1','2','3','4','5','6']);
  assert.deepEqual(data.events.map(e=>e.occurred_at),['000000','100000','020000','003000','004100','004120','004129']
    .map(f=>instant+'.'+f+'Z'));
  assert.ok(data.events.every(e=>e.created_at===instant+'.999999Z'&&e.extra==='é'));
  const seeded=await y.seed(data);
  assert.deepEqual(seeded,{revision:0,counts:data.expected});
  for(const kind of Object.keys(data.expected)){
    const result=y.sql.prepare('SELECT body FROM bt_journal_log WHERE kind=? ORDER BY rowid').all(kind);
    assert.deepEqual(result.map(r=>JSON.parse(r.body)),data[kind]);
  }
  for(const table of ['bt_generations','bt_grants','bt_plan_reservations']){
    assert.equal(y.sql.prepare('SELECT count(*) n FROM '+table).get().n,0);
  }
  assert.equal(y.sql.prepare('SELECT count(*) n FROM bt_journal_commits WHERE revision=0 AND sealed=1').get().n,1);
  assert.equal(y.sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE operation!='mutate' OR status!='released'").get().n,0);
  const counts=await verifyPlanTransfer(x.db,x.scope);
  assert.ok(Object.isFrozen(counts));
  assert.deepEqual(Object.keys(counts).sort(),Object.keys(rows).sort());
  assert.equal(counts.reserves,942);
});

test('rows are never returned if any digest fails or the closing header is inconsistent',async t=>{
  for(const broken of ['changes','reserves','header']) {
    const x=source(t,fixture(),(kind,results,reads)=>{
      if(kind!==broken||reads.length===1)return;
      if(kind==='header')results.forEach(row=>row.closed++);
      else results[0].body=results[0].body.replace(kind==='changes'?'23':'fictive',kind==='changes'?'24':'changed');
    });
    await assert.rejects(readReserveInventory(x.db,x.scope),e=>e.message==='TRANSFER_INTEGRITY'&&e.cause===undefined);
  }
});

test('a valid transfer can still be incompatible with the journal; no partial inventory escapes',async t=>{
  const bad=fixture();bad.counters.length=1;
  const x=source(t,bad);
  assert.equal((await verifyPlanTransfer(x.db,x.scope)).counters,1);
  await assert.rejects(readReserveInventory(x.db,x.scope),/^Error: TRANSFER_INTEGRITY$/);
});

test('pure conversion keeps original and returned rows independent, supports empty optional ledgers',()=>{
  const rows=fixture(),sourceCopy=structuredClone(rows);
  const data=reserveInventoryFromRows(inventory(rows),rows);
  assert.deepEqual(rows,sourceCopy);
  data.reserves[0].history[0].index=-1;data.receipts[0].receipt.version=-1;
  assert.deepEqual(rows,sourceCopy);
  for(const key of ['events','receipts','reserves','counters','assignments'])rows[key]=[];
  const empty=reserveInventoryFromRows(inventory(rows),rows);
  assert.equal(empty.expected.reserves,0);
  assert.ok(empty.plans.every(p=>p.lastNumber===0));
});

test('rejects invalid UTC values, duplicate keys, lost numbers, conflicts and incompatible receipt data',()=>{
  for(const invalid of ['2025-02-29T02:03:04+00:00',instant+'.1234567+00:00',instant+'+03:00',instant,instant+'.+00:00']){
    const rows=fixture();rows.events[0].occurred_at=invalid;
    assert.throws(()=>reserveInventoryFromRows(inventory(rows),rows),/RESERVE_INVENTORY/);
  }
  for(const edit of [
    r=>r.counters.pop(),r=>r.counters[0].last_number=4,r=>r.assignments[2].plan_number=6,
    r=>r.events[1].id='old',r=>r.events[1].id=Number.MAX_SAFE_INTEGER+1,r=>r.events[2].reserve_id='none',
    r=>r.receipts[0].entity_type='task',r=>r.receipts[0].result.extra='would be lost',
    r=>r.receipts[0].result.reserve_id='R2',r=>r.receipts[0].request_hash='INVALID',
    r=>r.reserves[0].plan_number=7,r=>r.reserves[1].organization_id=randomUUID(),
    r=>r.reserves[0].version=0,r=>r.reserves[1].plan_x=60,r=>r.plans[1].id='A',
  ]){
    const rows=fixture();edit(rows);
    assert.throws(()=>reserveInventoryFromRows(inventory(rows),rows),/^Error: RESERVE_INVENTORY$/);
  }
  const rows=fixture(),scope=inventory(rows);rows.reserves.pop();
  assert.throws(()=>reserveInventoryFromRows(scope,rows),/RESERVE_INVENTORY/);
});
