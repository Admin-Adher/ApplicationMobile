// Transitional server-side adapter for a single pilot. Keep the primary
// Postgres connection, D1 writer and authenticated loader off public routes.
import { createPlanCoordinator } from './plan-coordinator-v3.mjs';
import { createPlanPublisher } from './plan-publisher-v3.mjs';
import { mutationRequest, bindSubject, executeMutation } from './plan-mutations-v3.mjs';

async function gated(conn,{org,site}) {
  const {rows}=await conn.query(
    'select private.plan_v3_locked($1,$2) and private.plan_v3_authority_locked($1,$2) as locked',[org,site]);
  return rows.length===1 && rows[0].locked===true;
}

async function commitChange(pool,claim,change) {
  const conn=await pool.connect();
  let destroy=false;
  try {
    await conn.query('BEGIN');
    await conn.query("SET LOCAL lock_timeout='3s'");
    if(!await gated(conn,claim)) throw Error('FENCE');
    const value=await executeMutation(conn,claim,change);
    const end=await conn.query('COMMIT');
    if(end?.command!=='COMMIT') throw Error('COMMIT_UNKNOWN');
    return {committed:true,nonce:claim.nonce,value};
  } catch(error) {
    destroy=true;
    try { await conn.query('ROLLBACK'); } catch { /* discard the connection */ }
    throw error;
  } finally { conn.release(destroy); }
}

export function createPlanPostgresSource({pool,authority,loader}) {
  // Contents alone cannot prove membership, client policy or media exclusion.
  // Never synthesize a positive result for a missing external interlock.
  return Object.freeze({
    // Account administration can republish from the D1 loader. A legacy
    // SQL inventory never carries the enrolled generation identifier.
    d1Baseline:loader?.d1Baseline,
    async legacyWritersFenced(claim) {
      return !!pool && await gated(pool,claim) &&
        await authority?.accessAndMediaFenced?.(claim)===true;
    },
    describeSite:claim=>loader.describeSite(claim),
  });
}

export function createPlanPostgresWriter({db,pool,authority,loader}) {
  const source=createPlanPostgresSource({pool,authority,loader});
  const writer=createPlanCoordinator({db,source});
  const publisher=createPlanPublisher({db,writer,loader});
  async function mutate(session,input,kind,authorize) {
    // Account changes republish through this adapter with a D1 loader.
    // Its owner marker must never be spent on a PostgreSQL reserve edit.
    if(source.d1Baseline!==undefined)throw Error('DISABLED');
    const request=mutationRequest(kind,input);
    const subject=await authorize?.call(authority,session,request);
    const change=bindSubject(request,subject);
    const {org,site}=change;
    const result=await writer.mutateSite({org,site},claim=>commitChange(pool,claim,change));
    // A rebuild failure must never turn a committed edit into a retry.
    try {
      const publication=await publisher.publishSite(org,site);
      return {result,refresh:'published',generation:publication.gen};
    } catch { return {result,refresh:'pending'}; }
  }
  return Object.freeze({
    editReserve:(session,input)=>mutate(session,input,'edit',authority?.authorizeEdit),
    createReserve:(session,input)=>mutate(session,input,'create',authority?.authorizeCreate),
    changeReserveStatus:(session,input)=>mutate(session,input,'status',authority?.authorizeStatus),
    deleteReserve:(session,input)=>mutate(session,input,'delete',authority?.authorizeDelete),
    publishSite:publisher.publishSite,
  });
}
