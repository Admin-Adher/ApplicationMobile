// Server-only publication adapter. Use a dedicated primary connection with
// explicit access to the site inventory and server_plan_read_v2. It must be
// able to SET LOCAL ROLE authenticated. Never grant the service RPC to that
// role. The coordinator and the SQL guards retain exclusive ownership.
import { authenticated,identifyPlanSession } from './plan-authority-v3.mjs';
import { readMobileSnapshots } from './plan-sync-export-v3.mjs';
import { isDeepStrictEqual as same } from 'node:util';

const uuid=x=>typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const text=x=>typeof x==='string' && x.length>0;
const live=x=>Number.isSafeInteger(x) && x>Date.now();
const check=(ok,code)=>{if(!ok) throw Error(code);};

const claimSql=`select w.nonce, g.gen
  from bt_plan_writers w
  left join bt_plan_reservations r on r.nonce=w.nonce
  left join bt_generations g on g.gen=r.gen and g.org=w.org and g.site=w.site and g.state='staging'
  where w.org=? and w.site=? and w.nonce=? and w.operation='publish' and w.status='held'
    and (r.nonce is null or g.gen is not null)`;
const sheets=`with sheets as materialized (
  select p.id,p.name,p.building,p.level,p.revision_code,p.revision_number,p.file_type,p.uri,p.uploaded_at
  from public.site_plans p
  where p.organization_id=$1 and p.chantier_id=$2 and p.deleted_at is null and p.file_deleted_at is null
    and p.replaced_by_plan_id is null and p.is_latest_revision is not false and p.file_type in ('pdf','image')
  order by p.id limit 501
)`;
const headerSql=sheets+`
  select s.name,ip.ai_enabled as ai,(select count(*)::int from sheets) as plans,
    (select count(*)::int from public.reserves i join sheets p on p.id=i.plan_id
      where i.organization_id=$1 and i.chantier_id=$2 and i.deleted_at is null and i.archived_at is null) as pins
  from public.chantiers s join public.inspection_projects ip on ip.organization_id=s.organization_id
    and ip.chantier_id=s.id and ip.enabled is true
  where s.organization_id=$1 and s.id=$2 and s.deleted_at is null`;
// Derive the full inventory independently of the visible-to-user RPC.
// A sheet without its current private manifest or unique registry link
// cannot disappear silently: the independent header still counts that row.
const catalogSql=sheets+`
  select to_jsonb(p)-'uri'-'uploaded_at' as meta,
    jsonb_build_object('id',p.id,'uri',p.uri,'uploaded_at',p.uploaded_at,
      'revision_number',p.revision_number) as selection,
    jsonb_build_object('asset_id',m.id,'organization_id',m.organization_id,'provider',m.provider,
      'bucket',m.bucket,'object_key',m.object_key,'status',m.status,'legacy_url',m.legacy_url,
      'resource_type','site_plans','resource_id',p.id) as candidate,
    jsonb_build_object('etag',j.etag,'version',2,'assetId',j.asset,'manifest',j.r2_manifest) as prepared,
    coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from (
      select i.id,i.title,i.status,i.kind,i.plan_id,i.plan_number,i.plan_x,i.plan_y
      from public.reserves i where i.organization_id=$1 and i.chantier_id=$2
        and i.plan_id=p.id and i.deleted_at is null and i.archived_at is null
      order by i.id limit 501
    ) r),'[]'::jsonb) as pins
  from sheets p
  join private.plan_preparation_sources s on s.org=$1 and s.site=$2 and s.plan=p.id
  join private.plan_preparation j
    on (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source)
  join public.tenant_media_objects m on m.id=s.asset and m.organization_id=s.org
  where m.provider='r2' and m.status in ('ready','legacy') and m.deleted_at is null
    and j.version=1 and j.payload is not null and j.r2_manifest is not null
    and j.source->>'ref'=p.uri and j.source->>'key'=m.object_key
  order by p.id`;
const serviceSql=`select p.id,public.server_plan_read_v2($1::uuid,$2,p.id,1,false) as opened,
    public.server_plan_read_v2($1::uuid,$2,p.id,1,true) as compared
  from unnest($3::text[]) with ordinality as p(id,ord) order by p.ord`;
const visibleSql=`select p.id,public.plan_open_visible($2,p.id) as opened,
    public.plan_compare_visible($2,p.id) as compared
  from unnest($3::text[]) with ordinality as p(id,ord)
  where auth.uid()=$1::uuid and public.auth_user_org()=$4::uuid order by p.ord`;

