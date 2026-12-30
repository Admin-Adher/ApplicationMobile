import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createAuthorizedPlanWriter, createPlanAuthority } from './plan-authority-v3.mjs';
import { readProjection } from './plan-projection-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555';
const userId='33333333-2222-4333-8444-555555555555',sessionId='44444444-2222-4333-8444-555555555555';
const scope={org,site:'sample'},issuer='https://project.invalid/auth/v1',request={...scope,userId,roleVersion:6};
const session=(claims={})=>({token:'test.'+Buffer.from(JSON.stringify({iss:issuer,aud:'authenticated',
  role:'authenticated',sub:actor,session_id:sessionId,exp:Math.floor(Date.now()/1000)+600,...claims})).toString('base64url')+'.test'});
const edit={...scope,reserve:'issue',kind:'edit',patch:{plan_x:0}};

function setup(t) {
  const events=[],hooks={};
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  for(const name of ['projection','coordinator']) {
    sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  }
  const db={
    withSession(mode){assert.equal(mode,'first-primary'); return db;},
    prepare(text){return {bind(...args){return {
      first:()=>text.includes('?1') ? sql.prepare(text).get(Object.fromEntries(args.map((a,i)=>['?'+(i+1),a]))) :
        sql.prepare(text).get(...args),
      run:()=>({success:true,meta:sql.prepare(text).run(...args)}),
    };}};},
    async batch(statements){
      sql.exec('BEGIN');
      try {const result=statements.map(x=>x.run());sql.exec('COMMIT');return result;}
      catch(error){sql.exec('ROLLBACK');throw error;}
    },
  };
  const read=id=>readProjection(db,{...scope,actor:id,plan:'p',compare:false});
  let revoked=false,profile;
  const pool={
    async query(q){assert.match(q,/plan_v3_authority_locked/);return {rows:[{locked:true}]};},
    async connect(){
      let role=false,claims=false,admitted=false,changed=false,update;
      return {
        async query(q,args) {
          events.push(q);
          if(q.startsWith('select private.plan_v3_actor_live')) {
            assert.equal(role,false);
            assert.deepEqual(args,[org,scope.site,actor,sessionId]);
            return {rows:[{live:!hooks.revokedSession}]};
          }
          if(q.startsWith('select private.plan_v3_authority_admit')) {
            assert.equal(await read(userId),null);
            assert.equal(role,false);
            admitted=true;
            const row=sql.prepare("select * from bt_plan_writers where status='held'").get();
            assert.deepEqual(args,[org,scope.site,row.nonce]);
            return {rows:[{nonce:row.nonce}]};
          }
          if(q==='SET LOCAL ROLE authenticated') role=true;
          if(q.startsWith('select set_config')) {
            assert.ok(role);
            assert.equal(args[0],actor);
            assert.equal(JSON.parse(args[1]).session_id,sessionId);
            claims=true;
          }
          if(q.startsWith('select me.name')) {
            assert.ok(claims && role);
            assert.match(q,/p.chantier_id=c.id/);
            assert.match(q,/r.plan_id=p.id/);
            assert.match(q,/canMovePins/);
            hooks.permission=args;
            return {rows:hooks.hidden?[]:[{actor_name:'Test'}]};
          }
          if(q.startsWith('select t.role_version')) {
            assert.ok(claims && role);
            assert.deepEqual(args,[org,userId,actor,scope.site,hooks.companyId??null]);
            assert.match(q,/c.organization_id=\$1 and c.id=\$5/);
            assert.match(q,/s.organization_id=\$1 and s.id=\$4/);
            hooks.targets=(hooks.targets??0)+1;
            assert.match(q,/not public.auth_is_platform_admin\(\) and public.auth_user_role\(\)='admin'/);
            assert.match(q,/public.auth_is_platform_admin\(\) and not exists/);
            return {rows:hooks.hidden?[]:[{...profile,role_version:String(revoked?7:admitted&&hooks.concurrent?8:profile?.role_version??6),
              status:revoked?'revoked':'active'}]};
          }
          if(q.includes('admin_update_membership')) {
            assert.ok(claims && role && admitted);
            assert.equal(await read(actor),null);
            assert.ok(q.includes('to_jsonb(public.admin_update_membership($1::uuid,$2::text,$3::text,$4::jsonb))'));
            assert.equal(args[0],userId);
            assert.equal(args[4],actor);
            if(hooks.refused) throw Object.assign(Error('forbidden'),{code:'42501'});
            update={organization_id:org,user_id:userId,role:args[1],company_id:args[2],
              permissions_override:JSON.parse(args[3]),status:'active',role_version:7,...hooks.receipt};
            return {rows:[{member:update}]};
          }
          if(q.includes('admin_revoke_membership')) {
            assert.ok(q.includes('to_jsonb(public.admin_revoke_membership($1::uuid)) as member'));
            assert.ok(claims && role && admitted);
            assert.equal(await read(actor),null);
            assert.deepEqual(args,[userId,actor]);
            if(hooks.refused) throw Object.assign(Error('forbidden'),{code:'42501'});
            changed=true;
            return {rows:[{member:{organization_id:hooks.foreign?userId:org,user_id:userId,
              role_version:7,is_primary:false,status:'revoked'}}]};
          }
          if(q==='COMMIT') {
            if(changed)revoked=true;
            if(update)profile=update;
            if((changed||update) && hooks.unknown) throw Error('LOST');
            return {command:'COMMIT'};
          }
        },
        release(destroy){ events.push(destroy?'discard':'release'); },
      };
    },
  };
  const meta={id:'p',revision_number:null,file_type:'pdf'};
  const selection={id:'p',revision_number:null,uri:'btmedia://a',uploaded_at:'t'};
  const candidate={provider:'r2',asset_id:'a',object_key:'private/a',status:'ready',
    organization_id:org,resource_type:'site_plans',resource_id:'p'};
  const binding=createHash('sha256').update(JSON.stringify([2,org,scope.site,'p','a','etag',1])).digest('hex');
  const prepared={assetId:'a',version:2,etag:'etag',manifest:{version:2,binding}};
  const loader={
    async describeSite(){return {siteName:'Test',ai:false,expectedPlans:1,expectedPins:0,validUntil:Date.now()+60000};},
    async exportSite(){return {catalog:[{meta,selection,candidate,prepared,pins:[]}],
      actors:(revoked || (profile && !['admin','conducteur','chef_equipe'].includes(profile.role))) &&
        !hooks.stale?[actor]:[actor,userId]};},
    async authenticate(_,id){
      return {actor:id,validUntil:Date.now()+60000,readV2:async (_,compare)=>({
        visible:{org,actor:id,site:compare ? {id:scope.site} : {id:scope.site,name:'Test'},plan:selection,plans:[meta],pins:[]},
        service:{authority:{user_id:id,organization_id:org,membership_status:'active',role:'admin',permissions_override:{},
          ...(id===userId && profile ? {role:profile.role,company_id:profile.company_id,
            role_version:profile.role_version,permissions_override:profile.permissions_override,...hooks.staleFields} : {})},
          control:{enabled:true},project:scope.site,plan:'p',uri:selection.uri,uploaded_at:'t',revision_number:null,
          enabled:false,candidates:[candidate],prepared,
          review:{asset:'a',page:1,memory:{version:0,revisions:[]},examples:[],references:[]}},
      })};
    },
  };
  const auth={async getUser(token){
    hooks.token=token;
    return {data:{user:{id:actor}},error:hooks.invalid?{}:null};
  }};
  const verifyExternalFence=async proof=>({...proof,mediaWritersFenced:true,legacyRoutesFenced:true,ddlFenced:true,
    validUntil:Date.now()+60000,...hooks.drift});
  const options={db,pool,auth,pilot:{enabled:true,...scope,issuer},verifyExternalFence,loader};
  return {sql,events,hooks,read,options,authority:createPlanAuthority(options),writer:createAuthorizedPlanWriter(options)};
}

