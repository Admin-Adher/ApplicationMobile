// PostgreSQL 17 and the production JS writer/publisher/coordinator.
// Test doubles are limited to the Auth issuer, media/DDL interlocks, V2
// envelope format and SQLite transport. Never accept a real access token.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createAuthorizedPlanWriter } from '../../cloudflare/plan-authority-v3.mjs';
import { invalidateSite, readProjection } from '../../cloudflare/plan-projection-v3.mjs';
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
async function asActor(fn) {
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE authenticated');
    await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
      [actor,JSON.stringify(jwt)]);
    return await fn(c);
  } finally {
    try {await c.query('ROLLBACK');} finally {c.release();}
  }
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
    return {catalog:[{meta,selection,candidate,prepared,pins:await pins(pool)}],actors:[actor]};
  },
  async authenticate(_,subject){
    assert.equal(subject,actor);
    return {actor,validUntil:deadline(),async readV2(requested,compare){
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
  await pool.query(readFileSync(new URL('./fixture.sql',import.meta.url),'utf8'));
  active=true;
  const writer=createAuthorizedPlanWriter({db,pool,auth,pilot:{...scope,issuer,enabled:true},
    loader,verifyExternalFence});
  const first=await writer.publishSite(org,site);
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
