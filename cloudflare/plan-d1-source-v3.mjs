// Trusted publication side only. A complete, independently approved initial
// generation is the immutable manifest for metadata, R2 bindings, client
// policy and per-user reviews. Its grants can never be extended here.
// New copies of pins, versions, annotations and BOTH lists come only from D1.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual as same} from 'node:util';
import {readReserveD1} from './plan-journal-v3.mjs';
import {readSheetsD1} from './plan-d1-sheet-v3.mjs';
import {assertPublishedPhotoCoverage} from './plan-photo-import-v3.mjs';

const check=(ok,message='D1_SOURCE')=>{if(!ok)throw Error(message);};
const live=t=>Number.isSafeInteger(t)&&t>Date.now();
const fields=['id','title','status','kind','plan_id','plan_number','plan_x','plan_y'];
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const compare=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
const sortId=(a,b)=>compare(a.id,b.id);

// Keep the mobile tuple syntax, with a relation OID outside PostgreSQL.
// Bind to each full immutable row. Replaying a receipt, annotating another
// drawing or publishing a fresh generation must not invalidate 941 rows.
// This opaque revision is only a delta hint and never an admission proof.
export function d1Stamp(kind,row) {
  check(['reserves','site_plans'].includes(kind)&&typeof row?.id==='string','REVISION');
  const hash=createHash('sha256').update(JSON.stringify([kind,row])).digest();
  return '0/'+hash.readUInt32BE(0)+'/('+hash.readUInt32BE(4)+','+hash.readUInt16BE(8)+')';
}
function manifest(owner,org,kind,rows) {
  const sorted=[...rows].sort((a,b)=>compare(b.created_at??'',a.created_at??'')||sortId(a,b));
  const items=sorted.map(row=>[row.id,d1Stamp(kind,row),row]);
  return {owner,org,kind,items,count:items.length};
}
async function all(db,sql,...params) {
  const result=await db.prepare(sql).bind(...params).all();
  check(result.success&&Array.isArray(result.results));
  return result.results;
}
// Share the exact eligibility and pin mapping between the pre-import
// check and all later publications. Unpositioned pins remain in the set.
function projectCatalog({org,site},initial,reserve,sheet) {
  const active=sheet.plans.filter(p=>!p.deleted_at&&!p.file_deleted_at&&!p.replaced_by_plan_id&&
    p.is_latest_revision!==false&&['pdf','image'].includes(p.file_type));
  const byId=new Map(active.map(p=>[p.id,p]));
  check(byId.size===initial.length&&active.length===byId.size,'INVENTORY');
  const pins=new Map();
  for(const r of reserve.reserves) {
    check(r.organization_id===org&&r.chantier_id===site,'SCOPE');
    if(!r.deleted_at&&!r.archived_at&&byId.has(r.plan_id)) {
      const list=pins.get(r.plan_id)??[];
      list.push(Object.fromEntries(fields.map(k=>[k,r[k]??null])));
      pins.set(r.plan_id,list);
    }
  }
  return initial.map((r,i)=>{
    const meta=JSON.parse(r.meta), selection=JSON.parse(r.selection);
    const plan=byId.get(meta.id);
    check(byId.delete(meta.id),'STALE_PLAN');
    check(r.menu_position===i&&plan&&plan.organization_id===org&&plan.chantier_id===site&&
      [...Object.entries(meta),...Object.entries(selection)].every(([k,v])=>same(plan[k],v)),'STALE_PLAN');
    return {meta,selection,pins:(pins.get(meta.id)??[]).sort(sortId)};
  });
}

// Operator-only. Matching counts cannot detect a replaced pin, stale status
// or shifted coordinate. Compare all fields per plan before any writer is
// claimed. The initial generation is immutable. Its later copies are rebuilt
// from the journals and must be allowed to differ after a legitimate write.
export async function verifyBaselineCatalog(session,{org,site,baseline},data) {
  const initial=await all(session,`SELECT c.menu_position,c.meta,c.selection,c.pins
    FROM bt_catalog c JOIN bt_generations g ON g.gen=c.gen WHERE c.gen=? AND g.org=? AND g.site=?
    AND g.state='active' AND g.valid_until>? ORDER BY c.menu_position`,baseline,org,site,Date.now());
  check(initial.length>0,'BASELINE');
  const catalog=projectCatalog({org,site},initial,data.reserves,data.sheets);
  for(const [i,plan] of catalog.entries()) {
    const actual=JSON.parse(initial[i].pins);
    check(Array.isArray(actual)&&actual.every(p=>typeof p?.id==='string')&&
      same(actual.sort(sortId),plan.pins),'STALE_PINS');
  }
}