test('disabled scope, unsigned session hints, inactive sessions and drift fail before authorization',async t=>{
  const x=setup(t);
  assert.throws(()=>createPlanAuthority({...x.options,pilot:{...x.options.pilot,enabled:false}}),/DISABLED/);
  assert.throws(()=>createPlanAuthority({...x.options,verifyExternalFence:null}),/DISABLED/);
  await assert.rejects(x.writer.publishSite(org,'elsewhere'),/SCOPE/);
  await assert.rejects(x.authority.authorizeEdit(session(),{...edit,site:'elsewhere'}),/SCOPE/);
  for(const invalid of [{actor,sessionId},session({session_id:undefined}),session({sub:userId}),session({aud:'anon'}),
    session({role:'service_role'}),session({iss:'https://other.invalid/auth/v1'}),session({exp:1})]) {
    await assert.rejects(x.authority.authorizeEdit(invalid,edit),/SESSION|FORBIDDEN/);
  }
  x.hooks.invalid=true;
  await assert.rejects(x.authority.authorizeEdit(session(),edit),/SESSION/);
  x.hooks.invalid=false;
  for(const drift of [{mediaWritersFenced:false},{legacyRoutesFenced:false},{ddlFenced:false},
    {site:'other'},{validUntil:1},{nonce:'wrong'}]) {
    x.hooks.drift=drift;
    await assert.rejects(x.authority.authorizeEdit(session(),edit),/FENCE/);
  }
  assert.deepEqual(x.events,[]);
  x.hooks.drift={};
  x.hooks.revokedSession=true;
  await assert.rejects(x.authority.authorizeEdit(session(),edit),/SESSION/);
  assert.deepEqual(x.events.slice(-2),['ROLLBACK','discard']);
});

