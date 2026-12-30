// Expo-only, behind the independent consent interlock. The calling service
// supplies a one-use job. It never supplies an address, body, origin or key.
import {isDeepStrictEqual as same} from 'node:util';
import {privateNoticePilot} from './plan-notice-runtime-v3.mjs';
import {createConsentGuard} from './plan-consent-guard-v3.mjs';
import {noticeEndpoints} from './plan-notice-authority-v3.mjs';
import {withNoticeJournal,journalNoticeEnv} from './plan-journal-notice-runtime-v3.mjs';
import {sendExpoBatch,templates} from './plan-notice-expo-send-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_DELIVERY');};
const ready=['accountCurrent','membershipCurrent','siteAuthorized','assignmentVerified',
  'consentCurrent','destinationCurrent','writersFenced','deliveryExclusive','legacyFenced',
  'policyCutover','leaseHeld'];

// Keep ticket persistence on a distinct insert-only credential. A checkout
// alone cannot authorize a ticket. Recheck the immutable set and order in
// one INSERT, independent of the final consent transaction's commit.
const allowed=`NOT pg_catalog.pg_is_in_recovery() AND current_setting('role')='none'
  AND current_setting('session_replication_role')='origin'
  AND EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin
    AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
    AND rolname NOT IN ('postgres','anon','authenticated','service_role','authenticator')
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member=pg_roles.oid))
  AND has_table_privilege('private.plan_notice_tickets','INSERT')
  AND NOT has_table_privilege('private.plan_notice_tickets','UPDATE,DELETE,TRUNCATE,TRIGGER')
  AND NOT has_any_column_privilege('private.plan_notice_tickets','UPDATE')
  AND NOT EXISTS (SELECT FROM unnest(ARRAY['private.plan_notice_grants','private.plan_notice_checkouts',
    'private.plan_notice_submissions','private.plan_consent_consumed','private.plan_notice_receipts']) AS l(name)
    WHERE has_any_column_privilege(l.name,'INSERT,UPDATE') OR has_table_privilege(l.name,'DELETE,TRUNCATE,TRIGGER'))
  AND ${networkIsolated}`;
const matching=`FROM private.plan_notice_grants g JOIN private.plan_notice_checkouts x USING(claim)
  JOIN private.plan_notice_submissions s USING(claim)
  WHERE g.claim=$1 AND g.org=$2 AND g.site=$3 AND g.channel='push'
    AND g.proof->'attempt'->>'baseline'=$4 AND g.proof->>'transport'='vault'
    AND g.proof->>'provider'='expo-only-v1' AND g.proof->>'endpointSet'=$5 AND x.lease=$6::jsonb
    AND NOT EXISTS (SELECT FROM private.plan_notice_tickets t WHERE t.claim=g.claim)
    AND ${allowed}`;
const preflight=`SELECT 1 AS ok ${matching}
  AND NOT EXISTS (SELECT FROM private.plan_consent_consumed k WHERE k.claim=g.claim)`;
// A DeviceNotRegistered receipt may have arrived after the authority's
// checkout. Check each exact version again while the consent locks are held.
const current=`SELECT 1 AS ok ${matching}
  AND EXISTS (SELECT FROM private.plan_consent_consumed k WHERE k.claim=g.claim)
  AND g.versions=$7::jsonb AND NOT EXISTS (
    SELECT FROM private.plan_notice_tickets t LEFT JOIN private.plan_notice_receipts r USING(ticket)
    WHERE (t.invalid OR r.outcome='DeviceNotRegistered')
      AND t.endpoint IN (SELECT jsonb_array_elements_text(g.versions)))`;
const persist=`INSERT INTO private.plan_notice_tickets(claim,position,endpoint,ticket,invalid)
  SELECT g.claim,(v.ordinality-1)::int,g.versions->>(v.ordinality-1)::int,
    v.item->>'ticket',(v.item->>'invalid')::boolean
  FROM (SELECT g.claim,g.versions ${matching}
    AND EXISTS (SELECT FROM private.plan_consent_consumed k WHERE k.claim=g.claim)
    AND g.versions=$7::jsonb AND jsonb_array_length(g.versions)=jsonb_array_length($8::jsonb)
  ) g CROSS JOIN LATERAL jsonb_array_elements($8::jsonb) WITH ORDINALITY AS v(item,ordinality)`;

