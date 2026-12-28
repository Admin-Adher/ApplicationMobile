// Private service composition only. No HTTP entry point or fallback to
// legacy routes. The separate live authority owns cutover, account and
// destination leases and the receipt vault. No credential is stored in D1.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {createD1NoticeRelay} from './plan-notice-relay-v3.mjs';
import {createPrivateNoticeJobs} from './plan-notice-jobs-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_PROVIDER');};
const written=r=>check(r?.success===true&&r.meta?.changes===1);
const fresh=expires=>Number.isSafeInteger(expires)&&Date.now()<expires;
const required=['accountCurrent','membershipCurrent','siteAuthorized','assignmentVerified',
  'consentCurrent','destinationCurrent','writersFenced','deliveryExclusive','legacyFenced','policyCutover'];
// The authority provides a stable opaque fingerprint of the exact set
// of endpoint IDs, owners and versions. Refuse any route or scope drift.
const binding=({attempt,transport,destinations,endpointSet})=>createHash('sha256')
  .update(JSON.stringify([Object.entries(attempt).sort(([a],[b])=>a<b?-1:a>b?1:0),transport,destinations,endpointSet]))
  .digest('hex');
const templates=Object.freeze({
  created:'Une nouvelle réserve est disponible.',
  status:'Le statut d’une réserve a changé.',
  overdue:'Une réserve est en retard.',
  escalation:'Une réserve en retard nécessite votre attention.',
  summary:'Consultez les réserves en retard dans BuildTrack.',
});

// Final single-use barrier after the live provider checkout. All the
// authoritative keys come from the relay's actual immutable claim.
const consume=`INSERT INTO bt_notice_provider_calls(id,transport,destinations)
  SELECT r.id,?,? FROM bt_notice_relay_ready r JOIN bt_notice_claims c USING(id)
  JOIN bt_notice_relay_uses u USING(id) JOIN bt_notice_provider_approvals p USING(id)
  WHERE p.binding=? AND r.id=? AND r.expires=? AND r.digest=? AND c.org=? AND c.site=? AND c.baseline=?
    AND c.gen=? AND c.actor=? AND c.reserve=? AND c.revision=? AND c.role_version=?
    AND c.channel=? AND c.target=? AND c.policy_revision=? AND c.directory_revision=?
    AND c.kind=? AND c.day=? AND c.slot=? AND c.streak=?
    AND EXISTS(SELECT 1 FROM bt_notice_push_summaries s WHERE s.id=r.id)=?`;

async function tickets(response,expected,signal) {
  check(response.status===200&&!response.redirected&&/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''));
  const reader=response.body?.getReader();
  check(reader);
  const bytes=new Uint8Array(65536);
  const stop=()=>reader.cancel().catch(()=>{});
  signal.addEventListener('abort',stop,{once:true});
  let n=0;
  try {
    while(!signal.aborted) {
      const {value,done}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&n+value.length<=bytes.length);
      bytes.set(value,n);n+=value.length;
    }
  } finally {signal.removeEventListener('abort',stop);stop();}
  check(!signal.aborted);
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,n));
  const payload=JSON.parse(raw);
  // Ignore JSON whitespace outside strings only. JSON.parse alone
  // accepts duplicate status and ticket keys, losing prior results.
  check(raw.replace(/"(?:[^"\\]|\\.)*"|\s+/gu,s=>s[0]==='"'?s:'')===JSON.stringify(payload));
  check(!payload.errors&&Array.isArray(payload.data)&&payload.data.length===expected);
  const ids=new Set();
  return payload.data.map(item=>{
    if(item?.status==='ok'){
      check(typeof item.id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(item.id)&&
        !ids.has(item.id)&&!item.details?.error);
      ids.add(item.id);
      return {outcome:'accepted',ticket:item.id};
    }
    // Never delete a token by address. The authority must revoke only
    // the same endpoint version that was checked out for this lease.
    check(item?.status==='error'&&item.details?.error==='DeviceNotRegistered'&&!Object.hasOwn(item,'id'));
    return {outcome:'declined',invalid:true};
  });
}

