// Private RPC binding only. Do not configure any HTTP route or cron.
import {WorkerEntrypoint,RpcTarget} from 'cloudflare:workers';
import {attachJournalPort} from '../plan-journal-channel-v3.mjs';
import pg from 'pg';
import {verifyPlanFence} from '../plan-fence-v3.mjs';
import {openFenceSession} from '../plan-fence-session-v3.mjs';

export default class PlanFence extends WorkerEntrypoint {
  openSession() {
    return openFenceSession(attachJournalPort(this.env,'fence'),pg.Pool,RpcTarget);
  }
  verifyFence(claim) {
    return verifyPlanFence(attachJournalPort(this.env,'fence'),claim,pg.Pool);
  }
  fetch() {
    return new Response(null,{status:404,headers:{'cache-control':'no-store'}});
  }
}
