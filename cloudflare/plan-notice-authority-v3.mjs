// Private RPC implementation. No HTTP entry point, recipient addresses in D1,
// sender credentials or fallback. A separate live interlock is mandatory.
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {privateNoticeRecipients,checkNoticeRecipient,checkD1NoticeRecipient,opaqueCompanyKey} from './plan-notice-import-v3.mjs';
import {legacyHistory,confirmPrivateReminder} from './plan-reminders-v3.mjs';
import {validAttempt} from './plan-notice-relay-v3.mjs';
import {uuid,id} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_AUTHORITY');};
const fresh=x=>Number.isSafeInteger(x)&&x>Date.now();
const day=()=>new Date().toISOString().slice(0,10);
const nonce=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const distinct=xs=>new Set(xs).size===xs.length;
const safe=fn=>async(...args)=>{try{return await fn(...structuredClone(args));}catch{throw Error('NOTICE_AUTHORITY');}};
const current=`SELECT n.body,p.preferences,p.companies,n.expires FROM bt_notice_private n
  JOIN bt_notice_current p USING(org,site,baseline,actor,channel,policyRevision,directoryRevision)
  WHERE n.org=? AND n.site=? AND n.baseline=? AND n.actor=? AND n.channel=? AND n.gen=?
    AND n.reserve=? AND n.revision=? AND n.role_version=? AND n.target=?
    AND n.directoryRevision=? AND n.policyRevision=? AND NOT EXISTS(
      SELECT 1 FROM bt_notice_suppressions s WHERE s.channel=n.channel AND s.target=n.target)`;
const pending=`SELECT 1 AS ok FROM bt_notice_claims c WHERE c.id=? AND c.mode='private'
  AND c.org=? AND c.site=? AND c.baseline=? AND c.actor=? AND c.channel=? AND c.gen=?
  AND c.reserve=? AND c.revision=? AND c.role_version=? AND c.target=?
  AND c.directory_revision=? AND c.policy_revision=? AND c.kind=? AND c.day=? AND c.slot=? AND c.streak=?
  AND c.deadline>unixepoch('subsec')*1000
  AND EXISTS(SELECT 1 FROM bt_notice_push_summaries s WHERE s.id=c.id)=?
  AND NOT EXISTS(SELECT 1 FROM bt_notice_results r WHERE r.id=c.id)`;

// The stable destination key excludes account IDs. The independent set seal
// binds each exact owner, provider, ordering, version and address.
export function noticeEndpoints(secret,{org,actor,channel},rows){
  check(typeof secret==='string'&&/^[a-f0-9]{64}$/.test(secret)&&uuid(org)&&uuid(actor)&&
    ['push','email'].includes(channel)&&Array.isArray(rows)&&rows.length>0&&rows.length<=100);
  const mac=payload=>createHmac('sha256',Buffer.from(secret,'hex')).update(JSON.stringify(payload)).digest('hex');
  const identities=[],versions=[],contacts=[];
  for(const {kind,ref,version,address} of rows){
    check(id(ref)&&id(version)&&typeof address==='string'&&address.length>0);
    if(channel==='email')check(kind==='email'&&rows.length===1&&/^[^@\s]+@[^@\s]+$/.test(address));
    else check(kind==='web'||(kind==='expo'&&/^Expo(?:nent)?PushToken\[[\w-]{1,240}\]$/.test(address)));
    identities.push(mac(['destination',kind,kind==='expo'?address.slice(address.indexOf('[')):address]));
    // A rotating browser subscription or an overlapping set of Expo devices
    // can change the aggregate target without changing the physical route.
    let contact=address;
    if(kind==='web'){
      const {endpoint}=JSON.parse(address);
      check(typeof endpoint==='string'&&new URL(endpoint).protocol==='https:'&&
        createHash('sha256').update(endpoint).digest('hex')===ref);
      contact=new URL(endpoint).href;
    }else if(kind==='expo')contact=address.slice(address.indexOf('['));
    else contact=address.toLowerCase();
    contacts.push(mac(['contact-v1',kind,contact]));
    versions.push(mac(['owner',org,actor,kind,ref,version,address]));
  }
  check(distinct(identities)&&distinct(versions)&&distinct(contacts));
  return {endpointSet:mac(['set',versions]),target:mac(['target',channel,identities.sort()]),versions,contacts};
}

