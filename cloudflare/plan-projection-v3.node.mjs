import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash,createHmac,randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readProjection,invalidateSite } from './plan-projection-v3.mjs';
import worker from './plan-reader-v3.mjs';

const schema=readFileSync(new URL('./plan-projection-v3.sql',import.meta.url),'utf8');
const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555';
const scope={org,actor,site:'one',plan:'A',compare:false};
const json=JSON.stringify;
const mock=(t,mutate=()=>{},ttl=60000)=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(schema);
  const end=Date.now()+ttl;
  db.prepare("INSERT INTO bt_generations (gen,org,site,site_name,ai,expected_plans,expected_pins) VALUES ('g',?,'one','Demo',1,2,1)").run(org);
  db.prepare("INSERT INTO bt_grants VALUES ('g',?,'conducteur','{\"canEdit\":false}','{\"enabled\":true}',?)").run(actor,end);
  for(const id of ['A','B']){
    const aid='asset'+id;
    const o={meta:{id,revision_number:1,file_type:'pdf',name:'Sheet '+id},
      selection:{id,revision_number:1,uri:'btmedia://'+aid,uploaded_at:'t'},
      candidate:{organization_id:org,asset_id:aid,resource_type:'site_plans',resource_id:id,status:'ready',object_key:'private/'+id,provider:'r2'},
      prepared:{version:2,assetId:aid,etag:'123',manifest:{version:2}},
      pins:id==='A'?[{plan_id:'A',id:'pin'}]:[],
      review:{asset:aid,page:1,memory:{version:3,revisions:[{ok:true}]},examples:[{source_plan:'B',source_asset:'assetB'}],
        references:[{source_plan:'B',features:[]}]},
    };
    if(id==='A') mutate(o);
    db.prepare("INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins) VALUES('g',?,?,?,?,?,?)")
      .run(id,...[o.meta,o.selection,o.candidate,o.prepared,o.pins].map(x=>json(x)));
    db.prepare("INSERT INTO bt_review VALUES ('g',?,?,?)").run(actor,id,json(o.review));
  }
  db.prepare("UPDATE bt_generations SET state='active',valid_until=? WHERE gen='g'").run(end);
  let queries=0;
  return {db,get queries(){return queries;},withSession(policy){
    assert.equal(policy,'first-primary');
    return {prepare(sql){return {bind(...args){return {async first(){
      queries++;
      return db.prepare(sql).get(Object.fromEntries(args.map((a,i)=>['?'+(i+1),a])))??null;
    }};}};}};
  },prepare(sql){return {bind(...args){return {async run(){return {success:true,meta:db.prepare(sql).run(...args)};}};}};}};
};

test('one primary read returns ordered menu, caller review, file and current pins',async t=>{
  const db=mock(t);
  const {visible:v,service:s}=await readProjection(db,scope);
  assert.equal(db.queries,1);
  assert.deepEqual(v.site,{id:'one',name:'Demo'});
  assert.deepEqual(v.plans.map(p=>p.name),['Sheet A','Sheet B']);
  assert.deepEqual(v.pins,[{plan_id:'A',id:'pin'}]);
  assert.equal(s.candidates[0].asset_id,s.prepared.assetId);
  assert.deepEqual(s.authority.permissions_override,{canEdit:false});
  assert.equal(s.review.memory.version,3);
  assert.equal(s.review.examples.length,1);
  const b=await readProjection(db,{...scope,compare:true});
  assert.equal(db.queries,2);
  assert.deepEqual(b.visible.site,{id:'one'});
  assert.deepEqual(b.visible.pins,[]);
  assert.deepEqual(b.visible.plans,v.plans.map(({id,file_type,revision_number})=>({id,file_type,revision_number})));
  assert.deepEqual(b.service.review,{...s.review,examples:[]});
});

test('wrong scope, partial review, expired grant or policy reject the whole read',async t=>{
  const db=mock(t);
  for(const k of ['actor','org','site','plan']) assert.equal(await readProjection(db,{...scope,[k]:'other'}),null);
  assert.equal(await readProjection(db,scope,Date.now()+120000),null);
  assert.equal(await readProjection(mock(t,undefined,-3000),scope),null);
  db.db.exec("DELETE FROM bt_review WHERE plan='B'");
  assert.equal(await readProjection(db,scope),null);
});

test('cross-tenant assets, pins and stale or foreign reviews never leave the worker',async t=>{
  for(const mutate of [
    o=>o.candidate.organization_id='other',o=>o.candidate.provider='other',o=>o.prepared.assetId='other',
    o=>o.pins[0].plan_id='B',o=>o.selection.uri='btmedia://other',o=>o.selection.uri+='?token=private',
    o=>o.selection.revision_number=2,o=>o.review.memory.version=-1,o=>o.review.asset='old',
    o=>o.review.references[0].source_plan='hidden',o=>o.review.examples[0].source_plan='hidden',
  ])assert.equal(await readProjection(mock(t,mutate),scope),null);
});

test('replaying an authenticated request cannot restore a revoked grant or site',async t=>{
  const secret=randomBytes(32).toString('hex'), path='/private/plan-v3/read';
  const time=String(Date.now()),nonce=randomBytes(16).toString('hex'),body=json(scope);
  const digest=createHash('sha256').update(body).digest('hex');
  const sig=createHmac('sha256',secret).update(['POST',path,time,nonce,digest].join('\n')).digest('hex');
  for(const action of ['revoke','block']){
    const db=mock(t);
    const send=()=>worker.fetch(new Request('https://reader.invalid'+path,{method:'POST',body,headers:{
      'content-type':'application/json','x-bt-time':time,'x-bt-nonce':nonce,'x-bt-sig':sig,
    }}),{PLAN_READER_SECRET:secret,PLAN_DB:db});
    assert.equal((await send()).status,200);
    if(action==='revoke')db.db.exec('DELETE FROM bt_grants');
    else assert.equal(await invalidateSite(db,org,'one'),1);
    const response=await send();
    assert.equal(response.status,403);
    assert.equal(await response.text(),'');
    assert.equal(db.queries,2);
  }
});
