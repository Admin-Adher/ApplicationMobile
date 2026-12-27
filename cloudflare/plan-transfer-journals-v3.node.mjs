import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixture,org,site,actor,plan,at,req} from './plan-d1-fixture.mjs';
import {readJournalInventories} from './plan-transfer-v3.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const tenant={organization_id:org},scope={...tenant,chantier_id:site};
const pin={id:'pin',title:'Inspection',kind:'reserve',status:'open',plan_id:plan,plan_number:4,plan_x:0,plan_y:0};
const record={...pin,...scope,version:1,created_at:at,archived_at:null,deleted_at:null,building_id:'b',level_id:'l',lot_id:'lot'};
const asset=randomUUID(),uri='btmedia://'+asset;
const drawing={...scope,id:plan,file_type:'pdf',uri,annotations:[{id:'pen'}],
  is_latest_revision:true,deleted_at:null,file_deleted_at:null,replaced_by_plan_id:null};
const reject=p=>assert.rejects(p,e=>e.message==='TRANSFER_INTEGRITY'&&!e.cause);
function data(s=drawing,baseline=randomUUID()){
  const source_ref=s.uri;
  const item={id:'pipe',docId:plan,name:'Pipe',note:'',page:1,kind:'point',points:[{x:3,y:7}],
    lotId:JSON.stringify(['firm','lot']),status:'todo'};
  const a=source_ref.slice(10);
  return {version:1,baseline,snapshot:randomUUID(),
    site:{...tenant,id:site,company_ids:['firm'],deleted_at:null,
      buildings:JSON.stringify([{id:'b',name:'Wing',levels:[{id:'l',name:'Floor'}]}])},
    companies:[{...tenant,id:'firm',name:'Fixture',deleted_at:null}],
    lots:[{...scope,id:'lot',company_id:'firm',deleted_at:null}],
    plans:[s],
    progress:[{...tenant,plan_id:plan,source_hash:'1'.repeat(32),source_ref,updated_at:at,
      document:{elements:[item],calibrations:{},billed:{}}}],
    operations:[{id:randomUUID(),plan_id:plan,user_id:actor,source_ref,created_at:at,
      changes:[{target:'elements',key:'pipe',before:null,after:item}]}],
    assets:[{...tenant,id:a,bucket:'documents',object_key:'plans/a',provider:'r2',status:'ready',deleted_at:null,legacy_url:null}],
    links:[{...tenant,resource_type:'site_plans',resource_id:plan,slot:'uri',asset_id:a}]};
}
function envelope(x){
  const raw=JSON.stringify(x),expected={buildings:1,levels:1};
  for(const k of ['plans','progress','operations','companies','lots','assets','links'])expected[k]=x[k].length;
  return {proof:{baseline:x.baseline,snapshot:x.snapshot,expected,bytes:Buffer.byteLength(raw),fingerprint:sha(raw)},raw};
}
function archive(t,x=data(),reserves=[record],inspect=()=>{}){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  sql.exec(readFileSync(new URL('./plan-transfer-v3.sql',import.meta.url),'utf8'));
  const transfer={org,site,batch:randomUUID(),manifest:{}};
  const {batch,manifest}=transfer;
  const rows={reserves,
    assignments:[{...tenant,plan_id:plan,reserve_id:pin.id,plan_number:4}],
    counters:[{...tenant,plan_id:plan,last_number:20}],
    receipts:[{operation_id:randomUUID(),actor_id:actor,entity_type:'reserve',entity_id:pin.id,
      request_hash:sha('fixture'),result:{status:'ok',reserve_id:pin.id,version:1}}],
    events:[{...tenant,id:1,reserve_id:pin.id,to_status:'open',created_at:at,occurred_at:at}],
    plans:x.plans.map(({uri,...p})=>p),progress:x.progress.map(({source_ref,...p})=>p),
    changes:x.operations.map(({source_ref,...p})=>p)};
  const identity=(k,r)=>({assignments:JSON.stringify([r.plan_id,r.reserve_id]).replace(',',', '),
    progress:r.plan_id+':'+r.source_hash,receipts:r.operation_id,counters:r.plan_id})[k]??String(r.id);
  sql.prepare('INSERT INTO bt_transfer(batch,org,site) VALUES(?,?,?)').run(batch,org,site);
  for(const [k,list] of Object.entries(rows)){
    const encoded=list.map(r=>JSON.stringify(r)),bytes=Buffer.byteLength(encoded.join(''));
    const fingerprint=sha(encoded.map(sha).join(''));
    sql.prepare('INSERT INTO bt_transfer_manifest VALUES(?,?,?,?,?)').run(batch,k,list.length,bytes,fingerprint);
    manifest[k]={total:list.length,bytes,fingerprint};
    list.forEach((r,i)=>sql.prepare('INSERT INTO bt_transfer_item VALUES(?,?,?,?,?)').run(batch,k,i,identity(k,r),encoded[i]));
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
  const frozen=structuredClone({...x,transfer});
  const read=({proof,raw}=envelope(frozen),scope=transfer)=>readJournalInventories(db,scope,proof,raw);
  return {frozen,read,reads,transfer};
}

test('the verified bridge drives the actual two-journal importer, preserves receipts and replays a progress change once',async t=>{
  let op;
  const result=await fixture(t,async({inventory,sql})=>{
    const seed=data(inventory.sheets.plans[0],inventory.baseline);
    op=seed.operations[0];
    const x=archive(t,seed);
    const both=await x.read();
    assert.equal(x.reads.filter(r=>r==='header').length,2);
    assert.deepEqual(both.sheets.plans,seed.plans);
    assert.deepEqual(both.sheets.progress,seed.progress);
    assert.deepEqual(both.sheets.operations,seed.operations);
    assert.equal(both.reserves.plans[0].lastNumber,20);
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n,0);
    Object.assign(inventory,both);
  },{configurePhotoRows(rows,pins){pins.push(pin);rows.push(record);}});
  for(const name of ['sheet','journal'])assert.equal(
    result.sql.prepare('SELECT count(*) n FROM bt_'+name+'_commits WHERE sealed=1 AND revision=0').get().n,1);
  assert.deepEqual(result.list('reserves')[0][2],record);
  const replay=await result.cmd.applyProgress(req,{operation:op.id,plan,sourceRef:op.source_ref,changes:op.changes});
  assert.equal(replay.result.replayed,true);
  assert.equal(result.sql.prepare("SELECT count(*) n FROM bt_sheet_parts WHERE kind='operation'").get().n,1);
});

