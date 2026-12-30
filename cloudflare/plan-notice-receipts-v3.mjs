// Private operator only. This module cannot submit, reopen a claim or
// obtain an endpoint. Ask Expo only about unresolved, persisted tickets.
import {readExpoReply} from './plan-notice-expo-response-v3.mjs';
import {uuid,id} from './plan-photo-types-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_RECEIPTS');};
const lookup=`SELECT t.position,t.ticket,g.proof->>'destinations' AS expected,
    CASE WHEN t.invalid THEN 'DeviceNotRegistered' ELSE r.outcome END AS outcome
  FROM private.plan_notice_grants g JOIN private.plan_notice_tickets t USING(claim)
  LEFT JOIN private.plan_notice_receipts r USING(ticket)
  WHERE g.org=$1 AND g.site=$2 AND g.proof->'attempt'->>'baseline'=$3 AND g.claim=$4
    AND g.channel='push' AND g.proof->>'transport'='expo' AND NOT pg_catalog.pg_is_in_recovery()
  ORDER BY t.position LIMIT 101`;
const save=`INSERT INTO private.plan_notice_receipts(ticket,outcome)
  SELECT ticket,outcome FROM jsonb_to_recordset($1::jsonb) AS v(ticket text,outcome text)
  ON CONFLICT(ticket) DO NOTHING`;
// The operator opts into the private Expo path explicitly. Never poll for
// an email, web, unconsumed, cross-baseline or partially registered set.
const vaultLookup=`SELECT t.position,t.ticket,g.proof->>'destinations' AS expected,
    CASE WHEN t.invalid THEN 'DeviceNotRegistered' ELSE r.outcome END AS outcome
  FROM private.plan_notice_grants g JOIN private.plan_notice_tickets t USING(claim)
  JOIN private.plan_consent_consumed k USING(claim)
  LEFT JOIN private.plan_notice_receipts r USING(ticket)
  WHERE g.org=$1 AND g.site=$2 AND g.proof->'attempt'->>'baseline'=$3 AND g.claim=$4
    AND g.channel='push' AND g.proof->>'transport'='vault' AND g.proof->>'provider'='expo-only-v1'
    AND NOT pg_catalog.pg_is_in_recovery()
    AND t.endpoint=g.versions->>t.position AND jsonb_array_length(g.versions)=(g.proof->>'destinations')::int
    AND ${networkIsolated}
  ORDER BY t.position LIMIT 101`;

function outcomes(data,ids){
  check(data&&Object.getPrototypeOf(data)===Object.prototype);
  return Object.entries(data).map(([ticket,r])=>{
    check(ids.includes(ticket)&&r&&Object.getPrototypeOf(r)===Object.prototype&&!Object.hasOwn(r,'error'));
    if(r.status==='ok'){
      check(!Object.hasOwn(r,'message')&&(!Object.hasOwn(r,'details')||
        (r.details&&Object.getPrototypeOf(r.details)===Object.prototype&&!Object.hasOwn(r.details,'error'))));
      return {ticket,outcome:'ok'};
    }
    const error=r.details?.error;
    check(r.status==='error'&&typeof error==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(error));
    return {ticket,outcome:error==='DeviceNotRegistered'?error:'failed'};
  });
}

export async function reconcileExpoReceipts(options,claim){
  try{
    const {org,site,baseline,expo,expoAccessToken:token,vault}=options;
    const transport=options.transport===undefined?'expo':options.transport;
    check(transport==='expo'||transport==='expo-only-v1');
    check(uuid(org)&&id(site)&&uuid(baseline)&&uuid(claim)&&typeof vault?.connect==='function'&&
      (expo==='bearer'?typeof token==='string'&&/^[\w.~-]{1,2048}$/.test(token):expo==='standard'&&token===undefined));
    async function query(sql,args){
      const c=await vault.connect();
      let discard=true;
      try{
        const result=await c.query(sql,args);
        discard=false;
        return result;
      }finally{c.release(discard);}
    }
    async function read(){
      const {rows}=await query(transport==='expo'?lookup:vaultLookup,[org,site,baseline,claim]);
      check(rows.length>0&&rows.length<=100&&rows.every((r,i)=>r.position===i&&Number(r.expected)===rows.length&&
        [null,'ok','failed','DeviceNotRegistered'].includes(r.outcome)&&
        (r.ticket===null?r.outcome==='DeviceNotRegistered':typeof r.ticket==='string'&&/^[\w-]{1,128}$/.test(r.ticket))));
      return rows;
    }
    let rows=await read();
    const ids=rows.filter(r=>r.outcome===null).map(r=>r.ticket);
    if(ids.length){
      const signal=AbortSignal.timeout(5000);
      const response=await fetch('https://exp.host/--/api/v2/push/getReceipts',{
        method:'POST',redirect:'manual',signal,body:JSON.stringify({ids}),
        headers:{'content-type':'application/json',accept:'application/json',...(token?{authorization:'Bearer '+token}:{})},
      });
      const reply=await readExpoReply(response,signal);
      check(Object.keys(reply).length===1&&Object.hasOwn(reply,'data'));
      const records=outcomes(reply.data,ids);
      if(records.length){
        // A concurrent poll or lost acknowledgement cannot overwrite a
        // terminal outcome. Confirm the committed rows on the primary.
        await query(save,[JSON.stringify(records)]);
        rows=await read();
        check(records.every(r=>rows.some(s=>s.ticket===r.ticket&&s.outcome===r.outcome)));
      }
    }
    const count=value=>rows.filter(r=>r.outcome===value).length;
    return Object.freeze({ok:count('ok'),invalid:count('DeviceNotRegistered'),failed:count('failed'),pending:count(null)});
  }catch{throw Error('NOTICE_RECEIPTS');}
}
