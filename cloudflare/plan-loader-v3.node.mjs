import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createPlanLoader } from './plan-loader-v3.mjs';
import { createAuthorizedPlanWriter } from './plan-authority-v3.mjs';
import { readProjection } from './plan-projection-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',site='test';
const people=['22222222-2222-4333-8444-555555555555','33333333-2222-4333-8444-555555555555'];
const sessionIds=['44444444-2222-4333-8444-555555555555','55555555-2222-4333-8444-555555555555'];
const issuer='https://project.invalid/auth/v1';
const sessions=people.map((sub,i)=>({token:'test.'+Buffer.from(JSON.stringify({iss:issuer,aud:'authenticated',
  role:'authenticated',sub,session_id:sessionIds[i],exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test'}));

function fixture(t) {
  const events=[],hooks={};
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  for(const name of ['projection','coordinator']) {
    sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  }
  const db={
    withSession(mode){assert.equal(mode,'first-primary');return db;},
    prepare(text){return {bind(...args){return {
      first:()=>text.includes('?1')?sql.prepare(text).get(Object.fromEntries(args.map((a,i)=>['?'+(i+1),a]))):
        sql.prepare(text).get(...args),
      run:()=>({success:true,meta:sql.prepare(text).run(...args)}),
    };}};},
    async batch(statements){
      sql.exec('BEGIN');
      try {const result=statements.map(x=>x.run());sql.exec('COMMIT');return result;}
      catch(error){sql.exec('ROLLBACK');throw error;}
    },
  };
  const ids=Array.from({length:9},(_,i)=>'p'+i);
  function sheet(id) {
    const asset='asset-'+id;
    const binding=createHash('sha256').update(JSON.stringify([2,org,site,id,asset,'etag',1])).digest('hex');
    return {meta:{id,file_type:'pdf',revision_number:1,name:'Sheet '+id},
      selection:{id,uri:'btmedia://'+asset,revision_number:1,uploaded_at:'t'},
      candidate:{organization_id:org,asset_id:asset,object_key:'private/'+asset,provider:'r2',resource_type:'site_plans',
        resource_id:id,status:'ready'},
      prepared:{assetId:asset,version:2,etag:'etag',manifest:{version:2,binding}},
      pins:[{plan_id:id,id:'reserve-'+id}]};
  }
  function visible(actor,id,compare) {
    const item=sheet(id);
    return {actor,org,site:compare?{id:site}:{id:site,name:'Test'},plan:item.selection,
      plans:ids.map(x=>compare?{id:x,file_type:'pdf',revision_number:1}:sheet(x).meta),
      pins:compare||hooks.hidden&&actor===people[1]?[]:item.pins};
  }
  function service(actor,id) {
    const {selection,candidate,prepared}=sheet(id);
    return {authority:{user_id:actor,organization_id:org,membership_status:'active',role:'conducteur',permissions_override:{}},
      control:{enabled:true,photos_private:true,documents_private:!hooks.public},project:site,plan:id,
      uri:selection.uri,uploaded_at:'t',revision_number:1,enabled:false,candidates:[candidate],prepared,
      review:{asset:prepared.assetId,page:1,memory:{version:people.indexOf(actor)+1,revisions:[]},examples:[],references:[]}};
  }
  const pool={
    query:async()=>({rows:[{locked:true}]}),
    async connect(){
      let rls=false,subject;
      return {
        async query(q,args) {
          events.push(q);
          if(q.includes('private.plan_v3_authority_locked')) {
            assert.deepEqual(args,[org,site]);
            return {rows:[{locked:!hooks.drift}]};
          }
          if(q.includes('private.plan_v3_actor_live')) {
            assert.deepEqual(args,[org,site,args[2],sessionIds[people.indexOf(args[2])]]);
            return {rows:[{live:!hooks.revoked}]};
          }
          if(q.startsWith('with sheets')) {
            assert.ok(!rls);
            assert.deepEqual(args,[org,site]);
            if(q.includes('private.plan_preparation_sources')) {
              assert.match(q,/i.archived_at is null/);
              assert.match(q,/j.source->>'key'=m.object_key/);
              return {rows:ids.slice(hooks.missing?1:0).map(sheet)};
            }
            return {rows:[{name:'Test',ai:false,plans:9,pins:9}]};
          }
          if(q.includes('public.server_plan_read_v2')) {
            assert.ok(!rls);
            assert.match(q,/1,false/);
            assert.match(q,/1,true/);
            assert.equal(args[1],site);
            assert.ok(args[2].length<=8);
            return {rows:args[2].map(id=>({id,opened:service(args[0],id),compared:service(args[0],id)}))};
          }
          if(q==='SET LOCAL ROLE authenticated') {rls=true; return;}
          if(q.startsWith('select set_config')) {
            assert.ok(rls);
            subject=args[0];
            assert.deepEqual(JSON.parse(args[1]),{sub:subject,role:'authenticated',session_id:sessionIds[people.indexOf(subject)]});
            return;
          }
          if(q.includes('public.plan_open_visible')) {
            assert.ok(rls && subject);
            assert.match(q,/public.plan_compare_visible/);
            assert.deepEqual(args,[subject,site,args[2],org]);
            return {rows:args[2].map(id=>({id,opened:visible(subject,id,false),compared:visible(subject,id,true)}))};
          }
          if(q==='COMMIT') return {command:'COMMIT'};
          assert.ok(['BEGIN ISOLATION LEVEL REPEATABLE READ',"SET LOCAL lock_timeout='3s'",'ROLLBACK'].includes(q));
        },
        release(destroy){ events.push(destroy?'discard':'release'); },
      };
    },
  };
  const options={db,pool,pilot:{enabled:true,org,site,issuer},
    auth:{async getUser(token){
      events.push('Auth');
      const i=sessions.findIndex(s=>s.token===token);
      return {data:{user:{id:people[hooks.swap?1-i:i]}}};
    }},
    async sessionsForSite(request){
      assert.equal(request.org,org);
      assert.equal(request.site,site);
      assert.equal(sql.prepare("select count(*) as n from bt_generations where state='staging'").get().n,1);
      return hooks.sessions??sessions;
    },
    async verifyAsset(input) {
      events.push('Asset');
      const {candidate,prepared}=sheet(input.plan);
      assert.deepEqual(input,{org,site,plan:input.plan,candidate,prepared});
      if(hooks.lost) sql.exec("update bt_plan_writers set status='uncertain' where status='held'");
      return !hooks.badAsset;
    },
    verifyExternalFence:async c=>({...c,ddlFenced:true,mediaWritersFenced:true,legacyRoutesFenced:true,validUntil:Date.now()+60000}),
  };
  const loader=createPlanLoader(options);
  const writer=createAuthorizedPlanWriter({...options,loader});
  const read=actor=>readProjection(db,{actor,org,site,plan:ids[8],compare:false});
  return {events,hooks,sql,options,loader,publish:()=>writer.publishSite(org,site),read};
}

test('the trusted loader binds the live roster, actor reviews, both real SQL read paths and staged generation',async t=>{
  const x=fixture(t);
  const result=await x.publish();
  assert.equal(result.actors,2);
  assert.equal(result.plans,9);
  assert.equal(x.events.filter(q=>q==='Auth').length,2);
  assert.equal(x.events.filter(q=>q==='Asset').length,9);
  assert.equal(x.events.filter(q=>q.includes('server_plan_read_v2')).length,4);
  assert.equal(x.events.filter(q=>q.includes('plan_compare_visible')).length,4);
  for(const [i,actor] of people.entries()) {
    const data=await x.read(actor);
    assert.equal(data.visible.actor,actor);
    assert.equal(data.service.review.memory.version,i+1);
    assert.equal(data.visible.pins[0].id,'reserve-p8');
  }
  for(const table of ['bt_grants','bt_review','bt_catalog']) {
    const stored=JSON.stringify(x.sql.prepare('select * from '+table).all());
    for(const {token} of sessions) assert.ok(!stored.includes(token));
    for(const id of sessionIds) assert.ok(!stored.includes(id));
  }
});
test('a fabricated publish claim, unsupported scope or absent media verifier cannot export a catalog',async t=>{
  const x=fixture(t);
  const claim={org,site,nonce:'a'.repeat(32),operation:'publish'};
  await assert.rejects(x.loader.describeSite(claim),/FENCE/);
  await assert.rejects(x.loader.exportSite(claim),/FENCE/);
  await assert.rejects(x.loader.describeSite({...claim,site:'other'}),/SCOPE/);
  await assert.rejects(x.loader.authenticate(claim,people[0]),/SESSION/);
  assert.throws(()=>createPlanLoader({...x.options,verifyAsset:undefined}),/DISABLED/);
  assert.deepEqual(x.events,[]);
});
test('a partial catalog, missing asset, narrower RLS or revoked actor cannot produce grants',async t=>{
  for(const [mode,reason] of [['drift',/FENCE/],['missing',/INVENTORY/],['badAsset',/ASSET/],
    ['hidden',/VISIBILITY/],['public',/POLICY/],['revoked',/SESSION/],['swap',/SESSION/]]) {
    const x=fixture(t);
    x.hooks[mode]=true;
    await assert.rejects(x.publish(),reason);
    assert.equal(await x.read(people[0]),null);
    assert.equal(x.sql.prepare('select count(*) as n from bt_grants').get().n,0);
  }
});
test('an empty or duplicate roster and the loss of the D1 claim all stop publication',async t=>{
  for(const override of [{sessions:[]},{sessions:[sessions[0],sessions[0]]},{lost:true}]) {
    const x=fixture(t);
    Object.assign(x.hooks,override);
    await assert.rejects(x.publish(),/ACTORS|FENCE|CLAIM_UNCERTAIN/);
    assert.equal(await x.read(people[0]),null);
  }
});