test('one verified scan preserves 942 synthetic rows, unplaced and archived rows, older sheets and empty ledgers',async t=>{
  const rows=[record,...Array.from({length:941},(_,i)=>({...record,id:'other'+i,plan_id:null,plan_number:null,
    plan_x:null,plan_y:null,archived_at:i===0?at:null,deleted_at:i===1?at:null}))];
  const d=data();
  d.plans.push({...drawing,id:'retired',file_deleted_at:at,uri:null});
  d.progress=[];d.operations=[];
  const x=archive(t,d,rows);
  x.frozen.plans.reverse();
  const result=await x.read();
  assert.deepEqual(result.reserves.reserves,rows);
  assert.equal(result.reserves.plans[1].disabled,true);
  assert.equal(result.sheets.plans[0].uri,null);
  assert.equal(result.sheets.operations.length,0);
  assert.equal(x.reads.filter(r=>r==='reserves').length,15);
});

test('rejects altered bytes, repeated JSON keys, partial manifests, changed baseline, wrong snapshot and mixed transfers',async t=>{
  const x=archive(t),{proof,raw}=envelope(x.frozen);
  for(const patch of [{bytes:proof.bytes+1},{baseline:randomUUID()},{snapshot:randomUUID()},
    {fingerprint:sha('other')},{extra:1}]){
    await reject(x.read({proof:{...proof,...patch},raw}));
  }
  for(const key of Object.keys(proof.expected)){
    await reject(x.read({raw,proof:{...proof,expected:{...proof.expected,[key]:proof.expected[key]+1}}}));
  }
  await reject(x.read({proof,raw:raw.replace('Pipe','pipe')}));
  const dup=raw.replace('"version":1','"version":2,"version":1');
  await reject(x.read({proof:{...proof,fingerprint:sha(dup),bytes:Buffer.byteLength(dup)},raw:dup}));
  const other=archive(t);
  await reject(x.read(envelope(other.frozen)));
  assert.equal(x.reads.length,0);
});

test('full frozen rows must match every projected field including nested change history even with matching counts',async t=>{
  const x=archive(t);
  for(const change of [
    d=>d.plans[0].annotations[0].id='changed',d=>delete d.plans[0].uri,
    d=>d.progress[0].source_hash='2'.repeat(32),d=>d.progress[0].document.elements[0].name='Changed',
    d=>d.operations[0].user_id=randomUUID(),d=>d.operations[0].changes[0].after.name='Different',
    d=>delete d.operations[0].source_ref,d=>d.operations[0].source_ref='documents/another',
    d=>d.progress[0].source_ref='documents/other',d=>d.progress[0].source_ref='https://invalid/?token=key',
  ]){
    const changed=structuredClone(x.frozen);
    change(changed);
    await reject(x.read(envelope(changed)));
  }
});

