// Trusted publication side only. A complete, independently approved initial
// generation is the immutable manifest for metadata, R2 bindings, client
// policy and per-user reviews. Its grants can never be extended here.
// New copies of pins, versions, annotations and BOTH lists come only from D1.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual as same} from 'node:util';
import {fenceKind} from './plan-journal-fence-v3.mjs';
import {readReserveD1} from './plan-journal-v3.mjs';
import {readSheetsD1} from './plan-d1-sheet-v3.mjs';
import {assertPublishedPhotoCoverage} from './plan-photo-import-v3.mjs';
import {consumeLayerProof} from './plan-head-batch-v3.mjs';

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

// A sheet needs one conditional HEAD followed by three concurrent layer
// reads. Limit each wave to two sheets, release decoded pages immediately
// and drain the wave before rejecting or starting more work.
export async function verifyPublicationAssets(catalog,site,readPreparedV2,validUntil,approvalUntil) {
  function current(){
    check(live(validUntil),'LEASE');
    if(approvalUntil!==undefined)check(live(approvalUntil),'ACTORS');
  }
  async function verify({meta,candidate,prepared}){
    const file=await readPreparedV2(null,structuredClone(prepared),structuredClone(candidate),site,meta.id,false,false);
    check(file?.version===1&&file.page===1&&file.planId===meta.id&&file.assetId===candidate.asset_id&&
      Array.isArray(file.part?.images)&&file.part.images.length===1&&!!file.part.analysis,'ASSET');
  }
  for(let i=0;i<catalog.length;i+=2){
    current();
    const wave=await Promise.allSettled(catalog.slice(i,i+2).map(verify));
    const failure=wave.find(x=>x.status==='rejected');
    if(failure)throw failure.reason;
  }
  current();
}

