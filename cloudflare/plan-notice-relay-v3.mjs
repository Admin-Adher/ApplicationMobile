// Service binding only. This module has no public fetch export, address
// resolution, provider credentials or default delivery implementation.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {privateNoticeRecipients} from './plan-notice-import-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_RELAY');};
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const nonceId=x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x);
const digest=x=>createHash('sha256').update(x).digest('hex');
const opaque=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const fields=['org','site','baseline','gen','actor','roleVersion','reserve','revision','channel','target',
  'directoryRevision','policyRevision','kind','slot','day','streak','daysLate','role','companyId','nonce'];
export function validAttempt(a,pin,d1,summaries) {
  const event=['status','created'].includes(a.kind);
  const summary=summaries&&a.kind==='overdue'&&a.channel==='push';
  return Object.getPrototypeOf(a)===Object.prototype&&Object.keys(a).length===fields.length+Number(d1)+Number(summary)&&
    (!summary||(Object.hasOwn(a,'summary')&&a.summary===true))&&
    (!d1||(Object.hasOwn(a,'source')&&a.source==='d1'))&&
    fields.every(k=>Object.hasOwn(a,k))&&uuid(a.gen)&&nonceId(a.nonce)&&
    pin&&pin.roleVersion===a.roleVersion&&pin.role===a.role&&
    (pin.companyId===null?a.companyId===null:opaque(a.companyId))&&
    typeof a.reserve==='string'&&a.reserve.length>0&&a.reserve.length<=255&&a.reserve===a.reserve.trim()&&
    !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(a.reserve)&&
    ['push','email'].includes(a.channel)&&opaque(a.target)&&
    [a.revision,a.directoryRevision,a.policyRevision,a.daysLate,a.streak].every(n=>Number.isSafeInteger(n)&&n>=0)&&
    a.directoryRevision>0&&a.policyRevision>=a.directoryRevision&&a.day===new Date().toISOString().slice(0,10)&&
    (event?typeof a.slot==='string'&&a.slot.startsWith('event/')&&uuid(a.slot.slice(6))&&
        a.streak===0&&a.daysLate===0&&a.revision>0:
      ['escalation','overdue'].includes(a.kind)&&a.slot==='day/'+a.day&&a.daysLate>0&&
        a.streak>=1&&a.streak<=7&&(a.kind!=='escalation'||a.role==='admin'));
}
const accepted=x=>x==='accepted'||x==='declined';
const fresh=x=>Number.isSafeInteger(x)&&x>Date.now();
const wrote=r=>check(r?.success===true&&r.meta?.changes===1);

const issue=`INSERT INTO bt_notice_relay_leases(id,digest,expires)
  SELECT c.id,?,min(c.deadline,?) FROM bt_notice_claims c
  JOIN bt_notice_current p ON p.org=c.org AND p.site=c.site AND p.baseline=c.baseline
    AND p.actor=c.actor AND p.channel=c.channel AND p.policyRevision=c.policy_revision
    AND p.directoryRevision=c.directory_revision AND p.target=c.target
  WHERE c.id=? AND c.mode='private' AND c.org=? AND c.site=? AND c.baseline=? AND c.gen=?
    AND c.actor=? AND c.reserve=? AND c.revision=? AND c.channel=? AND c.target=?
    AND c.role_version=? AND c.policy_revision=? AND c.directory_revision=?
    AND c.kind=? AND c.day=? AND c.slot=? AND c.streak=?
    AND EXISTS(SELECT 1 FROM bt_notice_push_summaries s WHERE s.id=c.id)=?
    AND json_extract(p.preferences,'$.private_role')=?
    AND json_extract(p.preferences,'$.private_company') IS ?`;
const match=`r.id=? AND r.digest=? AND r.expires=? AND r.org=? AND r.site=? AND r.baseline=?`;
const spend=`INSERT INTO bt_notice_relay_uses(id)
  SELECT r.id FROM bt_notice_relay_ready r WHERE ${match}
    AND EXISTS(SELECT 1 FROM bt_notice_push_summaries s WHERE s.id=r.id)=?
    AND NOT EXISTS(SELECT 1 FROM bt_notice_relay_uses WHERE id=r.id)`;