test('each mutation needs its own permission, authenticated plan visibility and server-bound identity',async t=>{
  const x=setup(t);
  for(const [kind,permission] of [['edit','canEdit'],['status','canEdit'],['delete','canDelete'],['create','canCreate']]) {
    const s=session();
    const method='authorize'+kind[0].toUpperCase()+kind.slice(1);
    const input={...edit,kind,plan:'p'};
    const result=await x.authority[method](s,input);
    assert.equal(x.hooks.token,s.token);
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(x.hooks.permission,[org,scope.site,actor,permission,kind==='edit',kind==='create'?'p':null,'issue']);
    assert.equal(result.actor,actor);
    assert.equal(result.actorName,'Test');
    assert.equal(result.sessionId,sessionId);
    assert.equal(result.plan,kind==='create'?'p':undefined);
    assert.equal(result.allowed,true);
  }
  x.hooks.hidden=true;
  await assert.rejects(x.authority.authorizeEdit(session(),edit),/FORBIDDEN/);
});

test('the exact admin RPC executes behind the D1 block and republishing omits the revoked member',async t=>{
  const x=setup(t);
  await x.writer.publishSite(org,scope.site);
  assert.ok(await x.read(userId));
  const result=await x.writer.revokeMembership(session(),request);
  assert.deepEqual(result.result,{status:'revoked',roleVersion:7});
  assert.equal(result.refresh,'published');
  assert.equal(await x.read(userId),null);
  assert.ok(await x.read(actor));
  const again=await x.writer.revokeMembership(session(),request);
  assert.deepEqual(again,{result:{status:'already_revoked'},refresh:'unchanged'});
  assert.equal(x.events.filter(q=>q.includes('admin_revoke_membership')).length,1);
});

