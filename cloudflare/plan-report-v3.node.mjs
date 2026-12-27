import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from './plan-sync-reader-v3.mjs';

const org=randomUUID(),actor=randomUUID(),site='fixture',key=randomBytes(32).toString('hex');
const origin='https://sync.example.workers.dev',app='https://app.example.invalid';
const source=name=>readFileSync(new URL('../vercel-app/lib/'+name+'.ts',import.meta.url),'utf8');
// Keep the real client policy, request signing, Worker, SQL and response
// validation. Only identity, HTTP transport, R2 and file rendering are fakes.
async function interfaceForTest() {
  const dir=mkdtempSync(join(tmpdir(),'plan-report-'));
  try {
    const gate=source('server-auth').split('export function checkPrivateMediaClient(')[1].split('export function createUserScopedClient')[0];
    writeFileSync(join(dir,'server-auth.ts'),'export function checkPrivateMediaClient('+gate);
    writeFileSync(join(dir,'plan-reader-v3.ts'),source('plan-reader-v3'));
    writeFileSync(join(dir,'plan-report-v3.ts'),source('plan-report-v3').replace(/from '(\.\/[a-zA-Z0-9-]+)'/g,"from '$1.ts'"));
    return await import(pathToFileURL(join(dir,'plan-report-v3.ts')).href);
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const {planReport,protectedReport}=await interfaceForTest();
const good={enabled:true,photos_private:true,documents_private:true,details:{minimum_media_protocol:1}};
function setup(t,{role='conducteur',permissions={},control=good}={}) {
  const db=new DatabaseSync(':memory:');
  const sql=(q,...args)=>db.prepare(q).run(...args);
  t.after(()=>db.close());
  for(const name of ['projection','sync'])db.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  const deadline=Date.now()+60000,gen=randomUUID();
  sql("insert into bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins) values (?,?,?,'Fixture',1,1,1)",gen,org,site);
  sql(`insert into bt_catalog(gen,plan,meta,selection,candidate,prepared,pins)
    values (?,'p','{"id":"p"}','{"id":"p"}','{"resource_id":"p"}','{"version":2}','[{"id":"r0","plan_id":"p"}]')`,gen);
  sql('insert into bt_grants values (?,?,?,?,?,?)',gen,actor,role,JSON.stringify(permissions),JSON.stringify(control),deadline);
  sql("insert into bt_review values (?,?,'p','{}')",gen,actor);
  const items=Array.from({length:942},(_,i)=>['r'+i,'2/1/(0,1)',{id:'r'+i,organization_id:org,chantier_id:site,
    title:'Synthétique '+i,status:i%2?'closed':'open',priority:'medium',version:i+1,
    archived_at:i===940?'2025-01-03':null,deleted_at:i===941?'2025-01-05':null,
    enterprise_signature:'excluded',comments:['excluded'],...(i===0?{plan_id:'p',plan_number:19,
      photos:[{uri:'btmedia://fake',kind:'resolution',extra:'excluded'}]}:{})}]);
  const pages=Math.ceil(items.length/100);
  for(let i=0;i<pages;i++)sql('insert into bt_sync_pages values (?,?,?,?,?,?,?)',
    gen,actor,'reserves',i,JSON.stringify(items.slice(i*100,i*100+100)),pages,items.length);
  sql("insert into bt_sync_pages values (?,?,'site_plans',0,'[]',1,0)",gen,actor);
  sql("update bt_generations set state='active',valid_until=? where gen=?",deadline,gen);
  const env={PLAN_SYNC_SECRET:key,PLAN_DB:{withSession(mode){
    assert.equal(mode,'first-primary');
    return {prepare:q=>({bind:(...args)=>({all:()=>({success:true,results:db.prepare(q).all(...args)})})})};
  }}};
  const settings={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_REPORT_V3_MODE:'active',
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_SYNC_ORIGIN:origin,BUILDTRACK_PLAN_SYNC_SECRET:key};
  for(const [k,v] of Object.entries(settings)){
    const before=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});
  }
  const reads=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,origin+'/private/plan-v3/reserve-report');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.doesNotMatch(JSON.stringify(init),/test-session|example\.invalid|btmedia|Synthétique/);
    return worker.fetch(new Request(url,init),env);
  });
  const principal={userId:actor,organizationId:org,email:'test@example.invalid',membershipStatus:'active',
    role,companyId:null,permissionsOverride:permissions,roleVersion:4,isPlatformAdmin:false};
  const render=t.mock.fn(async()=>new TextEncoder().encode('test-binary'));
  const reauthenticate=t.mock.fn(async()=>({...principal}));
  const photo=t.mock.fn(async()=>new Response(new Uint8Array([255,216,255]),{headers:{
    'content-type':'image/jpeg','x-bt-photo-until':String(deadline-1000)}}));
  const service={render,photo,reauthenticate};
  const call=(fields={},auth={},headers={})=>planReport(new Request(app+'/api/generate-pdf',{
    method:'POST',headers:{authorization:'Bearer test-session','content-type':'application/json',
      origin:app,'sec-fetch-site':'same-origin','x-buildtrack-client':'web','x-buildtrack-media-protocol':'1',...headers}}),
    {...principal,...auth},{reportV3:true,type:'global_reserves',site,language:'fr',selection:[['r0',1]],...fields},service);
  return {call,items,reads,deadline,gen,service,principal,env,block:()=>sql("update bt_generations set state='blocked' where gen=?",gen)};
}