function provider({db,pilot,noticeAuthority:authority,expoAccessToken}){
  const {org,site,baseline,noticeExpo:expo,privateOverduePush}=pilot;
  const preview=pilot.noticeJobs==='preview';
  check(typeof authority?.authorize==='function'&&(preview||typeof authority.checkout==='function'));
  check(expo===undefined||['standard','bearer'].includes(expo));
  if(!preview&&expo)check(typeof authority.storeExpoTickets==='function'&&
    (expo==='bearer'?typeof expoAccessToken==='string'&&/^[\w.~-]{1,2048}$/.test(expoAccessToken)
      :expoAccessToken===undefined));
  const primary=()=>db.withSession('first-primary');
  function validate(proof,a,claim) {
    check(a?.source==='d1'&&a.org===org&&a.site===site&&a.baseline===baseline&&
      same(proof?.attempt,a)&&proof.claim===claim&&fresh(proof.expires)&&
      required.every(k=>proof[k]===true)&&(claim===null||proof.leaseHeld===true));
    const {transport,destinations}=proof;
    check(typeof proof.endpointSet==='string'&&/^[a-f0-9]{64}$/.test(proof.endpointSet)&&
      Number.isSafeInteger(destinations)&&destinations>0&&destinations<=100&&
      (a.channel==='push'||(a.channel==='email'&&destinations===1))&&
      (transport==='expo'?!!expo&&a.channel==='push':
       transport==='vault'&&typeof authority.deliverPrivate==='function'));
  }
  async function authorize(a,claim=null) {
    check(!preview||claim===null);
    const proof=structuredClone(await authority.authorize(structuredClone(a),claim,preview?'preview':'active'));
    validate(proof,a,claim);
    check(!Object.hasOwn(proof,'tokens'));
    if(claim!==null)written(await primary().prepare(
      'INSERT INTO bt_notice_provider_approvals(id,binding) VALUES(?,?)').bind(claim,binding(proof)).run());
    // Keep the vault's private routing metadata out of the scheduler.
    return {attempt:a,claim,expires:proof.expires,leaseHeld:proof.leaseHeld,
      ...Object.fromEntries(required.map(k=>[k,proof[k]]))};
  }
  async function submit(message,{idempotencyKey,signal},summary) {
    const {claim,expires,nonce}=message;
    const live=()=>check(!preview&&!signal.aborted&&fresh(expires)&&claim===idempotencyKey);
    live();
    const lease=Object.freeze({claim,expires,nonce,summary});
    const result=structuredClone(await authority.checkout(lease));
    const {attempt:a,transport,destinations}=result;
    validate(result,a,claim);
    check(a.nonce===nonce&&result.expires>=expires&&result.leaseCurrent===true&&
      result.sameEndpoints===true&&result.historyClear===true&&
      summary===(a.summary===true)&&summary===(a.kind==='overdue'&&a.channel==='push'&&privateOverduePush==='summary'));
    const template=summary?'summary':a.kind;
    check(Object.hasOwn(templates,template));
    let body;
    if(transport==='expo'){
      const tokens=result.tokens;
      check(Array.isArray(tokens)&&tokens.length===destinations&&
        tokens.every(t=>typeof t==='string'&&/^Expo(?:nent)?PushToken\[[\w-]{1,240}\]$/.test(t))&&
        new Set(tokens.map(t=>t.slice(t.indexOf('[')))).size===tokens.length);
      body=JSON.stringify(tokens.map(to=>({to,title:'BuildTrack',body:templates[template],
        sound:'default',channelId:'buildtrack'})));
    }else check(!Object.hasOwn(result,'tokens'));
    live();
    written(await primary().prepare(consume).bind(transport,destinations,binding(result),claim,expires,
      createHash('sha256').update(nonce).digest('hex'),org,site,baseline,a.gen,a.actor,a.reserve,a.revision,
      a.roleVersion,a.channel,a.target,a.policyRevision,a.directoryRevision,a.kind,a.day,a.slot,a.streak,Number(summary)).run());
    live();
    let report;
    if(transport==='expo') {
      const response=await fetch('https://exp.host/--/api/v2/push/send',{method:'POST',
        redirect:'manual',signal,headers:{'content-type':'application/json',accept:'application/json',
          ...(expo==='bearer'?{authorization:'Bearer '+expoAccessToken}:{})},body});
      const outcomes=await tickets(response,destinations,signal);
      live();
      // Ticket IDs and invalid endpoints stay in the independent receipt
      // vault. A missing write acknowledgement is never a successful send.
      const saved=await authority.storeExpoTickets(lease,structuredClone(outcomes));
      check(same(saved,{claim,stored:destinations}));
      const accepted=outcomes.filter(t=>t.outcome==='accepted').length;
      report={claim,accepted,declined:destinations-accepted};
    }else{
      // SMTP, browser and combined endpoint sets are sent only by a
      // private vault binding with the exact still-live lease. No URL,
      // address, SMTP settings, headers or message body cross this call.
      report=await authority.deliverPrivate(lease,template);
    }
    live();
    const {accepted,declined}=report;
    check(same(report,{claim,accepted,declined})&&Number.isSafeInteger(accepted)&&Number.isSafeInteger(declined)&&
      accepted>=0&&declined>=0&&accepted+declined===destinations);
    written(await primary().prepare('INSERT INTO bt_notice_provider_reports(id,accepted,declined) VALUES(?,?,?)')
      .bind(claim,accepted,declined).run());
    live();
    check(!accepted||!declined);
    return {claim,outcome:accepted?'accepted':'declined'};
  }
  return Object.freeze({authorize,submit:(message,options)=>submit(message,options,false),
    ...(privateOverduePush==='summary'?{submitDailySummary:(message,options)=>submit(message,options,true)}:{})});
}