async function onPrimary(pool,{org,site},fn) {
  const conn=await pool.connect();
  let destroy=false;
  try {
    // The guard takes FOR SHARE on the registry, so a PostgreSQL READ ONLY
    // transaction would reject its lock. No DML is sent by this adapter.
    await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await conn.query("SET LOCAL lock_timeout='3s'");
    const {rows}=await conn.query('select private.plan_v3_authority_locked($1,$2) as locked',[org,site]);
    check(rows.length===1 && rows[0].locked===true,'FENCE');
    const data=await fn(conn);
    check((await conn.query('COMMIT'))?.command==='COMMIT','COMMIT_UNKNOWN');
    return data;
  } catch(error) {
    destroy=true;
    try {await conn.query('ROLLBACK');} catch { /* discard the connection */ }
    throw error;
  } finally {conn.release(destroy);}
}
async function header(conn,org,site) {
  const {rows}=await conn.query(headerSql,[org,site]);
  const x=rows[0];
  check(rows.length===1 && text(x.name) && typeof x.ai==='boolean' && Number.isInteger(x.plans) &&
    x.plans>0 && x.plans<=500 && Number.isInteger(x.pins) && x.pins>=0 && x.pins<=500*x.plans,'HEADER');
  return {siteName:x.name,ai:x.ai,expectedPlans:x.plans,expectedPins:x.pins};
}
async function checkPrincipal(conn,{org,site},{actor,sessionId,expires}) {
  const {rows}=await conn.query('select private.plan_v3_actor_live($1,$2,$3,$4) as live',
    [org,site,actor,sessionId]);
  check(rows.length===1 && rows[0].live===true && live(expires),'SESSION');
}

