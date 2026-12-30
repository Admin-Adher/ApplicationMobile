// Private operator only. A capability binds the original operator projection,
// approvals, writer and photo seal together without serializing them for clients.
import {isDeepStrictEqual as same} from 'node:util';
import {Buffer} from 'node:buffer';
import {auditPlanPhotos,bindPhotoSeed} from './plan-photo-import-v3.mjs';
import {id,localFile} from './plan-photo-types-v3.mjs';

const imports=new WeakMap();
const check=(ok,code='PHOTO_DEFERRED')=>{if(!ok)throw Error(code);};
// The app's generated Android covers only. No globs, gallery slots, remote
// keys, generic file paths, query strings or alternate device schemes.
const cover=/^file:\/\/\/data\/(?:user\/[0-9]+|data)\/com\.buildtrack\.app\/files\/photos\/reserve_(?:v2_)?[0-9]{13}_[a-z0-9]{5}\.(?:jpeg|jpg|webp|png|gif)$/;

function validate(rows,approvals) {
  check(Array.isArray(approvals)&&approvals.length>0&&approvals.length<=Math.min(3,rows.length));
  const approved=new Map(),uris=new Set();
  for(const a of approvals){
    check(a&&same(Object.keys(a).sort(),['plan','reserve','uri','version'])&&
      id(a.reserve)&&id(a.plan)&&Number.isSafeInteger(a.version)&&a.version>0&&
      id(a.uri)&&cover.test(a.uri)&&!approved.has(a.reserve)&&!uris.has(a.uri));
    approved.set(a.reserve,a);
    uris.add(a.uri);
  }
  for(const row of rows){
    check(['version','photo_uri','photos','photo_annotations','archived_at','deleted_at'].every(k=>Object.hasOwn(row,k))&&
      Number.isSafeInteger(row.version)&&row.version>0&&
      (row.photos===null||Array.isArray(row.photos)&&row.photos.every(p=>!localFile(p?.uri))));
    const a=approved.get(row.id);
    if(!a){check(!localFile(row.photo_uri));continue;}
    check(row.plan_id===a.plan&&row.version===a.version&&row.photo_uri===a.uri&&
      row.archived_at===null&&row.deleted_at===null&&
      (row.photo_annotations===null||same(row.photo_annotations,[])));
  }
  // An approval for a cover cannot release the same reference reused in
  // a comment, attachment, lift proof or any other part of the full row.
  function unresolved(value,field){
    if(Array.isArray(value))return value.some(v=>unresolved(v,field));
    if(value&&typeof value==='object')return Object.entries(value).some(([k,v])=>unresolved(v,k));
    return uris.has(value)||(/(?:uri|url|path|attachments?|photos?)$/i.test(field)&&localFile(value));
  }
  const projections=new Map(rows.map(r=>[r.id,r]));
  return fullRows=>{
    check(Array.isArray(fullRows)&&fullRows.length===projections.size,'PHOTO_ROWS');
    const remaining=new Map(projections);
    return structuredClone(fullRows).map(row=>{
      const expected=remaining.get(row.id);
      check(expected&&Object.keys(expected).every(k=>Object.hasOwn(row,k)&&same(expected[k],row[k])),'PHOTO_ROWS');
      remaining.delete(row.id);
      if(approved.has(row.id))row.photo_uri=null;
      check(!unresolved(row));
      return row;
    });
  };
}

// Independent source comparison only. Reuse the exact same projection as
// the private importer. This function cannot persist or authorize a seed.
export function previewDeferredCovers(rows,approvals) {
  return validate(rows,approvals)(rows);
}

export function prepareDeferredCovers(pilot,snapshot,registry,approvals,expiry,verifiedPhotos) {
  const {org,site,baseline}=pilot;
  const live=()=>check(Number.isSafeInteger(expiry)&&Date.now()<expiry&&Date.now()>=expiry-3600000,'PHOTO_EXPIRED');
  live();
  const {reserves,plans}=structuredClone(snapshot),inventory=structuredClone(registry);
  const entries=structuredClone(approvals);
  const audit=auditPlanPhotos(pilot,reserves,plans.map(p=>p.id),inventory,[]);
  const project=validate(reserves,entries);
  const body=JSON.stringify(entries),total=inventory.expected.photos;
  check(Buffer.byteLength(body)<=98304&&audit.pendingFiles===entries.length&&!audit.pendingUnassigned&&
    audit.eligiblePairs+entries.length===total);
  // Only after a complete original audit, partition its exact total between
  // private deferred links and the ordinary, independently checked registry.
  inventory.expected.photos=audit.eligiblePairs;
  const seal=bindPhotoSeed(pilot,{plans,reserves:project(reserves)},inventory,expiry,verifiedPhotos);
  let nonce,ready=false;
  async function verify(db){
    live();
    const row=await db.withSession('first-primary').prepare(
      'SELECT entries,expiry,nonce,total FROM bt_deferred_covers WHERE baseline=? AND org=? AND site=?')
      .bind(baseline,org,site).first();
    check(row&&row.entries===body&&row.expiry===expiry&&row.nonce===nonce&&row.total===total);
    live();
  }
  async function seed(options,fullRows){
    live();
    const {db,verifyExternalFence}=options;
    check(ready&&options.deferredCovers===seed&&typeof verifyExternalFence==='function','PHOTO_SCOPE');
    ready=false;
    // The standard importer requests two fresh fence proofs. Verify the
    // private record at both boundaries, including after the R2 HEADs.
    return seal({...options,verifyExternalFence:async claim=>{
      const proof=await verifyExternalFence(claim);
      await verify(db);
      return proof;
    }},project(fullRows));
  }
  imports.set(seed,async (db,target,fullRows)=>{
    live();
    check(target.enabled===true&&target.requirePhotoRegistry===true&&target.dataStore==='d1'&&target.syncLists===true&&
      target.org===org&&target.site===site&&target.baseline===baseline,'PHOTO_SCOPE');
    const rows=project(fullRows);
    const session=db.withSession('first-primary');
    // Fail before retiring the baseline when the optional schema is missing.
    const exists=await session.prepare('SELECT 1 FROM bt_deferred_covers WHERE baseline=? OR (org=? AND site=?)')
      .bind(baseline,org,site).first();
    check(!exists);
    live();
    return {live,expiry,async persist(claim,validUntil){
      live();
      check(!nonce&&claim.org===org&&claim.site===site&&claim.operation==='mutate'&&validUntil>Date.now());
      nonce=claim.nonce;
      const result=await session.prepare(`INSERT INTO bt_deferred_covers
        (baseline,org,site,nonce,expiry,total,entries) VALUES(?,?,?,?,?,?,?)`)
        .bind(baseline,org,site,nonce,expiry,total,body).run();
      check(result.success&&result.meta?.changes===1);
      await verify(db);
      check(validUntil>Date.now(),'PHOTO_FENCE');
      return rows;
    },finish(){live();check(nonce);ready=true;}};
  });
  return {deferredCovers:entries.length,seed};
}

// Called only after the writer checked every original baseline page.
export function deferredCoverImport(seed,db,pilot,rows){
  const bind=imports.get(seed);
  check(bind,'PHOTO_SCOPE');
  imports.delete(seed);
  return bind(db,pilot,rows);
}