const confirm=`SELECT 1 AS ok FROM bt_notice_relay_ready r JOIN bt_notice_relay_uses u USING(id)
  WHERE ${match} AND NOT EXISTS(SELECT 1 FROM bt_notice_relay_receipts WHERE id=r.id)`;

async function envelope(request,signal,summary) {
  const endpoint=summary?'daily-summary':'submit';
  check(request.method==='POST'&&request.url==='https://notice.internal/v3/'+endpoint&&
    request.headers.get('content-type')==='application/json'&&
    !['authorization','cookie','content-encoding'].some(h=>request.headers.has(h)));
  const reader=request.body?.getReader();
  check(reader);
  const cancel=()=>{reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  const bytes=new Uint8Array(256);
  let length=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      check(!signal.aborted&&value instanceof Uint8Array&&value.length>0&&length+value.length<=bytes.length);
      bytes.set(value,length);length+=value.length;
    }
  } finally {signal.removeEventListener('abort',cancel);cancel();}
  // A single canonical shape rejects ambiguous or duplicated JSON keys.
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
  const {claim,expires,nonce}=JSON.parse(text);
  check(uuid(claim)&&nonceId(nonce)&&fresh(expires)&&request.headers.get('idempotency-key')===claim&&
    JSON.stringify({claim,expires,nonce})===text);
  return Object.freeze({claim,expires,nonce});
}

export function createD1NoticeRelay({db,pilot,noticeProvider}={}) {
  const scope=structuredClone(pilot);
  const {org,site,baseline}=scope??{};
  check(scope?.enabled===true&&scope.dataStore==='d1'&&scope.noticeImport===true&&
    scope.privateNotices==='active'&&scope.noticeJobs==='active'&&scope.noticeRelay==='d1'&&
    uuid(org)&&uuid(baseline)&&typeof site==='string'&&site.trim()===site&&site.length>0&&
    site.length<=255&&site!=='*'&&typeof db?.withSession==='function'&&
    typeof noticeProvider?.authorize==='function'&&typeof noticeProvider?.submit==='function');
  const d1=scope.privateNoticeSource==='d1';
  const summaries=scope.privateOverduePush==='summary';
  check(scope.privateOverduePush===undefined||(summaries&&typeof noticeProvider.submitDailySummary==='function'&&
    noticeProvider.submitDailySummary!==noticeProvider.submit));
  check(scope.privateNoticeSource===undefined||d1);
  const pins=privateNoticeRecipients(scope);
  const primary=()=>db.withSession('first-primary');

  // The verifier holds the independent live interlock through provider
  // submission. The first approval is deliberately incapable of sending.
  async function authorize(input,claim=null) {
    try {
      const a=Object.freeze(structuredClone(input));
      const pin=pins.get(a.actor);
      check(a.org===org&&a.site===site&&a.baseline===baseline&&validAttempt(a,pin,d1,summaries)&&
        (claim===null||uuid(claim)));
      const proof=await noticeProvider.authorize(a,claim);
      check(same(proof?.attempt,a)&&proof.claim===claim&&fresh(proof.expires)&&
        proof.siteAuthorized===true&&proof.assignmentVerified===true&&
        proof.accountCurrent===true&&proof.consentCurrent===true&&proof.destinationCurrent===true&&
        proof.writersFenced===true&&proof.deliveryExclusive===true&&proof.legacyFenced===true);
      if(d1)check(proof.membershipCurrent===true&&proof.policyCutover===true);
      const expires=Math.min(proof.expires,Date.now()+30000);
      if(claim!==null){
        check(proof.leaseHeld===true);
        wrote(await primary().prepare(issue).bind(digest(a.nonce),expires,claim,org,site,baseline,a.gen,
          a.actor,a.reserve,a.revision,a.channel,a.target,a.roleVersion,a.policyRevision,a.directoryRevision,
          a.kind,a.day,a.slot,a.streak,Number(a.summary===true),a.role,a.companyId).run());
      }
      check(fresh(expires));
      return {attempt:a,expires,...(d1?{membershipCurrent:true,policyCutover:true}:{}),siteAuthorized:true,assignmentVerified:true,
        accountCurrent:true,consentCurrent:true,destinationCurrent:true,writersFenced:true,deliveryExclusive:true};
    } catch {throw Error('NOTICE_RELAY');}
  }

  async function dispatch(request,summary) {
    const headers={'cache-control':'private, no-store'};
    const abort=new AbortController();
    const stop=()=>abort.abort();
    const interrupted=new Promise((_,reject)=>{
      abort.signal.addEventListener('abort',()=>reject(Error('NOTICE_RELAY')),{once:true});
    });
    const deadline=Date.now()+2500;
    const timer=setTimeout(stop,2500);
    let leaseTimer;
    async function once(){
      const message=await envelope(request,abort.signal,summary);
      const {claim,expires,nonce}=message;
      const until=Math.min(deadline,expires);
      check(!abort.signal.aborted&&fresh(until));
      leaseTimer=setTimeout(stop,until-Date.now());
      const args=[claim,digest(nonce),expires,org,site,baseline];
      wrote(await primary().prepare(spend).bind(...args,Number(summary)).run());
      // Fail closed on lost write acknowledgement, expiry or withdrawal
      // between the atomic consumption and the independent final check.
      const current=await primary().prepare(confirm).bind(...args).first();
      check(!abort.signal.aborted&&fresh(until)&&current?.ok===1);
      const method=summary?'submitDailySummary':'submit';
      const receipt=await noticeProvider[method](message,{idempotencyKey:claim,signal:abort.signal});
      const outcome=receipt?.outcome;
      // Delayed timers must not promote a late answer into a receipt.
      check(!abort.signal.aborted&&fresh(until)&&accepted(outcome)&&same(receipt,{claim,outcome}));
      wrote(await primary().prepare('INSERT INTO bt_notice_relay_receipts(id,outcome) VALUES(?,?)')
        .bind(claim,outcome).run());
      return Response.json({claim,outcome},{headers});
    }
    try {
      if(!request?.signal||request.signal.aborted)return new Response(null,{status:409,headers});
      request.signal.addEventListener('abort',stop,{once:true});
      return await Promise.race([once(),interrupted]);
    } catch {return new Response(null,{status:409,headers});}
    finally {
      clearTimeout(timer);clearTimeout(leaseTimer);
      request?.signal?.removeEventListener('abort',stop);
    }
  }
  return Object.freeze({authorize,fetch:request=>dispatch(request,false),
    ...(summaries?{fetchDailySummary:request=>dispatch(request,true)}:{})});
}

