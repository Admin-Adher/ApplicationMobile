import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,createHmac,randomUUID,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import worker from './plan-media-v3.mjs';
import {fixture,org,site,actor,plan} from './plan-d1-fixture.mjs';

const schema=readFileSync(new URL('./plan-projection-v3.sql',import.meta.url),'utf8');
const path='/private/plan-v3/media',key=randomBytes(32).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const json=JSON.stringify;
const control={enabled:true,documents_private:true,photos_private:true,details:{minimum_build:42}};
function request(data,{url=path,time=Date.now(),secret=key,signed=path,headers={},method='POST'}={}) {
  const body=typeof data==='string'?data:json(data);
  const nonce=randomBytes(16).toString('hex');
  const sig=createHmac('sha256',secret).update([method,signed,time,nonce,hash(body)].join('\n')).digest('hex');
  return new Request('https://worker.invalid'+url,{method,body,headers:{
    'Content-Type':'application/json','x-bt-nonce':nonce,'x-bt-time':String(time),'x-bt-sig':sig,...headers,
  }});
}
const env=db=>({PLAN_MEDIA_SECRET:key,PLAN_DB:db});
async function denied(response,status=403) {
  const res=await response;
  assert.equal(res.status,status);
  assert.equal(res.headers.get('cache-control'),'private, no-store');
  assert.equal(await res.text(),'');
}
function sheet(i) {
  const id='plan-'+i,asset=randomUUID(),etag='etag-'+i,legacy=i%2===1;
  const uri=legacy?'https://files.invalid/'+i:'btmedia://'+asset;
  return {
    meta:{id,revision_number:1,file_type:'pdf',name:'private-name'},
    selection:{id,revision_number:1,uri,uploaded_at:'2026-01-03T08:03:00.000Z'},
    candidate:{asset_id:asset,organization_id:org,provider:'r2',resource_type:'site_plans',resource_id:id,
      legacy_url:legacy?uri:null,object_key:'plans/'+id+'.pdf',bucket:'documents',status:legacy?'legacy':'ready'},
    prepared:{version:2,etag,assetId:asset,manifest:{version:2}},
    pins:[{plan_id:id,title:'private-pin'}],
    review:{page:1,asset,examples:[{source_plan:id,source_asset:asset}],references:[{source_plan:id,features:[]}],
      memory:{version:1,revisions:['private-review']}},
  };
}
function setup(t,{count=2,role='conducteur',policy=control,grant=Date.now()+60000,deadline=Date.now()+120000,
  change=()=>{},after=()=>{}}={}) {
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  sqlite.exec('PRAGMA foreign_keys=ON;'+schema);
  const run=(s,...args)=>sqlite.prepare(s).run(...args);
  const rows=Array.from({length:count},(_,i)=>sheet(i));
  change(rows);
  run("INSERT INTO bt_generations VALUES('g',?,?,'site',0,?,?,'staging',0)",org,site,count,count);
  run("INSERT INTO bt_grants VALUES('g',?,?,'{}',?,?)",actor,role,json(policy),grant);
  for(const [i,{meta,selection,candidate,prepared,pins,review}] of rows.entries()) {
    prepared.manifest.binding??=hash(json([2,org,site,meta.id,candidate.asset_id,prepared.etag,1]));
    run("INSERT INTO bt_catalog VALUES('g',?,?,?,?,?,?,?)",meta.id,...[meta,selection,candidate,prepared,pins].map(x=>json(x)),i);
    run("INSERT INTO bt_review VALUES('g',?,?,?)",actor,meta.id,json(review));
  }
  run("UPDATE bt_generations SET state='active',valid_until=?",deadline);
  const plans=rows.map(({selection:{id,uri:ref}})=>({id,ref}));
  const input={actor,org,site,plans};
  const db={queries:0,sessions:0,withSession(mode){
    assert.equal(mode,'first-primary');
    db.sessions++;
    return {prepare(sql){
      db.queries++;
      assert.match(sql,/^\s*WITH /);
      assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i);
      return {bind(...args){return {all(){
        const results=sqlite.prepare(sql).all(...args);
        for(const row of results)assert.doesNotMatch(json(row),/private-(name|pin|review)/);
        after(results);
        return {success:true,results};
      }}}};
    }};
  }};
  const send=(data=input,options)=>worker.fetch(request(data,options),env(db));
  return {send,db,run,input,rows,validUntil:Math.min(deadline,grant)};
}

