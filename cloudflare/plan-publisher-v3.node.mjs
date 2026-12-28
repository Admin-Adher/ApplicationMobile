import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createPlanPublisher } from './plan-publisher-v3.mjs';
import { readProjection } from './plan-projection-v3.mjs';

const schema = readFileSync(new URL('./plan-projection-v3.sql',import.meta.url),'utf8');
const org = '11111111-2222-4333-8444-555555555555', site = 'sample';
const first = '22222222-2222-4333-8444-555555555555', second = '33333333-2222-4333-8444-555555555555';
const ids = ['A','Étage'];
function entry(plan) {
  const asset = 'asset-'+plan;
  const binding = createHash('sha256')
    .update(JSON.stringify([2,org,site,plan,asset,'etag',1])).digest('hex');
  return {
    meta:{id:plan,file_type:'pdf',revision_number:1,name:'Sheet '+plan},
    selection:{id:plan,revision_number:1,uploaded_at:'t',uri:'btmedia://'+asset},
    candidate:{organization_id:org,asset_id:asset,resource_type:'site_plans',resource_id:plan,
      provider:'r2',status:'ready',object_key:'private/'+plan},
    prepared:{version:2,assetId:asset,etag:'etag',manifest:{version:2,binding}},
    pins:plan==='A' ? [{plan_id:plan,id:'pin',number:1}] : [],
  };
}

// Independent of the catalog delivered to the writer. Each actor has a
// distinct policy and distinct corrections for the same two private plans.
function projection(actor,plan,compare) {
  const {selection,candidate,prepared,pins} = entry(plan);
  const plans = ids.map(id=>compare ? {id,file_type:'pdf',revision_number:1} : entry(id).meta);
  const other = plan==='A' ? ids[1] : ids[0];
  return {
    visible:{actor,org,site:compare ? {id:site} : {id:site,name:'Sample'},plan:selection,
      plans,pins:compare ? [] : pins},
    service:{
      project:site,plan,enabled:true,uri:selection.uri,uploaded_at:'t',revision_number:1,
      authority:{user_id:actor,organization_id:org,membership_status:'active',
        role:actor===first?'admin':'chef_equipe',permissions_override:{canCreate:actor===first}},
      control:{enabled:true,details:{minimum_build:7}},
      candidates:[candidate],prepared,
      review:{asset:candidate.asset_id,page:1,
        memory:{version:actor===first ? 1 : 2,revisions:[{text:actor===first?'left':'right'}]},
        references:[{source_plan:other,features:[]}],
        examples:compare?[]:[{source_plan:other,source_asset:'asset-'+other}]},
    },
  };
}

