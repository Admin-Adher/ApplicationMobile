// Private server composition. No HTTP handler is exported by the web app.
// The replay image and D1 binding are independent operators' inputs.
import {createPostgresPlanIntentStore} from './plan-journal-intent-pg-v3.mjs';
import {createIsolatedPlanProjector} from './plan-journal-replay-v3.mjs';
import {primaryJournalFence} from './plan-journal-fence-v3.mjs';
import {privateJournalEndpoint} from './plan-journal-channel-v3.mjs';
export function createPrivateJournal({pilot,key,storePool,readPool,projectPool,
  db,checkpoint,channel,maxOperations,ttlMs}){
  if(new Set([storePool,readPool,projectPool]).size!==3||pilot?.journal!=='independent-v1'||
    !Number.isSafeInteger(ttlMs)||ttlMs<55000||ttlMs>300000)throw Error('PLAN_JOURNAL_CLOSED');
  const {org,site,baseline}=pilot;
  const scope={org,site,epoch:baseline};
  const store=createPostgresPlanIntentStore({scope,key,pool:storePool,readPool,maxOperations,ttlMs});
  const fence=primaryJournalFence({scope:{org,site,baseline},readPool,projectPool,verifyIntent:store.verifyIntent});
  if(!checkpoint?.source||[storePool,readPool,projectPool,db].includes(checkpoint.source.pool))
    throw Error('PLAN_JOURNAL_CLOSED');
  const projector=createIsolatedPlanProjector({...checkpoint,pilot,db,projectPool,intentStore:store});
  return privateJournalEndpoint({...channel,scope},{port:store.port,projector,fence});
}