test('real D1 publisher grant authorizes its exact private candidate; the same signed envelope fails after invalidation',async t=>{
  const {opts,open,sql}=await fixture(t);
  const {visible,service}=await open();
  const ref=visible.plan.uri;
  const req=request({actor,org,site,plans:[{id:plan,ref}]});
  const response=await worker.fetch(req.clone(),env(opts.db));
  assert.equal(response.status,200);
  const {deadline}=sql.prepare("SELECT min(a.valid_until,g.valid_until) deadline FROM bt_generations g JOIN bt_grants a USING(gen) WHERE g.state='active'").get();
  assert.deepEqual(await response.json(),{actor,org,site,role:service.authority.role,control:service.control,
    validUntil:deadline,assets:[{id:plan,ref,candidate:service.candidates[0]}]});
  sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
  await denied(worker.fetch(req,env(opts.db)));
});

test('one primary query for 100 ordered mixed ready and legacy PDFs, bounded by the earlier deadline',async t=>{
  for(const [role,count,deadline] of [['admin',100,Date.now()+30000],['chef_equipe',35,Date.now()+120000]]) {
    const {db,input,rows,validUntil,send}=setup(t,{role,count,deadline});
    const plans=input.plans.toReversed();
    const res=await send({...input,plans});
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'private, no-store');
    assert.equal(db.queries,1);
    assert.equal(db.sessions,1);
    assert.deepEqual(await res.json(),{actor,org,site,role,control,validUntil,
      assets:plans.map((p,i)=>({...p,candidate:rows[count-i-1].candidate}))});
  }
});

test('noncanonical bodies, excessive bytes, duplicate ids and invalid signatures never reach D1',async t=>{
  const {send,input,db}=setup(t);
  const [a]=input.plans;
  for(const data of [null,{},' '+json(input),'\ufeff'+json(input),json(input).replace('"id":','"id":"old","id":'),
    {...input,extra:1},{...input,org:'wrong'},{...input,site:'*'},{...input,plans:[]},
    {...input,plans:[a,a]},{...input,plans:[{ref:a.ref,id:a.id}]},{...input,plans:[{...a,extra:1}]},
    {...input,plans:[{...a,ref:'a?b'}]},{...input,plans:[{...a,id:'\0'}]},
    {...input,plans:Array.from({length:101},(_,i)=>({id:String(i),ref:'a'}))},
    {...input,plans:Array.from({length:35},(_,i)=>({id:String(i),ref:'é'.repeat(1024)}))}])await denied(send(data));
  for(const options of [{signed:'/private/plan-v3/read'},{url:path+'?x=1'},{time:Date.now()-30000},
    {method:'PUT'},{headers:{'content-type':'text/plain'}},{secret:randomBytes(32).toString('hex')}])await denied(send(input,options));
  await denied(worker.fetch(request(input),{PLAN_DB:db,PLAN_READER_SECRET:key}));
  assert.equal(db.sessions,0);
});

test('no partial results on hidden, stale, cross-tenant, expired or withdrawn access',async t=>{
  const {input,send,run}=setup(t);
  const [a,b]=input.plans;
  for(const override of [{org:randomUUID()},{actor:randomUUID()},{site:'other'},{plans:[a,{...b,id:'missing'}]},
    {plans:[a,{...b,ref:a.ref}]}])await denied(send({...input,...override}));
  run("DELETE FROM bt_review WHERE plan=?",b.id);
  await denied(send({...input,plans:[a]}));
  for(const opts of [{role:'super_admin'},{deadline:1},{grant:1},...Object.keys(control).slice(0,3).map(k=>
    ({policy:{...control,[k]:false}}))])await denied(setup(t,opts).send());
});

