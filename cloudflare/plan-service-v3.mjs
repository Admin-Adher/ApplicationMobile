// Server-only composition. There is deliberately no dynamic RPC handler or
// public path to publish, transfer ownership, or choose the pilot scope.
import {createD1Writer} from './plan-d1-writer-v3.mjs';
import {createAuthorizedPlanWriter} from './plan-authority-v3.mjs';
import {createSheetWriter} from './plan-sheet-v3.mjs';
import {createPlanLoader} from './plan-loader-v3.mjs';

export function createPlanService({db,pool,auth,pilot,verifyExternalFence,journal,
  sessionsForSite,publicationDirectory,readPreparedV2,ttlMs}) {
  if(typeof readPreparedV2!=='function') throw Error('DISABLED');
  const scope=Object.freeze(structuredClone(pilot));
  // There is no implicit SQL writer. A D1 configuration with a stale
  // fallback setting must not select the historical data store either.
  if(!['d1','postgres'].includes(scope?.dataStore) ||
    (scope.dataStore==='postgres' && (Object.hasOwn(scope,'baseline') ||
      Object.hasOwn(scope,'admissions')))) throw Error('DISABLED');
  const settings={db,pool,auth,pilot:scope};
  // Use the real preparation decoder in full validation mode for ALL plans.
  // Passing a null service client forbids requeueing while a claim is held.
  // canonical=false forces validation of R2 even for a btmedia reference.
  const d1=scope.dataStore==='d1';
  if((journal!==undefined||scope.journal!==undefined)&&
    (!d1||scope.journal!=='independent-v1'||typeof journal?.reserve!=='function'))throw Error('PLAN_JOURNAL_CLOSED');
  const loader=d1?null:createPlanLoader({...settings,ttlMs,sessionsForSite,
    async verifyAsset({site,plan,candidate,prepared}) {
      const row=await readPreparedV2(null,prepared,candidate,site,plan,false,false);
      return row?.version===1 && row.page===1 && row.planId===plan &&
        row.assetId===candidate.asset_id && Array.isArray(row.part?.images) &&
        row.part.images.length===1 && !!row.part.analysis;
    },
  });
  const writer=d1?createD1Writer({...settings,journal,verifyExternalFence,sessionsForSite,publicationDirectory,readPreparedV2,ttlMs}):createAuthorizedPlanWriter({...settings,loader,verifyExternalFence});
  const sheets=d1?writer:createSheetWriter({...settings,loader,verifyExternalFence},writer.publishSite);
  const {org,site}=scope;
  // Each caller supplies a request with an authorization header and its
  // typed command payload. Never merge caller configuration into settings.
  function command(send) {
    return async (request,body,expectedActor)=>{
      if(request?.method!=='POST' || !body || Object.getPrototypeOf(body)!==Object.prototype ||
        Object.hasOwn(body,'org') || Object.hasOwn(body,'site')) throw Error('SCOPE');
      const match=/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(request.headers?.get?.('authorization')??'');
      if(!match) throw Error('SESSION');
      return send({token:match[1]},{...body,org,site},expectedActor);
    };
  }
  return Object.freeze({
    ...(d1?{readProgress:command(writer.readProgress)}:{}),
    commands:Object.freeze({
      applyProgress:command(sheets.applyProgress),
      annotatePlan:command(sheets.annotatePlan),
      createReserve:command(writer.createReserve),
      editReserve:command(writer.editReserve),
      changeReserveStatus:command(writer.changeReserveStatus),
      deleteReserve:command(writer.deleteReserve),
      revokeMembership:command(writer.revokeMembership),
      updateMembership:command(writer.updateMembership),
    }),
    rebuild:()=>writer.publishSite(org,site),
  });
}