test('a stale version, wrong site, self-revocation or hidden membership cannot trigger the RPC',async t=>{
  const x=setup(t);
  await x.writer.publishSite(org,scope.site);
  await assert.rejects(x.writer.revokeMembership(session(),{...request,site:'other'}),/SCOPE/);
  await assert.rejects(x.writer.revokeMembership(session(),{...request,userId:actor}),/FORBIDDEN/);
  const old=await x.writer.revokeMembership(session(),{...request,roleVersion:5});
  assert.equal(old.result.status,'version_conflict');
  x.hooks.hidden=true;
  await assert.rejects(x.writer.revokeMembership(session(),request),/FORBIDDEN/);
  assert.ok(await x.read(userId));
  x.hooks.hidden=false;
  x.hooks.concurrent=true;
  const pending=await x.writer.revokeMembership(session(),request);
  assert.equal(pending.result.status,'version_conflict');
  assert.ok(!x.events.some(q=>q.includes('admin_revoke_membership')));
});

test('a wrong tenant receipt or lost commit leaves D1 blocked',async t=>{
  for(const mode of ['foreign','unknown']) {
    const x=setup(t);
    await x.writer.publishSite(org,scope.site);
    x.hooks[mode]=true;
    await assert.rejects(x.writer.revokeMembership(session(),request),/REVOKE_SCOPE|LOST/);
    assert.deepEqual(x.events.slice(-2),['ROLLBACK','discard']);
    assert.equal(await x.read(userId),null);
    assert.equal(await x.read(actor),null);
    await assert.rejects(x.writer.publishSite(org,scope.site),/BUSY/);
  }
});

test('the existing RPC can refuse a change; stale grants never reactivate after a successful revocation',async t=>{
  const x=setup(t);
  await x.writer.publishSite(org,scope.site);
  x.hooks.refused=true;
  const rejected=await x.writer.revokeMembership(session(),request);
  assert.equal(rejected.result.status,'forbidden');
  assert.ok(await x.read(userId));
  x.hooks.refused=false;
  x.hooks.stale=true;
  const changed=await x.writer.revokeMembership(session(),request);
  assert.equal(changed.result.status,'revoked');
  assert.equal(changed.refresh,'pending');
  assert.equal(await x.read(userId),null);
  assert.equal(await x.read(actor),null);
});

const change={...request,role:'chef_equipe',companyId:null,permissionsOverride:{canMovePins:false,canEdit:true}};

test('a membership change is verified twice, the exact policy is republished and retries are idempotent',async t=>{
  const x=setup(t);
  await x.writer.publishSite(org,scope.site);
  x.hooks.companyId='co1';
  const data={...change,companyId:'co1'};
  const body=structuredClone(data);
  const pending=x.writer.updateMembership(session(),body);
  body.permissionsOverride.canMovePins=true;
  const result=await pending;
  assert.equal(x.hooks.targets,2);
  assert.deepEqual(result.result,{status:'updated',roleVersion:7});
  assert.equal(result.refresh,'published');
  const {authority}=(await x.read(userId)).service;
  assert.equal(authority.role,data.role);
  assert.deepEqual(authority.permissions_override,data.permissionsOverride);
  const replay=await x.writer.updateMembership(session(),data);
  assert.deepEqual(replay,{result:{status:'already_updated'},refresh:'unchanged'});
  const conflict=await x.writer.updateMembership(session(),{...data,permissionsOverride:{}});
  assert.equal(conflict.result.status,'version_conflict');
  assert.equal(x.events.filter(q=>q.includes('admin_update_membership')).length,1);
});

test('reject invalid tenant roles, permissions, company, session scope and concurrent version changes',async t=>{
  const x=setup(t);
  await x.writer.publishSite(org,scope.site);
  for(const field of [{role:'super_admin'},{role:'manager'},{companyId:undefined},{companyId:''},
    {roleVersion:-1},{roleVersion:1.5},{site:'other'},{userId:actor},{org:actor},{is_primary:true},
    ...[null,undefined,[],Object.create({canMovePins:true}),{canEdit:1},{canMovePins:'true'},
      {canManageUsers:true},{is_platform_admin:true}].map(permissionsOverride=>({permissionsOverride}))]) {
    await assert.rejects(x.writer.updateMembership(session(),{...change,...field}),/MEMBERSHIP|SCOPE|FORBIDDEN/);
  }
  assert.equal(x.hooks.targets,undefined);
  x.hooks.hidden=true;
  await assert.rejects(x.writer.updateMembership(session(),change),/FORBIDDEN/);
  x.hooks.hidden=false;
  x.hooks.concurrent=true;
  const pending=await x.writer.updateMembership(session(),change);
  assert.equal(pending.result.status,'version_conflict');
  assert.equal(x.hooks.targets,3);
  assert.ok(!x.events.some(q=>q.includes('admin_update_membership')));
});