export function createNoticeWorker(options) {
  const pilot=structuredClone(options?.pilot);
  check(pilot?.privateNoticeSource==='d1'&&pilot.noticeGateway==='private-v1'&&
    pilot.noticeJobs===pilot.privateNotices&&['preview','active'].includes(pilot.noticeJobs));
  const noticeProvider=provider({...options,pilot});
  const noticeRelay=pilot.noticeJobs==='active'?createD1NoticeRelay({...options,pilot,noticeProvider}):undefined;
  return createPrivateNoticeJobs({...options,pilot,noticeRelay,verifyPrivateRecipient:noticeProvider.authorize});
}

// Operator only. In-flight and partial attempts must be reconciled in the
// vault together with the relay and worker ledgers. Never resubmit a gap.
export async function noticeProviderCounts(db,{org,site,baseline}={}) {
  try {
    check([org,site,baseline].every(x=>typeof x==='string'&&x.length>0&&x!=='*'));
    const row=await db.withSession('first-primary').prepare(`SELECT count(*) AS approvals,
      count(c.id) AS calls,count(p.id) AS reports,
      coalesce(sum(c.destinations),0) AS destinations,
      coalesce(sum(p.accepted),0) AS accepted,coalesce(sum(p.declined),0) AS declined,
      count(CASE WHEN p.accepted>0 AND p.declined>0 THEN 1 END) AS partial,
      count(CASE WHEN c.id IS NOT NULL AND p.id IS NULL THEN 1 END) AS unconfirmed
      FROM bt_notice_claims n JOIN bt_notice_provider_approvals a USING(id)
      LEFT JOIN bt_notice_provider_calls c USING(id) LEFT JOIN bt_notice_provider_reports p USING(id)
      WHERE n.org=? AND n.site=? AND n.baseline=? AND n.mode='private'`).bind(org,site,baseline).first();
    const counts={};
    for(const k of ['approvals','calls','reports','destinations','accepted','declined','partial','unconfirmed']){
      check(Number.isSafeInteger(row?.[k])&&row[k]>=0);
      counts[k]=row[k];
    }
    check(counts.calls<=counts.approvals&&counts.calls===counts.reports+counts.unconfirmed&&
      counts.accepted+counts.declined<=counts.destinations&&counts.partial<=counts.reports);
    return Object.freeze(counts);
  }catch{throw Error('NOTICE_PROVIDER_AUDIT');}
}