const endpoints=`SELECT 'expo' AS kind,id::text AS ref,updated_at::text AS version,token AS address
  FROM public.push_tokens WHERE user_id=$1 AND organization_id=$2 AND enabled IS TRUE AND $3='push'
  UNION ALL SELECT 'web',endpoint_hash,updated_at::text,subscription::text
    FROM public.web_push_subscriptions WHERE user_id=$1 AND organization_id=$2 AND $3='push'
  UNION ALL SELECT 'email',p.id::text,u.updated_at::text,lower(btrim(p.email))
    FROM public.profiles p JOIN auth.users u ON u.id=p.id WHERE p.id=$1 AND p.organization_id=$2 AND $3='email'
      AND u.email_confirmed_at IS NOT NULL AND lower(btrim(u.email))=lower(btrim(p.email))
      AND NOT EXISTS(SELECT FROM public.email_optouts o WHERE lower(btrim(o.email))=lower(btrim(p.email)))
  ORDER BY 1,2 LIMIT 101`;
const blocked=`SELECT t.endpoint FROM private.plan_notice_tickets t
  LEFT JOIN private.plan_notice_receipts r USING(ticket)
  WHERE (t.invalid OR r.outcome='DeviceNotRegistered') AND t.endpoint=ANY($1::text[]) LIMIT 1`;

