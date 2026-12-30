// Trusted offline operator only. No HTTP, Queue, scheduled handler or default
// export. Neither operator can issue a claim, replay a message or invoke Expo send.
import {createNoticeAuthority} from './plan-notice-authority-v3.mjs';
import {createNoticeImporter} from './plan-notice-import-v3.mjs';
import {createNoticeCompanyKey,privateNoticePilot} from './plan-notice-runtime-v3.mjs';
import {reconcileExpoReceipts} from './plan-notice-receipts-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';
import {uuid} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('NOTICE_OPERATOR');};
const check=v=>{if(!v)deny();};
const separate=(env,names)=>check(names.every(name=>env[name]===undefined));
const isolated=`SELECT 1 AS ok WHERE NOT pg_catalog.pg_is_in_recovery()
  AND current_setting('transaction_read_only')='on' AND ${networkIsolated}`;

// Both connections used by the importer must read the primary. Keep the
// actual check on the transaction's own connection, including with a pooler.
function readOnly(pool){
  check(typeof pool?.connect==='function');
  return {async connect(){
    const c=await pool.connect();
    return {
      async query(sql,args){
        if(sql==='BEGIN'||sql==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'){
          const result=await c.query(sql==='BEGIN'?'BEGIN READ ONLY':sql);
          const {rows}=await c.query(isolated);
          check(rows.length===1&&rows[0].ok===1);
          return result;
        }
        check(sql==='SET LOCAL row_security=off'||sql==='COMMIT'||sql==='ROLLBACK'||sql.startsWith('SELECT '));
        return c.query(sql,args);
      },
      release:discard=>c.release(discard),
    };
  }};
}

async function usingPools(Pool,bindings,run){
  const pools=[];
  try{
    const urls=bindings.map(binding=>binding?.connectionString);
    check(typeof Pool==='function'&&new Set(urls).size===urls.length&&
      urls.every(url=>typeof url==='string'&&/^postgres(?:ql)?:\/\//.test(url)));
    for(const connectionString of urls)pools.push(new Pool({connectionString,max:1,
      connectionTimeoutMillis:1500,query_timeout:2500}));
    return await run(...pools);
  }finally{
    const settled=await Promise.allSettled(pools.map(async pool=>pool.end()));
    check(settled.every(r=>r.status==='fulfilled'));
  }
}

function configured(env,operation){
  check(env.PLAN_NOTICE_OPERATOR_MODE===operation);
  separate(env,['PLAN_NOTICE_AUTHORITY','PLAN_NOTICE_QUEUE','PLAN_NOTICE_QUEUE_KEY',
    'PLAN_NOTICE_ACCOUNTS','PLAN_NOTICE_VAULT','PLAN_NOTICE_TICKETS','PLAN_CONSENT_PRIMARY',
    'PLAN_CONSENT_PROJECTION']);
  const pilot=privateNoticePilot(env);
  check(pilot.noticeExpo===undefined);
  return pilot;
}

// Use the existing authority's live capability check for Expo-only routes.
// Only the two read methods reach the importer. It has no transport callback.
// The separate interlock verifies the fence, history and import nonce. Each
// target needs an independent check tied to that same import revision.
export async function refreshPrivateNoticePolicies(Pool,env,revision){
  try{
    const pilot=configured(env,'import-v1');
    separate(env,['PLAN_NOTICE_RECEIPTS','PLAN_NOTICE_EXPO_AUTH','PLAN_NOTICE_EXPO_TOKEN']);
    const db=env.PLAN_DB,interlock=env.PLAN_NOTICE_INTERLOCK,delivery=env.PLAN_NOTICE_DELIVERY;
    const deliveryMode=env.PLAN_NOTICE_DELIVERY_MODE;
    const endpointKey=env.PLAN_NOTICE_ENDPOINT_KEY;
    check(Number.isSafeInteger(revision)&&revision>0&&deliveryMode==='expo-only-v1'&&
      typeof interlock?.acquire==='function'&&typeof delivery?.submit==='function'&&delivery!==interlock&&
      typeof endpointKey==='string'&&/^[a-f0-9]{64}$/.test(endpointKey)&&endpointKey!==env.PLAN_NOTICE_COMPANY_KEY);
    const companyKey=createNoticeCompanyKey(env.PLAN_NOTICE_COMPANY_KEY,pilot);
    return await usingPools(Pool,[env.PLAN_NOTICE_IMPORT_SOURCE,env.PLAN_NOTICE_IMPORT_REVIEW],async(source,review)=>{
      const pool=readOnly(source),vault=readOnly(review);
      const {verifyNoticeImport,resolveTarget}=createNoticeAuthority({
        db,pool,vault,pilot,companyKey,endpointKey,interlock,delivery,deliveryMode,
      });
      const importer=createNoticeImporter({db,pool,pilot,companyKey,verifyNoticeImport,resolveTarget});
      return importer.refresh(revision);
    });
  }catch{deny();}
}

// A historical receipt must remain reconcilable after dispatch stops. No
// live producer approval or claim write is needed. The receipt query checks
// the consumed, primary, scoped Expo vault ledger before any provider read.
export async function reconcilePrivateExpoClaim(Pool,env,claim){
  try{
    const {org,site,baseline}=configured(env,'receipts-v1');
    separate(env,['PLAN_DB','PLAN_NOTICE_IMPORT_SOURCE','PLAN_NOTICE_IMPORT_REVIEW',
      'PLAN_NOTICE_COMPANY_KEY','PLAN_NOTICE_ENDPOINT_KEY','PLAN_NOTICE_DELIVERY',
      'PLAN_NOTICE_DELIVERY_MODE','PLAN_NOTICE_INTERLOCK']);
    check(uuid(claim));
    const expo=env.PLAN_NOTICE_EXPO_AUTH,expoAccessToken=env.PLAN_NOTICE_EXPO_TOKEN;
    return await usingPools(Pool,[env.PLAN_NOTICE_RECEIPTS],vault=>
      reconcileExpoReceipts({org,site,baseline,expo,expoAccessToken,vault,transport:'expo-only-v1'},claim));
  }catch{deny();}
}
