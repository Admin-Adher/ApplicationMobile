// Transitional server-side adapter for a single pilot. Keep the primary
// Postgres connection, D1 writer and authenticated loader off public routes.
import { createPlanCoordinator } from './plan-coordinator-v3.mjs';
import { createPlanPublisher } from './plan-publisher-v3.mjs';

import { createHash } from 'node:crypto';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const text=x=>typeof x==='string' && x.length>0 && x.length<=255 && x.trim()===x && x.isWellFormed() && !x.includes('\0');
function check(value,error) { if(!value) throw Error(error); }
async function gated(conn,{org,site}) {
  const {rows}=await conn.query('select private.plan_v3_locked($1,$2) as locked',[org,site]);
  return rows.length===1 && rows[0].locked===true;
}

// Only the identity verifier supplies the subject. Authorize the exact
// immutable edit before invalidating anything. The normal authenticated
// RPC still checks row permissions, operation id and optimistic version.
function editRequest(input) {
  const {org,site,reserve,baseVersion,operation,patch:inputPatch}=input ?? {};
  check(typeof org==='string' && uuid.test(org) && [site,reserve,operation].every(text)
    && Number.isSafeInteger(baseVersion) && baseVersion>=0 && inputPatch
    && typeof inputPatch==='object' && !Array.isArray(inputPatch),'EDIT');
  // No cross-site move, grants, file changes or dedicated status events.
  const patch={};
  const fields=['title','description','priority','deadline','building','zone','level'];
  const keys=Object.keys(inputPatch).sort();
  check(keys.length>0,'EDIT');
  for(const key of keys) {
    const value=inputPatch[key];
    if(key==='plan_x' || key==='plan_y') {
      check(value===null || (Number.isFinite(value) && value>=0 && value<=100 &&
        /^[0-9]{1,3}(?:[.][0-9]{1,20})?$/.test(String(value))),'EDIT');
    } else {
      check(fields.includes(key) && (value===null || (typeof value==='string' &&
        value.length<=(key==='description'?65536:4096) && value.isWellFormed() && !value.includes('\0'))),'EDIT');
    }
    patch[key]=value;
  }
  // Match lib/reserveOutbox.ts canonicalStringify, including sorted patch keys.
  const canonical=JSON.stringify({base_version:baseVersion,fn:'apply_reserve_patch',patch,reserve_id:reserve});
  const requestHash=createHash('sha256').update(canonical).digest('hex');
  check(input.requestHash===undefined || input.requestHash===requestHash,'DIGEST');
  return Object.freeze({org,site,reserve,baseVersion,operation,requestHash,patch:Object.freeze(patch)});
}

async function commitEdit(pool,claim,actor,edit) {
  const conn=await pool.connect();
  let destroy=false;
  try {
    await conn.query('BEGIN');
    await conn.query("SET LOCAL lock_timeout='3s'");
    const {org,site,nonce}=claim;
    const {reserve,operation,requestHash,baseVersion,patch}=edit;
    const inserted=await conn.query(
      'select private.plan_v3_admit($1,$2,$3,$4) as nonce',[org,site,reserve,nonce]);
    check(inserted.rows.length===1 && inserted.rows[0].nonce===nonce,'RECEIPT');
    await conn.query('SET LOCAL ROLE authenticated');
    await conn.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
      [actor,JSON.stringify({sub:actor,role:'authenticated'})]);
    const {rows}=await conn.query(
      'select public.apply_reserve_patch($1,$2,$3,$4,$5::jsonb) as result where auth.uid()=$6::uuid',
      [operation,requestHash,reserve,baseVersion,JSON.stringify(patch),actor]);
    const raw=rows[0]?.result;
    // RPC domain errors such as a version conflict are definitive too.
    const allowed=['ok','version_conflict','deleted','forbidden','not_found',
      'duplicate_operation_mismatch','invalid_payload'];
    check(rows.length===1 && allowed.includes(raw?.status) &&
      (raw.reserve_id===reserve || (raw.status!=='ok' && raw.reserve_id===undefined)),'RESULT');
    const value={status:raw.status,reserve_id:reserve};
    for (const k of ['version','current_version']) {
      if(raw[k]!==undefined) {
        check(Number.isSafeInteger(raw[k]) && raw[k]>=0,'RESULT');
        value[k]=raw[k];
      }
    }
    const end=await conn.query('COMMIT');
    check(end?.command==='COMMIT','COMMIT_UNKNOWN');
    return {committed:true,nonce,value};
  } catch(error) {
    destroy=true;
    try { await conn.query('ROLLBACK'); } catch { /* discard the connection */ }
    throw error;
  } finally { conn.release(destroy); }
}

export function createPlanPostgresWriter({db,pool,authority,loader}) {
  // Contents alone cannot prove membership, client policy or media exclusion.
  // Never synthesize a positive result for a missing external interlock.
  const source={
    async legacyWritersFenced(claim) {
      return !!pool && await gated(pool,claim) &&
        await authority?.accessAndMediaFenced?.(claim)===true;
    },
    describeSite:claim=>loader.describeSite(claim),
  };
  const writer=createPlanCoordinator({db,source});
  const publisher=createPlanPublisher({db,writer,loader});
  async function editReserve(session,input) {
    const edit=editRequest(input);
    const {org,site}=edit;
    const subject=await authority?.authorizeEdit?.(session,edit);
    const actor=subject?.actor;
    check(typeof actor==='string' && uuid.test(actor) && subject.org===org && subject.site===site
      && subject.reserve===edit.reserve && subject.allowed===true,'FORBIDDEN');
    const result=await writer.mutateSite({org,site},claim=>commitEdit(pool,claim,actor,edit));
    // A rebuild failure must never turn a committed edit into a retry.
    try {
      const publication=await publisher.publishSite(org,site);
      return {result,refresh:'published',generation:publication.gen};
    } catch { return {result,refresh:'pending'}; }
  }
  return Object.freeze({editReserve,publishSite:publisher.publishSite});
}