export function createNoticeAuthority({db,pool,vault,pilot,companyKey,endpointKey,interlock,delivery,deliveryMode,journalMode}={}){
  check(journalMode===undefined||journalMode==='independent-v1');
  const scope=structuredClone(pilot),pins=privateNoticeRecipients(scope);
  const {org,site,baseline,privateNotices:mode}=scope;
  check(scope.noticeExpo===undefined||['bearer','standard'].includes(scope.noticeExpo));
  check(deliveryMode===undefined||deliveryMode==='expo-only-v1'&&scope.noticeExpo===undefined);
  check(uuid(org)&&uuid(baseline)&&id(site)&&site!=='*'&&pins.size>0&&pins.size<=64&&
    scope.enabled===true&&scope.dataStore==='d1'&&scope.privateNoticeSource==='d1'&&
    typeof db?.withSession==='function'&&typeof pool?.connect==='function'&&typeof vault?.connect==='function'&&
    typeof companyKey==='function'&&typeof endpointKey==='string'&&/^[a-f0-9]{64}$/.test(endpointKey)&&
    typeof interlock?.acquire==='function');
  const scoped=a=>check(a.org===org&&a.site===site&&a.baseline===baseline&&nonce(a.nonce)&&a.day===day());
  async function transaction(fn){
    const c=await vault.connect();
    let discard=true;
    try{
      await c.query('BEGIN');
      await c.query('SET LOCAL row_security=off');
      const result=await fn(c);
      check((await c.query('COMMIT')).command==='COMMIT');
      discard=false;
      return result;
    }finally{
      if(discard)try{await c.query('ROLLBACK');}catch{}
      c.release(discard);
    }
  }
  // SQL fencing alone cannot certify other schedulers have drained. Require
  // a fresh challenge-bound receipt from the exclusive cross-provider lock.
  async function guard(c,phase,a,claim=null,route=null){
    scoped(a);
    const request={phase,mode,attempt:a,claim,route,challenge:randomBytes(16).toString('hex')};
    const lock=structuredClone(await interlock.acquire(structuredClone(request)));
    check(same(lock?.request,request)&&fresh(lock.expires)&&lock.expires<=Date.now()+60000&&
      lock.legacyFenced===true&&lock.deliveryExclusive===true&&lock.policyCutover===true&&
      lock.history?.slots?.length<=8192);
    const overlap=legacyHistory(lock.history,scope);
    const fence=await c.query(`SELECT private.plan_v3_d1_locked($1,$2,$3) AS locked
      WHERE NOT pg_catalog.pg_is_in_recovery() AND current_setting('row_security')='off'`,[org,site,baseline]);
    check(fence.rows.length===1&&fence.rows[0].locked===true);
    const holds=await c.query(`SELECT reserve,channel,slot FROM private.plan_notice_daily_holds($1,$2,$3)`,
      [org,site,a.day]);
    const covered=new Set(lock.history.slots.filter(s=>s.actor===null&&s.target===null)
      .map(s=>JSON.stringify([s.reserve,s.channel,s.slot])));
    check(holds.rows.length<=8192&&holds.rows.every(h=>covered.has(JSON.stringify([h.reserve,h.channel,h.slot])))&&
      fresh(lock.expires)&&a.day===day());
    return {lock,overlap};
  }
  const history=request=>transaction(async c=>{
    const {lock}=await guard(c,'history',request);
    return {request,history:lock.history,expires:lock.expires};
  });
  const verifyNoticeFence=a=>transaction(async c=>{
    const {lock,overlap}=await guard(c,'policy',a);
    check(typeof lock.suppressed==='boolean');
    return {attempt:a,complete:true,legacyFenced:true,expires:lock.expires,suppressed:lock.suppressed||overlap(a)};
  });
  async function resolve(c,a,importing=false){
    const rows=(await c.query(endpoints,[a.actor,org,a.channel])).rows;
    const {target,endpointSet,versions,contacts}=noticeEndpoints(endpointKey,a,rows);
    check(!(await c.query(blocked,[versions])).rows.length);
    const transport=scope.noticeExpo&&rows.every(r=>r.kind==='expo')?'expo':'vault';
    // Never claim an unsupported channel or silently split a mixed set.
    const supported=transport==='expo'||typeof delivery?.submit==='function'&&
      (deliveryMode!=='expo-only-v1'||rows.every(r=>r.kind==='expo'));
    if(!importing)check(supported);
    return {route:{target,endpointSet,transport,destinations:rows.length},versions,contacts,rows,supported};
  }
  // The trusted importer and each target review must remain under the same
  // source lease. The importer separately cross-checks the actual row counts.
  const verifyNoticeImport=attempt=>transaction(async c=>{
    check(Number.isSafeInteger(attempt.revision)&&attempt.revision>0);
    const {lock}=await guard(c,'import',{...attempt,day:day()});
    const {companies,members,preferences}=lock;
    check(lock.optoutsVerified===true&&lock.importExclusive===true&&
      [companies,members,preferences].every(n=>Number.isSafeInteger(n)&&n>=0));
    return {attempt,expires:lock.expires,complete:true,optoutsVerified:true,legacyFenced:true,companies,members,preferences};
  });
  const resolveTarget=request=>transaction(async c=>{
    const a={...request,day:day()};
    scoped(a);
    const {route,supported}=await resolve(c,a,true);
    const {lock}=await guard(c,'target',a,null,route);
    check(lock.importExclusive===true&&typeof lock.suppressed==='boolean');
    const allowed=supported&&!lock.suppressed&&lock.ownershipVerified===true;
    return {request,expires:lock.expires,allowed,...(allowed?{target:route.target}:{})};
  });
  async function review(c,a,claim,phase){
    scoped(a);
    const pin=pins.get(a.actor);
    check(validAttempt(a,pin,true,scope.privateOverduePush==='summary')&&
      (pin.companyId===null||await opaqueCompanyKey(companyKey,a,'company',pin.companyId)===a.companyId));
    // Capture before the external checks. The transaction's final INSERT
    // locks and compares this epoch with all committed revocations.
    const epoch=(await c.query('SELECT private.plan_notice_actor_epoch($1)::text AS epoch',[a.actor])).rows[0]?.epoch;
    check(typeof epoch==='string'&&/^[1-9][0-9]{0,18}$/.test(epoch));
    const {route,versions,contacts,rows}=await resolve(c,a);
    check(route.target===a.target);
    const {lock,overlap}=await guard(c,phase,a,claim,route);
    const operation=a.slot.startsWith('event/')?a.slot.slice(6):null;
    check(lock.suppressed===false&&lock.ownershipVerified===true&&lock.historyClear===true&&
      !overlap({...a,operation})&&(claim===null||lock.leaseHeld===true));
    const primary=()=>db.withSession('first-primary');
    const args=[org,site,baseline,a.actor,a.channel,a.gen,a.reserve,a.revision,a.roleVersion,a.target,
      a.directoryRevision,a.policyRevision];
    const row=await primary().prepare(current).bind(...args).first();
    check(fresh(row?.expires));
    const reserve=JSON.parse(row.body),preferences=JSON.parse(row.preferences);
    const policy={preferences,optedOut:false,companies:JSON.parse(row.companies).map(r=>({org,site,name:r.alias,id:r.id}))};
    check(reserve.id===a.reserve&&reserve.organization_id===org&&reserve.chantier_id===site&&
      (a.kind==='escalation'?pin.role==='admin':pin.companyId!==null));
    await checkNoticeRecipient(pool,a,pin,a.channel,preferences,reserve,a.companyId);
    await checkD1NoticeRecipient({db,pool,companyKey},a,pin,policy,reserve);
    if(claim!==null)check((await primary().prepare(pending).bind(claim,...args,a.kind,a.day,a.slot,a.streak,
      Number(a.summary===true)).first())?.ok===1);
    await confirmPrivateReminder(primary(),a,reserve,policy,companyKey);
    const now=Date.now();
    check(a.day===day());
    const expires=Math.min(lock.expires,row.expires,now+30000,
      a.channel==='push'&&preferences.quiet_hours_enabled?now-now%60000+60000:Infinity);
    check(fresh(expires));
    const proof={attempt:a,claim,expires,transport:route.transport,destinations:rows.length,endpointSet:route.endpointSet,
      ...(deliveryMode==='expo-only-v1'?{provider:deliveryMode}:{}),
      accountCurrent:true,membershipCurrent:true,siteAuthorized:true,assignmentVerified:true,
      consentCurrent:true,destinationCurrent:true,writersFenced:true,deliveryExclusive:true,legacyFenced:true,
      policyCutover:true,leaseHeld:claim!==null};
    // The address list was collected before requesting the lock. Reread it
    // under the lock to rule out a registration change in that interval.
    check(same((await resolve(c,a)).versions,versions)&&fresh(expires));
    // Hold the SQL journal scope through the insert in this transaction.
    // Opt-out, revocation and receipt processing never need this permit.
    if(journalMode&&claim!==null){
      const witness=await c.query('SELECT private.plan_v3_journal_notice_check($1,$2,$3,$4,$5) AS approved',
        [org,site,baseline,a.gen,a.nonce]);
      check(witness.rows.length===1&&witness.rows[0].approved===true&&fresh(expires));
    }
    return {proof,versions,rows,epoch,contacts};
  }
  const authorize=(a,claim,requestedMode)=>transaction(async c=>{
    check(mode===requestedMode&&(claim===null||(mode==='active'&&uuid(claim))));
    const {proof,versions,epoch,contacts}=await review(c,a,claim,'authorize');
    if(claim!==null)check((await c.query(`INSERT INTO private.plan_notice_grants
      (claim,org,site,actor,reserve,slot,channel,target,nonce,proof,versions,actor_epoch,contact_keys)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [claim,org,site,a.actor,a.reserve,a.slot,a.channel,a.target,a.nonce,JSON.stringify(proof),
        JSON.stringify(versions),epoch,JSON.stringify(contacts)])).rowCount===1);
    return proof;
  });
  async function held(c,lease,checkedOut){
    check(mode==='active'&&uuid(lease.claim)&&nonce(lease.nonce)&&fresh(lease.expires)&&
      typeof lease.summary==='boolean'&&Object.keys(lease).length===4);
    const {rows}=await c.query(`SELECT g.proof,g.versions,x.lease FROM private.plan_notice_grants g
      LEFT JOIN private.plan_notice_checkouts x USING(claim)
      WHERE g.claim=$1 AND g.nonce=$2 AND g.org=$3 AND g.site=$4`,[lease.claim,lease.nonce,org,site]);
    const g=rows[0],a=g?.proof?.attempt;
    check(rows.length===1&&g.proof.claim===lease.claim&&g.proof.expires>=lease.expires&&a.baseline===baseline&&
      a.nonce===lease.nonce&&(a.summary===true)===lease.summary&&same(g.lease,checkedOut?lease:null));
    // Do not release credentials to a caller holding only an authorization.
    // The relay must already have consumed exactly this nonce and deadline.
    const live=await db.withSession('first-primary').prepare(`SELECT 1 AS ok FROM bt_notice_relay_ready r
      JOIN bt_notice_relay_uses u USING(id) JOIN bt_notice_provider_approvals p USING(id)
      WHERE r.id=? AND r.digest=? AND r.expires=? AND r.org=? AND r.site=? AND r.baseline=?
        AND EXISTS(SELECT 1 FROM bt_notice_provider_calls c WHERE c.id=r.id)=?
        AND NOT EXISTS(SELECT 1 FROM bt_notice_relay_receipts WHERE id=r.id)`)
      .bind(lease.claim,createHash('sha256').update(lease.nonce).digest('hex'),lease.expires,
        org,site,baseline,Number(checkedOut)).first();
    check(live?.ok===1);
    return g;
  }
  const checkout=lease=>transaction(async c=>{
    const g=await held(c,lease,false);
    const {proof,versions}=await review(c,g.proof.attempt,lease.claim,'checkout');
    check(proof.expires>=lease.expires&&same(versions,g.versions)&&same({...proof,expires:g.proof.expires},g.proof));
    check((await c.query('INSERT INTO private.plan_notice_checkouts(claim,lease) VALUES($1,$2)',
      [lease.claim,JSON.stringify(lease)])).rowCount===1);
    return {...proof,leaseCurrent:true,sameEndpoints:true,historyClear:true};
  });
  // The provider must first have consumed its D1 call. Never disclose a
  // token at checkout, before the final primary veto and one-use record.
  async function submit(c,lease,transport){
    const g=await held(c,lease,true);
    check(g.proof.transport===transport);
    const {proof,versions,rows}=await review(c,g.proof.attempt,lease.claim,'submit');
    check(proof.expires>=lease.expires&&same(versions,g.versions)&&same({...proof,expires:g.proof.expires},g.proof));
    check((await c.query('INSERT INTO private.plan_notice_submissions(claim) VALUES($1)',[lease.claim])).rowCount===1);
    return {proof,rows};
  }
  const releaseExpo=lease=>transaction(async c=>{
    const {proof,rows}=await submit(c,lease,'expo');
    return {claim:lease.claim,endpointSet:proof.endpointSet,tokens:rows.map(r=>r.address)};
  });
  const storeExpoTickets=(lease,outcomes)=>transaction(async c=>{
    const g=await held(c,lease,true);
    check(g.proof.transport==='expo'&&Array.isArray(outcomes)&&outcomes.length===g.versions.length);
    check((await c.query('SELECT 1 AS ok FROM private.plan_notice_submissions WHERE claim=$1',[lease.claim])).rows[0]?.ok===1);
    const records=outcomes.map((item,i)=>{
      const invalid=item.outcome==='declined';
      check(invalid?same(item,{outcome:'declined',invalid:true}):
        same(item,{outcome:'accepted',ticket:item.ticket})&&typeof item.ticket==='string'&&/^[\w-]{1,128}$/.test(item.ticket));
      return {position:i,endpoint:g.versions[i],ticket:invalid?null:item.ticket,invalid};
    });
    const saved=await c.query(`INSERT INTO private.plan_notice_tickets(claim,position,endpoint,ticket,invalid)
      SELECT $1,v.position,v.endpoint,v.ticket,v.invalid FROM jsonb_to_recordset($2::jsonb)
        AS v(position integer,endpoint text,ticket text,invalid boolean)`,[lease.claim,JSON.stringify(records)]);
    check(saved.rowCount===records.length);
    return {claim:lease.claim,stored:records.length};
  });
  async function deliverPrivate(lease,template){
    const job=await transaction(async c=>{
      const {proof}=await submit(c,lease,'vault');
      check(template===(lease.summary?'summary':proof.attempt.kind));
      return {lease,template,proof};
    });
    check(fresh(lease.expires));
    const receipt=await delivery.submit(structuredClone(job));
    const {accepted,declined}=receipt;
    check(fresh(lease.expires)&&same(receipt,{claim:lease.claim,accepted,declined})&&
      [accepted,declined].every(x=>Number.isSafeInteger(x)&&x>=0)&&accepted+declined===job.proof.destinations);
    return receipt;
  }
  return Object.freeze({verifyNoticeImport:safe(verifyNoticeImport),resolveTarget:safe(resolveTarget),
    history:safe(history),verifyNoticeFence:safe(verifyNoticeFence),authorize:safe(authorize),
    checkout:safe(checkout),releaseExpo:safe(releaseExpo),storeExpoTickets:safe(storeExpoTickets),deliverPrivate:safe(deliverPrivate)});
}
