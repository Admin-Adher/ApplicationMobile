// Private verifier only. Inject a dedicated pg.Pool with an independently
// enrolled login. No endpoint, connection string, key or generic SQL RPC.
import {randomBytes} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {createPlanIntentStore} from './plan-journal-intent-store-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const query='SELECT plan_intent_api_v3.entry($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::bytea,$7::text) AS proof';
const prefix=Buffer.from('bt-intent-1:','utf8');
const max=name=>name.startsWith('intent:')?1048604:8220;
function ciphertext(name,value){
  check(typeof value==='string'&&value.length<=4*Math.ceil(max(name)/3));
  const raw=Buffer.from(value,'base64');
  check(raw.length>=29&&raw.length<=max(name)&&raw.toString('base64')===value);
  return raw;
}

// The encrypted adapter uses a single-key, ordered transaction. Get acquires
// the SQL scope lock even when the key is absent. The subsequent create
// rechecks the authoritative quotas in SQL and does not rely on count().
export function postgresPlanIntentStorage({pool,scope}){
  const {org,site,epoch}=scope;
  check(uuid(org)&&id(site)&&uuid(epoch)&&typeof pool?.connect==='function'&&!pool.withSession&&!pool.prepare);
  return Object.freeze({async transaction(work,signal){
    let client,open=false,inFlight=false,committed=false,broken=false;
    const healthy=()=>check(!signal.aborted&&!broken);
    const stop=()=>{broken=true;};
    try{
      check(signal instanceof AbortSignal&&typeof work==='function');
      healthy();
      client=await pool.connect();
      healthy();
      signal.addEventListener('abort',stop,{once:true});
      const run=async(text,command,values)=>{
        healthy();
        const result=await client.query({text,values,query_timeout:1200});
        healthy();
        check(result?.command===command);
        return result;
      };
      await run('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE','BEGIN');
      await run(`SELECT set_config('statement_timeout','1s',true),
        set_config('idle_in_transaction_session_timeout','2s',true),set_config('synchronous_commit','on',true)`,'SELECT');
      open=true;
      let key,absent=false,counted=false,written=false;
      async function invoke(action,name,value){
        try{
          check(open&&!inFlight&&!written);
          inFlight=true;
          if(action==='get'){
            check(key===undefined&&typeof name==='string'&&/^(intent|grant|stage|receipt):[a-f0-9]{64}$/.test(name));
            key=name;
          }else if(action==='count'){
            check(absent&&!counted&&key.startsWith('intent:')&&name==='intent:');
            counted=true;
          }else check(action==='create'&&absent&&name===key&&(!name.startsWith('intent:')||counted));
          const frame=action==='create'?Buffer.concat([prefix,ciphertext(name,value)]):null;
          const challenge=randomBytes(16).toString('hex'),start=Date.now();
          const r=await run(query,'SELECT',[org,site,epoch,action,name,frame,challenge]);
          const p=r.rows?.[0]?.proof,now=Date.now();
          check(r.rowCount===1&&r.rows?.length===1&&Object.keys(r.rows[0]).length===1&&
            p&&Object.keys(p).sort().join(',')==='challenge,observedAt,value'&&p.challenge===challenge&&
            Number.isSafeInteger(p.observedAt)&&p.observedAt>=start-1500&&p.observedAt<=now+1500&&
            now>=start&&now-start<=1200);
          if(action==='get'){
            absent=p.value===null;
            if(!absent)ciphertext(name,p.value);
          }else if(action==='count'){
            check(Number.isSafeInteger(p.value)&&p.value>=0&&p.value<=100000);
          }else{
            check(p.value===true);
            written=true;
          }
          return p.value;
        }catch{broken=true;deny();}
        finally{inFlight=false;}
      }
      const result=await work(Object.freeze({
        get:name=>invoke('get',name),count:name=>invoke('count',name),create:(name,value)=>invoke('create',name,value),
      }));
      open=false;
      check(!inFlight&&key!==undefined);
      await run('COMMIT','COMMIT');
      committed=true;
      return result;
    }catch{deny();}
    finally{
      open=false;
      signal?.removeEventListener('abort',stop);
      // Discard ambiguous connections. Closing rolls back an unfinished
      // transaction. A lost commit acknowledgement is never retried.
      client?.release(!committed);
    }
  }});
}

export function createPostgresPlanIntentStore({pool,readPool,scope,key,maxOperations,ttlMs}){
  check(pool!==readPool);
  const storage=postgresPlanIntentStorage({pool,scope});
  return createPlanIntentStore({scope,key,storage,readPool,maxOperations,ttlMs});
}
