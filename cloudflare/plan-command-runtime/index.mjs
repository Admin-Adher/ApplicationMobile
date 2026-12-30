// Bundle this file for the private command Worker with nodejs_compat.
// No credential, customer scope, public route or cron is defined here.
import {attachJournalPort} from '../plan-journal-channel-v3.mjs';
import pg from 'pg';
import {AwsClient} from 'aws4fetch';
import {preparedPart} from '../../lib/copilot/prepared-plan.ts';
import {createPlanCommandWorker} from '../plan-command-worker-v3.mjs';
import {createPublicationDirectory} from '../plan-publication-directory-v3.mjs';
import {withFenceSession} from '../plan-fence-session-v3.mjs';

const command=createPlanCommandWorker({Pool:pg.Pool,preparedPart,createPublicationDirectory,AwsClient});
export default {
  async fetch(request,env){
    try{return await withFenceSession(attachJournalPort(env,'writer'),scoped=>command.fetch(request,scoped));}
    catch{return new Response(null,{status:503,headers:{'cache-control':'no-store'}});}
  },
  scheduled(event,env){
    return withFenceSession(attachJournalPort(env,'writer'),scoped=>command.scheduled(event,scoped));
  },
};