function setup(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  sql.exec(schema);
  const hooks = {}, events = [];
  const count = table => sql.prepare('SELECT count(*) AS n FROM '+table).get().n;
  const states = () => sql.prepare('SELECT state FROM bt_generations ORDER BY rowid').all().map(row=>row.state);
  const db = {
    withSession(mode) { assert.equal(mode,'first-primary'); return db; },
    prepare(query) {
      return {bind(...args) {
        return {
          run:()=>({success:true,meta:sql.prepare(query).run(...args)}),
          first:()=>sql.prepare(query).get(Object.fromEntries(args.map((a,i)=>['?'+(i+1),a])))??null,
        };
      }};
    },
    async batch(statements) {
      await hooks.beforeBatch?.();
      events.push('batch');
      sql.exec('BEGIN');
      try {
        const results=statements.map(stmt=>stmt.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const lease = {org,site,siteName:'Sample',ai:true,expectedPlans:2,expectedPins:1,validUntil:Date.now()+120000};
  const writer = {
    async withExclusive(scope,fn) {
      assert.deepEqual(scope,{org,site});
      events.push('lock');
      try { return await fn(lease); }
      finally { events.push('unlock'); }
    },
    async verifyFence(token) {
      assert.equal(token,lease);
      events.push('verify');
      return true;
    },
  };
  const loader = {
    async exportSite(token) {
      assert.equal(token,lease);
      assert.equal(states().at(-1),'staging');
      events.push('export');
      const data={catalog:ids.map(entry).reverse(),actors:[first,second]};
      await hooks.inventory?.(data);
      return data;
    },
    async authenticate(token,actor) {
      assert.equal(token,lease);
      events.push('authenticate');
      const reader={
        actor,validUntil:Date.now()+60000,
        async readV2(plan,compare) {
          events.push(compare?'compare':'open');
          const data=projection(actor,plan,compare);
          Object.assign(data.service.authority,{company_id:'ignored',role_version:3,is_platform_admin:false});
          await hooks.read?.(data,{actor,plan,compare});
          return data;
        },
      };
      hooks.session?.(reader);
      return reader;
    },
  };
  const publisher=createPlanPublisher({db,writer,loader});
  const publish=()=>publisher.publishSite(org,site);
  const read=(actor=first,plan='A',compare=false)=>readProjection(db,{org,site,actor,plan,compare});
  return {sql,db,writer,loader,hooks,events,count,states,lease,publisher,publish,read};
}

test('reserves before export, verifies both modes per actor, reproduces complete reader output',async t=>{
  const x=setup(t);
  const result=await x.publish();
  assert.equal(result.actors,2);
  assert.equal(result.plans,2);
  assert.deepEqual(x.events,['lock','verify','export',
    'authenticate','open','compare','open','compare',
    'authenticate','open','compare','open','compare','verify','batch','unlock']);
  assert.deepEqual(x.states(),['active']);
  assert.equal(x.count('bt_review'),4);
  for (const actor of [first,second]) for (const plan of ids) for (const compare of [false,true]) {
    assert.deepEqual(await x.read(actor,plan,compare),projection(actor,plan,compare));
  }
  assert.equal(await x.read(org),null);
  const next=await x.publish();
  assert.notEqual(result.gen,next.gen);
  assert.deepEqual(x.states(),['blocked','active']);
  assert.equal(await x.publisher.invalidateSite(org,site),1);
  assert.equal(await x.read(),null);
});

test('rejects caller-supplied grants and disables publication without an independently verified fence',async t=>{
  const x=setup(t);
  await assert.rejects(x.publisher.publishSite(org,site,{grants:[{actor:first,role:'admin'}]}),/SCOPE/);
  await assert.rejects(x.publisher.publishSite({org,site,actor:first}),/SCOPE/);
  await assert.rejects(createPlanPublisher({db:x.db,loader:x.loader}).publishSite(org,site),/DISABLED/);
  for (const value of [false,undefined,'true',1]) {
    x.writer.verifyFence=async()=>value;
    await assert.rejects(x.publish(),/FENCE/);
  }
  x.writer.verifyFence=async()=>true;
  x.lease.validUntil=Date.now()-1;
  await assert.rejects(x.publish(),/FENCE/);
  assert.deepEqual(x.states(),[]);
  assert.equal(x.events.includes('export'),false);
});

test('concurrent exports cannot share a staging slot even if an exclusive writer fails',async t=>{
  const x=setup(t);
  x.hooks.inventory=async()=>{ await assert.rejects(x.publish(),/BUSY/); };
  await x.publish();
  assert.equal(x.events.filter(v=>v==='export').length,1);
  assert.deepEqual(x.states(),['active']);
});

test('a writer can retire a historic staging generation before reserving a new full inventory',async t=>{
  const x=setup(t);
  x.sql.prepare(`INSERT INTO bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins)
    VALUES('historic',?,?,'Old',0,1,0)`).run(org,site);
  await assert.rejects(x.publish(),/BUSY/);
  assert.equal(x.events.includes('export'),false);
  const lock=x.writer.withExclusive;
  x.writer.withExclusive=(scope,fn)=>lock(scope,async lease=>{
    assert.equal(await x.publisher.invalidateSite(org,site),1);
    return fn(lease);
  });
  const plans=[...ids,...Array.from({length:73},(_,index)=>'page-'+index)].sort();
  x.lease.expectedPlans=plans.length;
  const catalog=plans.map(plan=>{
    const item=entry(plan);
    item.meta.revision_number=item.selection.revision_number=null;
    return item;
  });
  x.hooks.inventory=data=>{ data.catalog=catalog; };
  x.hooks.read=({visible,service},{compare})=>{
    visible.plan.revision_number=service.revision_number=null;
    visible.plans=catalog.map(({meta})=>compare?
      {id:meta.id,file_type:meta.file_type,revision_number:null}:meta);
  };
  await x.publish();
  assert.deepEqual(x.states(),['blocked','active']);
  assert.equal(x.count('bt_review'),150);
  assert.equal(x.events.filter(v=>v==='compare').length,150);
  assert.equal(x.events.filter(v=>v==='open').length,150);
  for (const compare of [false,true]) {
    const {visible,service}=await x.read(second,ids[1],compare);
    assert.equal(visible.plans.length,75);
    assert.ok(visible.plans.every(p=>p.revision_number===null));
    assert.equal(visible.plan.revision_number,null);
    assert.equal(service.revision_number,null);
  }
});

test('missing revisions and asymmetric nulls cannot match a legitimate unnumbered sheet',async t=>{
  for (const change of [
    x=>{delete x.meta.revision_number;delete x.selection.revision_number;},
    x=>{delete x.meta.revision_number;x.selection.revision_number=null;},
    x=>{x.meta.revision_number=null;delete x.selection.revision_number;},
    x=>{x.meta.revision_number=null;}, x=>{x.selection.revision_number=null;},
  ]) {
    const x=setup(t);
    x.hooks.inventory=data=>change(data.catalog[0]);
    await assert.rejects(x.publish(),/SELECTION/);
    assert.deepEqual(x.states(),['blocked']);
  }
});

test('no enrollment from a missing, impersonated or expired actor session',async t=>{
  for (const bad of [r=>r.actor=first,r=>r.validUntil=Date.now()-1,r=>r.readV2=undefined]) {
    const x=setup(t);
    x.hooks.session=reader=>{if(reader.actor===second) bad(reader);};
    await assert.rejects(x.publish(),/SESSION/);
    assert.deepEqual(x.states(),['blocked']);
    assert.equal(x.count('bt_grants'),0);
  }
});

test('checks the complete source inventory, asset binding, prepared manifest and pins',async t=>{
  for (const change of [
    d=>d.catalog.pop(),d=>d.catalog.push(entry('extra')),d=>d.catalog[0]=entry('A'),
    d=>d.catalog[0].candidate.organization_id='other',d=>d.catalog[0].candidate.provider='other',
    d=>d.catalog[0].selection.uri+='?signature=expired',d=>d.catalog[0].prepared.assetId='other',
    d=>d.catalog[0].prepared.manifest.binding='other',d=>d.catalog[0].prepared.etag='other',
    d=>d.catalog[1].pins=[],d=>d.catalog[1].pins[0].plan_id='other',
    d=>d.actors=[],d=>d.actors.push(first),d=>d.actors.push({actor:first}),
  ]) {
    const x=setup(t);
    x.hooks.inventory=change;
    await assert.rejects(x.publish(),/INVENTORY|CANDIDATE|SELECTION|PREPARED|PINS|ACTORS/);
    assert.deepEqual(x.states(),['blocked']);
    assert.equal(x.events.includes('authenticate'),false);
  }
});

test('a single actor or mode mismatch rejects the entire generation and preserves the previous one',async t=>{
  const x=setup(t);
  await x.publish();
  for (const compare of [false,true]) for (const change of [
    d=>d.visible.actor=first,d=>d.visible.org='other',d=>d.visible.plans.pop(),
    d=>d.visible.plans[0].revision_number=2,d=>d.visible.plan.revision_number=2,
    d=>d.visible.pins=compare?[{plan_id:'A'}]:[],d=>d.service.candidates.push(d.service.candidates[0]),
    d=>d.service.candidates[0].object_key='other',d=>d.service.prepared.etag='other',
    d=>d.service.authority.membership_status='blocked',d=>d.service.authority.user_id=first,
    d=>d.service.authority.organization_id='other',d=>d.service.authority.role='admin',
    d=>d.service.authority.permissions_override.canCreate=true,d=>d.service.control.enabled=false,
    d=>d.service.review.asset='old',d=>d.service.review.page=2,
    d=>d.service.review.references[0].source_plan='hidden',
    d=>d.service.review.examples=[{source_plan:ids[1],source_asset:'wrong'}],
    d=>d.service.review.memory.revisions=[{text:'left'}],
  ]) {
    x.hooks.read=(data,query)=>{
      if (query.actor===second && query.plan==='A' && query.compare===compare) change(data);
    };
    await assert.rejects(x.publish(),/POLICY|REVIEW|VISIBILITY|SERVICE/);
    assert.equal(x.states().at(-1),'blocked');
    assert.equal(x.count('bt_grants'),2);
    assert.deepEqual(await x.read(second),projection(second,'A',false));
  }
});

test('a lost fence or failed export never leaves reusable staging data',async t=>{
  const x=setup(t);
  x.writer.verifyFence=async()=>!x.events.includes('export');
  await assert.rejects(x.publish(),/FENCE/);
  assert.deepEqual(x.states(),['blocked']);
  x.writer.verifyFence=async()=>true;
  x.hooks.inventory=()=>{throw Error('SOURCE_OFFLINE');};
  await assert.rejects(x.publish(),/SOURCE_OFFLINE/);
  assert.deepEqual(x.states(),['blocked','blocked']);
  assert.equal(x.count('bt_catalog'),0);
});

test('invalidation during export or immediately before batch defeats late activation',async t=>{
  for (const phase of ['inventory','beforeBatch']) {
    const x=setup(t);
    await x.publish();
    x.hooks[phase]=async()=>{ assert.equal(await x.publisher.invalidateSite(org,site),2); };
    await assert.rejects(x.publish(),/immutable generation/);
    assert.deepEqual(x.states(),['blocked','blocked']);
    assert.equal(await x.read(),null);
    assert.equal(x.count('bt_catalog'),2);
  }
});

test('an expired grant or a failed seal rolls back both inserts and the retirement of the active generation',async t=>{
  for (const expired of [true,false]) {
    const x=setup(t);
    await x.publish();
    x.hooks.beforeBatch=()=>{
      if (expired) x.sql.function('unixepoch',mode=>{assert.equal(mode,'subsec');return Date.now()/1000+90;});
      else x.sql.exec(`CREATE TRIGGER fail_swap BEFORE UPDATE ON bt_generations
        WHEN NEW.state='active' BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
    };
    await assert.rejects(x.publish(),expired?/incomplete or sealed/:/interrupted/);
    assert.deepEqual(x.states(),['active','blocked']);
    assert.deepEqual(await x.read(second),projection(second,'A',false));
    assert.equal(x.count('bt_catalog'),2);
    assert.equal(x.count('bt_grants'),2);
    assert.equal(x.count('bt_review'),4);
  }
});

test('75 sheets retain the authenticated PostgreSQL menu order across case-sensitive IDs, both actors and views',async t=>{
  const x=setup(t);
  const plans=[...ids,...Array.from({length:71},(_,i)=>'sheet-'+i),'z-page','Z-page'];
  x.lease.expectedPlans=plans.length;
  x.hooks.inventory=data=>{ data.catalog=plans.slice().reverse().map(entry); };
  x.hooks.read=({visible},{compare})=>{
    visible.plans=plans.map(id=>compare?{id,file_type:'pdf',revision_number:1}:entry(id).meta);
  };
  await x.publish();
  const stored=x.sql.prepare('SELECT plan,menu_position FROM bt_catalog ORDER BY menu_position').all();
  assert.deepEqual(stored.map(x=>[x.plan,x.menu_position]),plans.map((id,i)=>[id,i]));
  for(const actor of [first,second]) for(const compare of [false,true]) {
    const {visible}=await x.read(actor,'Z-page',compare);
    assert.deepEqual(visible.plans.map(p=>p.id),plans);
    assert.equal(visible.plan.id,'Z-page');
    assert.equal('name' in visible.plans[0],!compare);
  }
});

test('the first authenticated menu can determine order only, never inventory or metadata',async t=>{
  for(const change of [
    menu=>menu.pop(),menu=>menu.push(entry('extra').meta),menu=>menu[0]=menu[1],
    menu=>menu[0].name='changed',menu=>menu[0]=entry('other').meta,
  ]) {
    const x=setup(t);
    let initial=true;
    x.hooks.read=({visible})=>{ if(initial) {initial=false;change(visible.plans);} };
    await assert.rejects(x.publish(),/VISIBILITY/);
    assert.deepEqual(x.states(),['blocked']);
    assert.equal(x.count('bt_grants'),0);
  }
});

test('all plans, actors and comparison reads must agree on ordering',async t=>{
  for(const reverse of [
    ({compare})=>compare,
    ({actor})=>actor===second,
    ({plan})=>plan==='A',
  ]) {
    const x=setup(t);
    x.hooks.read=({visible},query)=>{if(reverse(query))visible.plans.reverse();};
    await assert.rejects(x.publish(),/VISIBILITY/);
    assert.deepEqual(x.states(),['blocked']);
    assert.equal(x.count('bt_review'),0);
  }
});

test('the D1 batch can reuse equal pages but isolates even a one-field difference between readers',async t=>{
  const x=setup(t);
  x.sql.exec(readFileSync(new URL('./plan-sync-v3.sql',import.meta.url),'utf8'));
  x.hooks.inventory=data=>{data.syncLists=true;};
  x.hooks.session=reader=>{
    reader.readSyncLists=async()=>{
      const list=(kind,label)=>({owner:reader.actor,kind,org,count:1,items:[
        ['item','123/1/(1,1)',{id:'item',organization_id:org,chantier_id:site,label}]]});
      return {site_plans:list('site_plans','shared'),reserves:list('reserves',reader.actor)};
    };
  };
  const prepare=x.db.prepare;
  let reused=0;
  x.db.prepare=q=>{
    if(q.startsWith('INSERT INTO bt_sync_pages')&&q.includes('SELECT'))reused++;
    return prepare(q);
  };
  await x.publish();
  assert.equal(reused,1);
  const rows=x.sql.prepare('SELECT actor,kind,rows_json FROM bt_sync_pages').all();
  assert.equal(rows.length,4);
  for(const row of rows)
    assert.equal(JSON.parse(row.rows_json)[0][2].label,row.kind==='site_plans'?'shared':row.actor);
});
