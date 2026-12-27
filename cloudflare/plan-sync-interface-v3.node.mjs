import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import worker from './plan-sync-reader-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555',site='test';
const other='33333333-2222-4333-8444-555555555555',key=randomBytes(32).toString('hex');
const origin='https://sync.example.workers.dev',revision='323/27/(0,1)';
const source=name=>readFileSync(new URL('../vercel-app/lib/'+name+'.ts',import.meta.url),'utf8');
// Run the actual service and Worker together. Only the identity service
// and HTTP transport are replaced. Keep the real client-version gate.
async function interfaceForTest() {
  const dir=mkdtempSync(join(tmpdir(),'plan-sync-'));
  try {
    const gate=source('server-auth').split('export function checkPrivateMediaClient(')[1].split('export function createUserScopedClient')[0];
    writeFileSync(join(dir,'server-auth.ts'),`export function checkPrivateMediaClient(${gate}
      export async function verifiedBearer(request) {
        return request.headers.get('authorization')==='Bearer test-session'?{authUser:{id:'${actor}'}}:null;
      }`);
    for(const name of ['plan-reader-v3','rateLimit'])writeFileSync(join(dir,name+'.ts'),source(name));
    writeFileSync(join(dir,'plan-sync-v3.ts'),source('plan-sync-v3').replace(/from '(\.\/[a-zA-Z0-9-]+)'/g,"from '$1.ts'"));
    return (await import(pathToFileURL(join(dir,'plan-sync-v3.ts')).href)).syncPlanLists;
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const run=await interfaceForTest();
function setup(t,{role='chef_equipe',expire=false}={}) {
  const d=new DatabaseSync(':memory:');
  const sql=(q,...args)=>d.prepare(q).run(...args);
  t.after(()=>d.close());
  for(const name of ['projection','sync'])d.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  const until=Date.now()+(expire?-1000:60000);
  sql("insert into bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins) values ('g',?,?,'Fixture',1,1,0)",org,site);
  sql(`insert into bt_catalog(gen,plan,meta,selection,candidate,prepared,pins)
    values ('g','p','{"id":"p"}','{"id":"p"}','{"resource_id":"p"}','{"version":2}','[]')`);
  sql("insert into bt_grants values ('g',?,?,'{}',?,?)",actor,role,
    JSON.stringify({enabled:true,details:{minimum_android_build:1200,minimum_media_protocol:2}}),until);
  sql("insert into bt_review values ('g',?,'p','{}')",actor);
  const items=Array.from({length:943},(_,i)=>['r'+i,revision,{id:'r'+i,organization_id:org,chantier_id:site,title:'étage '.repeat(190)}]);
  const pages=Math.ceil(items.length/50);
  for(let i=0;i<pages;i++)sql('insert into bt_sync_pages values (?,?,?,?,?,?,?)',
    'g',actor,'reserves',i,JSON.stringify(items.slice(i*50,i*50+50)),pages,items.length);
  sql("insert into bt_sync_pages values ('g',?,'site_plans',0,'[]',1,0)",actor);
  sql("update bt_generations set state='active',valid_until=? where gen='g'",until);
  let queries=0;
  const env={PLAN_SYNC_SECRET:key,PLAN_DB:{withSession(mode){
    assert.equal(mode,'first-primary');
    return {prepare:q=>({bind:(...args)=>({all:()=>{queries++;return {success:true,results:d.prepare(q).all(...args)};}})})};
  }}};
  const settings={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_READER_V3_ORG:org,
    PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_SYNC_ORIGIN:origin,BUILDTRACK_PLAN_SYNC_SECRET:key};
  for(const [k,v] of Object.entries(settings)){
    const before=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});
  }
  let replay;
  const intercepted=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,origin+'/private/plan-v3/sync');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.ok(!JSON.stringify(init).includes('test-session'));
    replay=()=>worker.fetch(new Request(url,init),env);
    return replay();
  });
  const call=(fields={},headers={})=>run(new Request('https://app.invalid/api/plan-sync',{
    method:'POST',headers:{authorization:'Bearer test-session','content-type':'application/json',
      'x-buildtrack-client':'android','x-buildtrack-build':'1350','x-buildtrack-media-protocol':'2',...headers},
    body:JSON.stringify({p_kind:'reserves',p_owner:actor,p_org:org,p_known:{},...fields})}));
  return {call,items,intercepted,replay:()=>replay(),env,sql,queries:()=>queries};
}
test('full mobile inventory, known rows, missing IDs and empty collections use the current authorized snapshot',async t=>{
  const x=setup(t);
  const response=await x.call();
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const data=await response.json();
  assert.deepEqual(data,{owner:actor,kind:'reserves',org,count:943,items:x.items});
  const known=Object.fromEntries(x.items.map(([id,rev])=>[id,rev]));
  known.unlisted=revision;
  known.r10='323/26/(0,1)';
  const updated=await (await x.call({p_known:known})).json();
  assert.equal(updated.items.length,943);
  assert.equal(updated.items[0][2],null);
  assert.deepEqual(updated.items[10],x.items[10]);
  assert.deepEqual(await (await x.call({p_kind:'site_plans'})).json(),{owner:actor,org,kind:'site_plans',items:[],count:0});
  assert.equal(x.queries(),3);
  x.sql("update bt_generations set state='blocked' where gen='g'");
  assert.equal((await x.replay()).status,403);
  assert.equal((await x.call()).status,403);
});
test('unsigned, unknown and mismatched requests cannot reach D1, outdated clients see no records',async t=>{
  const x=setup(t);
  for(const fields of [{p_owner:other},{actor},{p_org:other},{p_kind:'companies'},{p_known:{r0:'bad'}},{p_known:[]}]){
    assert.ok([400,403].includes((await x.call(fields)).status));
  }
  assert.equal((await x.call({},{authorization:'Bearer revoked'})).status,401);
  assert.equal(x.intercepted.mock.callCount(),0);
  assert.equal((await worker.fetch(new Request(origin+'/private/plan-v3/sync',{method:'POST'}),x.env)).status,403);
  assert.equal(x.queries(),0);
  const malformed=await x.call({},{'x-buildtrack-media-protocol':'invalid','x-buildtrack-build':'invalid'});
  assert.equal(malformed.status,426);
  const old=await x.call({},{'x-buildtrack-build':'10'});
  assert.equal(old.status,426);
  assert.equal('items' in await old.json(),false);
  x.env.PLAN_SYNC_SECRET='aa'.repeat(32);
  assert.equal((await x.call()).status,403);
  assert.equal(x.queries(),2);
});
test('no fallback for a disabled integration, invalid target or empty authorization',async t=>{
  const x=setup(t,{expire:true});
  assert.equal((await x.call()).status,403);
  process.env.BUILDTRACK_PLAN_SYNC_ORIGIN='https://example.test';
  assert.equal((await x.call()).status,503);
  process.env.BUILDTRACK_PLAN_SYNC_ORIGIN=origin;
  process.env.PLAN_SYNC_V3_MODE='off';
  assert.equal((await x.call()).status,503);
  assert.equal(x.intercepted.mock.callCount(),1);
});
