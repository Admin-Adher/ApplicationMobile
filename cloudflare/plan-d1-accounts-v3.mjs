// Server-only account directory. The projection connection only executes a
// scoped function. The legacy RLS connection has a separate role contract.
// Neither mode needs direct access to project or document tables.
import {authenticated, identifyPlanSession} from './plan-authority-v3.mjs';

const uuid=x=>typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const text=x=>typeof x==='string' && x.length>0 && x.length<=255 && x.trim()===x &&
  x.isWellFormed() && !/[\x00-\x1f\x7f]/.test(x);
const object=x=>!!x && typeof x==='object' && Object.getPrototypeOf(x)===Object.prototype;
const roles=['admin','conducteur','chef_equipe'];
const flags=['canCreate','canEdit','canMovePins','canDelete','canEditOwn','canEditChantier','canExport'];
function check(ok,message='FORBIDDEN') { if(!ok) throw Error(message); }

// Do not use the former plan_v3_actor_live gate here. Its policy check
// traverses the old data plane. Only a live primary can confirm revocation.
const sessionSql=`select u.id as actor, s.id as session_id,
    floor(extract(epoch from s.not_after)*1000)::bigint as not_after_ms
  from auth.users u join auth.sessions s on s.user_id=u.id
  where u.id=$1::uuid and s.id=$2::uuid and u.role='authenticated'
    and u.confirmed_at is not null and u.deleted_at is null and u.is_anonymous is false
    and (u.banned_until is null or u.banned_until<=clock_timestamp())
    and (s.not_after is null or s.not_after>clock_timestamp())
    and not pg_catalog.pg_is_in_recovery() and current_setting('transaction_read_only')='on'`;

// As the verified user, read exactly its own active membership. Reject
// ambiguous cross-tenant choices, support identities and stale profile
// projections. The public permission function owns defaults and overrides.
// Only the fixed flags above are interpolated, never values from a request.
const accountSql=`select m.user_id as actor,m.organization_id as org,p.name as actor_name,
    m.role,m.company_id,m.role_version,m.permissions_override,
    jsonb_build_object(${flags.map(k=>`'${k}',public.auth_user_has_permission('${k}')`).join(',')}) as permissions
  from public.organization_memberships m
  join public.profiles p on p.id=m.user_id and p.organization_id=m.organization_id
  where current_user='authenticated' and auth.uid()=$1::uuid and m.user_id=auth.uid()
    and pg_catalog.row_security_active('public.organization_memberships'::regclass)
    and pg_catalog.row_security_active('public.profiles'::regclass)
    and m.organization_id=$2::uuid and public.auth_user_org()=m.organization_id
    and m.status='active' and m.role in ('admin','conducteur','chef_equipe')
    and public.auth_user_role()=m.role and p.role=m.role
    and p.company_id is not distinct from m.company_id
    and coalesce(p.permissions_override,'{}'::jsonb)=m.permissions_override
    and not exists (
      select from public.organization_memberships x
      where x.user_id=m.user_id and x.status='active' and x.organization_id<>m.organization_id
        and (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
          or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at))
    )`;

function number(x) {
  check((typeof x==='string' || typeof x==='number') && /^[1-9]\d*$/.test(String(x)) &&
    Number.isSafeInteger(Number(x)));
  return Number(x);
}

// An execute-only connection must never retry by assuming an app role.
export async function readProjectedAccount(conn,{org,site,baseline},{actor,sessionId}){
  check(uuid(org)&&uuid(baseline)&&text(site)&&site!=='*'&&uuid(actor)&&uuid(sessionId));
  const {rows}=await conn.query(
    'select * from plan_v3_live.plan_v3_live_account($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid)',
    [org,site,baseline,actor,sessionId]);
  const row=rows[0];
  check(rows.length===1&&row?.actor===actor&&row.org===org&&row.site===site&&
    row.baseline===baseline&&row.session_id===sessionId&&
    number(row.not_after_ms)>Date.now(),'SESSION');
  return row;
}

export function principal(row,identity,org,site,expires) {
  check(row?.actor===identity.actor && row.org===org && roles.includes(row.role) && text(row.actor_name));
  check(row.company_id===null || text(row.company_id));
  const {permissions,permissions_override:overrides}=row;
  check(object(overrides) && Object.entries(overrides).every(([k,v])=>
    /^can[A-Z][A-Za-z0-9]{0,62}$/.test(k) && typeof v==='boolean'));
  check(object(permissions) && Object.keys(permissions).length===flags.length &&
    flags.every(k=>Object.hasOwn(permissions,k) && typeof permissions[k]==='boolean' &&
      (!Object.hasOwn(overrides,k) || permissions[k]===overrides[k])));
  return Object.freeze({...identity,expires,org,site,actorName:row.actor_name,role:row.role,
    roleVersion:number(row.role_version),companyId:row.company_id,
    permissionsOverride:Object.freeze({...overrides}),permissions:Object.freeze({...permissions})});
}

// Resolve afresh at admission and again before committing a D1 claim.
// This is account evidence only. D1 must still bind the actor to this
// generation, site, company, exact operation and plan or reservation.
export function createAccountDirectory({pool,auth,pilot}={}) {
  const {org,site,issuer,enabled,accountMode,baseline}=pilot??{};
  check(accountMode===undefined||accountMode==='projection-v1'&&uuid(baseline),'DISABLED');
  check(enabled===true && uuid(org) && text(site) && site!=='*' &&
    typeof issuer==='string' && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/auth\/v1$/.test(issuer) &&
    typeof pool?.connect==='function' && typeof auth?.getUser==='function','DISABLED');
  async function resolve(session) {
    check(object(session) && Object.keys(session).length===1 && Object.hasOwn(session,'token'),'SESSION');
    const identity=await identifyPlanSession(auth,session,issuer);
    const {actor,sessionId}=identity;
    const conn=await pool.connect();
    let discard=true;
    try {
      await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await conn.query("SET LOCAL statement_timeout='5s'");
      const live=accountMode==='projection-v1'
        ?{rows:[await readProjectedAccount(conn,{org,site,baseline},identity)]}
        :await conn.query(sessionSql,[actor,sessionId]);
      const login=live.rows[0];
      check(live.rows.length===1 && login?.actor===actor && login.session_id===sessionId,'SESSION');
      const expires=login.not_after_ms===null ? identity.expires :
        Math.min(identity.expires,number(login.not_after_ms));
      check(expires>Date.now(),'SESSION');
      if(accountMode===undefined)await authenticated(conn,identity);
      const {rows}=accountMode==='projection-v1'?live:await conn.query(accountSql,[actor,org]);
      check(rows.length===1);
      const result=principal(rows[0],identity,org,site,expires);
      check((await conn.query('COMMIT'))?.command==='COMMIT','COMMIT_UNKNOWN');
      discard=false;
      check(expires>Date.now(),'SESSION');
      return result;
    } catch(error) {
      if(discard) try { await conn.query('ROLLBACK'); } catch { /* discard below */ }
      throw error;
    } finally { conn.release(discard); }
  }
  return Object.freeze({resolve});
}