// Aggregate-only reconciliation. Pending operations may appear as gaps
// while either worker is running. Gaps never authorize a resubmission.
export async function noticeRelayCounts(db,{org,site,baseline}={}) {
  try {
    check(uuid(org)&&uuid(baseline)&&typeof site==='string'&&site.trim()===site&&
      site!=='*'&&site.length>0&&site.length<=255);
    const row=await db.withSession('first-primary').prepare(`SELECT count(*) AS leases,
      count(u.id) AS spent,
      count(CASE WHEN p.outcome='accepted' THEN 1 END) AS accepted,
      count(CASE WHEN p.outcome='declined' THEN 1 END) AS declined,
      count(CASE WHEN u.id IS NOT NULL AND p.id IS NULL THEN 1 END) AS spentWithoutReceipt,
      count(CASE WHEN p.id IS NOT NULL AND p.outcome IS NOT r.outcome THEN 1 END) AS unmatchedReceipts
      FROM bt_notice_claims c JOIN bt_notice_relay_leases l USING(id)
      LEFT JOIN bt_notice_relay_uses u USING(id)
      LEFT JOIN bt_notice_relay_receipts p USING(id)
      LEFT JOIN bt_notice_results r USING(id)
      WHERE c.org=? AND c.site=? AND c.baseline=? AND c.mode='private'`).bind(org,site,baseline).first();
    const counts={};
    for(const k of ['leases','spent','accepted','declined','spentWithoutReceipt','unmatchedReceipts']){
      check(Number.isSafeInteger(row?.[k])&&row[k]>=0);
      counts[k]=row[k];
    }
    const {leases,spent,accepted,declined,spentWithoutReceipt,unmatchedReceipts}=counts;
    check(leases>=spent&&spent===accepted+declined+spentWithoutReceipt&&unmatchedReceipts<=accepted+declined);
    return Object.freeze(counts);
  } catch {throw Error('NOTICE_RELAY_AUDIT');}
}