export async function deliveryRpc(Pool,env,args){
  const pools=[];
  let ledger,finished=false;
  try{
    const pilot=privateNoticePilot(env);
    check(pilot.privateNotices==='active'&&pilot.noticeExpo===undefined&&
      env.PLAN_NOTICE_DELIVERY_MODE==='expo-only-v1'&&Array.isArray(args)&&args.length===1&&
      ['PLAN_NOTICE_VAULT','PLAN_NOTICE_ACCOUNTS','PLAN_NOTICE_COMPANY_KEY','PLAN_NOTICE_QUEUE_KEY',
       'PLAN_NOTICE_INTERLOCK','PLAN_NOTICE_AUTHORITY','PLAN_NOTICE_QUEUE','PLAN_NOTICE_DELIVERY']
        .every(k=>env[k]===undefined));
    const endpointKey=env.PLAN_NOTICE_ENDPOINT_KEY,expo=env.PLAN_NOTICE_EXPO_AUTH,
      expoAccessToken=env.PLAN_NOTICE_EXPO_TOKEN,db=env.PLAN_DB,fence=env.PLAN_FENCE;
    check(typeof db?.withSession==='function'&&typeof fence?.verifyFence==='function'&&
      typeof endpointKey==='string'&&/^[a-f0-9]{64}$/.test(endpointKey)&&
      (expo==='bearer'?typeof expoAccessToken==='string'&&/^[\w.~-]{1,2048}$/.test(expoAccessToken)&&
        expoAccessToken!==endpointKey:expo==='standard'&&expoAccessToken===undefined));
    const job=structuredClone(args[0]),{lease,proof,template}=job;
    const {attempt,claim,endpointSet}=proof;
    check(same(job,{lease,proof,template})&&proof.transport==='vault'&&proof.provider==='expo-only-v1'&&attempt.channel==='push'&&
      attempt.org===pilot.org&&attempt.site===pilot.site&&attempt.baseline===pilot.baseline&&
      ready.every(k=>proof[k]===true)&&lease.claim===claim&&lease.expires>Date.now()&&
      Object.hasOwn(templates,template)&&template===(lease.summary?'summary':attempt.kind));
    journalNoticeEnv(env,'delivery');
    const connections=[env.PLAN_CONSENT_PRIMARY,env.PLAN_CONSENT_PROJECTION,env.PLAN_NOTICE_TICKETS,
      env.PLAN_JOURNAL_READ].map(b=>b?.connectionString);
    check(connections.every(c=>typeof c==='string'&&/^postgres(?:ql)?:\/\//.test(c))&&
      new Set(connections).size===connections.length);
    for(const connectionString of connections)pools.push(new Pool({connectionString,max:1,
      connectionTimeoutMillis:1000,query_timeout:1500}));
    const [pool,projectionPool,tickets,journal]=pools;
    journal.on?.('error',()=>{ /* pg discards a broken idle socket. */ });
    const guard=createConsentGuard({pool,projectionPool,pilot,endpointKey,db,fence});
    const scope=[claim,pilot.org,pilot.site,pilot.baseline,endpointSet,lease];
    ledger=await tickets.connect();
    const {rows}=await ledger.query(preflight,scope);
    check(rows.length===1&&rows[0].ok===1);
    // Check once before irreversible consumption to avoid wasting a claim
    // during an outage. Only the second transaction protects the handoff.
    await withNoticeJournal(journal,attempt,lease.expires,AbortSignal.timeout(1500),()=>null);
    const report=await guard.consume(job,async handoff=>{
      const {rows}=handoff;
      const deliver=async signal=>{
        check(handoff.claim===claim&&handoff.template===template&&rows.length===proof.destinations&&
          rows.every(r=>r.sole===true&&r.kind==='expo'));
        const verified=noticeEndpoints(endpointKey,attempt,rows);
        check(verified.endpointSet===endpointSet&&verified.target===attempt.target&&!signal.aborted);
        const sealed=[...scope,JSON.stringify(verified.versions)];
        const veto=await ledger.query(current,sealed);
        check(veto.rows.length===1&&veto.rows[0].ok===1&&Date.now()<lease.expires);
        const outcomes=await sendExpoBatch({tokens:rows.map(r=>r.address),template,signal,expo,expoAccessToken});
        // Preserve even a partial outcome. An expired or lost acknowledgement
        // can never release the consumed claim for a second submission.
        const records=outcomes.map(r=>({ticket:r.ticket??null,invalid:r.invalid===true}));
        const saved=await ledger.query(persist,[...sealed,JSON.stringify(records)]);
        check(saved.rowCount===rows.length);
        const declined=records.filter(r=>r.invalid).length;
        return {claim,accepted:records.length-declined,declined};
      };
      return withNoticeJournal(journal,attempt,lease.expires,handoff.signal,deliver);
    });
    finished=true;
    return report;
  }catch{throw Error('NOTICE_DELIVERY');}
  finally{
    let failed=false;
    try{ledger?.release(!finished);}catch{failed=true;}
    const status=await Promise.allSettled(pools.map(async p=>p.end()));
    check(!failed&&status.every(r=>r.status==='fulfilled'));
  }
}
