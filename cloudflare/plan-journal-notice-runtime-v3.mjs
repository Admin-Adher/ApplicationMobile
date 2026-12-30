// Production boundary only. The operator importer, receipt reconciler and
// withdrawals must remain available while all producers are stopped.
import {randomBytes} from 'node:crypto';
import {privateNoticePilot} from './plan-notice-runtime-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('NOTICE_JOURNAL');};
const check=v=>{if(!v)deny();};
export function journalNoticeEnv(env,stage){
  try{
    check(['queue','authority','delivery'].includes(stage));
    const pilot=privateNoticePilot(env);
    if(pilot.privateNotices==='preview'){
      check(stage!=='delivery'&&env.PLAN_NOTICE_EXPO_TOKEN===undefined);
      return env;
    }
    check(env.PLAN_JOURNAL_MODE==='independent-v1'&&pilot.noticeExpo===undefined&&
      env.PLAN_JOURNAL_AUTHORIZE===undefined&&env.PLAN_JOURNAL_PROJECT===undefined&&
      env.PLAN_JOURNAL_PROJECTION===undefined);
    if(stage==='delivery'){
      check(env.PLAN_NOTICE_DELIVERY_MODE==='expo-only-v1'&&
        typeof env.PLAN_JOURNAL_READ?.connectionString==='string');
    }else{
      check(env.PLAN_JOURNAL_READ===undefined&&env.PLAN_NOTICE_EXPO_TOKEN===undefined);
      if(stage==='authority')check(env.PLAN_NOTICE_DELIVERY_MODE==='expo-only-v1'&&
        typeof env.PLAN_NOTICE_DELIVERY?.submit==='function');
    }
    return env;
  }catch{deny();}
}

// This reader can execute the scoped read API only. The API takes FOR SHARE
// on the journal scope, checks the fence and refuses every pending operation.
// Keep that exact primary connection open until the guarded callback returns.
const statement=`SELECT plan_journal_api_v3.plan_v3_journal_read($1::uuid,$2::text,$3::text) AS proof
  WHERE NOT pg_catalog.pg_is_in_recovery() AND current_setting('transaction_isolation')='read committed'
    AND current_setting('transaction_read_only')='off' AND ${networkIsolated}`;

export async function withNoticeJournal(pool,attempt,expires,signal,run){
  let client,finished=false;
  const lost=new AbortController(),cancel=()=>lost.abort();
  try{
    const {org,site,baseline,gen}=attempt;
    check(uuid(org)&&id(site)&&uuid(baseline)&&uuid(gen)&&signal instanceof AbortSignal&&
      !signal.aborted&&Number.isSafeInteger(expires)&&expires>Date.now()&&typeof run==='function');
    const active=AbortSignal.any([signal,lost.signal]);
    client=await pool.connect();
    client.once('error',cancel);
    client.once('end',cancel);
    check(!active.aborted&&expires>Date.now()&&
      (await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE')).command==='BEGIN');
    await client.query("SET LOCAL idle_in_transaction_session_timeout='2500ms'");
    const challenge=randomBytes(16).toString('hex'),start=Date.now();
    const result=await client.query(statement,[org,site,challenge]);
    const now=Date.now(),proof=result.rows?.[0]?.proof;
    check(result.command==='SELECT'&&result.rowCount===1&&result.rows.length===1&&
      proof?.org===org&&proof.site===site&&proof.epoch===baseline&&proof.generation===gen&&
      proof.challenge===challenge&&Number.isSafeInteger(proof.observedAt)&&
      now>=start&&now-start<=1000&&proof.observedAt>=start-1500&&proof.observedAt<=now+1500&&
      typeof proof.revision==='string'&&/^(0|[1-9]\d{0,18})$/.test(proof.revision)&&
      BigInt(proof.revision)<=9223372036854775807n&&typeof proof.digest==='string'&&/^[a-f0-9]{64}$/.test(proof.digest)&&
      !active.aborted&&now<expires);
    const value=await run(active);
    check(!active.aborted&&Date.now()<expires&&
      (await client.query('COMMIT')).command==='COMMIT'&&!active.aborted&&Date.now()<expires);
    finished=true;
    return value;
  }catch{deny();}
  finally{
    if(client){
      try{
        client.off('error',cancel);
        client.off('end',cancel);
        // On uncertainty discard the connection and let PostgreSQL abort.
        client.release(!finished);
      }catch{deny();}
    }
  }
}
