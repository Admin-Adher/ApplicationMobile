// Trusted bootstrap only. No public routes, runtime secrets or request-defined
// providers. Use a dedicated pool, the project's Supabase Auth client, and a
// live server-side interlock covering every independent media writer.
import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual as same } from 'node:util';
import { createPlanPostgresSource,createPlanPostgresWriter } from './plan-postgres-v3.mjs';
import { createPlanCoordinator } from './plan-coordinator-v3.mjs';

const uuid=x=>typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const id=x=>typeof x==='string' && x.length && x.length<=255 && x.trim()===x &&
  x.isWellFormed() && !/[\x00-\x1f\x7f]/.test(x);
const live=ms=>Number.isSafeInteger(ms) && ms>Date.now();
function check(ok,code='FORBIDDEN') { if(!ok) throw Error(code); }

// Never accept a decoded token, session ID or user from the application.
// Auth verifies the exact JWT first. A signed identity is insufficient by
// itself: the primary must also attest to that same user and live session.
export async function identifyPlanSession(auth,session,issuer) {
  const token=session?.token;
  check(typeof token==='string' && token.length<=16384 &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token));
  let response,claims;
  try {
    response=await auth.getUser(token);
    const bytes=Buffer.from(token.split('.')[1],'base64url');
    claims=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } catch {throw Error('SESSION');}
  const user=response?.data?.user;
  check(!response?.error && uuid(user?.id) && user.id===claims?.sub && user.is_anonymous!==true &&
    claims.iss===issuer && claims.aud==='authenticated' && claims.role==='authenticated' &&
    claims.is_anonymous!==true && uuid(claims.session_id) && Number.isSafeInteger(claims.exp) &&
    live(claims.exp*1000) && (claims.nbf===undefined ||
      (Number.isSafeInteger(claims.nbf) && claims.nbf*1000<=Date.now())),'SESSION');
  return Object.freeze({actor:user.id,sessionId:claims.session_id,expires:claims.exp*1000});
}

async function transaction(pool,work) {
  const conn=await pool.connect();
  let destroy=false;
  try {
    await conn.query('BEGIN');
    await conn.query("SET LOCAL lock_timeout='3s'");
    const data=await work(conn);
    const end=await conn.query('COMMIT');
    check(end?.command==='COMMIT','COMMIT_UNKNOWN');
    return data;
  } catch(error) {
    destroy=true;
    try {await conn.query('ROLLBACK');} catch { /* discard connection */ }
    throw error;
  } finally {conn.release(destroy);}
}
async function verified(conn,{org,site},{actor,sessionId,expires}) {
  const result=await conn.query('select private.plan_v3_actor_live($1,$2,$3,$4) as live',
    [org,site,actor,sessionId]);
  check(result.rows.length===1 && result.rows[0].live===true && live(expires),'SESSION');
}
async function authenticated(conn,{actor,sessionId}) {
  await conn.query('SET LOCAL ROLE authenticated');
  await conn.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
    [actor,JSON.stringify({sub:actor,role:'authenticated',session_id:sessionId})]);
}

// Both visibility and the effective permission are evaluated after SET ROLE.
// Do not use the client-supplied plan to infer the owner of an existing pin.
const accessSql=`select me.name as actor_name
  from public.profiles me join public.chantiers c on c.organization_id=me.organization_id
  join public.site_plans p on p.organization_id=c.organization_id and p.chantier_id=c.id
  where me.id=auth.uid() and me.id=$3 and c.organization_id=$1 and c.id=$2
    and public.auth_user_org()=$1 and c.deleted_at is null
    and p.deleted_at is null and p.file_deleted_at is null
    and public.auth_user_has_permission($4::text)
    and (not $5::boolean or public.auth_user_has_permission('canMovePins'))
    and (case when $6::text is not null then p.id=$6 else exists (
      select 1 from public.reserves r where r.organization_id=c.organization_id
        and r.chantier_id=c.id and r.id=$7 and r.plan_id=p.id
    ) end)`;

const tenantRoles=['admin','conducteur','chef_equipe','magasinier','observateur','sous_traitant'];
const readerRoles=['admin','conducteur','chef_equipe'];
const permissionKeys=new Set([
  'canCreate','canEdit','canEditOwn','canDelete','canExport','canManageTeams','canViewTeams',
  'canUpdateAttendance','canMovePins','canEditChantier','canViewInventory','canRecordInventory',
  'canManageInventoryProducts','canAdjustInventory','canExportInventory',
]);

// As in AuthContext, this is a full replacement. Missing companyId or
// permissionsOverride must never silently clear the user's current settings.
function membershipChange(input) {
  const {role,companyId,permissionsOverride:p}=input??{};
  check(tenantRoles.includes(role) && (companyId===null || id(companyId)) &&
    p && Object.getPrototypeOf(p)===Object.prototype,'MEMBERSHIP');
  const entries=Object.entries(p);
  check(entries.every(([key,value])=>permissionKeys.has(key) && typeof value==='boolean'),'MEMBERSHIP');
  return Object.freeze({role,companyId,permissionsOverride:Object.freeze(Object.fromEntries(entries))});
}
function matchesPolicy(member,change) {
  return member?.role===change.role && member.company_id===change.companyId &&
    same(member.permissions_override,change.permissionsOverride);
}