// sessionsForSite is the operator-approved roster for this pilot. It must
// omit revoked users and supply current bearer sessions in memory only.
// verifyAsset must check the private R2 object and every prepared part
// against the expected identity, ETag, size and digest under the same fence.
export function createPlanLoader({db,pool,auth,pilot,sessionsForSite,verifyAsset,ttlMs=300000}) {
  const {org,site,issuer,enabled}=pilot??{};
  const syncLists=pilot?.syncLists===true;
  check(enabled===true && uuid(org) && text(site) && site!=='*' && site.length<=255 && site.trim()===site &&
    typeof issuer==='string' && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/auth\/v1$/.test(issuer) &&
    typeof db?.withSession==='function' && typeof pool?.connect==='function' && typeof auth?.getUser==='function' &&
    typeof sessionsForSite==='function' && typeof verifyAsset==='function' &&
    Number.isSafeInteger(ttlMs) && ttlMs>0,'DISABLED');
  const scope=Object.freeze({org,site});
  const leases=new WeakMap();
  let reservation;
  async function owned(c,stage) {
    check(c?.org===org && c.site===site && c.operation==='publish' &&
      typeof c.nonce==='string' && /^[a-f0-9]{32}$/.test(c.nonce),'SCOPE');
    const row=await db.withSession('first-primary').prepare(claimSql).bind(org,site,c.nonce).first();
    check(row?.nonce===c.nonce && (stage ? text(row.gen) && live(c.validUntil) : row.gen===null),'FENCE');
    return row.gen;
  }
  async function describeSite(claim) {
    await owned(claim,false);
    const data=await onPrimary(pool,scope,conn=>header(conn,org,site));
    await owned(claim,false);
    const binding=Object.freeze({...data,validUntil:Date.now()+ttlMs});
    reservation={nonce:claim.nonce,binding};
    return binding;
  }
  async function exportSite(lease) {
    const gen=await owned(lease,true);
    const current=reservation;
    check(current && current.nonce===lease.nonce && !leases.has(lease) &&
      Object.entries(current.binding).every(([key,v])=>lease[key]===v),'LEASE');
    reservation=undefined;
    const identities=new Map();
    const roster=await sessionsForSite(Object.freeze({...scope,nonce:lease.nonce}));
    check(Array.isArray(roster) && roster.length>0,'ACTORS');
    for(const session of roster) {
      const identity=await identifyPlanSession(auth,session,issuer);
      check(!identities.has(identity.actor),'ACTORS');
      identities.set(identity.actor,identity);
    }
    const catalog=await onPrimary(pool,scope,async conn=>{
      const actual=await header(conn,org,site);
      check(same({...actual,validUntil:lease.validUntil},current.binding),'HEADER');
      for(const identity of identities.values()) await checkPrincipal(conn,scope,identity);
      return (await conn.query(catalogSql,[org,site])).rows;
    });
    check(catalog.length===lease.expectedPlans && catalog.every(r=>text(r.meta?.id) &&
      Array.isArray(r.pins) && r.pins.length<=500) &&
      catalog.reduce((n,r)=>n+r.pins.length,0)===lease.expectedPins,'INVENTORY');
    const ids=catalog.map(row=>row.meta.id);
    check(new Set(ids).size===ids.length,'INVENTORY');
    for(const {meta,candidate,prepared} of catalog) {
      check(candidate?.organization_id===org && candidate.resource_type==='site_plans' &&
        candidate.resource_id===meta.id && candidate.provider==='r2' && text(candidate.object_key) &&
        !/[?#]/.test(candidate.object_key) && prepared?.assetId===candidate.asset_id &&
        prepared?.manifest?.version===2 && text(prepared.etag),'ASSET');
      check(await verifyAsset(structuredClone({...scope,plan:meta.id,candidate,prepared}))===true,'ASSET');
    }
    check(await owned(lease,true)===gen,'FENCE');
    leases.set(lease,{gen,ids,identities});
    return {catalog,actors:[...identities.keys()],...(syncLists?{syncLists:true}:{})};
  }
  async function authenticate(lease,actor) {
    const state=leases.get(lease);
    const identity=state?.identities.get(actor);
    check(identity && live(identity.expires) && await owned(lease,true)===state.gen,'SESSION');
    const {gen,ids}=state;
    const validUntil=Math.min(identity.expires,lease.validUntil);
    const pages=new Map();
    const inspected=syncLists?new Set():undefined;
    let consumed=false;
    async function readSyncLists() {
      check(arguments.length===0 && syncLists && !consumed && inspected.size===ids.length*2 &&
        live(validUntil),'SYNC_LEASE');
      consumed=true;
      check(await owned(lease,true)===gen,'FENCE');
      const lists=await onPrimary(pool,scope,async conn=>{
        await checkPrincipal(conn,scope,identity);
        await authenticated(conn,identity);
        return readMobileSnapshots(conn,{actor,org,site});
      });
      check(await owned(lease,true)===gen && live(validUntil),'FENCE');
      return lists;
    }
    // Bound the memory used by each actor. Obtain both independent RPCs
    // under one primary snapshot, switching only to the authenticated role.
    async function batch(plan) {
      check(await owned(lease,true)===gen,'FENCE');
      const start=ids.indexOf(plan);
      check(start>=0,'SCOPE');
      const plans=ids.slice(start,start+8);
      const pairs=await onPrimary(pool,scope,async conn=>{
        await checkPrincipal(conn,scope,identity);
        const services=(await conn.query(serviceSql,[actor,site,plans])).rows;
        await authenticated(conn,identity);
        const visible=(await conn.query(visibleSql,[actor,site,plans,org])).rows;
        check(visible.length===plans.length && services.length===plans.length,'VISIBILITY');
        return plans.map((id,i)=>{
          const s=services[i],v=visible[i];
          check(s.id===id && v.id===id,'INVENTORY');
          return [id,['opened','compared'].map(mode=>{
            const service=s[mode],view=v[mode],a=service?.authority,c=service?.control;
            check(view?.actor===actor && view.org===org && view.site?.id===site &&
              view.plan?.id===id && a?.user_id===actor && a.organization_id===org &&
              a.membership_status==='active' && service.project===site && service.plan===id &&
              c?.enabled===true && c.photos_private===true && c.documents_private===true,'POLICY');
            return {visible:view,service};
          })];
        });
      });
      check(await owned(lease,true)===gen && live(validUntil),'FENCE');
      pages.clear();
      for(const pair of pairs) pages.set(...pair);
    }
    await batch(ids[0]);
    return Object.freeze({actor,validUntil,...(syncLists?{readSyncLists}:{}),async readV2(plan,compare) {
      check(typeof compare==='boolean' && ids.includes(plan) && live(validUntil),'SCOPE');
      if(!pages.has(plan)) await batch(plan);
      const value=pages.get(plan)?.[Number(compare)];
      check(value && live(validUntil),'SESSION');
      inspected?.add(plan+':'+Number(compare));
      return structuredClone(value);
    }});
  }
  return Object.freeze({describeSite,exportSite,authenticate});
}
