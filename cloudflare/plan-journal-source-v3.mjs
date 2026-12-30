import {progressViewFromSource} from './plan-journal-progress-v3.mjs';
// Private operator only. NO D1 source, client request, publication or write.
// Creation of an initial candidate is not an approval to enroll a checkpoint.
// The operator must keep the original snapshot frozen through independent
// manifest comparison, the handoff and enrollment. Never reuse this adapter
// to validate subsequent D1 mutations against an obsolete PostgreSQL copy.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {authenticated,identifyPlanSession} from './plan-authority-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {id,uuid,safeKey,ref} from './plan-photo-types-v3.mjs';
import {readMobileSnapshots,mobilePages} from './plan-sync-export-v3.mjs';
// Pure encoding only. No target database or payload is consulted.
import {previewDeferredCovers} from './plan-photo-deferred-v3.mjs';
import {d1Stamp} from './plan-d1-source-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_SOURCE_UNAVAILABLE');};
const check=v=>{if(!v)deny();};
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const live=v=>Number.isSafeInteger(v)&&v>Date.now();
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const binary=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
const byId=(a,b)=>binary(a.id,b.id);
const pinFields=['id','title','status','kind','plan_id','plan_number','plan_x','plan_y'];
const object=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const perms=v=>object(v)&&Object.entries(v).every(([k,x])=>/^can[A-Z][A-Za-z0-9]{0,62}$/.test(k)&&typeof x==='boolean');

// These statements must track the authorized Supabase publication loader.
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

const guardSql=`select private.plan_v3_authority_locked($1,$2) as locked
  from private.plan_v3_authority a join pg_catalog.pg_roles r on r.rolname=session_user
  where a.singleton and a.org=$1 and a.site=$2 and a.d1_baseline is null
    and current_user=session_user and current_setting('role')='none'
    and not pg_is_in_recovery() and current_setting('transaction_isolation')='repeatable read'
    and current_setting('session_replication_role')='origin'
    and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
    and not r.rolcreatedb and not r.rolreplication
    and r.rolname not in ('anon','service_role','postgres','authenticated','authenticator')
    and not has_function_privilege('authenticated','public.server_plan_read_v2(uuid,text,text,integer,boolean)','EXECUTE')`;
const accountSql=`select private.plan_v3_actor_live($1,$2,$3,$4) as live,
    m.role,m.role_version::text as version,m.company_id,m.permissions_override
  from public.organization_memberships m
  where m.organization_id=$1 and m.user_id=$3 and m.status='active'`;
const rlsSql=`select current_user='authenticated' and auth.uid()=$1::uuid
  and public.auth_user_org()=$2::uuid and public.auth_user_role()=$3
  and row_security_active('public.site_plans'::regclass)
  and row_security_active('public.reserves'::regclass)
  and row_security_active('public.chantiers'::regclass) as scoped`;
// The bind contains only reserve IDs from this user's exact RLS snapshot.
// Keep deleted, pending and historical links visible for reconciliation.
// Return only the private columns needed by the registry. Never join on a
// filename, reuse another tenant's object or silently drop a missing asset.
const photoSql=`with links as materialized (
  select l.organization_id,l.resource_type,l.resource_id,l.asset_id,l.slot
  from public.tenant_media_links l
  join public.reserves r on r.id=l.resource_id and r.organization_id=l.organization_id
  where r.organization_id=$1 and r.chantier_id=$2 and r.id=any($3::text[])
    and l.resource_type='reserves'
), assets as materialized (
  select a.id,a.organization_id,a.provider,a.bucket,a.object_key,a.status,a.deleted_at,a.legacy_url,a.actual_size,a.etag,a.content_type
  from public.tenant_media_objects a
  where a.organization_id=$1 and exists(select from links l where l.asset_id=a.id)
)
select coalesce((select jsonb_agg(a order by a.id) from assets a),'[]'::jsonb) assets,
       coalesce((select jsonb_agg(l order by l.resource_id,l.asset_id,l.slot) from links l),'[]'::jsonb) links`;