export function createD1Source({db,pilot,directory,sessionsForSite,publicationDirectory,readPreparedV2,ttlMs=300000,verifyExternalFence,renewFrom,journalCeiling}) {
  if(journalCeiling!==undefined)
    check(pilot?.journal==='independent-v1'&&live(journalCeiling),'PLAN_JOURNAL_CLOSED');
  const {org,site,baseline,admissions,requirePhotoRegistry}=structuredClone(pilot);
  const direct=pilot.publication==='directory';
  const journalFence=pilot.journalFence;
  check(journalFence===undefined||journalFence==='independent-v1'&&pilot.journal===journalFence,'FENCE');
  const compact=pilot.compact===true;
  check(!compact||direct&&ttlMs<=300000,'DISABLED');
  check(renewFrom===undefined||compact&&uuid(renewFrom),'DISABLED');
  const witnessedRenewal=renewFrom!==undefined&&pilot.journal!==undefined;
  if(witnessedRenewal)check(pilot.journal==='independent-v1'&&live(journalCeiling)&&
    journalCeiling<=Date.now()+ttlMs,'PLAN_JOURNAL_CLOSED');
  check(direct ? typeof publicationDirectory?.resolveAll==='function'&&sessionsForSite===undefined :
    pilot.publication===undefined&&publicationDirectory===undefined&&typeof sessionsForSite==='function','DISABLED');
  check(requirePhotoRegistry===true,'DISABLED');
  check(pilot.enabled===true&&pilot.dataStore==='d1'&&pilot.syncLists===true&&uuid(org)&&
    typeof site==='string'&&site.trim()===site&&site&&site!=='*'&&uuid(baseline)&&
    Array.isArray(admissions)&&admissions.length>0&&admissions.every(x=>uuid(x?.actor)&&
    Number.isSafeInteger(x.roleVersion)&&x.roleVersion>0&&(x.companyId===null||typeof x.companyId==='string'))&&
    new Set(admissions.map(x=>x.actor)).size===admissions.length&&
    [db?.withSession,directory?.resolve,readPreparedV2,verifyExternalFence].every(f=>typeof f==='function')&&
    Number.isSafeInteger(ttlMs)&&ttlMs>0,'DISABLED');
  const current=()=>db.withSession('first-primary');
  const scope=Object.freeze({org,site});
  async function fence({operation,nonce,org:o,site:s}) {
    check(o===org&&s===site&&['mutate','authorize','publish'].includes(operation)&&/^[a-f0-9]{32}$/.test(nonce),'FENCE');
    const proof=await verifyExternalFence(Object.freeze({org,site,operation,nonce,baseline}));
    check(proof?.operation===operation&&proof.nonce===nonce&&proof.org===org&&proof.site===site&&
      proof.baseline===baseline&&fenceKind(proof,journalFence)&&proof.legacyRoutesFenced===true&&
      proof.mediaWritersFenced===true&&proof.sourceWritesFenced===true&&proof.membershipsFenced===true&&
      proof.reviewsFenced===true&&live(proof.validUntil)&&(!direct||proof.liveReadersOnly===true),'FENCE');
    return proof.validUntil;
  }
  async function principal(session) {
    return approvedUser(await directory.resolve(session));
  }
  async function compactApprovals(){
    const rows=await all(current(),`SELECT a.actor,a.role,a.permissions,a.control,
      min(a.valid_until,g.valid_until) as expires FROM bt_generations g
      JOIN bt_grants a ON a.gen=g.gen
      JOIN bt_compact_complete c ON c.baseline=g.gen AND c.actor=a.actor
      WHERE g.gen=? AND g.org=? AND g.site=? AND g.state='blocked'
       AND EXISTS(SELECT 1 FROM bt_photo_sets s WHERE s.baseline=g.gen AND s.org=g.org AND s.site=g.site AND s.sealed=1)`,
      baseline,org,site);
    return new Map(rows.map(row=>[row.actor,row]));
  }
  async function approvedUser(user,approvedRows) {
    const approved=admissions.find(x=>x.actor===user.actor);
    check(user.org===org&&user.site===site&&approved&&approved.roleVersion===user.roleVersion&&
      user.companyId===approved.companyId&&live(user.expires),'FORBIDDEN');
    const row=approvedRows?approvedRows.get(user.actor):await current().prepare(`SELECT a.role,a.permissions,a.control,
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
  // An approval is evidence for building a read model only. It cannot
  // authenticate a command or a read, not even for its own principal.
  async function publicationOwners(nonce) {
    check(direct&&typeof nonce==='string'&&/^[0-9a-f]{32}$/.test(nonce),'FENCE');
    const principals=await publicationDirectory.resolveAll(Object.freeze({...scope,baseline,nonce}));
    check(Array.isArray(principals)&&principals.length===admissions.length,'ACTORS');
    const owners=new Map();
    const approvedRows=compact?await compactApprovals():undefined;
    let expires=Infinity;
    for(const result of principals) {
      const {expires:end,approvedUntil,...user}=structuredClone(result);
      check(live(end)&&end<=Date.now()+60000&&live(approvedUntil)&&end<=approvedUntil&&
        !Object.hasOwn(user,'sessionId')&&!Object.hasOwn(user,'token')&&!owners.has(user.actor),'ACTORS');
      expires=Math.min(expires,end);
      owners.set(user.actor,await approvedUser({...user,expires:approvedUntil},approvedRows));
    }
    check(live(expires),'ACTORS');
    return {owners,expires};
  }
  async function preflight(claim) {
    const end=await fence(claim);
    const approvals=direct?await publicationOwners(claim.nonce):undefined;
    check(live(end),'FENCE');
    // Authorization is bounded by the current generation. Only independent
    // directory approvals can supply the next deadline, subject to all
    // publication fences being observed anew under the pending grant.
    if(direct&&pilot.journal==='independent-v1'&&claim.operation==='authorize')
      return Math.min(...[...approvals.owners.values()].map(item=>item.deadline));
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
      expectedPins:catalog.reduce((n,r)=>n+r.pins.length,0),validUntil:Math.min(deadline,base.valid_until,Date.now()+ttlMs,journalCeiling??Infinity)};
    check(live(descriptor.validUntil),'FENCE');
    return {descriptor,catalog,reserve,sheet};
  }
  // The coordinator admits at most one lease per site. Discard abandoned
  // snapshots on the next reservation and reject references to previous ones.
  let reserved;
  const exports=new WeakMap();
  // The writer claim prevents intervening mutations. SQL checks the
  // predecessor again in the link INSERT and on activation. No journal
  // can be changed without first revoking the active generation.
  async function unchanged(claim){
    const end=await fence(claim);
    const d=current();
    const row=await d.prepare(`SELECT g.site_name,g.ai,g.expected_plans,g.expected_pins,
        l.payload,l.owner,b.valid_until AS hard_end,g.valid_until AS previous_until
      FROM bt_generations g JOIN bt_compact_links l ON l.gen=g.gen
      JOIN bt_generations b ON b.gen=l.baseline AND b.org=g.org AND b.site=g.site
      JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.nonce=?
      WHERE g.gen=? AND g.org=? AND g.site=? AND l.baseline=?
      AND b.state='blocked' AND g.state='active' AND g.valid_until>?
      AND w.status='held' AND w.operation='publish' AND w.d1_baseline=b.gen`)
      .bind(claim.nonce,renewFrom,org,site,baseline,Date.now()).first();
    check(row&&live(row.hard_end),'FENCE');
    if(witnessedRenewal)check(live(row.previous_until)&&row.previous_until<=Date.now()+80000&&
      journalCeiling>row.previous_until,'PLAN_JOURNAL_CLOSED');
    const source=await all(d,'SELECT meta,candidate,prepared FROM bt_fixed_catalog WHERE gen=? ORDER BY menu_position',baseline);
    check(source.length===row.expected_plans,'INVENTORY');
    const catalog=source.map(c=>({meta:JSON.parse(c.meta),candidate:JSON.parse(c.candidate),prepared:JSON.parse(c.prepared)}));
    return {catalog,renewal:{previous:renewFrom,payload:row.payload,owner:row.owner},
      descriptor:{siteName:row.site_name,ai:row.ai===1,expectedPlans:row.expected_plans,expectedPins:row.expected_pins,
        validUntil:Math.min(end,row.hard_end,Date.now()+ttlMs,journalCeiling??Infinity)}};
  }
  async function describeSite(claim) {
    check(claim.operation==='publish','FENCE');
    const data=renewFrom?await unchanged(claim):await snapshot(claim);
    const evidence=direct?await publicationOwners(claim.nonce):undefined;
    if(direct) data.descriptor.validUntil=Math.min(data.descriptor.validUntil,
      ...[...evidence.owners.values()].map(item=>item.deadline));
    // Never silently shrink a witnessed extension. Its exact deadline
    // must also fit the current fence and every fresh directory approval.
    if(witnessedRenewal)check(data.descriptor.validUntil===journalCeiling,'PLAN_JOURNAL_CLOSED');
    reserved={nonce:claim.nonce,data,evidence};
    return Object.freeze({...data.descriptor});
  }
  async function exportSite(lease) {
    const {nonce,data,evidence}=reserved??{};
    check(data&&nonce===lease.nonce&&lease.org===org&&lease.site===site&&live(lease.validUntil)&&
      Object.entries(data.descriptor).every(([k,v])=>lease[k]===v),'LEASE');
    reserved=undefined;
    if(direct)check(live(evidence.expires),'ACTORS');
    const prepare=Object.hasOwn(readPreparedV2,'forPublication')
      ? await readPreparedV2.forPublication(data.catalog,nonce) : readPreparedV2;
    // The signed batch can prove both the conditional HEADs and the full
    // decode. All other paths still require the local per-sheet decoder.
    if(!consumeLayerProof(prepare,data.catalog,{org,site,baseline},nonce)){
      check(typeof prepare==='function','ASSET');
      await verifyPublicationAssets(data.catalog,site,prepare,lease.validUntil,evidence?.expires);
    }
    check(live(lease.validUntil),'LEASE');
    let owners;
    if(direct) {
      check(live(evidence.expires),'ACTORS');
      owners=evidence.owners;
      seal={...evidence,nonce,validUntil:lease.validUntil};
    } else {
      const sessions=await sessionsForSite(Object.freeze({...scope,nonce}));
      check(Array.isArray(sessions)&&sessions.length,'ACTORS');
      owners=new Map();
      for(const session of sessions) {
        const checked=await principal(session);
        check(!owners.has(checked.user.actor),'ACTORS');
        owners.set(checked.user.actor,checked);
      }
    }
    check(live(lease.validUntil),'LEASE');
    if(data.renewal){
      const grants=[...owners.values()].map(({user,control,deadline})=>{
        check(deadline>=lease.validUntil,'ACTORS');
        return {actor:user.actor,role:user.role,permissions:JSON.stringify(user.permissionsOverride),
          control:JSON.stringify(control),until:lease.validUntil};
      });
      return {actors:[...owners.keys()],syncLists:true,renewal:{...data.renewal,grants}};
    }
    exports.set(lease,{data,owners,lists:null});
    return {catalog:data.catalog,actors:[...owners.keys()],syncLists:true};
  }
  async function authenticate(lease,actor) {
    const snapshot=exports.get(lease);
    const principal=snapshot?.owners.get(actor);
    check(principal&&live(principal.deadline)&&live(lease.validUntil),'SESSION');
    // Bound a large multi-account export to its actual staging lease.
    // Do not continue loading another actor after the writer was stopped.
    if(direct) {
      const currentLease=await current().prepare(`SELECT 1 AS held FROM bt_plan_writers w
        JOIN bt_plan_reservations r ON r.nonce=w.nonce
        JOIN bt_generations g ON g.gen=r.gen AND g.org=w.org AND g.site=w.site
        WHERE w.org=? AND w.site=? AND w.nonce=? AND w.d1_baseline=? AND w.status='held'
          AND w.operation='publish' AND g.state='staging'`).bind(org,site,lease.nonce,baseline).first();
      check(currentLease?.held===1&&live(seal?.expires)&&seal.nonce===lease.nonce,'FENCE');
    }
    const {user,control,deadline}=principal;
    const {catalog,sheet,reserve}=snapshot.data;
    const indexed=new Map(catalog.map(x=>[x.meta.id,x]));
    const menu=Object.freeze(catalog.map(x=>Object.freeze({...x.meta})));
    const compact=Object.freeze(menu.map(({id,revision_number,file_type})=>Object.freeze({id,revision_number,file_type})));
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
        // Import verified the complete inventories for every admission.
        // Sort and stamp the common journal once per exclusive lease.
        snapshot.lists??={reserves:manifest(actor,org,'reserves',reserve.reserves),
          site_plans:manifest(actor,org,'site_plans',sheet.plans)};
        return {reserves:{...snapshot.lists.reserves,owner:actor},
          site_plans:{...snapshot.lists.site_plans,owner:actor}};
      }};
  }
  // The coordinator invokes this before the atomic batch and again before
  // releasing the exclusive lease. Re-read all approvals using that exact
  // nonce. Any change quarantines the claim, including after a lost reply.
  let seal;
  async function legacyWritersFenced(claim) {
    const until=await fence(claim);
    if(direct&&claim.operation==='publish'&&seal?.nonce===claim.nonce) {
      const again=await publicationOwners(claim.nonce);
      check(live(seal.expires)&&until>=seal.validUntil&&same(again.owners,seal.owners),'AUTHORITY_CHANGED');
    }
    return live(until);
  }
  return Object.freeze({d1Baseline:baseline,compact,fence,principal,preflight,describeSite,exportSite,authenticate,
    legacyWritersFenced});
}
