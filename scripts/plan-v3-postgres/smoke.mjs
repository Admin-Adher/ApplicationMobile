// PostgreSQL 17 and the production JS writer/publisher/coordinator.
// Test doubles are limited to the Auth issuer, media/DDL interlocks, V2
// envelope format and SQLite transport. Never accept a real access token.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createAuthorizedPlanWriter } from '../../cloudflare/plan-authority-v3.mjs';
import { createAccountDirectory } from '../../cloudflare/plan-d1-accounts-v3.mjs';
import { invalidateSite, readProjection } from '../../cloudflare/plan-projection-v3.mjs';
import { readMobileSnapshots } from '../../cloudflare/plan-sync-export-v3.mjs';
import { memoryD1 } from './sqlite.mjs';

const env=process.env;
assert.equal(env.PGDATABASE,'bt_v3_test');
assert.equal(env.PGUSER,'postgres');
assert.ok(['localhost','127.0.0.1','::1'].includes(env.PGHOST) && !env.PGSERVICE && !env.PGHOSTADDR);
const {Pool}=createRequire(import.meta.url)('pg');
const pool=new Pool({host:'127.0.0.1',database:'bt_v3_test',user:'postgres',port:5432,
  ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000,max:3});
const org='00000000-0000-0000-0000-000000000001',site='site',plan='p';
const actor='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',sessionId='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const scope={org,site},issuer='https://fixture.invalid/auth/v1';
const jwt={iss:issuer,aud:'authenticated',role:'authenticated',sub:actor,session_id:sessionId,
  exp:Math.floor(Date.now()/1000)+600};
const session={token:'fixture.'+Buffer.from(JSON.stringify(jwt)).toString('base64url')+'.fixture'};
const auth={async getUser(token){
  assert.equal(token,session.token);
  return {data:{user:{id:actor,is_anonymous:false}}};
}};
const {db,sqlite}=memoryD1();
sqlite.exec(readFileSync(new URL('../../cloudflare/plan-sync-v3.sql',import.meta.url),'utf8'));
const project=()=>readProjection(db,{...scope,actor,plan,compare:false});
const count=(sql,...args)=>sqlite.prepare(sql).get(...args).n;
const deadline=()=>Date.now()+120000;
async function verifyExternalFence(claim) {
  assert.equal(claim.org,org);
  assert.equal(claim.site,site);
  if(claim.operation==='mutate') {
    assert.equal(count("select count(*) n from bt_plan_writers where status='held' and nonce=?",claim.nonce),1);
    assert.equal(count("select count(*) n from bt_generations where state in ('active','staging')"),0);
    assert.equal(await project(),null);
  }
  return {...claim,mediaWritersFenced:true,legacyRoutesFenced:true,ddlFenced:true,validUntil:deadline()};
}
async function asActor(fn,subject=actor) {
  const c=await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await c.query('SET LOCAL ROLE authenticated');
    await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
      [subject,JSON.stringify({...jwt,sub:subject})]);
    return await fn(c);
  } finally {
    try {await c.query('ROLLBACK');} finally {c.release();}
  }
}
// No organization or site filter here. PostgreSQL RLS determines the set.
// Form the expected tokens separately from the RPC and the export query.
const visibleRows={
  reserves:'select id,tableoid::text as rel,xmin::text as tx,ctid::text as pos,to_jsonb(r) as body from public.reserves r',
  site_plans:'select id,tableoid::text as rel,xmin::text as tx,ctid::text as pos,to_jsonb(p) as body from public.site_plans p',
};
async function verifyMobile(gen,prior) {
  const ids={
    reserves:[...(prior?['integration-created']:[]),'unplaced','created','pin'],
    site_plans:['sync-a','sync-b','p'],
  };
  return asActor(async c=>{
    const principal=(await c.query("select current_user as principal,auth.uid() as subject,"+
      "row_security_active('public.reserves') and row_security_active('public.site_plans') as rls")).rows[0];
    assert.deepEqual(principal,{principal:'authenticated',subject:actor,rls:true});
    const lists=await readMobileSnapshots(c,{...scope,actor});
    for(const kind of ['reserves','site_plans']) {
      const {rows}=await c.query(visibleRows[kind]);
      assert.equal(rows.length,ids[kind].length);
      const items=ids[kind].map(id=>{
        const row=rows.find(x=>x.id===id);
        assert.ok(row,'Expected RLS-visible '+kind+' row '+id);
        return [id,row.rel+'/'+row.tx+'/'+row.pos,row.body];
      });
      assert.deepEqual(lists[kind],{owner:actor,org,kind,count:items.length,items});
      const pages=sqlite.prepare('select rows_json from bt_sync_pages where gen=? and actor=? and kind=? order by page')
        .all(gen,actor,kind);
      assert.deepEqual(pages.flatMap(p=>JSON.parse(p.rows_json)),items);
      // The exact previous PostgreSQL tokens must elide only unchanged
      // bodies. A newly created reservation still travels in full.
      const base=prior?.[kind]??lists[kind];
      const known=Object.fromEntries(base.items.map(([id,rev])=>[id,rev]));
      const warm=await c.query('select public.mobile_sync_visible_v2($1,$2,$3,$4::jsonb) as data',
        [kind,actor,org,JSON.stringify(known)]);
      assert.deepEqual(warm.rows[0].data,{...lists[kind],
        items:items.map(([id,rev,body])=>[id,rev,Object.hasOwn(known,id)?null:body])});
    }
    return lists;
  });
}
async function pins(conn) {
  return (await conn.query('select id,plan_id,title,version::int as version from public.reserves '+
    'where organization_id=$1 and chantier_id=$2 and plan_id=$3 order by id',[org,site,plan])).rows;
}
const asset='cccccccc-cccc-cccc-cccc-cccccccccccc';
const selection={id:plan,uri:'btmedia://'+asset,revision_number:null,uploaded_at:'fixture'};
const meta={id:plan,file_type:'pdf',revision_number:null};
const candidate={provider:'r2',asset_id:asset,object_key:'demo.pdf',status:'ready',
  organization_id:org,resource_type:'site_plans',resource_id:plan};
