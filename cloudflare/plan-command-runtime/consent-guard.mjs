// Service binding only. No endpoints, SMTP, push credentials or consumer.
import {WorkerEntrypoint} from 'cloudflare:workers';
import pg from 'pg';
import {privateNoticePilot} from '../plan-notice-runtime-v3.mjs';
import {createConsentGuard} from '../plan-consent-guard-v3.mjs';

export default class ConsentGuard extends WorkerEntrypoint {
  async acquire(request){
    let pool,projectionPool;
    try{
      const env=this.env,connectionString=env.PLAN_CONSENT_PRIMARY?.connectionString;
      if(typeof connectionString!=='string'||!/^postgres(?:ql)?:\/\//.test(connectionString)||
        ['PLAN_NOTICE_VAULT','PLAN_NOTICE_ACCOUNTS','PLAN_NOTICE_DELIVERY','PLAN_DB',
          'PLAN_NOTICE_EXPO_TOKEN','PLAN_NOTICE_COMPANY_KEY','PLAN_NOTICE_QUEUE_KEY']
          .some(k=>env[k]!==undefined))throw Error();
      const pilot={...privateNoticePilot(env),journalFence:env.PLAN_JOURNAL_MODE};
      if(pilot.privateNotices==='active'&&pilot.journalFence!=='independent-v1')throw Error();
      if(env.PLAN_CONSENT_PROJECTION!==undefined){
        const address=env.PLAN_CONSENT_PROJECTION?.connectionString;
        if(typeof address!=='string'||!/^postgres(?:ql)?:\/\//.test(address)||address===connectionString)throw Error();
        projectionPool=new pg.Pool({connectionString:address,max:1,connectionTimeoutMillis:1000,query_timeout:1500});
      }
      pool=new pg.Pool({connectionString,max:1,connectionTimeoutMillis:1000,query_timeout:1500});
      return await createConsentGuard({pool,projectionPool,pilot,endpointKey:env.PLAN_NOTICE_ENDPOINT_KEY,
        fence:env.PLAN_FENCE}).acquire(request);
    }catch{throw Error('CONSENT_CLOSED');}
    finally{try{await Promise.all([pool?.end(),projectionPool?.end()]);}catch{throw Error('CONSENT_CLOSED');}}
  }
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