test('the admin RPC may refuse updates and a lost commit never restores old grants',async t=>{
  const x=setup(t);
  await x.writer.publishSite(org,scope.site);
  x.hooks.refused=true;
  const rejected=await x.writer.updateMembership(session(),change);
  assert.equal(rejected.result.status,'forbidden');
  assert.equal((await x.read(userId)).service.authority.role,'admin');
  x.hooks.refused=false;
  x.hooks.unknown=true;
  await assert.rejects(x.writer.updateMembership(session(),change),/LOST/);
  assert.equal(await x.read(userId),null);
  assert.equal(await x.read(actor),null);
});

test('every field of the membership RPC receipt must match or the transaction rolls back',async t=>{
  for(const invalid of [{user_id:actor},{organization_id:actor},{status:'revoked'},{role:'admin'},
    {company_id:'co2'},{permissions_override:{}},{role_version:8}]) {
    const x=setup(t);
    await x.writer.publishSite(org,scope.site);
    x.hooks.receipt=invalid;
    await assert.rejects(x.writer.updateMembership(session(),change),/UPDATE_SCOPE/);
    assert.deepEqual(x.events.slice(-2),['ROLLBACK','discard']);
    assert.equal(await x.read(userId),null);
    assert.equal(await x.read(actor),null);
  }
});

test('a stale role, company, permissions or version in the next export leaves access blocked',async t=>{
  for(const fields of [{role:'admin'},{company_id:'co2'},{permissions_override:{}},{role_version:6}]) {
    const x=setup(t);
    await x.writer.publishSite(org,scope.site);
    x.hooks.staleFields=fields;
    const updated=await x.writer.updateMembership(session(),change);
    assert.equal(updated.result.status,'updated');
    assert.equal(updated.refresh,'pending');
    assert.equal(await x.read(userId),null);
    assert.equal(await x.read(actor),null);
  }
});

test('a downgrade to roles without the full reader removes the grant, including on stale export',async t=>{
  for(const role of ['magasinier','observateur','sous_traitant']) for(const stale of [false,true]) {
    const x=setup(t);
    await x.writer.publishSite(org,scope.site);
    x.hooks.stale=stale;
    const result=await x.writer.updateMembership(session(),{...change,role});
    assert.equal(result.result.status,'updated');
    assert.equal(result.refresh,stale?'pending':'published');
    assert.equal(await x.read(userId),null);
    assert.equal(!!(await x.read(actor)),!stale);
  }
});

test('account revocation retains the enrolled generation when it republishes',async t=>{
  const {sql,writer,options,read}=setup(t);
  const {gen}=await writer.publishSite(org,scope.site);
  for(const name of ['journal','d1-sheet','d1-lock'])
    sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  sql.prepare(`insert into bt_plan_writers(nonce,org,site,operation,d1_baseline,d1_seed)
    values(?,?,?,'mutate',?,1)`).run('1'.repeat(32),org,scope.site,gen);
  sql.exec("update bt_plan_writers set status='released' where d1_seed=1");
  const owner=createAuthorizedPlanWriter({...options,loader:{...options.loader,d1Baseline:gen}});
  await owner.publishSite(org,scope.site);
  assert.ok(await read(userId));
  const result=await owner.revokeMembership(session(),request);
  assert.equal(result.result.status,'revoked');
  assert.equal(result.refresh,'published');
  assert.equal(await read(userId),null);
  assert.ok(await read(actor));
  await assert.rejects(writer.publishSite(org,scope.site),/writer source/);
  assert.ok(await read(actor));
});
