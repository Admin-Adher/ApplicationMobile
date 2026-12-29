// Service binding only. The import methods and receipt reconciler belong
// to the offline operator. Never return the authority object over RPC.
import {createNoticeAuthority} from './plan-notice-authority-v3.mjs';
import {privateNoticePilot,createNoticeCompanyKey} from './plan-notice-runtime-v3.mjs';

const allowed=new Map([['history',1],['verifyNoticeFence',1],['authorize',3],
  ['checkout',1],['releaseExpo',1],['storeExpoTickets',2],['deliverPrivate',2]]);
const check=v=>{if(!v)throw Error('NOTICE_AUTHORITY');};
export async function noticeRpc(Pool,env,name,args){
  let pool,vault;
  try{
    check(allowed.has(name)&&Array.isArray(args)&&args.length===allowed.get(name));
    const pilot=privateNoticePilot(env);
    check(pilot.privateNotices==='active'||['history','verifyNoticeFence','authorize'].includes(name));
    const db=env.PLAN_DB,interlock=env.PLAN_NOTICE_INTERLOCK,delivery=env.PLAN_NOTICE_DELIVERY;
    const deliveryMode=env.PLAN_NOTICE_DELIVERY_MODE;
    check(delivery===undefined?deliveryMode===undefined:
      deliveryMode==='expo-only-v1'&&pilot.noticeExpo===undefined&&pilot.privateNotices==='active');
    const endpointKey=env.PLAN_NOTICE_ENDPOINT_KEY;
    const companyKey=createNoticeCompanyKey(env.PLAN_NOTICE_COMPANY_KEY,pilot);
    const accounts=env.PLAN_NOTICE_ACCOUNTS?.connectionString,ledger=env.PLAN_NOTICE_VAULT?.connectionString;
    check(typeof Pool==='function'&&accounts!==ledger&&
      [accounts,ledger].every(s=>typeof s==='string'&&/^postgres(?:ql)?:\/\//.test(s))&&
      typeof endpointKey==='string'&&/^[a-f0-9]{64}$/.test(endpointKey)&&endpointKey!==env.PLAN_NOTICE_COMPANY_KEY&&
      env.PLAN_NOTICE_QUEUE_KEY===undefined&&env.PLAN_NOTICE_EXPO_TOKEN===undefined&&
      typeof interlock?.acquire==='function'&&typeof db?.withSession==='function'&&
      (delivery===undefined||typeof delivery?.submit==='function'&&delivery!==interlock));
    const connect=connectionString=>new Pool({connectionString,max:1,connectionTimeoutMillis:2500,query_timeout:3500});
    pool=connect(accounts);
    vault=connect(ledger);
    const service=createNoticeAuthority({db,pool,vault,pilot,companyKey,endpointKey,interlock,delivery,deliveryMode,journalMode:env.PLAN_JOURNAL_MODE});
    return await service[name](...args);
  }catch{throw Error('NOTICE_AUTHORITY');}
  finally{
    const closed=await Promise.allSettled([pool,vault].map(async p=>p?.end()));
    check(closed.every(r=>r.status==='fulfilled'));
  }
}