export function createD1Source({db,pilot,directory,sessionsForSite,readPreparedV2,ttlMs=300000,verifyExternalFence}) {
  const {org,site,baseline,admissions,requirePhotoRegistry}=structuredClone(pilot);
  check(requirePhotoRegistry===true,'DISABLED');
  check(pilot.enabled===true&&pilot.dataStore==='d1'&&pilot.syncLists===true&&uuid(org)&&
    typeof site==='string'&&site.trim()===site&&site&&site!=='*'&&uuid(baseline)&&
    Array.isArray(admissions)&&admissions.length>0&&admissions.every(x=>uuid(x?.actor)&&
    Number.isSafeInteger(x.roleVersion)&&x.roleVersion>0&&(x.companyId===null||typeof x.companyId==='string'))&&
    new Set(admissions.map(x=>x.actor)).size===admissions.length&&
    [db?.withSession,directory?.resolve,sessionsForSite,readPreparedV2,verifyExternalFence].every(f=>typeof f==='function')&&
    Number.isSafeInteger(ttlMs)&&ttlMs>0,'DISABLED');
  const current=()=>db.withSession('first-primary');
  const scope=Object.freeze({org,site});
  async function fence({operation,nonce,org:o,site:s}) {
    check(o===org&&s===site&&['mutate','authorize','publish'].includes(operation)&&/^[a-f0-9]{32}$/.test(nonce),'FENCE');
    const proof=await verifyExternalFence(Object.freeze({org,site,operation,nonce,baseline}));
    check(proof?.operation===operation&&proof.nonce===nonce&&proof.org===org&&proof.site===site&&
      proof.baseline===baseline&&proof.ddlFenced===true&&proof.legacyRoutesFenced===true&&
      proof.mediaWritersFenced===true&&proof.sourceWritesFenced===true&&proof.membershipsFenced===true&&
      proof.reviewsFenced===true&&live(proof.validUntil),'FENCE');
    return proof.validUntil;
  }
  async function principal(session) {
    const user=await directory.resolve(session);
    const approved=admissions.find(x=>x.actor===user.actor);
    check(user.org===org&&user.site===site&&approved&&approved.roleVersion===user.roleVersion&&
      user.companyId===approved.companyId&&live(user.expires),'FORBIDDEN');
    const row=await current().prepare(`SELECT a.role,a.permissions,a.control,
      min(a.valid_until,g.valid_until) as expires FROM bt_generations g
      JOIN bt_grants a ON a.gen=g.gen WHERE g.gen=? AND a.actor=? AND g.org=? AND g.site=?
      AND g.state IN ('active','blocked') AND g.valid_until>0
      AND EXISTS(SELECT 1 FROM bt_photo_sets s WHERE s.baseline=g.gen AND s.org=g.org AND s.site=g.site AND s.sealed=1)
      AND (SELECT count(DISTINCT kind) FROM bt_sync_pages WHERE gen=g.gen AND actor=a.actor)=2
      AND (SELECT count(*) FROM bt_review WHERE gen=g.gen AND actor=a.actor)=g.expected_plans`)
      .bind(baseline,user.actor,org,site).first();
    check(row&&live(row.expires)&&row.role===user.role&&
      same(JSON.parse(row.permissions),user.permissionsOverride),'FORBIDDEN');
    const control=JSON.parse(row.control);
    check(control.enabled===true&&control.photos_private===true&&control.documents_private===true,'POLICY');
    return {user,control,deadline:Math.min(row.expires,user.expires)};
  }
  async function snapshot(claim) {
    const deadline=await fence(claim);
    const d=current();
    const [base,initial,reserve,sheet]=await Promise.all([
      d.prepare("SELECT site_name,ai,expected_plans,valid_until FROM bt_generations WHERE gen=? AND org=? AND site=? AND state IN ('active','blocked')").bind(baseline,org,site).first(),
      all(d,'SELECT meta,selection,candidate,prepared,menu_position FROM bt_catalog WHERE gen=? ORDER BY menu_position',baseline),
      readReserveD1(db,claim),readSheetsD1(db,claim,{includeProgress:false}),
    ]);
    check(base&&live(base.valid_until)&&initial.length===base.expected_plans&&initial.length>0,'BASELINE');
    const catalog=projectCatalog(scope,initial,reserve,sheet).map((row,i)=>({...row,
      candidate:JSON.parse(initial[i].candidate),prepared:JSON.parse(initial[i].prepared)}));
    await assertPublishedPhotoCoverage(d,{org,site,baseline},reserve.reserves,catalog.map(r=>r.meta.id));
    const descriptor={siteName:base.site_name,ai:base.ai===1,expectedPlans:catalog.length,
      expectedPins:catalog.reduce((n,r)=>n+r.pins.length,0),validUntil:Math.min(deadline,base.valid_until,Date.now()+ttlMs)};
    check(live(descriptor.validUntil),'FENCE');
    return {descriptor,catalog,reserve,sheet};
  }
  // The coordinator admits at most one lease per site. Discard abandoned
  // snapshots on the next reservation and reject references to previous ones.
  let reserved;
  const exports=new WeakMap();
  async function describeSite(claim) {
    check(claim.operation==='publish','FENCE');
    const data=await snapshot(claim);
    reserved={nonce:claim.nonce,data};
    return Object.freeze({...data.descriptor});
  }
  async function exportSite(lease) {
    const {nonce,data}=reserved??{};
    check(data&&nonce===lease.nonce&&lease.org===org&&lease.site===site&&live(lease.validUntil)&&
      Object.entries(data.descriptor).every(([k,v])=>lease[k]===v),'LEASE');
    reserved=undefined;
    for(const {meta,candidate,prepared} of data.catalog) {
      const file=await readPreparedV2(null,structuredClone(prepared),structuredClone(candidate),site,meta.id,false,false);
      check(file?.version===1&&file.page===1&&file.planId===meta.id&&file.assetId===candidate.asset_id&&
        file.part?.images?.length===1&&!!file.part.analysis,'ASSET');
    }
    const sessions=await sessionsForSite(Object.freeze({...scope,nonce}));
    check(Array.isArray(sessions)&&sessions.length,'ACTORS');
    const owners=new Map();
    for(const session of sessions) {
      const checked=await principal(session);
      check(!owners.has(checked.user.actor),'ACTORS');
      owners.set(checked.user.actor,checked);
    }
    check(live(lease.validUntil),'LEASE');
    exports.set(lease,{data,owners});
    return {catalog:data.catalog,actors:[...owners.keys()],syncLists:true};
  }
  async function authenticate(lease,actor) {
    const snapshot=exports.get(lease);
    const principal=snapshot?.owners.get(actor);
    check(principal&&live(principal.deadline)&&live(lease.validUntil),'SESSION');
    const {user,control,deadline}=principal;
    const {catalog,sheet,reserve}=snapshot.data;
    const indexed=new Map(catalog.map(x=>[x.meta.id,x]));
    const menu=catalog.map(x=>x.meta);
    const compact=menu.map(({id,revision_number,file_type})=>({id,revision_number,file_type}));
    const reviews=new Map((await all(current(),'SELECT plan,review FROM bt_review WHERE gen=? AND actor=?',baseline,actor))
      .map(r=>[r.plan,JSON.parse(r.review)]));
    check(reviews.size===indexed.size,'REVIEW');
    const authority={user_id:actor,organization_id:org,membership_status:'active',role:user.role,
      permissions_override:user.permissionsOverride,company_id:user.companyId,role_version:user.roleVersion};
    return {actor,validUntil:Math.min(deadline,lease.validUntil),
      async readV2(plan,compare) {
        const {selection,candidate,prepared,pins}=indexed.get(plan);
        const review=reviews.get(plan);
        check(review&&live(deadline),'REVIEW');
        return {visible:{actor,org,site:compare?{id:site}:{id:site,name:lease.siteName},plan:selection,
          plans:compare?compact:menu,pins:compare?[]:pins},service:{authority,control,project:site,plan,
          uri:selection.uri,uploaded_at:selection.uploaded_at,revision_number:selection.revision_number,
          candidates:[candidate],enabled:lease.ai,prepared,review:compare?{...review,examples:[]}:review}};
      },
      async readSyncLists(){
        check(live(deadline),'SESSION');
        return {reserves:manifest(actor,org,'reserves',reserve.reserves),
          site_plans:manifest(actor,org,'site_plans',sheet.plans)};
      }};
  }
  return Object.freeze({d1Baseline:baseline,fence,principal,describeSite,exportSite,authenticate,
    async legacyWritersFenced(claim){return live(await fence(claim));}});
}