const binding=createHash('sha256').update(JSON.stringify([2,org,site,plan,asset,'etag',1])).digest('hex');
const prepared={assetId:asset,version:2,etag:'etag',manifest:{version:2,binding}};
const siteName='Fixture';
const loader={
  async describeSite(){
    return {siteName,ai:false,expectedPlans:1,expectedPins:(await pins(pool)).length,validUntil:deadline()};
  },
  async exportSite(){
    return {catalog:[{meta,selection,candidate,prepared,pins:await pins(pool)}],actors:[actor],syncLists:true};
  },
  async authenticate(_,subject){
    assert.equal(subject,actor);
    return {actor,validUntil:deadline(),readSyncLists:()=>asActor(c=>readMobileSnapshots(c,{...scope,actor})),
      async readV2(requested,compare){
      assert.equal(requested,plan);
      return asActor(async c=>{
        const {rows:[authority]}=await c.query('select user_id,organization_id,status as membership_status,'+
          'role,permissions_override from public.organization_memberships where user_id=auth.uid()');
        return {
          visible:{org,actor,site:compare ? {id:site} : {id:site,name:siteName},
            plan:selection,plans:[meta],pins:compare ? [] : await pins(c)},
          service:{authority,control:{enabled:true},project:site,plan,uri:selection.uri,
            uploaded_at:selection.uploaded_at,revision_number:null,enabled:false,candidates:[candidate],prepared,
            review:{asset,page:1,memory:{version:0,revisions:[]},examples:[],references:[]}},
        };
      });
    }};
  },
};

const request={...scope,plan,reserve:'integration-created',operation:'integration-op',
  fields:{title:'Nouvelle réserve',company:'c',created_at:'2026-01-02',plan_x:12.5,plan_y:20}};
