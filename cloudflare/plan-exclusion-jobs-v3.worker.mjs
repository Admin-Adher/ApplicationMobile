// Private service binding GUARD_LEGACY_JOBS only. No public route or cron.
import {WorkerEntrypoint} from 'cloudflare:workers';
import {createLegacyJobsDriver} from './plan-exclusion-jobs-v3.mjs';

export default class LegacyJobs extends WorkerEntrypoint {
  takeOwnership(q){return createLegacyJobsDriver(this.env).takeOwnership(q);}
  inspectOwnership(q){return createLegacyJobsDriver(this.env).inspectOwnership(q);}
  execute(q){return createLegacyJobsDriver(this.env).execute(q);}
  resolve(q){return createLegacyJobsDriver(this.env).resolve(q);}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
