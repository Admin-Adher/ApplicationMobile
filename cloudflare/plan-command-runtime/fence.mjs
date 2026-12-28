// Private RPC binding only. Do not configure any HTTP route or cron.
import {WorkerEntrypoint} from 'cloudflare:workers';
import pg from 'pg';
import {verifyPlanFence} from '../plan-fence-v3.mjs';

export default class PlanFence extends WorkerEntrypoint {
  verifyFence(claim) {
    return verifyPlanFence(this.env,claim,pg.Pool);
  }
  fetch() {
    return new Response(null,{status:404,headers:{'cache-control':'no-store'}});
  }
}