// Both membership RPCs select the tenant internally. A platform admin
// would otherwise select that user's primary membership in another tenant.
// Reject ambiguous cross-tenant cases before invocation and verify the actual
// RPC return in the same transaction before allowing it to commit.
const targetSql=`select t.role_version,t.status,t.role,t.company_id,t.permissions_override
  from public.organization_memberships t
  where auth.uid()=$3 and t.organization_id=$1 and t.user_id=$2 and t.user_id<>auth.uid()
    and public.auth_user_org()=$1
    and exists (select 1 from public.chantiers s where s.organization_id=$1 and s.id=$4 and s.deleted_at is null)
    and ($5::text is null or exists (select 1 from public.companies c where c.organization_id=$1 and c.id=$5))
    and ((not public.auth_is_platform_admin() and public.auth_user_role()='admin')
      or (public.auth_is_platform_admin() and not exists (
      select 1 from public.organization_memberships other where other.user_id=t.user_id
      and other.organization_id<>t.organization_id and other.status='active'
    )))`;
function targetStatus(rows,version,change) {
  check(rows.length===1);
  const current=Number(rows[0].role_version);
  check(/^[0-9]+$/.test(String(rows[0].role_version)) && Number.isSafeInteger(current) && current>=0,'MEMBERSHIP');
  if(!change && rows[0].status==='revoked' && current===version+1) return 'already_revoked';
  if(change && rows[0].status==='active' && current===version+1 && matchesPolicy(rows[0],change)) return 'already_updated';
  return rows[0].status==='active' && current===version ? 'ready' : 'version_conflict';
}

function buildAuthority({pool,auth,pilot,verifyExternalFence}) {
  const {org,site,issuer,enabled}=pilot??{};
  check(enabled===true && uuid(org) && id(site) && site!=='*' &&
    typeof issuer==='string' && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/auth\/v1$/.test(issuer) &&
    typeof auth?.getUser==='function' && typeof pool?.connect==='function' &&
    typeof pool?.query==='function' && typeof verifyExternalFence==='function','DISABLED');
  const scope=Object.freeze({org,site});
  const scoped=x=>x?.org===org && x?.site===site;
  async function accessAndMediaFenced(claim) {
    if(!scoped(claim) || !['authorize','mutate','publish'].includes(claim.operation) ||
      typeof claim.nonce!=='string' || !/^[0-9a-f]{32}$/.test(claim.nonce)) return false;
    const {operation,nonce}=claim;
    const proof=await verifyExternalFence(Object.freeze({org,site,operation,nonce}));
    return scoped(proof) && proof.operation===operation && proof.nonce===nonce &&
      proof.mediaWritersFenced===true && proof.legacyRoutesFenced===true &&
      proof.ddlFenced===true && live(proof.validUntil);
  }
  async function validate(session,request) {
    check(scoped(request),'SCOPE');
    const identity=await identifyPlanSession(auth,session,issuer);
    check(await accessAndMediaFenced({...scope,operation:'authorize',nonce:randomBytes(16).toString('hex')}),'FENCE');
    return identity;
  }
  function decision(kind,permission) {
    return async (session,request)=>{
      check(request?.kind===kind && id(request.reserve) && (kind!=='create' || id(request.plan)),'SCOPE');
      const {reserve,plan,patch}=request;
      const moves=kind==='edit' && !!patch && ('plan_x' in patch || 'plan_y' in patch);
      const identity=await validate(session,request);
      const actorName=await transaction(pool,async conn=>{
        await verified(conn,scope,identity);
        await authenticated(conn,identity);
        const {rows}=await conn.query(accessSql,[org,site,identity.actor,permission,moves,kind==='create'?plan:null,reserve]);
        check(rows.length===1 && live(identity.expires));
        return rows[0].actor_name;
      });
      return Object.freeze({...scope,actor:identity.actor,sessionId:identity.sessionId,
        actorName,reserve,plan:kind==='create'?plan:undefined,allowed:true});
    };
  }
  const authority=Object.freeze({
    accessAndMediaFenced,authorizeCreate:decision('create','canCreate'),authorizeEdit:decision('edit','canEdit'),
    authorizeDelete:decision('delete','canDelete'),authorizeStatus:decision('status','canEdit'),
  });
  return {authority,scope,validate,scoped};
}

export function createPlanAuthority(options) {
  return buildAuthority(options).authority;
}

