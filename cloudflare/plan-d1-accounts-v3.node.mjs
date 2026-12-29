import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';

const actor='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const sessionId='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const org='11111111-1111-4111-8111-111111111111';
const site='drawing-site';
const issuer='https://test.invalid/auth/v1';
const pilot={enabled:true,org,site,issuer};
const flags={canCreate:true,canEdit:false,canDelete:false,canMovePins:true,
  canEditOwn:true,canEditChantier:false,canExport:false};
const source=()=>({actor,org,role:'chef_equipe',role_version:'3',company_id:'company-a',
  actor_name:'Test operator',permissions_override:{canEdit:false},permissions:{...flags}});
function token(patch={}) {
  const claims={sub:actor,session_id:sessionId,role:'authenticated',aud:'authenticated',
    iss:issuer,exp:Math.floor(Date.now()/1000)+300,...patch};
  return {token:'test.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.test'};
}

function setup(config=pilot) {
  const queries=[],released=[],users=[];
  const now=Date.now();
  const state={logins:[{actor,session_id:sessionId,not_after_ms:String(now+50_000)}],
    accounts:[source()],badCommit:false,invalidAuth:false};
  const auth={async getUser(value){
    users.push(value);
    return {data:{user:{id:actor,is_anonymous:state.invalidAuth}}};
  }};
  const pool={async connect(){return {
    async query(sql,args=[]) {
      queries.push([sql,args]);
      if(sql.includes('plan_v3_live.plan_v3_live_account'))return {rows:state.projection};
      if(sql.includes('from auth.users'))return {rows:state.logins};
      if(sql.includes('from public.organization_memberships'))return {rows:state.accounts};
      if(sql==='COMMIT')return {command:state.badCommit?'ROLLBACK':'COMMIT'};
      return {rows:[]};
    },
    release(destroy){released.push(destroy);},
  };}};
  return {now,state,queries,released,users,...createAccountDirectory({pool,auth,pilot:config})};
}

test('a scoped login can only query its own private projection, never fall back to SET ROLE',async()=>{
  const baseline='22222222-2222-4222-8222-222222222222';
  const config={...pilot,baseline,accountMode:'projection-v1'};
  const s=setup(config),row={...source(),...s.state.logins[0],baseline,site};
  s.state.projection=[row];
  const account=await s.resolve(token());
  assert.equal(account.actor,actor);
  assert.equal(account.expires,s.now+50000);
  assert.deepEqual(s.queries[2][1],[org,site,baseline,actor,sessionId]);
  for(const rows of [[],[row,row],...[{site:'other'},{baseline:org},{org:baseline},{session_id:actor},
    {actor:sessionId},{not_after_ms:null},{not_after_ms:Date.now()-1},{role:'sous_traitant'}].map(p=>[{...row,...p}])]){
    s.state.projection=rows;
    await assert.rejects(s.resolve(token()));
    assert.equal(s.released.at(-1),true);
  }
  assert.ok(s.queries.every(([sql])=>!/(auth\.|public\.|set role|set local role|set_config)/i.test(sql)));
  assert.throws(()=>setup({...config,accountMode:'unknown'}));
  assert.throws(()=>setup({...config,baseline:undefined}));
});

test('directory binds its pilot, signed identity and account-only RLS transaction',async()=>{
  const s=setup();
  const session=token();
  const account=await s.resolve(session);
  assert.deepEqual(account,{actor,sessionId,expires:s.now+50_000,actorName:'Test operator',
    org,site,role:'chef_equipe',roleVersion:3,companyId:'company-a',
    permissionsOverride:{canEdit:false},permissions:flags});
  assert.deepEqual(s.users,[session.token]);
  assert.deepEqual(s.released,[false]);
  assert.deepEqual(s.queries.map(([sql])=>sql.split(' ')[0]),['BEGIN','SET','select','SET','select','select','COMMIT']);
  assert.match(s.queries[0][0],/REPEATABLE READ READ ONLY/);
  const [sessionSql,login]=s.queries[2];
  assert.deepEqual(login,[actor,sessionId]);
  for(const sql of ['auth.users','auth.sessions','not pg_catalog.pg_is_in_recovery()',
      'u.confirmed_at is not null','u.deleted_at is null','u.is_anonymous is false','u.banned_until<=clock_timestamp()',
      's.not_after>clock_timestamp()'])assert.ok(sessionSql.includes(sql));
  assert.equal(s.queries[3][0],'SET LOCAL ROLE authenticated');
  assert.deepEqual(s.queries[4][1],[actor,JSON.stringify({sub:actor,role:'authenticated',session_id:sessionId})]);
  const [accountSql,args]=s.queries[5];
  assert.deepEqual(args,[actor,org]);
  for(const sql of ['public.profiles','public.organization_memberships','public.auth_user_org()',
    'public.auth_user_role()',"m.status='active'",'p.role=m.role','p.company_id is not distinct from m.company_id',
    'p.permissions_override','m.permissions_override','x.is_primary','row_security_active'])
    assert.ok(accountSql.includes(sql));
  for(const key of Object.keys(flags))assert.ok(accountSql.includes("public.auth_user_has_permission('"+key+"')"));
  const request=JSON.stringify(s.queries);
  assert.ok(!request.includes(session.token) && !request.includes(site));
  assert.doesNotMatch(request,/chantiers|companies|reserves|site_plans|plan_v3_|plan_progress|private\./i);
  s.state.accounts[0].permissions.canEdit=true;
  s.state.accounts[0].permissions_override.canEdit=true;
  assert.equal(account.permissions.canEdit,false);
  assert.equal(account.permissionsOverride.canEdit,false);
  assert.ok([account,account.permissions,account.permissionsOverride].every(Object.isFrozen));
});

