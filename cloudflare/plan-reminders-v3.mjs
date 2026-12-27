// Server-only. No scheduler, public route, transport endpoint or secret here.
// An operator must supply the live policy reader and a fenced delivery adapter.
import {randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {opaqueCompanyKey} from './plan-notice-import-v3.mjs';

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
function matched(row,companies) {
  const names=row.companies??(row.company?[row.company]:[]);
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
  check(['email','push'].includes(channel)&&Number.isSafeInteger(now));
  if(!row||row.archived_at!=null||row.deleted_at!=null||
      row.organization_id!==user.org||row.chantier_id!==user.site||
      !['admin','conducteur','chef_equipe'].includes(user.role))return null;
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

const claimSql=`INSERT INTO bt_notice_claims(id,org,site,gen,baseline,actor,reserve,revision,channel,
    target,kind,day,slot,streak,deadline,role_version,policy_revision,directory_revision)
  SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
    SELECT 1 FROM bt_notice_claims WHERE org=? AND site=? AND reserve=? AND channel=? AND slot=?
      AND (actor=? OR target=?))`;

// The operator publishes complete snapshots and revocations under the
// external interlock. Never substitute a previous row on role or expiry
// mismatch. Only a fresh proof can rule out a legacy delivery of this slot.
const currentPolicy=`SELECT * FROM bt_notice_current
  WHERE policyRevision>=directoryRevision AND org=? AND site=? AND baseline=? AND actor=? AND channel=? AND role_version=?`;

export function createD1NoticePolicy({db,verifyNoticeFence}) {
  check(typeof db?.withSession==='function'&&typeof verifyNoticeFence==='function','DISABLED');
  return async scope=>{
    const {org,site,baseline,actor,channel,roleVersion}=scope;
    const read=()=>db.withSession('first-primary').prepare(currentPolicy)
      .bind(org,site,baseline,actor,channel,roleVersion).first();
    const row=await read();
    check(row&&Number.isSafeInteger(row.expires)&&row.expires>Date.now()&&
      Number.isSafeInteger(row.directoryRevision)&&Number.isSafeInteger(row.policyRevision),'NOTICE_POLICY');
    const {directoryRevision,policyRevision}=row;
    if(row.opted_out!==0||row.target===null)return {scope,directoryRevision,policyRevision,
      expires:row.expires,complete:true,legacyFenced:true,current:true,suppressed:true};
    const attempt=Object.freeze({...scope,directoryRevision,policyRevision,target:row.target,nonce:randomBytes(16).toString('hex')});
    const proof=await verifyNoticeFence(attempt);
    check(same(proof?.attempt,attempt)&&proof.legacyFenced===true&&proof.complete===true&&
      Number.isSafeInteger(proof.expires)&&proof.expires>Date.now()&&same(row,await read()),'NOTICE_POLICY');
    return {scope,directoryRevision,policyRevision,expires:Math.min(proof.expires,row.expires),complete:true,
      legacyFenced:true,current:true,suppressed:proof.suppressed!==false||row.opted_out!==0,
      optedOut:row.opted_out!==0,preferences:JSON.parse(row.preferences),target:row.target,
      companies:JSON.parse(row.companies).map(c=>{
        check(object(c)&&Object.keys(c).length===2&&[c.id,c.alias].every(x=>typeof x==='string'&&
          /^[a-f0-9]{64}$/.test(x)),'NOTICE_POLICY');
        return {id:c.id,name:c.alias,org,site};
      })};
  };
}

export function createPlanNotifier(options) {
  const {db,deliverNotice,companyKey}=options;
  const pilot=structuredClone(options.pilot);
  const {org,site,baseline,notices}=pilot??{};
  check(typeof companyKey==='function'&&['preview','active'].includes(notices)&&
    (notices==='preview'||typeof deliverNotice==='function'),'DISABLED');
  const noticePolicy=createD1NoticePolicy(options);
  const directory=createAccountDirectory({...options,pilot});
  const source=createD1Source({...options,pilot,directory});
  const primary=()=>db.withSession('first-primary');

  async function decide(session,{reserve,channel,operation}) {
    const {user,control,deadline}=await source.principal(session);
    const {actor,roleVersion}=user;
    const gate=await source.fence({org,site,nonce:randomBytes(16).toString('hex'),operation:'authorize'});
    const sql=primary();
    const row=await sql.prepare(`SELECT gen,expires,revision,role,permissions,control,body
      FROM bt_notice_live WHERE org=? AND site=? AND baseline=? AND actor=? AND reserve=?`)
      .bind(org,site,baseline,actor,reserve).first();
    check(row&&row.role===user.role&&same(JSON.parse(row.permissions),user.permissionsOverride)&&
      same(JSON.parse(row.control),control),'NOT_VISIBLE');
    const data=JSON.parse(row.body);
    check(data.id===reserve);
    let event=null,streak=0;
    const now=Date.now();
    if(operation!==undefined) {
      const t=await sql.prepare(transitionSql)
        .bind(reserve,reserve,reserve,org,site,row.revision,operation,reserve).first();
      if(!t)return null;
      const kind=t.created===1&&t.previous===null?'created':
        t.next_status===data.status&&t.previous&&t.previous!==data.status?'status':null;
      if(!kind)return null;
      event={kind,operation,author:t.author};
    } else {
      const result=await sql.prepare(`SELECT coalesce(max(c.streak),0) AS streak FROM bt_notice_claims c
        JOIN bt_notice_results r ON r.id=c.id AND r.outcome='accepted'
        WHERE c.org=? AND c.site=? AND c.reserve=? AND c.channel=? AND c.day=?
          AND c.kind IN ('overdue','escalation')`).bind(org,site,reserve,channel,day(now-dayMs)).first();
      check(Number.isSafeInteger(result?.streak));
      streak=result.streak;
    }
    const proof=Object.freeze({org,site,baseline,gen:row.gen,actor,roleVersion,channel,reserve,day:day(now),operation:operation??null});
    const policy=structuredClone(await noticePolicy(proof));
    check(object(policy)&&same(policy.scope,proof)&&policy.complete===true&&policy.legacyFenced===true&&
      policy.current===true&&Number.isSafeInteger(policy.expires),'NOTICE_POLICY');
    const until=Math.min(deadline,row.expires,gate,policy.expires);
    check(Date.now()<until&&day(Date.now())===day(now),'EXPIRED');
    if(policy.suppressed!==false||typeof policy.target!=='string'||!/^[a-f0-9]{64}$/.test(policy.target))return null;
    const names=data.companies??(data.company?[data.company]:[]);
    if(!Array.isArray(names)||!names.length||!names.every(n=>typeof n==='string'&&id(n.trim())))return null;
    const companies=[];
    for(const name of names)companies.push(await opaqueCompanyKey(companyKey,proof,'alias',name.trim()));
    const companyId=user.companyId===null?null:await opaqueCompanyKey(companyKey,proof,'company',user.companyId);
    const checkedAt=Date.now();
    check(checkedAt<until&&day(checkedAt)===day(now),'EXPIRED');
    const decision=planReminder({...data,companies},{...user,companyId},policy,channel,checkedAt,streak,event);
    if(!decision)return null;
    const {gen,revision}=row;
    return {notice:{org,site,baseline,gen,actor,roleVersion,reserve,revision,
      channel,target:policy.target,directoryRevision:policy.directoryRevision,policyRevision:policy.policyRevision,...decision},
      // Never use a pre-quiet-hour approval beyond the current minute.
      until:channel==='push'&&policy.preferences.quiet_hours_enabled===true
        ?Math.min(until,checkedAt-(checkedAt%60000)+60000):until};
  }

  async function process(session,request,scope) {
    check(object(request)&&Object.keys(request).every(k=>['reserve','channel','operation'].includes(k))
      &&id(request.reserve)&&['push','email'].includes(request.channel)
      &&(!Object.hasOwn(request,'operation')||uuid(request.operation)));
    const input=structuredClone(request),credential=structuredClone(session);
    const first=await decide(credential,input);
    if(!first)return 'skipped';
    const n0=first.notice;
    if(scope)check(scope.gen===n0.gen&&scope.actor===n0.actor&&scope.day===n0.day,'STALE_CURSOR');
    if(notices==='preview')return 'eligible';
    const {notice:n,until}=first;
    const {gen,actor,reserve,revision,channel,target,slot,kind,streak}=n;
    const claim=randomUUID(),sql=primary();
    const result=await sql.prepare(claimSql).bind(claim,org,site,gen,baseline,actor,reserve,revision,channel,
      target,kind,n.day,slot,streak,until,n.roleVersion,n.policyRevision,n.directoryRevision,org,site,reserve,channel,slot,actor,target).run();
    check(result?.success&&[0,1].includes(result.meta?.changes),'CLAIM_UNKNOWN');
    if(!result.meta.changes)return 'duplicate';
    // The claim is never released by timeout. Loss of the provider receipt or
    // of the final DB response is an operational incident, not a retry signal.
    let outcome='revoked';
    try {
      const next=await decide(credential,input);
      if(next&&same(n,next.notice)) {
        const expires=Math.min(until,next.until);
        const live=await sql.prepare(`SELECT 1 AS ok FROM bt_notice_live l
          JOIN bt_notice_current p USING(org,site,baseline,actor)
          WHERE gen=? AND actor=? AND baseline=? AND org=? AND site=? AND reserve=? AND l.revision=?
            AND p.role_version=? AND p.channel=? AND p.target=? AND p.opted_out=0
            AND p.policyRevision=? AND p.directoryRevision=? AND p.expires>=?`)
          .bind(gen,actor,baseline,org,site,reserve,revision,n.roleVersion,channel,target,
            n.policyRevision,n.directoryRevision,expires).first();
        if(live?.ok===1&&Date.now()<expires&&day(Date.now())===n.day) {
          outcome='uncertain';
          const receipt=await deliverNotice(Object.freeze({...n,claim,expires}));
          if(receipt?.claim===claim&&['accepted','declined'].includes(receipt.outcome))outcome=receipt.outcome;
        }
      }
    } catch { /* Never log recipient data or automatically replay a claim. */ }
    const saved=await sql.prepare('INSERT INTO bt_notice_results(id,outcome) VALUES(?,?)').bind(claim,outcome).run();
    check(saved?.success&&saved.meta?.changes===1,'OUTCOME_UNKNOWN');
    return outcome;
  }
  // One bounded, private scheduler step. Every delivery is authorized
  // separately even when a caller resumes with a saved cursor. Stop on
  // generation or account changes and restart at the beginning. A completed
  // claim cannot be replayed by a stale cursor.
  async function daily(session,channel,cursor=null) {
    check(channel==='email'||channel==='push');
    const credential=structuredClone(session),position=structuredClone(cursor);
    const {user,control,deadline}=await source.principal(credential);
    const {actor}=user;
    const gate=await source.fence({org,site,nonce:randomBytes(16).toString('hex'),operation:'authorize'});
    const sql=primary(),today=day(Date.now());
    const live=await sql.prepare(`SELECT g.gen,a.role,a.control,a.permissions,min(g.valid_until,a.valid_until) AS expires
      FROM bt_generations g JOIN bt_grants a ON g.gen=a.gen
      JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.d1_seed=1
      WHERE g.org=? AND g.site=? AND g.state='active' AND a.actor=? AND w.status='released'
        AND w.d1_baseline=? AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x
          WHERE x.org=g.org AND x.site=g.site AND x.status!='released')`).bind(org,site,actor,baseline).first();
    check(live&&live.role===user.role&&same(JSON.parse(live.permissions),user.permissionsOverride)&&
      same(JSON.parse(live.control),control),'NOT_VISIBLE');
    const {gen}=live;
    if(position!==null)check(object(position)&&position.gen===gen&&position.actor===actor&&position.day===today&&
      position.channel===channel&&id(position.after),'STALE_CURSOR');
    const page=await sql.prepare(`SELECT reserve,json_extract(body,'$.deadline') AS due FROM bt_notice_live
      WHERE org=? AND site=? AND baseline=? AND gen=? AND actor=? AND reserve>?
        AND json_extract(body,'$.status') IN ('open','waiting','in_progress')
        AND json_extract(body,'$.deadline') IS NOT NULL
      ORDER BY reserve LIMIT 3`).bind(org,site,baseline,gen,actor,position?.after??'').all();
    check(page.success&&Array.isArray(page.results)&&page.results.length<=3,'NOTICE_PAGE');
    check(Math.min(live.expires,deadline,gate)>Date.now()&&day(Date.now())===today,'EXPIRED');
    const counts={},scope={actor,gen,day:today,channel};
    for(const {reserve,due} of page.results.slice(0,2)) {
      const date=calendarDate(due);
      if(!date||date>=today)continue;
      const result=await process(credential,{reserve,channel},scope);
      counts[result]=(counts[result]??0)+1;
    }
    const next=page.results.length>2?{...scope,after:page.results[1].reserve}:null;
    return {counts,next};
  }
  return Object.freeze({daily,process:(session,request)=>process(session,request,null)});
}