test('rejects a stale revision, inconsistent catalog, mismatched prepared asset, review or pin and non-R2 candidates',async t=>{
  for(const change of [
    x=>x.meta.file_type='image',x=>x.selection.revision_number=2,x=>x.selection.uri='btmedia://'+randomUUID(),
    x=>x.candidate.organization_id=randomUUID(),x=>x.candidate.provider='storage',x=>x.candidate.status='pending',
    x=>x.candidate.bucket='photos',x=>x.candidate.object_key='a?b',x=>x.candidate.resource_type='reserves',
    x=>x.candidate.extra='secret',x=>x.candidate.legacy_url='a#b',x=>x.prepared.assetId=randomUUID(),
    x=>x.prepared.manifest.binding='0'.repeat(64),x=>x.prepared.manifest.version=1,x=>x.pins[0].plan_id='other',
    x=>x.pins[0]=json(x.pins[0]),x=>x.review.page=true,x=>x.review.examples[0]=json(x.review.examples[0]),
    x=>x.review.memory.code='expired',x=>x.review.page=2,x=>x.review.examples[0].source_asset='other',
    x=>x.review.references[0].features=null,x=>x.review.asset='old',
  ])await denied(setup(t,{change:rows=>change(rows[0])}).send());
});

test('shared reference must be unambiguous across the entire menu, even for a single requested id',async t=>{
  for(const fault of ['ok','key','etag','duplicate']) {
    const {send,input}=setup(t,{change:([a,b])=>{
      a.selection.uri=a.candidate.legacy_url=b.selection.uri;
      if(fault!=='key')a.candidate.object_key=b.candidate.object_key;
      if(fault!=='etag')a.prepared.etag=b.prepared.etag;
      if(fault==='duplicate')b.candidate.asset_id=a.candidate.asset_id;
    }});
    if(fault==='ok')assert.equal((await send()).status,200);
    else {
      await denied(send());
      await denied(send({...input,plans:input.plans.slice(0,1)}));
    }
  }
});

test('unavailable D1, incomplete result sets and deadlines crossed while reading fail closed',async t=>{
  const {input}=setup(t);
  await denied(worker.fetch(request(input),env(undefined)),503);
  await denied(worker.fetch(request(input),env({withSession(){throw Error('private-error');}})),503);
  await denied(setup(t,{after:rows=>rows.pop()}).send());
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const delayed=setup(t,{grant:now+5,after:()=>Date.now.mock.mockImplementation(()=>now+6)});
  await denied(delayed.send());
});

test('private PDF revision proof pins the selected version without changing unscoped reader responses',async t=>{
  const {db,input,rows,run}=setup(t,{count:1});
  const read=async()=>await (await worker.fetch(request(input),{...env(db),PLAN_PDF_EU_MODE:'active'})).json();
  const first=(await read()).assets[0], row=rows[0];
  const inventory=await worker.fetch(request(input),{...env(db),PLAN_PDF_EU_MODE:'inventory-v1'});
  assert.deepEqual((await inventory.json()).assets[0],first);
  assert.equal(first.revision,hash(json([1,row.prepared.manifest.binding,row.selection.uploaded_at,row.selection.revision_number])));
  assert.throws(()=>run("UPDATE bt_catalog SET selection=json_set(selection,'$.uploaded_at','2026-03-10T00:00:00Z')"),/immutable/);
  const next=setup(t,{count:1,change(items){
    items[0]=structuredClone(row);
    items[0].selection.uploaded_at='2026-03-10T00:00:00Z';
  }});
  const changed=await worker.fetch(request(next.input),{...env(next.db),PLAN_PDF_EU_MODE:'active'});
  assert.notEqual((await changed.json()).assets[0].revision,first.revision);
  run("UPDATE bt_generations SET state='blocked'");
  await denied(worker.fetch(request(input),{...env(db),PLAN_PDF_EU_MODE:'active'}));
});