test('a matching fingerprint and transfer cannot admit broken media, hierarchy, company, progress or operation relationships',async t=>{
  for(const edit of [
    d=>d.assets[0].organization_id=randomUUID(),d=>d.assets[0].bucket='photos',d=>d.assets[0].provider='other',
    d=>d.assets[0].object_key='../bad',d=>d.assets[0].legacy_url='https://fake.invalid/x?token=key',
    d=>d.links[0].slot='other',d=>d.links[0].asset_id=randomUUID(),d=>d.links.push(d.links[0]),
    d=>d.links=[],d=>d.plans[0].uri='btmedia://'+randomUUID(),d=>d.plans[0].uri='file:///missing',
    d=>d.plans[0].uri='https://member:secret@example.invalid/file',
    d=>d.lots[0].company_id='other',d=>d.lots[0].chantier_id='other',d=>d.site.company_ids=['other'],
    d=>d.site.buildings='[]',d=>d.site.buildings=[{id:'b',name:'B',levels:[{id:'other',name:'Floor'}]}],
    d=>d.site.deleted_at=at,d=>d.companies.push(d.companies[0]),d=>d.companies[0].organization_id=randomUUID(),
    d=>d.progress[0].document.elements[0].lotId='["else",null]',d=>d.progress[0].document.elements[0].docId='other',
    d=>d.progress[0].document.billed.other=1,d=>d.progress[0].document.history=[],
    d=>d.operations[0].id='not-an-operation',d=>d.operations[0].changes=[],
    d=>d.operations[0].changes[0].target='other',d=>d.operations[0].changes[0].after.docId='other',
    d=>d.progress=[],d=>d.site.authorization='private',
  ]){
    const d=structuredClone(data());
    edit(d);
    await reject(archive(t,d).read());
  }
});

test('nothing escapes after an incompatible reserve row, late transfer fault or changed closing header',async t=>{
  for(const broken of [{plan_number:5},{level_id:'another'},{title:'é'.repeat(51000)}])
    await reject(archive(t,data(),[{...record,...broken}]).read());
  for(const failure of ['header','progress','changes','reserves']){
    const x=archive(t,data(),[record],(kind,rows,reads)=>{
      if(failure!==kind||reads.length===1)return;
      if(kind==='header')rows.forEach(r=>r.closed++);
      else rows[0].body=rows[0].body.replace('Pipe','pipe').replace('Inspection','inspection');
    });
    await reject(x.read());
  }
});

test('auto assets require the same exact binding, tenant and unique slot as explicit links',async t=>{
  const d=data();d.links[0].slot='auto';
  const both=await archive(t,d).read();
  assert.equal(both.sheets.links[0].slot,'auto');
  for(const delta of [v=>v.links.push({...v.links[0],slot:'uri'}),
    v=>v.links[0].organization_id=randomUUID(),v=>v.links[0].asset_id=randomUUID(),
    v=>v.plans[0].uri='btmedia://'+randomUUID()]){
    const copy=structuredClone(d);delta(copy);
    await reject(archive(t,copy).read());
  }
});

test('standard lot references survive only with independent whole-tenant evidence and match the actual application',async t=>{
  const {standardLotIds}=await import('./plan-d1-sheet-v3.mjs');
  const catalogue=readFileSync(new URL('../constants/standardLots.ts',import.meta.url),'utf8');
  const ids=[...catalogue.matchAll(/\bid:\s*'([^']+)'/g)].map(m=>m[1]);
  const d=data();d.lots=[];d.progress=[];d.operations=[];
  const row={...record,lot_id:ids[1]};
  const a=archive(t,d,[row]);
  const trusted=(x,changes={})=>{
    const v=envelope(x.frozen);
    Object.assign(v.proof.expected,{standardLots:ids.length,organizationLots:0},changes);
    return v;
  };
  await reject(a.read());
  for(const delta of [{standardLots:16},{organizationLots:1},{standardLots:0},{organizationLots:undefined}])
    await reject(a.read(trusted(a,delta)));
  const mixed=archive(t,data(),[row]);
  await reject(mixed.read(trusted(mixed)));
  const unknown=archive(t,d,[{...row,lot_id:'lot-99'}]);
  await reject(unknown.read(trusted(unknown)));
  const result=await a.read(trusted(a));
  assert.deepEqual(result.reserves.reserves,[row]);
  assert.deepEqual(standardLotIds(result.sheets),ids);
  assert.deepEqual(result.sheets.lots,[]);
  const seeded=await fixture(t,async({inventory})=>{
    const x=data(inventory.sheets.plans[0],inventory.baseline);
    x.progress=[];x.operations=[];x.lots=[];x.links[0].slot='auto';
    const copy=archive(t,x,[row]);
    Object.assign(inventory,await copy.read(trusted(copy)));
  },{configurePhotoRows(rows,pins){pins.push(pin);rows.push(row);}});
  assert.deepEqual(seeded.list('reserves')[0][2],row);
  const items=seeded.sql.prepare("SELECT payload FROM bt_sheet_parts WHERE kind='scope' ORDER BY part").all();
  const scope=JSON.parse(Buffer.concat(items.map(i=>Buffer.from(i.payload,'base64'))).toString());
  assert.deepEqual(scope.pairs,ids.map(id=>[id,null]));
});