test('complete synthetic selection from multiple authorized pages, never the caller’s records or hidden fields',async t=>{
  const x=setup(t);
  const selection=x.items.slice(0,940).reverse().map(([id,,row])=>[id,row.version]);
  const response=await x.call({selection,type:'csv_reserves',language:'es'});
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.match(response.headers.get('content-type'),/^text\/csv/);
  assert.equal(response.headers.get('x-bt-report-rows'),'940');
  assert.equal(response.headers.get('x-bt-report-until'),String(x.deadline));
  assert.equal(await response.text(),'test-binary');
  const model=x.service.render.mock.calls[0].arguments[1];
  assert.equal(model.chantierName,'Fixture');
  assert.equal(model.language,'es');
  assert.equal(model.reserves[0].title,'Synthétique 939');
  assert.equal(model.reserves[939].plan_number,19);
  assert.doesNotMatch(JSON.stringify(model),/btmedia|excluded|example\.invalid/);
  assert.equal(x.service.photo.mock.callCount(),0);
  assert.deepEqual(x.reads.mock.calls.map(c=>JSON.parse(c.arguments[1].body).generation),[null,x.gen]);
});

test('one sheet resolves the server photo under the same identity and the shortest deadline',async t=>{
  const x=setup(t);
  const result=await x.call({type:'individual_reserve'});
  assert.equal(result.status,200);
  assert.equal(result.headers.get('content-type'),'application/pdf');
  assert.equal(result.headers.get('x-bt-report-until'),String(x.deadline-1000));
  const photo=x.service.photo.mock.calls[0].arguments[0];
  assert.equal(photo.headers.get('authorization'),'Bearer test-session');
  assert.deepEqual(await photo.json(),{site,reserve:'r0',ref:'btmedia://fake'});
  const model=x.service.render.mock.calls[0].arguments[1];
  assert.equal(model.reserve.photos[0].uri,'data:image/jpeg;base64,/9j/');
  assert.doesNotMatch(JSON.stringify(model),/btmedia|excluded/);
  x.service.photo.mock.mockImplementation(async()=>new Response(null,{status:403}));
  assert.equal((await x.call({type:'individual_reserve'})).ok,false);
  assert.equal(x.service.render.mock.callCount(),1);
});

test('legacy payloads, duplicate IDs, wrong site, changed versions, missing, archived and deleted rows are refused',async t=>{
  const x=setup(t);
  assert.equal(protectedReport(org,{type:'global_reserves'}),true);
  assert.equal(protectedReport(randomUUID(),{type:'global_reserves'}),false);
  assert.equal(protectedReport(null,{reportV3:true}),true);
  for(const fields of [{reportV3:false},{site:'another'},{reserve:{title:'forged'}},{recipients:[]},
    {selection:[]},{selection:[['r0',1],['r0',1]]},{selection:[['r940',941]]},{selection:[['r941',942]]},
    {selection:[['r0',2]]},{selection:[['r0',1],['ghost',1]]},{type:'plans'},{type:'individual_reserve',selection:[['r0',1],['r1',2]]}]){
    const res=await x.call(fields);
    assert.equal(res.ok,false);
    assert.equal(await res.text(),'');
  }
  assert.equal(x.service.render.mock.callCount(),0);
});

test('grant, account, private media policy and origin are independent gates',async t=>{
  const x=setup(t);
  for(const auth of [{role:'admin'},{permissionsOverride:{canExport:false}},{permissionsOverride:{canExport:true}},
      {role:'chef_equipe'},{organizationId:randomUUID()},{userId:randomUUID()},{isPlatformAdmin:true},{membershipStatus:'blocked'}])
    assert.equal((await x.call({},auth)).ok,false);
  assert.equal((await x.call({},{},{origin:'https://other.invalid'})).ok,false);
  assert.equal((await x.call({},{},{'x-buildtrack-media-protocol':'0'})).ok,false);
  assert.equal(x.service.render.mock.callCount(),0);
  process.env.PLAN_REPORT_V3_MODE='disabled';
  assert.equal((await x.call()).ok,false);
  assert.equal(protectedReport(org,{type:'global_reserves'}),true);
});

test('changed generation or permission during rendering prevents all downloads',async t=>{
  const x=setup(t,{role:'chef_equipe',permissions:{canExport:true}});
  assert.equal((await x.call()).status,200);
  x.service.reauthenticate.mock.mockImplementation(async()=>({...x.principal,roleVersion:5}));
  assert.equal((await x.call()).ok,false);
  x.service.reauthenticate.mock.mockImplementation(async()=>x.principal);
  x.service.render.mock.mockImplementation(async()=>{x.block();return new Uint8Array([42]);});
  const result=await x.call();
  assert.equal(result.ok,false);
  assert.equal(await result.text(),'');
  assert.equal(x.service.render.mock.callCount(),3);
});

for(const control of [{...good,photos_private:false},{...good,details:{minimum_media_protocol:2}}]){
  test('incomplete or incompatible control denies every format '+JSON.stringify(control),async t=>{
    const x=setup(t,{control});
    assert.equal((await x.call()).ok,false);
    assert.equal(x.service.render.mock.callCount(),0);
  });
}
