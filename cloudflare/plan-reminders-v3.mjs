// Server-only. No scheduler, public route, transport endpoint or secret here.
// An operator must supply the live policy reader and a fenced delivery adapter.
import {randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {opaqueCompanyKey,privateNoticeRecipients,checkNoticeRecipient,checkD1NoticeRecipient} from './plan-notice-import-v3.mjs';

const check=(ok,message='NOTICE_SCOPE')=>{if(!ok)throw Error(message);};
const id=x=>typeof x==='string'&&x.length>0&&x.length<=255&&x===x.trim()&&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(x);
const uuid=x=>id(x)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const object=x=>!!x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const dayMs=86400000;
const day=now=>new Date(now).toISOString().slice(0,10);

// Do not normalize 31/02 to March. Retain the common deadline formats
// written by web and native. Notification slots use UTC like the server cron.
function calendarDate(input) {
  const raw=typeof input==='string'?input.trim():'';
  const fr=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const iso=fr?fr[3]+'-'+fr[2].padStart(2,'0')+'-'+fr[1].padStart(2,'0'):raw;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(iso))return null;
  const ms=Date.parse(iso+'T00:00:00Z');
  return Number.isFinite(ms)&&day(ms)===iso?iso:null;
}
// Candidate selection only. Dispatch must read the live row and run
// the full reminder policy again even on a previously scanned deadline.
export function dueBeforeDay(value,today) {
  const date=calendarDate(value);
  return date!==null&&date<today;
}
function minutes(s) {
  check(typeof s==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s),'QUIET_HOURS');
  return Number(s.slice(0,2))*60+Number(s.slice(-2));
}
function quiet(pref,now) {
  if(pref.quiet_hours_enabled===false)return false;
  check(pref.quiet_hours_enabled===true&&id(pref.quiet_hours_timezone),'QUIET_HOURS');
  const start=minutes(pref.quiet_hours_start),end=minutes(pref.quiet_hours_end);
  const time=new Intl.DateTimeFormat('en-GB',{timeZone:pref.quiet_hours_timezone,
    hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(now);
  const local=minutes(time);
  return start===end?false:start<end?local>=start&&local<end:local>=start||local<end;
}
function allows(policy,channel,kind,critical,now) {
  const p=policy.preferences;
  if(!object(p)||p[channel+'_enabled']!==true)return false;
  if(channel==='email'&&policy.optedOut!==false)return false;
  const urgent=critical&&p['reserve_critical_'+channel]===true;
  const key=kind==='escalation'?'overdue':kind;
  if(!urgent&&p['reserve_'+key+'_'+channel]!==true)return false;
  return channel==='email'||(urgent&&p.critical_always_push===true)||!quiet(p,now);
}
function assignmentNames(row) {
  return row.companies==null||(Array.isArray(row.companies)&&!row.companies.length)
    ?(row.company?[row.company]:[]):row.companies;
}
function matched(row,companies) {
  const names=assignmentNames(row);
  if(!Array.isArray(names)||!Array.isArray(companies)||!names.length)return [];
  const byName=new Map(),idsByCompany=new Set();
  for(const c of companies) {
    check(id(c.id)&&id(c.name)&&c.org===row.organization_id&&c.site===row.chantier_id);
    check(!idsByCompany.has(c.id));
    idsByCompany.add(c.id);
    const key=c.name.toLowerCase();
    byName.set(key,byName.has(key)?null:c.id);
  }
  const ids=names.map(n=>typeof n==='string'&&byName.get(n.trim().toLowerCase()));
  // Ambiguous company names must be fixed in the directory before delivery.
  return ids.every(Boolean)?ids:[];
}

// Pure decision function. The caller must also prove the current grant and
// location of the recipient. Only accepted deliveries extend a daily streak.
export function planReminder(row,user,policy,channel,now,previous=0,event=null) {
  return decideReminder(row,user,policy,channel,now,previous,event,false);
}
function decideReminder(row,user,policy,channel,now,previous,event,privateMode) {
  check(['email','push'].includes(channel)&&Number.isSafeInteger(now));
  if(!row||row.archived_at!=null||row.deleted_at!=null||
      row.organization_id!==user.org||row.chantier_id!==user.site||
      (!['admin','conducteur','chef_equipe'].includes(user.role)&&
        !(privateMode&&user.role==='sous_traitant')))return null;
  const companies=matched(row,policy.companies);
  if(!companies.length)return null;
  const today=day(now);
  let kind,slot,daysLate=0,streak=0;
  if(event) {
    check(['status','created'].includes(event.kind)&&uuid(event.operation)&&uuid(event.author));
    if(channel==='push'&&event.author===user.actor)return null;
    kind=event.kind;
    slot='event/'+event.operation;
  } else {
    if(!['open','waiting','in_progress'].includes(row.status))return null;
    const due=calendarDate(row.deadline);
    if(!due||due>=today)return null;
    const prefix=channel==='email'?'overdue_':'overdue_push_';
    const last=row[prefix+'last_notified_date'],n=row[prefix+'reminder_count']??0;
    if(last!=null&&(calendarDate(last)!==last||last>=today))return null;
    if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(previous)||previous<0)return null;
    const count=Math.max(previous,last===day(now-dayMs)?n:0);
    kind=count>=7?'escalation':'overdue';
    streak=Math.min(7,count+1);
    daysLate=(Date.parse(today)-Date.parse(due))/dayMs;
    slot='day/'+today;
  }
  if(kind==='escalation'?user.role!=='admin':!companies.includes(user.companyId))return null;
  if(!allows(policy,channel,kind,row.priority==='critical',now))return null;
  return {kind,slot,day:today,streak,daysLate};
}

// Notifications for newly created reservations and status transitions
// require a named, recent D1 commit. Imported rows, no-op replays, unchanged
// status, comments and late history entries cannot manufacture new events.
const transitionSql=`SELECT json_extract(done.body,'$.actor') AS author,
    EXISTS(SELECT 1 FROM bt_journal_log a WHERE a.org=done.org AND a.site=done.site
      AND a.revision=done.revision AND a.kind='assignments' AND json_extract(a.body,'$.reserve')=?) AS created,
    json_extract(e.body,'$.to_status') AS next_status,
    (SELECT json_extract(x.body,'$.status') FROM bt_journal_log x WHERE x.org=done.org AND x.site=done.site
      AND x.revision<done.revision AND x.kind='reserves' AND x.ref=? ORDER BY x.revision DESC LIMIT 1) AS previous
  FROM bt_journal_log done
  JOIN bt_journal_commits j USING(org,site,revision)
  JOIN bt_plan_writers w ON w.nonce=j.nonce AND w.status='released'
  LEFT JOIN bt_journal_log e ON e.org=done.org AND e.site=done.site AND e.revision=done.revision AND e.kind='events'
    AND json_extract(e.body,'$.operation_id')=done.ref AND json_extract(e.body,'$.reserve_id')=?
    AND json_extract(e.body,'$.actor_id')=json_extract(done.body,'$.actor')
  WHERE done.org=? AND done.site=? AND done.revision=? AND done.revision>0 AND j.sealed=1
    AND done.kind='receipts' AND done.ref=? AND json_extract(done.body,'$.reserve')=?
    AND json_extract(done.body,'$.receipt.status')='ok'
    AND w.started_at BETWEEN unixepoch()-300 AND unixepoch()`;

async function reminderEvidence(sql,{org,site,reserve,channel,revision},data,operation,now) {
  let event=null,streak=0;
  if(operation!==undefined) {
    const t=await sql.prepare(transitionSql)
      .bind(reserve,reserve,reserve,org,site,revision,operation,reserve).first();
    if(!t)return null;
    const kind=t.created===1&&t.previous===null?'created':
      t.next_status===data.status&&t.previous&&t.previous!==data.status?'status':null;
    if(!kind)return null;
    event={kind,operation,author:t.author};
  } else {
    const result=await sql.prepare(`SELECT coalesce(max(c.streak),0) AS streak FROM bt_notice_claims c
      JOIN bt_notice_results r ON r.id=c.id AND r.outcome='accepted'
      WHERE c.org=? AND c.site=? AND c.reserve=? AND c.channel=? AND c.day=?
        AND c.kind IN ('overdue','escalation')
        AND NOT EXISTS(SELECT 1 FROM bt_notice_push_summaries s WHERE s.id=c.id)`)
      .bind(org,site,reserve,channel,day(now-dayMs)).first();
    check(Number.isSafeInteger(result?.streak));
    streak=result.streak;
  }
  return {event,streak};
}

async function assignmentAliases(data,policy,companyKey,proof,privateMode) {
  const names=assignmentNames(data);
  if(!Array.isArray(names)||!names.length||!names.every(n=>typeof n==='string'&&id(n.trim())))return null;
  const companies=[];
  for(const name of names) {
    let alias=await opaqueCompanyKey(companyKey,proof,'alias',name.trim());
    if(privateMode&&Array.isArray(data.companies)&&data.companies.length) {
      const key=await opaqueCompanyKey(companyKey,proof,'company',name.trim());
      const exact=policy.companies.find(c=>c.id===key);
      if(exact) {
        if(policy.companies.some(c=>c.name===alias&&c.id!==key))return null;
        alias=exact.name;
      }
    }
    companies.push(alias);
  }
  return companies;
}

// Independent primary reread by the destination authority. A relay attempt
// cannot assert its own kind, company, status transition, age or escalation.
export async function confirmPrivateReminder(sql,a,data,policy,companyKey) {
  const operation=a.slot.startsWith('event/')?a.slot.slice(6):undefined;
  const evidence=await reminderEvidence(sql,a,data,operation,Date.now());
  const companies=await assignmentAliases(data,policy,companyKey,a,true);
  check(evidence&&companies,'NOTICE_POLICY');
  const {kind,slot,day,streak,daysLate}=a;
  check(same(decideReminder({...data,companies},a,policy,a.channel,Date.now(),evidence.streak,evidence.event,true),
    {kind,slot,day,streak,daysLate}),'NOTICE_POLICY');
}

const claimSql=`INSERT INTO bt_notice_claims(id,org,site,gen,baseline,actor,reserve,revision,channel,
    target,kind,day,slot,streak,deadline,role_version,policy_revision,directory_revision,mode)
  SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
    SELECT 1 FROM bt_notice_claims WHERE org=? AND site=? AND reserve=? AND channel=? AND slot=?
      AND (actor=? OR target=?))`;
const summaryClaimSql=claimSql+` AND NOT EXISTS(
    SELECT 1 FROM bt_notice_claims WHERE org=? AND site=? AND day=?
      AND mode='private' AND channel='push' AND kind='overdue' AND (actor=? OR target=?))`;

// The operator publishes complete snapshots and revocations under the
// external interlock. Never substitute a previous row on role or expiry
// mismatch. Only a fresh proof can rule out a legacy delivery of this slot.
const currentPolicy=`SELECT p.*,EXISTS(SELECT 1 FROM bt_notice_suppressions s
    WHERE s.channel=p.channel AND s.target=p.target) AS blocked
  FROM bt_notice_current p WHERE p.policyRevision>=p.directoryRevision AND p.org=? AND p.site=?
    AND p.baseline=? AND p.actor=? AND p.channel=? AND p.role_version=?`;

// Server operator only. A destination opt-out applies to every actor using
// this stable vault key on the channel. This cannot reinstate a destination.
export async function suppressNoticeDestination(db,channel,target) {
  try {
    check(['email','push'].includes(channel)&&typeof target==='string'&&/^[a-f0-9]{64}$/.test(target));
    const session=db.withSession('first-primary');
    const result=await session.prepare(`INSERT INTO bt_notice_suppressions(channel,target)
      SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM bt_notice_suppressions WHERE channel=? AND target=?)`)
      .bind(channel,target,channel,target).run();
    check(result?.success===true&&[0,1].includes(result.meta?.changes));
    const state=await db.withSession('first-primary').prepare(
      'SELECT 1 AS blocked FROM bt_notice_suppressions WHERE channel=? AND target=?').bind(channel,target).first();
    check(state?.blocked===1);
    return Object.freeze({blocked:true});
  } catch {throw Error('NOTICE_SUPPRESSION_UNCONFIRMED');}
}

// Operator reconciliation is aggregate-only. An in-flight job can also
// appear here. Missing outcomes are never an instruction to submit again.
export async function noticeDeliveryCounts(db,{org,site,baseline}={}) {
  try {
    check(uuid(org)&&id(site)&&site!=='*'&&uuid(baseline));
    const row=await db.withSession('first-primary').prepare(`SELECT count(*) AS claims,
      count(CASE WHEN r.outcome='accepted' THEN 1 END) AS accepted,
      count(CASE WHEN r.outcome='declined' THEN 1 END) AS declined,
      count(CASE WHEN r.outcome='uncertain' THEN 1 END) AS uncertain,
      count(CASE WHEN r.outcome='revoked' THEN 1 END) AS revoked,
      count(CASE WHEN r.id IS NULL AND h.id IS NULL THEN 1 END) AS missingWithoutHandoff,
      count(CASE WHEN r.id IS NULL AND h.id IS NOT NULL THEN 1 END) AS missingWithHandoff
      FROM bt_notice_claims c LEFT JOIN bt_notice_results r ON r.id=c.id
      LEFT JOIN bt_notice_handoffs h ON h.id=c.id WHERE c.org=? AND c.site=? AND c.baseline=?`)
      .bind(org,site,baseline).first();
    const counts={};
    for(const k of ['claims','accepted','declined','uncertain','revoked','missingWithoutHandoff','missingWithHandoff']){
      check(Number.isSafeInteger(row?.[k])&&row[k]>=0);
      counts[k]=row[k];
    }
    check(Object.values(counts).slice(1).reduce((a,b)=>a+b,0)===counts.claims);
    return Object.freeze(counts);
  } catch {throw Error('NOTICE_AUDIT_FAILED');}
}

// Never expose a replay-by-ID method. Only the initial claimant that has
// just obtained a matching second approval can cross the handoff guard.
async function startHandoff(db,claim,expires) {
  const started=await db.withSession('first-primary')
    .prepare('INSERT INTO bt_notice_handoffs(id,expires) VALUES(?,?)').bind(claim,expires).run();
  check(started?.success===true&&started.meta?.changes===1,'HANDOFF_UNKNOWN');
  // A suppression or policy change can win while D1 acknowledges the write.
  // Read the primary again before invoking the provider's external interlock.
  const final=await db.withSession('first-primary').prepare(`SELECT 1 AS ok FROM bt_notice_handoffs h
    JOIN bt_notice_submittable v ON v.id=h.id WHERE h.id=? AND h.expires=?
      AND h.expires>unixepoch('subsec')*1000`).bind(claim,expires).first();
  return final?.ok===1;
}

// Optional, negative-only cutover history. An old sender can have accepted
// a message even when its reserve counter was never updated. Index the
// reconciled slots separately from the live fence, never as permissions.
export function legacyHistory(history,pilot) {
  const valid=x=>check(x,'NOTICE_HISTORY');
  const exact=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&
    keys.every(k=>Object.hasOwn(value,k));
  valid(exact(history,['org','site','baseline','day','drained','complete','expected','slots']));
  const {org,site,baseline,day:date,slots}=history;
  valid(uuid(org)&&id(site)&&site!=='*'&&uuid(baseline)&&org===pilot?.org&&site===pilot.site&&
    baseline===pilot.baseline&&date===day(Date.now())&&history.drained===true&&history.complete===true&&
    Array.isArray(slots)&&slots.length===history.expected);
  const index=new Set(),seen=new Set();
  const key=(reserve,channel,slot,recipient)=>JSON.stringify([reserve,channel,slot,recipient]);
  for(const entry of slots){
    valid(exact(entry,['reserve','channel','slot','actor','target','outcome']));
    const {reserve,channel,slot,actor,target,outcome}=entry;
    valid(id(reserve)&&['email','push'].includes(channel)&&['accepted','uncertain'].includes(outcome)&&
      (slot==='day/'+date||slot==='event/*'||(typeof slot==='string'&&slot.startsWith('event/')&&uuid(slot.slice(6))))&&
      ((actor===null&&target===null)||(uuid(actor)&&typeof target==='string'&&/^[a-f0-9]{64}$/.test(target))));
    const identity=key(reserve,channel,slot,[actor,target]);
    valid(!seen.has(identity));
    seen.add(identity);
    index.add(key(reserve,channel,slot,actor));
    index.add(key(reserve,channel,slot,target));
  }
  return attempt=>{
    valid(attempt.org===org&&attempt.site===site&&attempt.baseline===baseline&&attempt.day===date);
    const {reserve,channel,operation,actor,target}=attempt;
    const candidates=operation===null?['day/'+date]:['event/'+operation,'event/*'];
    return candidates.some(slot=>[actor,target,null].some(value=>index.has(key(reserve,channel,slot,value))));
  };
}

export function createD1NoticePolicy({db,verifyNoticeFence,legacyNoticeHistory,pilot}) {
  check(typeof db?.withSession==='function'&&typeof verifyNoticeFence==='function','DISABLED');
  const overlap=legacyNoticeHistory===undefined?null:legacyHistory(legacyNoticeHistory,pilot);
  return async scope=>{
    const {org,site,baseline,actor,channel,roleVersion}=scope;
    const read=()=>db.withSession('first-primary').prepare(currentPolicy)
      .bind(org,site,baseline,actor,channel,roleVersion).first();
    const row=await read();
    check(row&&Number.isSafeInteger(row.expires)&&row.expires>Date.now()&&
      Number.isSafeInteger(row.directoryRevision)&&Number.isSafeInteger(row.policyRevision),'NOTICE_POLICY');
    const {directoryRevision,policyRevision}=row;
    if(row.blocked!==0||row.opted_out!==0||row.target===null)return {scope,directoryRevision,policyRevision,
      expires:row.expires,complete:true,legacyFenced:true,current:true,suppressed:true};
    const attempt=Object.freeze({...scope,directoryRevision,policyRevision,target:row.target,nonce:randomBytes(16).toString('hex')});
    const proof=await verifyNoticeFence(attempt);
    check(same(proof?.attempt,attempt)&&proof.legacyFenced===true&&proof.complete===true&&
      Number.isSafeInteger(proof.expires)&&proof.expires>Date.now()&&same(row,await read()),'NOTICE_POLICY');
    return {scope,directoryRevision,policyRevision,expires:Math.min(proof.expires,row.expires),complete:true,
      legacyFenced:true,current:true,suppressed:proof.suppressed!==false||row.opted_out!==0||overlap?.(attempt)===true,
      optedOut:row.opted_out!==0,preferences:JSON.parse(row.preferences),target:row.target,
      companies:JSON.parse(row.companies).map(c=>{
        check(object(c)&&Object.keys(c).length===2&&[c.id,c.alias].every(x=>typeof x==='string'&&
          /^[a-f0-9]{64}$/.test(x)),'NOTICE_POLICY');
        return {id:c.id,name:c.alias,org,site};
      })};
  };
}

// Deliberately separate factories. A normal call always requires its
// authenticated user. Only a trusted, explicitly enabled operator can
// choose a background recipient from the server-side private registry.
export function createPlanNotifier(options) {return createNotifier(options,false);}
export function createPrivateNotifier(options) {
  const internal=createNotifier(options,true);
  const safe=fn=>async(...args)=>{try{return await fn(...args);}catch{throw Error('NOTICE_PRIVATE');}};
  return Object.freeze({process:safe(internal.process),daily:safe(internal.daily)});
}
function createNotifier(options,privateMode) {
  const {db,companyKey,pool,verifyPrivateRecipient}=options;
  const pilot=structuredClone(options.pilot);
  const {org,site,baseline}=pilot??{};
  const mode=privateMode?'private':'session';
  const notices=privateMode?pilot?.privateNotices:pilot?.notices;
  const deliverNotice=privateMode?options.deliverPrivateNotice:options.deliverNotice;
  const summaries=privateMode&&pilot?.privateOverduePush==='summary';
  const deliverSummary=options.deliverPrivateSummary;
  check(!privateMode||pilot?.privateOverduePush===undefined||summaries,'DISABLED');
  check(!summaries||notices==='preview'||(typeof deliverSummary==='function'&&deliverSummary!==deliverNotice),'DISABLED');
  check(typeof companyKey==='function'&&['preview','active'].includes(notices)&&
    (notices==='preview'||typeof deliverNotice==='function'),'DISABLED');
  const noticePolicy=createD1NoticePolicy(options);
  const primary=()=>db.withSession('first-primary');
  let source,pins;
  const d1Policy=pilot?.privateNoticeSource==='d1';
  if(privateMode) {
    check(pilot.privateNoticeSource===undefined||(d1Policy&&pilot.noticeImport===true),'DISABLED');
    check(pilot.enabled===true&&pilot.dataStore==='d1'&&uuid(org)&&uuid(baseline)&&id(site)&&site!=='*'&&
      typeof pool?.connect==='function'&&typeof verifyPrivateRecipient==='function','DISABLED');
    pins=privateNoticeRecipients(pilot);
    check(pins.size>0,'DISABLED');
  } else {
    const directory=createAccountDirectory({...options,pilot});
    source=createD1Source({...options,pilot,directory});
  }
  async function principal(credential) {
    if(privateMode) {
      check(uuid(credential)&&pins.has(credential),'NOT_VISIBLE');
      const {role,companyId,roleVersion}=pins.get(credential);
      return {user:{actor:credential,org,site,role,roleVersion,companyId},deadline:Number.MAX_SAFE_INTEGER};
    }
    const identity=await source.principal(credential);
    const gate=await source.fence({org,site,nonce:randomBytes(16).toString('hex'),operation:'authorize'});
    return {...identity,deadline:Math.min(identity.deadline,gate)};
  }

  async function decide(session,{reserve,channel,operation},claim=null) {
    const {user,control,deadline}=await principal(session);
    const {actor,roleVersion}=user;
    const sql=primary();
    const row=privateMode?await sql.prepare(`SELECT gen,expires,revision,role,body FROM bt_notice_private
      WHERE org=? AND site=? AND baseline=? AND actor=? AND reserve=? AND channel=? AND role_version=?`)
      .bind(org,site,baseline,actor,reserve,channel,roleVersion).first()
      :await sql.prepare(`SELECT gen,expires,revision,role,permissions,control,body
      FROM bt_notice_live WHERE org=? AND site=? AND baseline=? AND actor=? AND reserve=?`)
      .bind(org,site,baseline,actor,reserve).first();
    if(privateMode&&!row)return null;
    check(row&&row.role===user.role&&(privateMode||(same(JSON.parse(row.permissions),user.permissionsOverride)&&
      same(JSON.parse(row.control),control))),'NOT_VISIBLE');
    const data=JSON.parse(row.body);
    check(data.id===reserve);
    const now=Date.now();
    const evidence=await reminderEvidence(sql,{org,site,reserve,channel,revision:row.revision},data,operation,now);
    if(!evidence)return null;
    const {streak,event}=evidence;
    const proof=Object.freeze({org,site,baseline,gen:row.gen,actor,roleVersion,channel,reserve,day:day(now),operation:operation??null});
    const policy=structuredClone(await noticePolicy(proof));
    check(object(policy)&&same(policy.scope,proof)&&policy.complete===true&&policy.legacyFenced===true&&
      policy.current===true&&Number.isSafeInteger(policy.expires),'NOTICE_POLICY');
    let until=Math.min(deadline,row.expires,policy.expires),lease;
    check(Date.now()<until&&day(Date.now())===day(now),'EXPIRED');
    if(policy.suppressed!==false||typeof policy.target!=='string'||!/^[a-f0-9]{64}$/.test(policy.target))return null;
    const companies=await assignmentAliases(data,policy,companyKey,proof,privateMode);
    if(!companies)return null;
    const companyId=user.companyId===null?null:await opaqueCompanyKey(companyKey,proof,'company',user.companyId);
    const checkedAt=Date.now();
    check(checkedAt<until&&day(checkedAt)===day(now),'EXPIRED');
    const decision=decideReminder({...data,companies},{...user,companyId},policy,channel,checkedAt,streak,event,privateMode);
    if(!decision)return null;
    const {gen,revision}=row;
    const notice={org,site,baseline,gen,actor,roleVersion,reserve,revision,
      channel,target:policy.target,directoryRevision:policy.directoryRevision,policyRevision:policy.policyRevision,...decision};
    if(privateMode) {
      check(policy.preferences.private_role===user.role&&policy.preferences.private_company===companyId);
      // A purpose-specific external lease must cover both the admission and
      // the actual delivery. The provider rechecks the same destination,
      // assignment and suppressions at the last possible point.
      const attempt=Object.freeze({...notice,role:user.role,companyId,nonce:randomBytes(16).toString('hex'),
        ...(summaries&&channel==='push'&&notice.kind==='overdue'?{summary:true}:{}),
        ...(d1Policy?{source:'d1'}:{})});
      const approval=await verifyPrivateRecipient(attempt,claim);
      check(same(approval?.attempt,attempt)&&approval.siteAuthorized===true&&approval.assignmentVerified===true&&
        approval.accountCurrent===true&&approval.consentCurrent===true&&approval.destinationCurrent===true&&
        approval.writersFenced===true&&approval.deliveryExclusive===true&&Number.isSafeInteger(approval.expires));
      until=Math.min(until,approval.expires);
      check(Date.now()<until,'EXPIRED');
      if(d1Policy){
        check(approval.membershipCurrent===true&&approval.policyCutover===true);
        await checkD1NoticeRecipient({db,pool,companyKey},attempt,user,policy,data);
      } else await checkNoticeRecipient(pool,proof,user,channel,policy.preferences,data,companyId);
      lease=attempt;
      check(Date.now()<until&&day(Date.now())===day(now),'EXPIRED');
    }
    return {notice,lease,
      // Never use a pre-quiet-hour approval beyond the current minute.
      until:channel==='push'&&policy.preferences.quiet_hours_enabled===true
        ?Math.min(until,checkedAt-(checkedAt%60000)+60000):until};
  }

  async function process(session,request,scope,expectedDay) {
    check(object(request)&&Object.keys(request).every(k=>['reserve','channel','operation'].includes(k))
      &&id(request.reserve)&&['push','email'].includes(request.channel)
      &&(!Object.hasOwn(request,'operation')||uuid(request.operation)));
    const input=structuredClone(request),credential=structuredClone(session);
    const first=await decide(credential,input);
    if(!first)return 'skipped';
    const n0=first.notice;
    if(expectedDay!==undefined)check(expectedDay===n0.day,'EXPIRED');
    if(scope)check(scope.gen===n0.gen&&scope.actor===n0.actor&&scope.day===n0.day,'STALE_CURSOR');
    if(notices==='preview')return 'eligible';
    const {notice:n,until}=first;
    const {gen,actor,reserve,revision,channel,target,slot,kind,streak}=n;
    const claim=randomUUID(),sql=primary();
    const summary=summaries&&channel==='push'&&kind==='overdue';
    const insert=sql.prepare(summary?summaryClaimSql:claimSql).bind(claim,org,site,gen,baseline,actor,reserve,revision,channel,
      target,kind,n.day,slot,streak,until,n.roleVersion,n.policyRevision,n.directoryRevision,mode,org,site,reserve,channel,slot,actor,target,
      ...(summary?[org,site,n.day,actor,target]:[]));
    // Both statements commit together. Losing a race cannot create a marker
    // or a result for the other reserves on this or a later page.
    let result;
    if(summary){
      const marker=sql.prepare('INSERT INTO bt_notice_push_summaries(id) SELECT id FROM bt_notice_claims WHERE id=?').bind(claim);
      const reservation=await sql.batch([insert,marker]);
      [result]=reservation;
      check(reservation.length===2&&reservation[1]?.success&&reservation[1].meta?.changes===result?.meta?.changes,'CLAIM_UNKNOWN');
    }else result=await insert.run();
    check(result?.success&&[0,1].includes(result.meta?.changes),'CLAIM_UNKNOWN');
    if(summary&&!result.meta.changes){
      const existing=await sql.prepare(`SELECT 1 AS claimed FROM bt_notice_claims
        WHERE org=? AND site=? AND reserve=? AND channel='push' AND slot=? AND (actor=? OR target=?) LIMIT 1`)
        .bind(org,site,reserve,slot,actor,target).first();
      return existing?.claimed===1?'duplicate':'deferred';
    }
    if(!result.meta.changes)return 'duplicate';
    // The claim is never released by timeout. Loss of the provider receipt or
    // of the final DB response is an operational incident, not a retry signal.
    let outcome='revoked';
    try {
      const next=await decide(credential,input,claim);
      if(next&&same(n,next.notice)) {
        const expires=Math.min(until,next.until);
        const live=privateMode?await sql.prepare(`SELECT 1 AS ok FROM bt_notice_private
          WHERE gen=? AND actor=? AND baseline=? AND org=? AND site=? AND reserve=? AND revision=?
            AND role_version=? AND channel=? AND target=? AND policyRevision=? AND directoryRevision=? AND expires>=?`)
          .bind(gen,actor,baseline,org,site,reserve,revision,n.roleVersion,channel,target,n.policyRevision,n.directoryRevision,expires).first()
          :await sql.prepare(`SELECT 1 AS ok FROM bt_notice_live l
          JOIN bt_notice_current p USING(org,site,baseline,actor)
          WHERE gen=? AND actor=? AND baseline=? AND org=? AND site=? AND reserve=? AND l.revision=?
            AND p.role_version=? AND p.channel=? AND p.target=? AND p.opted_out=0
            AND p.policyRevision=? AND p.directoryRevision=? AND p.expires>=?`)
          .bind(gen,actor,baseline,org,site,reserve,revision,n.roleVersion,channel,target,
            n.policyRevision,n.directoryRevision,expires).first();
        if(live?.ok===1&&Date.now()<expires&&await startHandoff(db,claim,expires)&&
            Date.now()<expires&&day(Date.now())===n.day) {
          outcome='uncertain';
          const message=Object.freeze({...n,claim,expires});
          const receipt=summary?await deliverSummary(Object.freeze({claim,expires,nonce:next.lease.nonce})):
            privateMode?await deliverNotice(message,next.lease):await deliverNotice(message);
          const decision=receipt?.outcome;
          if(Date.now()<expires&&['accepted','declined'].includes(decision)&&
            same(receipt,{claim,outcome:decision}))outcome=decision;
        }
      }
    } catch { /* Never log recipient data or automatically replay a claim. */ }
    const saved=await sql.prepare('INSERT INTO bt_notice_results(id,outcome) VALUES(?,?)').bind(claim,outcome).run();
    check(saved?.success&&saved.meta?.changes===1,'OUTCOME_UNKNOWN');
    return summary&&outcome==='accepted'?'summarized':outcome;
  }
  // One bounded, private scheduler step. Every delivery is authorized
  // separately even when a caller resumes with a saved cursor. Stop on
  // generation or account changes and restart at the beginning. A completed
  // claim cannot be replayed by a stale cursor.
  async function daily(session,channel,cursor=null,expectedDay) {
    check(channel==='email'||channel==='push');
    const credential=structuredClone(session),position=structuredClone(cursor);
    const {user,control,deadline}=await principal(credential);
    const {actor}=user;
    const sql=primary(),today=day(Date.now());
    if(expectedDay!==undefined)check(expectedDay===today,'EXPIRED');
    const live=privateMode?await sql.prepare(`SELECT gen,role,expires FROM bt_notice_private
      WHERE org=? AND site=? AND actor=? AND baseline=? AND channel=? AND role_version=? LIMIT 1`)
      .bind(org,site,actor,baseline,channel,user.roleVersion).first()
      :await sql.prepare(`SELECT g.gen,a.role,a.control,a.permissions,min(g.valid_until,a.valid_until) AS expires
      FROM bt_generations g JOIN bt_grants a ON g.gen=a.gen
      JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.d1_seed=1
      WHERE g.org=? AND g.site=? AND g.state='active' AND a.actor=? AND w.status='released'
        AND w.d1_baseline=? AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x
          WHERE x.org=g.org AND x.site=g.site AND x.status!='released')`).bind(org,site,actor,baseline).first();
    if(privateMode&&!live)return {counts:{},next:null};
    check(live&&live.role===user.role&&(privateMode||(same(JSON.parse(live.permissions),user.permissionsOverride)&&
      same(JSON.parse(live.control),control))),'NOT_VISIBLE');
    const {gen}=live;
    if(position!==null)check(object(position)&&position.gen===gen&&position.actor===actor&&position.day===today&&
      position.channel===channel&&id(position.after),'STALE_CURSOR');
    const table=privateMode?'bt_notice_private':'bt_notice_live';
    const page=await sql.prepare(`SELECT reserve,json_extract(body,'$.deadline') AS due FROM ${table}
      WHERE org=? AND site=? AND baseline=? AND gen=? AND actor=? AND reserve>?
        ${privateMode?'AND channel=? AND role_version=?':''}
        AND json_extract(body,'$.status') IN ('open','waiting','in_progress')
        AND json_extract(body,'$.deadline') IS NOT NULL
      ORDER BY reserve LIMIT 3`).bind(org,site,baseline,gen,actor,position?.after??'',
        ...(privateMode?[channel,user.roleVersion]:[])).all();
    check(page.success&&Array.isArray(page.results)&&page.results.length<=3,'NOTICE_PAGE');
    check(Math.min(live.expires,deadline)>Date.now()&&day(Date.now())===today,'EXPIRED');
    const counts={},scope={actor,gen,day:today,channel};
    for(const {reserve,due} of page.results.slice(0,2)) {
      if(!dueBeforeDay(due,today))continue;
      const result=await process(credential,{reserve,channel},scope);
      counts[result]=(counts[result]??0)+1;
    }
    const next=page.results.length>2?{...scope,after:page.results[1].reserve}:null;
    return {counts,next};
  }
  return Object.freeze({daily,process:(session,request,expectedDay)=>process(session,request,null,expectedDay)});
}