let active=false;
try {
  // node-postgres does not expand psql's include directive. Resolve just
  // this one fixed migration before executing the fixture transaction.
  const rpc='../../supabase/migrations/20261226143001_mobile_sync_visible_v2.sql';
  const fixture=readFileSync(new URL('./fixture.sql',import.meta.url),'utf8');
  const parts=fixture.split('\\ir '+rpc);
  assert.equal(parts.length,2);
  await pool.query(parts.join(readFileSync(new URL(rpc,import.meta.url),'utf8')));
  active=true;
  const accounts=createAccountDirectory({pool,auth,pilot:{...scope,issuer,enabled:true}});
  const subject=await accounts.resolve(session);
  assert.deepEqual(subject,{...scope,actor,sessionId,expires:jwt.exp*1000,
    actorName:'Test user',role:'conducteur',roleVersion:1,companyId:null,permissionsOverride:{},
    permissions:{canCreate:true,canEdit:true,canMovePins:false,canDelete:false,
      canEditOwn:false,canEditChantier:false,canExport:false}});
  const wrongOrg=createAccountDirectory({pool,auth,pilot:{...scope,issuer,enabled:true,
    org:'00000000-0000-0000-0000-000000000002'}});
  await assert.rejects(wrongOrg.resolve(session),/FORBIDDEN/);
  await pool.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[actor]);
  await assert.rejects(accounts.resolve(session),/SESSION/);
  await pool.query('update auth.users set banned_until=null where id=$1',[actor]);
  await pool.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessionId]);
  await assert.rejects(accounts.resolve(session),/SESSION/);
  await pool.query("update auth.sessions set not_after=now()+interval '1 minute' where id=$1",[sessionId]);
  assert.ok((await accounts.resolve(session)).expires<subject.expires);
  await pool.query('update auth.sessions set not_after=null where id=$1',[sessionId]);
  assert.deepEqual(await accounts.resolve(session),subject);
  const multiSite='eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
  await asActor(async c=>{
    for(const kind of ['reserves','site_plans']) {
      const {rows}=await c.query(visibleRows[kind]);
      assert.ok(rows.some(x=>x.body.chantier_id==='other'));
    }
    await assert.rejects(readMobileSnapshots(c,{...scope,actor:multiSite}),/SYNC_INVENTORY/);
  },multiSite);
  await assert.rejects(asActor(c=>c.query("select public.mobile_sync_visible_v2('reserves',$1,$2,'{}')",
    [multiSite,org])),{code:'42501'});
  const writer=createAuthorizedPlanWriter({db,pool,auth,pilot:{...scope,issuer,enabled:true},
    loader,verifyExternalFence});
  const first=await writer.publishSite(org,site);
  const before=await verifyMobile(first.gen);
  const initial=(await project()).visible.pins;
  assert.ok(initial.some(r=>r.id==='pin') && !initial.some(r=>r.id===request.reserve));

  // The RLS-visible pilot row still cannot be changed by an uncoordinated client.
  await assert.rejects(asActor(c=>c.query("update public.reserves set title='legacy' where id='pin'")),
    {code:'55000',message:'PLAN_V3_FENCED'});
  assert.deepEqual((await project()).visible.pins,initial);

  const created=await writer.createReserve(session,request);
  assert.equal(created.result.status,'ok');
  assert.equal(created.result.reserve_id,request.reserve);
  assert.equal(created.refresh,'published');
  assert.notEqual(created.generation,first.gen);
  await verifyMobile(created.generation,before);
  console.log('Both RLS collections matched PostgreSQL bodies, order, tuple tokens, warm deltas and SQLite sync pages.');
  assert.equal(count("select count(*) n from bt_generations where gen=? and state='blocked'",first.gen),1);
  const saved=(await pool.query('select j.nonce, r.intent, b.title, b.plan_x::float as x '+
    'from private.plan_v3_creations j join private.plan_v3_receipts r using(nonce) '+
    'join public.reserves b on b.id=j.reserve_id where j.operation=$1',[request.operation])).rows;
  assert.equal(saved.length,1);
  assert.equal(saved[0].title,request.fields.title);
  assert.equal(saved[0].x,12.5);
  assert.equal(saved[0].intent,'reserve');
  assert.equal(count("select count(*) n from bt_plan_writers where operation='mutate' and status='released' and nonce=?",
    saved[0].nonce),1);
  const expected=await pins(pool);
  assert.equal(expected.length,initial.length+1);
  assert.deepEqual((await project()).visible.pins,expected);

  const replay=await writer.createReserve(session,request);
  assert.equal(replay.result.replayed,true);
  assert.equal(replay.refresh,'published');
  const mismatch=await writer.createReserve(session,{...request,fields:{...request.fields,title:'Changed'}});
  assert.equal(mismatch.result.status,'duplicate_operation_mismatch');
  assert.equal(mismatch.refresh,'published');
  const prior=await writer.createReserve(session,{...request,operation:'collision'});
  assert.equal(prior.result.status,'conflict');
  assert.equal(prior.refresh,'published');

  // RLS rejects the foreign company *after* admission. The journal and
  // receipt must roll back together and the coordinator must reopen safely.
  const refused=await writer.createReserve(session,{...request,reserve:'integration-denied',
    operation:'integration-denied',fields:{...request.fields,company:'elsewhere'}});
  assert.equal(refused.result.status,'forbidden');
  assert.equal(refused.refresh,'published');
  const deniedNonce=sqlite.prepare("select nonce from bt_plan_writers where operation='mutate' order by rowid desc limit 1").get().nonce;
  assert.equal((await pool.query('select 1 from private.plan_v3_receipts where nonce=$1',[deniedNonce])).rowCount,0);
  assert.equal((await pool.query("select 1 from private.plan_v3_creations where operation='integration-denied'")).rowCount,0);
  assert.deepEqual(await pins(pool),expected);
  assert.deepEqual((await project()).visible.pins,expected);
  assert.equal(count("select count(*) n from bt_plan_writers where status<>'released'"),0);

  // The synthetic JWT is still in date but its exact session no longer exists.
  assert.equal((await pool.query('delete from auth.sessions where user_id=$1 and id=$2',[actor,sessionId])).rowCount,1);
  await assert.rejects(accounts.resolve(session),/SESSION/);
  console.log('Read-only account directory verified tenant, RLS permissions, ban, expiration and session revocation.');
  const claims=count('select count(*) n from bt_plan_writers');
  await assert.rejects(writer.createReserve(session,{...request,operation:'revoked',reserve:'revoked'}),/SESSION/);
  assert.equal(count('select count(*) n from bt_plan_writers'),claims);
  assert.deepEqual(await pins(pool),expected);
  console.log('PostgreSQL create, receipt, D1 republish, replay, conflict, legacy denial, RLS rollback and session revocation passed.');
} finally {
  try {
    if(active) {
      await invalidateSite(db,org,site);
      await pool.query("select private.plan_v3_authority_switch(org,site,false,repeat('e',32)) from private.plan_v3_fence");
      await pool.query('update private.plan_v3_fence set org=null,site=null');
    }
  } finally {
    sqlite.close();
    await pool.end();
  }
}