async function one(c,sql,args){
  const r=await c.query(sql,args);
  check(r.rows.length===1);
  return r.rows[0];
}
async function account(c,scope,identity,approved){
  const {actor,sessionId,expires}=identity;
  const r=await one(c,accountSql,[scope.org,scope.site,actor,sessionId]);
  check(r.live===true&&live(expires)&&live(approved.approvedUntil)&&r.role===approved.role&&
    r.version===String(approved.roleVersion)&&r.company_id===approved.companyId&&
    same(r.permissions_override,approved.permissionsOverride));
}
async function snapshot(pool,scope,fn){
  const c=await pool.connect();
  let destroy=true;
  try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await c.query("SET LOCAL lock_timeout='400ms'");
    await c.query("SET LOCAL statement_timeout='5s'");
    check((await one(c,guardSql,[scope.org,scope.site])).locked===true);
    const result=await fn(c);
    check((await c.query('COMMIT')).command==='COMMIT');
    destroy=false;
    return result;
  }catch{
    try{await c.query('ROLLBACK');}catch{}
    deny();
  }finally{c.release(destroy);}
}
function checkCatalog(scope,header,rows){
  check(id(header.name)&&typeof header.ai==='boolean'&&Number.isSafeInteger(header.plans)
    &&header.plans>0&&header.plans<=500&&header.plans===rows.length&&Number.isSafeInteger(header.pins));
  const inventory=new Map(),assets=new Set(),pins=new Set();
  for(const item of rows){
    const {meta,selection,candidate,prepared}=item;
    const plan=meta.id,asset=candidate.asset_id,uri=selection.uri;
    check(id(plan)&&!inventory.has(plan)&&uid(asset)&&!assets.has(asset)&&selection.id===plan&&ref(uri)
      &&['pdf','image'].includes(meta.file_type)&&id(selection.uploaded_at)
      &&meta.revision_number===selection.revision_number
      &&(meta.revision_number===null||Number.isSafeInteger(meta.revision_number))
      &&candidate.organization_id===scope.org&&candidate.provider==='r2'&&candidate.resource_type==='site_plans'
      &&candidate.resource_id===plan&&['ready','legacy'].includes(candidate.status)&&safeKey(candidate.object_key)
      &&(candidate.legacy_url===null||ref(candidate.legacy_url))
      &&(uri.startsWith('btmedia://')?uri==='btmedia://'+asset:
        uri===candidate.legacy_url||uri.replace(/^\/?(photos|documents)\//i,'')===candidate.object_key)
      &&prepared.version===2&&prepared.assetId===asset&&id(prepared.etag)&&prepared.manifest?.version===2
      &&prepared.manifest.binding===sha(JSON.stringify([2,scope.org,scope.site,plan,asset,prepared.etag,1]))
      &&Array.isArray(item.pins)&&item.pins.length<=500);
    for(const pin of item.pins){
      check(id(pin.id)&&!pins.has(pin.id)&&pin.plan_id===plan);
      pins.add(pin.id);
    }
    inventory.set(plan,item);
    assets.add(asset);
  }
  check(pins.size===header.pins);
  return inventory;
}
function validateReview(review,asset,inventory){
  const source=x=>inventory.get(x?.source_plan)?.candidate.asset_id;
  check(review.page===1&&review.asset===asset&&Number.isSafeInteger(review.memory?.version)
    &&review.memory.version>=0&&!review.memory.code&&Array.isArray(review.memory.revisions)
    &&Array.isArray(review.examples)&&review.examples.length<=512&&review.examples.every(e=>
      uid(e.source_asset)&&source(e)===e.source_asset)
    &&Array.isArray(review.references)&&review.references.every(r=>uid(source(r))&&
      (r.source_asset==null||r.source_asset===source(r))&&Array.isArray(r.features)));
}

// Preserve the precise readProjection wire order. PostgreSQL jsonb key
// order alone is not the encoded response. Compact menus have their own
// field order and the full review is the source of the comparison review.
function pair(ctx,actor,approval,service,visible){
  const {scope,header,inventory}=ctx;
  const {org,site}=scope,plan=service.id;
  const {selection,candidate,prepared,pins}=inventory.get(plan);
  check(visible.id===plan);
  const review=service.opened.review;
  validateReview(review,candidate.asset_id,inventory);
  if(!ctx.menu){
    const ids=visible.opened.plans.map(m=>m.id);
    check(ids.length===inventory.size&&new Set(ids).size===ids.length&&ids.every(p=>inventory.has(p)));
    ctx.menu=ids.map(p=>inventory.get(p).meta);
    ctx.compact=ctx.menu.map(({id,revision_number,file_type})=>({id,revision_number,file_type}));
  }
  const authority={user_id:actor,organization_id:org,membership_status:'active',
    role:approval.role,permissions_override:service.opened.authority.permissions_override};
  check(same(authority.permissions_override,approval.permissionsOverride));
  const control=service.opened.control;
  check(control.enabled===true&&control.photos_private===true&&control.documents_private===true);
  ctx.control??=control;
  check(same(ctx.control,control));
  for(const compare of [false,true]){
    const mode=compare?'compared':'opened',s=service[mode];
    const {user_id,organization_id,membership_status,role,permissions_override}=s.authority;
    const expected={
      visible:{actor,org,site:compare?{id:site}:{id:site,name:header.name},plan:selection,
        plans:compare?ctx.compact:ctx.menu,pins:compare?[]:pins},
      service:{authority,control:ctx.control,project:site,plan,uri:selection.uri,
        uploaded_at:selection.uploaded_at,revision_number:selection.revision_number,
        candidates:[candidate],enabled:header.ai,prepared,review:compare?{...review,examples:[]}:review}
    };
    check(same(visible[mode],expected.visible)&&same({...s,authority:{
      user_id,organization_id,membership_status,role,permissions_override}},expected.service));
    // The active generation after the import rebuilds pins in this field
    // order. Compare all Supabase fields first, then encode the same rows.
    if(!compare)expected.visible.pins=pins.map(pin=>{
      const wire=Object.fromEntries(pinFields.map(k=>[k,pin[k]??null]));
      check(same(pin,wire));
      return wire;
    }).sort(byId);
    if(!compare&&ctx.projections){
      // Retain validated identifiers and pin membership only, never reviews,
      // bearer credentials or image contents for this later photo check.
      ctx.projections.set(plan,{
        visible:{actor,org,site:{id:site},plan:{id:plan},
          pins:expected.visible.pins.map(({id,plan_id})=>({id,plan_id}))},
        service:{authority,control:ctx.control,project:site,plan}
      });
    }
    const query=Object.freeze({actor,org,site,plan,compare}),payload=JSON.stringify(expected);
    // Keep only pairs of hashes while iterating bounded RPC pages.
    const pdf=!compare&&inventory.get(plan).meta.file_type==='pdf'&&approval.mediaUntil!==undefined;
    const row=pdf?{query,payload,mediaUntil:approval.mediaUntil}:{query,payload};
    // The operator must discard staged rows after any failure. Call finish()
    // only after the final freeze and account checks succeed.
    if(pdf&&ctx.pdfIndex!==undefined)ctx.pdfIndex.accept(Object.freeze(row));
    const {manifest}=buildPlanJournalManifest(scope,[row]);
    const entries=JSON.parse(manifest).at(-1);
    check(entries.length===(pdf?2:1));
    ctx.entries.push(...entries);
    if(!compare&&ctx.progressSheets&&inventory.get(plan).meta.file_type==='pdf'){
      const view=progressViewFromSource(ctx.progressSheets,query,expected,approval);
      ctx.entries.push(...JSON.parse(buildPlanJournalManifest(scope,[view]).manifest).at(-1));
    }
  }
}
function finish({scope,entries},count){
  check(entries.length===count&&count>0&&count<=7500);
  entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
  check(entries.every(([a],i)=>i===0||entries[i-1][0]<a));
  const manifest=JSON.stringify(['bt-plan-views-v1',scope.org,scope.site,scope.epoch,
    scope.revision,scope.generation,entries]);
  check(Buffer.byteLength(manifest)<=1048576);
  return {manifest,head:{...scope,digest:sha(manifest)}};
}
async function mobile(c,ctx,identity,approval){
  const {actor}=identity,{scope:{org,site},control}=ctx;
  await authenticated(c,identity);
  check((await one(c,rlsSql,[actor,org,approval.role])).scoped===true);
  const lists=await readMobileSnapshots(c,{actor,org,site});
  await c.query('RESET ROLE');
  await c.query("select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','{}',true)");
  const pages=mobilePages(lists,{actor,org,site,control});
  const encoded={};
  for(const kind of ['reserves','site_plans']){
    const parts=pages.filter(page=>page.kind===kind);
    check(parts.length>0&&parts.every((page,i)=>page.page===i&&page.pageCount===parts.length&&
      page.rowCount===lists[kind].count));
    const items=parts.flatMap(page=>JSON.parse(page.rows));
    check(same(items,lists[kind].items));
    // Rebuild the target's revision hints and order solely from the raw
    // RLS-authorized source bodies after checking both original snapshots.
    const source=items.map(([, ,body])=>body);
    const visible=kind==='reserves'&&ctx.deferred?previewDeferredCovers(source,ctx.deferred.entries):source;
    const sorted=visible.sort((a,b)=>binary(b.created_at??'',a.created_at??'')||byId(a,b));
    const data={owner:actor,kind,org,count:items.length,
      items:sorted.map(row=>[row.id,d1Stamp(kind,row),row])};
    encoded[kind]=data;
    const query={actor,org,site,kind},payload=JSON.stringify({control,data});
    const {manifest}=buildPlanJournalManifest(ctx.scope,[{query,payload}]);
    const entries=JSON.parse(manifest).at(-1);
    check(entries.length===1);
    ctx.entries.push(entries[0]);
  }
  mobilePages(encoded,{actor,org,site,control});
  if(ctx.projections){
    const reserves=encoded.reserves;
    const links=await one(c,photoSql,[org,site,reserves.items.map(([id])=>id)]);
    check(Array.isArray(links.assets)&&Array.isArray(links.links)&&ctx.projections.size===ctx.inventory.size);
    return {actor,reserves,projections:ctx.projections,links};
  }
}

// approved and snapshotId come from the independently reviewed frozen source,
// never a client list, SQL result under one user, or the target Worker.
// verifyFrozenSource must re-inspect the held operator freeze, including
// the approved roster, media writers, legacy writers, DDL and deployment.
// verifyAsset must independently verify original and prepared R2 objects.
// No default or fallback is available for either provider.
export async function collectInitialPlanViews(options){
  try{
    const {pool,auth,verifyFrozenSource,verifyAsset,sessionsForSite}=options;
    const {org,site,epoch,generation,snapshotId,approved,issuer,syncLists=false,photos=false,progress=false}=structuredClone(options.source);
    check(typeof progress==='boolean'&&(progress?syncLists===true&&object(options.progressSheets):options.progressSheets===undefined));
    const progressSheets=progress?structuredClone(options.progressSheets):undefined;
    check(typeof photos==='boolean'&&(!photos||syncLists===true&&typeof options.photoRegistry?.view==='function'
      &&typeof options.readPhotoEvidence==='function'));
    const scope=Object.freeze({org,site,epoch,revision:'0',generation});
    check(typeof syncLists==='boolean'&&uid(org)&&id(site)&&uid(epoch)&&uid(generation)&&generation!==epoch&&uid(snapshotId)
      &&Array.isArray(approved)&&approved.length>0&&approved.length<=3750&&typeof issuer==='string'
      &&/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/auth\/v1$/.test(issuer));
    const roster=new Map();
    for(const a of approved){
      check(uid(a.actor)&&!roster.has(a.actor)&&['admin','conducteur','chef_equipe'].includes(a.role)
        &&Number.isSafeInteger(a.roleVersion)&&a.roleVersion>0&&(a.companyId===null||id(a.companyId))
        &&perms(a.permissionsOverride)&&live(a.approvedUntil)
        &&(a.mediaUntil===undefined||live(a.mediaUntil)&&a.mediaUntil<=a.approvedUntil));
      roster.set(a.actor,a);
    }
    const deferred=structuredClone(options.deferredCovers);
    if(deferred!==undefined){
      check(photos&&deferred?.org===org&&deferred?.site===site&&deferred?.epoch===epoch&&
        deferred?.snapshotId===snapshotId&&Array.isArray(deferred?.entries)&&
        deferred.entries.length>0&&deferred.entries.length<=3&&live(deferred.expiry)&&
        deferred.expiry<=Date.now()+3600000);
    }
    const freeze=async()=>{
      const pin=deferred?{deferredDigest:sha(JSON.stringify(deferred.entries)),expiry:deferred.expiry}:{};
      check(await verifyFrozenSource(structuredClone({...scope,snapshotId,approved,syncLists,photos,...(progress?{progress}:{}),...pin}))===true);
      check(!deferred||live(deferred.expiry));
    };
    await freeze();
    const sessions=await sessionsForSite({org,site,snapshotId});
    check(Array.isArray(sessions)&&sessions.length===roster.size);
    const identities=[];
    for(const session of sessions){
      const identity=await identifyPlanSession(auth,session,issuer);
      check(roster.has(identity.actor)&&!identities.some(x=>x.actor===identity.actor));
      identities.push(identity);
    }
    const result=await snapshot(pool,scope,async c=>{
      const header=await one(c,headerSql,[org,site]);
      const rows=(await c.query(catalogSql,[org,site])).rows;
      const inventory=checkCatalog(scope,header,rows);
      const plans=[...inventory.keys()],pdfs=rows.filter(x=>x.meta.file_type==='pdf').length;
      const count=((plans.length+Number(syncLists))*2+Number(photos))*roster.size
        +pdfs*Number(progress)*roster.size+pdfs*approved.filter(x=>x.mediaUntil!==undefined).length;
      check(count<=7500);
      if(deferred)check(deferred.entries.every(e=>inventory.has(e.plan)));
      const ctx={scope,header,inventory,entries:[],pdfIndex:options.pdfIndex,deferred,progressSheets};
      const samples=[];
      for(const identity of identities){
        const {actor}=identity,approval=roster.get(actor);
        ctx.control=null;
        ctx.projections=photos?new Map():undefined;
        await account(c,scope,identity,approval);
        for(let i=0;i<plans.length;i+=8){
          const batch=plans.slice(i,i+8);
          const services=(await c.query(serviceSql,[actor,site,batch])).rows;
          await authenticated(c,identity);
          check((await one(c,rlsSql,[actor,org,approval.role])).scoped===true);
          const visible=(await c.query(visibleSql,[actor,site,batch,org])).rows;
          await c.query('RESET ROLE');
          await c.query("select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','{}',true)");
          check(services.length===batch.length&&visible.length===batch.length);
          for(const [j,plan] of batch.entries()){
            check(services[j].id===plan&&live(identity.expires)&&live(approval.approvedUntil));
            pair(ctx,actor,approval,services[j],visible[j]);
          }
        }
        if(syncLists){
          const sample=await mobile(c,ctx,identity,approval);
          if(photos)samples.push(sample);
        }
      }
      return {entries:ctx.entries,count,samples,assets:rows.map(({meta,candidate,prepared})=>
        ({org,site,plan:meta.id,candidate,prepared}))};
    });
    for(const asset of result.assets)check(await verifyAsset(asset)===true);
    const photoViews=[];
    for(const {actor,reserves,projections,links} of result.samples){
      const {heads,expected}=await options.readPhotoEvidence({scope,actor,snapshotId});
      check(heads instanceof Map&&object(expected)&&expected.assets===links.assets.length
        &&expected.links===links.links.length&&Number.isSafeInteger(expected.photos)&&expected.photos>=0);
      const view=structuredClone(options.photoRegistry.view(scope,{
        actor,reserves,projections,inventory:{...links,
          expected:{...expected,photos:expected.photos-(deferred?.entries.length??0)}},heads
      }));
      check(same(view.query,{actor,org,site,photos:true}));
      const {manifest}=buildPlanJournalManifest(scope,[view]);
      const entries=JSON.parse(manifest).at(-1);
      check(entries.length===1);
      result.entries.push(entries[0]);
      photoViews.push(view);
    }
    check(photoViews.length===(photos?roster.size:0));
    const candidate=finish({scope,entries:result.entries},result.count);
    // A repeatable snapshot does not observe a concurrent session revocation.
    await snapshot(pool,scope,async c=>{
      for(const identity of identities)await account(c,scope,identity,roster.get(identity.actor));
    });
    await freeze();
    check(identities.every(x=>live(x.expires)&&live(roster.get(x.actor).approvedUntil))
      &&approved.every(x=>x.mediaUntil===undefined||live(x.mediaUntil)));
    return photos?{...candidate,photoViews}:candidate;
  }catch{deny();}
}