test('each resolve rechecks the session, active membership, effective grants and company',async()=>{
  const s=setup();
  const session=token();
  const {actor:initial}=await s.resolve(session);
  s.state.accounts[0]={...source(),role:'conducteur',role_version:'4',company_id:null,
    permissions_override:{canExport:true},permissions:{...flags,canExport:true}};
  s.state.logins[0].not_after_ms=null;
  const changed=await s.resolve(session);
  assert.equal(initial,changed.actor);
  assert.equal(changed.roleVersion,4);
  assert.equal(changed.companyId,null);
  assert.equal(changed.permissions.canExport,true);
  assert.equal(changed.expires,JSON.parse(Buffer.from(session.token.split('.')[1],'base64url')).exp*1000);
  s.state.accounts=[];
  await assert.rejects(s.resolve(session),/FORBIDDEN/);
  s.state.logins=[];
  await assert.rejects(s.resolve(session),/SESSION/);
  assert.equal(s.users.length,4);
  assert.deepEqual(s.released,[false,false,true,true]);
});

test('disabled or wildcard directory and forged, expired or anonymous caller cannot read accounts',async()=>{
  const reject=()=>assert.fail('unexpected connection');
  const deps={pool:{connect:reject},auth:{getUser:reject}};
  for(const patch of [{enabled:false},{site:'*'},{site:' bad'},{org:'*'},{issuer:'http://test.invalid/auth/v1'}])
    assert.throws(()=>createAccountDirectory({...deps,pilot:{...pilot,...patch}}),/DISABLED/);
  const s=setup();
  for(const request of [null,{...token(),actor},{...token(),permissions:flags},{token:'invalid'},
    token({exp:1}),token({iss:'https://other.invalid/auth/v1'}),token({session_id:''}),token({sub:org})])
    await assert.rejects(s.resolve(request));
  s.state.invalidAuth=true;
  await assert.rejects(s.resolve(token()),/SESSION/);
  assert.deepEqual(s.queries,[]);
});

test('rejects missing, mismatched and expired logins before any authenticated profile query',async()=>{
  const login={actor,session_id:sessionId,not_after_ms:null};
  for(const logins of [[],[login,login],[{...login,actor:org}],[{...login,session_id:org}],
      [{...login,not_after_ms:'1000'}],[{...login,not_after_ms:'NaN'}]]){
    const s=setup();s.state.logins=logins;
    await assert.rejects(s.resolve(token()));
    assert.deepEqual(s.released,[true]);
    assert.equal(s.queries.at(-1)[0],'ROLLBACK');
    assert.ok(!s.queries.some(([sql])=>sql.includes('SET LOCAL ROLE')));
  }
});

test('malformed, incomplete or stale account evidence cannot confer any permission',async()=>{
  for(const patch of [{actor:org},{org:actor},{role:'observateur'},{role:'super_admin'},{actor_name:null},
    {company_id:'bad '},{company_id:undefined},{role_version:0},{role_version:'9007199254740992'},
    {role_version:'1e2'},{permissions_override:null},{permissions_override:{canEdit:'true'}},
    {permissions_override:{canEdit:true}},{permissions:{canCreate:true}},{permissions:{...flags,canExport:'true'}},
    {permissions:{...flags,canEdit:true}},{permissions:{...flags,canBypass:true}}]){
    const s=setup();
    s.state.accounts=[{...source(),...patch}];
    await assert.rejects(s.resolve(token()),/FORBIDDEN/);
    assert.deepEqual(s.released,[true]);
    assert.equal(s.queries.at(-1)[0],'ROLLBACK');
  }
  const duplicate=setup();
  duplicate.state.accounts.push(source());
  await assert.rejects(duplicate.resolve(token()),/FORBIDDEN/);
  const failed=setup();failed.state.badCommit=true;
  await assert.rejects(failed.resolve(token()),/COMMIT_UNKNOWN/);
  assert.deepEqual(failed.released,[true]);
});