export function createAuthorizedPlanWriter({db,pool,auth,pilot,verifyExternalFence,loader}) {
  const {authority,scope,validate,scoped}=buildAuthority({pool,auth,pilot,verifyExternalFence});
  const {org,site}=scope;
  const source=createPlanPostgresSource({pool,authority,loader});
  const coordinator=createPlanCoordinator({db,source});
  const writer=createPlanPostgresWriter({db,pool,authority,loader});
  async function publishSite(organization,project) {
    check(scoped({org:organization,site:project}),'SCOPE');
    return writer.publishSite(org,site);
  }
  async function membership(session,input,change) {
    const {userId,roleVersion}=input??{};
    const keys=['userId','roleVersion','org','site'];
    if(change) keys.push('role','companyId','permissionsOverride');
    check(uuid(userId) && Number.isSafeInteger(roleVersion) && roleVersion>=0 &&
      roleVersion<Number.MAX_SAFE_INTEGER && Object.keys(input).every(k=>keys.includes(k)),'SCOPE');
    const identity=await validate(session,input);
    const {actor}=identity;
    check(userId!==actor);
    const target=async conn=>targetStatus((await conn.query(targetSql,
      [org,userId,actor,site,change?.companyId??null])).rows,roleVersion,change);
    const preflight=await transaction(pool,async conn=>{
      await verified(conn,scope,identity);
      await authenticated(conn,identity);
      return target(conn);
    });
    if(preflight!=='ready') return {result:{status:preflight},refresh:'unchanged'};
    const result=await coordinator.mutateSite(scope,async claim=>{
      const value=await transaction(pool,async conn=>{
        await verified(conn,scope,identity);
        const admission=await conn.query('select private.plan_v3_authority_admit($1,$2,$3) as nonce',
          [org,site,claim.nonce]);
        check(admission.rows.length===1 && admission.rows[0].nonce===claim.nonce,'RECEIPT');
        await authenticated(conn,identity);
        const state=await target(conn);
        if(state!=='ready') return {status:state};
        check(live(identity.expires),'SESSION');
        await conn.query('SAVEPOINT before_membership');
        try {
          if(change) {
            const {rows}=await conn.query(
              'select to_jsonb(public.admin_update_membership($1::uuid,$2::text,$3::text,$4::jsonb)) as member where auth.uid()=$5::uuid',
              [userId,change.role,change.companyId,JSON.stringify(change.permissionsOverride),actor]);
            const member=rows[0]?.member;
            check(rows.length===1 && member?.organization_id===org && member.user_id===userId &&
              member.status==='active' && member.role_version===roleVersion+1 && matchesPolicy(member,change),'UPDATE_SCOPE');
            return {status:'updated',roleVersion:member.role_version};
          }
          const {rows}=await conn.query(
            'select to_jsonb(public.admin_revoke_membership($1::uuid)) as member where auth.uid()=$2::uuid',[userId,actor]);
          const member=rows[0]?.member;
          check(rows.length===1 && member?.organization_id===org && member.user_id===userId &&
            member.status==='revoked' && member.is_primary===false && member.role_version===roleVersion+1,'REVOKE_SCOPE');
          return {status:'revoked',roleVersion:member.role_version};
        } catch(error) {
          if(!['42501','P0002','22023','23503'].includes(error?.code)) throw error;
          await conn.query('ROLLBACK TO SAVEPOINT before_membership');
          return {status:error.code==='42501'?'forbidden':error.code==='P0002'?'not_found':'invalid_payload'};
        }
      });
      return {committed:true,nonce:claim.nonce,value};
    });
    // Never publish the old authority after a downgrade, even if a stale
    // loader supplies matching but out-of-date data for every single sheet.
    const changed=['updated','already_updated'].includes(result.status);
    const exclude=['revoked','already_revoked'].includes(result.status) ||
      (changed && !readerRoles.includes(change.role));
    try {
      const strictLoader={
        d1Baseline:loader.d1Baseline,
        describeSite:claim=>loader.describeSite(claim),
        async authenticate(lease,id) {
          const reader=await loader.authenticate(lease,id);
          if(!changed || id!==userId) return reader;
          check(!exclude && reader.actor===userId,'STALE_GRANT');
          return {actor:reader.actor,validUntil:reader.validUntil,
            ...(reader.readSyncLists?{readSyncLists:()=>reader.readSyncLists()}:{}),async readV2(plan,compare) {
            const copy=structuredClone(await reader.readV2(plan,compare));
            const a=copy?.service?.authority;
            check(a?.user_id===userId && a.organization_id===org && a.membership_status==='active' &&
              a.role_version===roleVersion+1 && matchesPolicy(a,change),'STALE_GRANT');
            return copy;
          }};
        },
        async exportSite(lease) {
          const data=await loader.exportSite(lease);
          if(exclude) {
            check(Array.isArray(data?.actors) && !data.actors.includes(userId),'STALE_GRANT');
            return {...data,actors:[...data.actors]};
          }
          return data;
        },
      };
      const replacement=createPlanPostgresWriter({db,pool,authority,loader:strictLoader});
      const {gen}=await replacement.publishSite(org,site);
      return {result,refresh:'published',generation:gen};
    } catch { return {result,refresh:'pending'}; }
  }
  return Object.freeze({...writer,publishSite,
    revokeMembership:(session,input)=>membership(session,input,null),
    updateMembership:async(session,input)=>membership(session,input,membershipChange(input)),
  });
}

export {buildAuthority,transaction,verified,authenticated};
