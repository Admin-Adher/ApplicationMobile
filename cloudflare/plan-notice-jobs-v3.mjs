// Server-only composition. Bind scheduled and queue on a separate Worker
// without HTTP ingress. The queue contains no contact or message content.
import {createHash} from 'node:crypto';
import {id} from './plan-photo-types-v3.mjs';
import {createNoticeImporter,privateNoticeRecipients} from './plan-notice-import-v3.mjs';
import {createPrivateNotifier,dueBeforeDay,suppressNoticeDestination} from './plan-reminders-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_JOB');};
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const key=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const day=now=>new Date(now).toISOString().slice(0,10);
const exact=(x,fields)=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
  Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const safe=fn=>async(...args)=>{try{return await fn(...args);}catch{throw Error('NOTICE_JOB');}};

// The trusted relay issued this nonce during verifyPrivateRecipient. It
// resolves the lease and destination, independently checks the D1 claim,
// current preferences and legacy interlock and consumes the nonce once.
// No external URL, free-form text, address, device token or retry path.
async function submit(relay,{claim,expires},lease,summary=false) {
  check(uuid(claim)&&Number.isSafeInteger(expires)&&expires>Date.now()&&
    typeof lease?.nonce==='string'&&/^[a-f0-9]{32}$/.test(lease.nonce));
  const controller=new AbortController();
  const start=Date.now(),timeout=Math.min(3000,expires-start);
  check(timeout>0);
  let reader,timer;
  const deadline=new Promise((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(Error('NOTICE_TIMEOUT'));},timeout);
  });
  async function send() {
    const method=summary?'fetchDailySummary':'fetch';
    const endpoint=summary?'daily-summary':'submit';
    const response=await relay[method](new Request('https://notice.internal/v3/'+endpoint,{
      method:'POST',redirect:'manual',signal:controller.signal,
      headers:{'content-type':'application/json','idempotency-key':claim},
      body:JSON.stringify({claim,expires,nonce:lease.nonce}),
    }));
    reader=response.body?.getReader();
    if(controller.signal.aborted)reader?.cancel().catch(()=>{});
    check(!controller.signal.aborted&&response.status===200&&!response.redirected&&reader&&
      /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''));
    const bytes=new Uint8Array(256);
    let offset=0;
    for(;;) {
      const {value,done}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&value.length<=bytes.length-offset);
      bytes.set(value,offset);offset+=value.length;
    }
    // The private relay uses Response.json. JSON.parse alone keeps only
    // the last value when a claim or outcome occurs twice.
    const wire=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,offset));
    const result=JSON.parse(wire);
    check(!controller.signal.aborted&&Date.now()<start+timeout&&
      exact(result,['claim','outcome'])&&result.claim===claim&&
      ['accepted','declined'].includes(result.outcome)&&JSON.stringify(result)===wire);
    return result;
  }
  try{return await Promise.race([send(),deadline]);}
  finally {
    clearTimeout(timer);
    controller.abort();
    reader?.cancel().catch(()=>{});
  }
}

// Imported history, unsealed writes and obsolete revisions cannot enqueue
// reminders. The notifier independently revalidates the transition at use.
const events=`SELECT r.ref AS operation,json_extract(r.body,'$.reserve') AS reserve
  FROM bt_plan_writers w JOIN bt_journal_commits j ON w.nonce=j.nonce AND w.org=j.org AND w.site=j.site
  JOIN bt_journal_log r ON r.org=j.org AND r.site=j.site AND r.revision=j.revision
  WHERE j.org=? AND j.site=? AND j.sealed=1 AND j.revision>0 AND w.status='released'
    AND w.started_at BETWEEN unixepoch()-300 AND unixepoch()
    AND r.kind='receipts' AND json_extract(r.body,'$.receipt.status')='ok'
    AND EXISTS(SELECT 1 FROM bt_journal_log a WHERE a.org=j.org AND a.site=j.site
      AND a.revision=j.revision AND a.kind IN ('assignments','events'))
    AND NOT EXISTS(SELECT 1 FROM bt_journal_log a WHERE a.org=j.org AND a.site=j.site
      AND a.revision>j.revision AND a.kind='reserves' AND a.ref=json_extract(r.body,'$.reserve'))`;

const current=`SELECT g.gen FROM bt_generations g JOIN bt_plan_writers w
    ON w.org=g.org AND w.site=g.site AND w.d1_seed=1 AND w.status='released'
  WHERE g.org=? AND g.site=? AND w.d1_baseline=? AND g.state='active'
    AND g.valid_until>unixepoch('subsec')*1000
    AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x
      WHERE x.org=g.org AND x.site=g.site AND x.status!='released')`;

export function createPrivateNoticeJobs(options={}) {
  const {db,noticeQueue,noticeRelay}=options;
  const pilot=structuredClone(options.pilot);
  const {org,site,baseline,noticeJobs:mode,noticeQueueName}=pilot??{};
  const gateway=pilot?.noticeGateway==='private-v1';
  const summaries=pilot?.privateOverduePush==='summary';
  check(['preview','active'].includes(mode)&&mode===pilot.privateNotices&&pilot.noticeImport===true&&
    typeof noticeQueueName==='string'&&/^[a-z0-9-]{1,63}$/.test(noticeQueueName)&&
    typeof noticeQueue?.sendBatch==='function'&&typeof noticeQueue?.send==='function'&&
    (mode==='preview'||(pilot.noticeRelay==='d1'&&typeof noticeRelay?.authorize==='function'&&
      typeof noticeRelay?.fetch==='function'&&(!summaries||(typeof noticeRelay.fetchDailySummary==='function'&&
        noticeRelay.fetchDailySummary!==noticeRelay.fetch)))));
  const pins=privateNoticeRecipients(pilot);
  check(pins.size>0&&pins.size<=64);
  const routes=new Map();
  for(const {actor,role,companyId,roleVersion} of pins.values())for(const channel of ['email','push']){
    // Routing hint, never a credential. A job from a different scope,
    // recipient pin, queue or preview cannot be promoted on redelivery.
    const route=createHash('sha256').update(JSON.stringify([
      'v3',noticeQueueName,mode,org,site,baseline,actor,role,companyId,roleVersion,channel,
      ...(pilot.privateNoticeSource==='d1'?['d1']:[]),
      ...(summaries&&channel==='push'?['summary']:[]),
      ...(gateway?[pilot.noticeGateway,pilot.noticeExpo??null,'daily-fanout-v1']:[]),
    ])).digest('hex');
    routes.set(route,{actor,channel,roleVersion});
  }
  const notifier=createPrivateNotifier({...options,pilot,
    verifyPrivateRecipient:mode==='active'?(attempt,claim)=>noticeRelay.authorize(attempt,claim)
      :options.verifyPrivateRecipient,
    deliverPrivateNotice:(message,lease)=>submit(noticeRelay,message,lease),
    deliverPrivateSummary:message=>submit(noticeRelay,message,message,true)});
  const primary=()=>db.withSession('first-primary');
  async function generation() {
    const row=await primary().prepare(current).bind(org,site,baseline).first();
    check(uuid(row?.gen));
    return row.gen;
  }

  async function scheduled(controller) {
    const now=Date.now(),stamp=controller?.scheduledTime;
    check(Number.isSafeInteger(stamp)&&stamp<=now&&now-stamp<300000&&day(now)===day(stamp));
    const date=day(now);
    let jobs;
    if(controller.cron==='0 7 * * *'){
      jobs=[{date,kind:'daily',cursor:null}];
    } else {
      check(controller.cron==='* * * * *');
      const result=await primary().prepare(events+' ORDER BY j.revision,r.ref LIMIT 17').bind(org,site).all();
      check(result?.success===true&&Array.isArray(result.results)&&result.results.length<=16);
      jobs=result.results.filter(r=>uuid(r.operation)).map(({operation})=>({date,kind:'event',operation}));
    }
    if(!jobs.length)return {enqueued:0};
    await generation();
    const tasks=jobs.flatMap(job=>[...routes.keys()].map(route=>({body:{...job,route}})));
    for(let i=0;i<tasks.length;i+=100)await noticeQueue.sendBatch(tasks.slice(i,i+100));
    return {enqueued:tasks.length};
  }

  async function queue(batch) {
    check(batch?.queue===noticeQueueName&&Array.isArray(batch.messages)&&batch.messages.length===1);
    const job=structuredClone(batch.messages[0].body);
    const daily=job?.kind==='daily',reminder=gateway&&job?.kind==='reminder';
    check((daily||reminder||job?.kind==='event')&&exact(job,['route','kind','date',daily?'cursor':reminder?'reserve':'operation'])&&
      key(job.route)&&routes.has(job.route)&&typeof job.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(job.date));
    const {actor,channel,roleVersion}=routes.get(job.route);
    if(job.date<day(Date.now()))return {expired:1};
    check(job.date===day(Date.now()));
    const gen=await generation();
    const policy=await primary().prepare(`SELECT opted_out,target FROM bt_notice_current
      WHERE org=? AND site=? AND baseline=? AND actor=? AND channel=? AND role_version=?
      AND expires>unixepoch('subsec')*1000 AND policyRevision>=directoryRevision`)
      .bind(org,site,baseline,actor,channel,roleVersion).first();
    check(policy);
    if(policy.opted_out===1||policy.target===null)return {skipped:1};
    if(reminder){
      check(id(job.reserve));
      const outcome=await notifier.process(actor,{reserve:job.reserve,channel},job.date);
      if(outcome==='skipped')check(await generation()===gen);
      return {[outcome]:1};
    }
    if(!daily){
      check(uuid(job.operation));
      const row=await primary().prepare(events+' AND r.ref=?').bind(org,site,job.operation).first();
      if(!row)return {expired:1};
      // Repeated polls overlap to catch newly released writers. Skip an
      // already consumed slot before contacting the account directory.
      const duplicate=await primary().prepare(`SELECT 1 AS claimed FROM bt_notice_claims
        WHERE org=? AND site=? AND reserve=? AND slot=? AND channel=? AND (actor=? OR target=?) LIMIT 1`)
        .bind(org,site,row.reserve,'event/'+job.operation,channel,actor,policy.target).first();
      if(duplicate?.claimed===1)return {duplicate:1};
      const outcome=await notifier.process(actor,{reserve:row.reserve,channel,operation:job.operation},job.date);
      if(outcome==='skipped')check(await generation()===gen);
      return {[outcome]:1};
    }
    const cursor=job.cursor;
    if(cursor!==null)check(exact(cursor,['gen','after'])&&uuid(cursor.gen)&&typeof cursor.after==='string'&&
      cursor.after.length>0&&cursor.after.length<=255);
    const start=cursor?.gen===gen?{...cursor,actor,channel,day:job.date}:null;
    if(gateway){
      // A single scan covers a site with up to 1000 open items. Enqueue
      // candidates in batches of 50. Large scans never deliver inline.
      // Children carry a private ID only. No account, endpoint, amount,
      // content, lease or stale authorization crosses the queue.
      const rows=await primary().prepare(`SELECT reserve,
        CASE WHEN length(json_extract(body,'$.deadline'))<=128 THEN json_extract(body,'$.deadline') END AS due
        FROM bt_notice_private WHERE org=? AND site=? AND baseline=? AND gen=? AND actor=?
          AND channel=? AND role_version=? AND reserve>?
          AND json_extract(body,'$.status') IN ('open','waiting','in_progress')
          AND json_extract(body,'$.deadline') IS NOT NULL ORDER BY reserve LIMIT 1001`)
        .bind(org,site,baseline,gen,actor,channel,roleVersion,start?.after??'').all();
      check(rows?.success===true&&Array.isArray(rows.results)&&rows.results.length<=1001&&
        rows.results.every(r=>id(r.reserve)));
      const page=rows.results.slice(0,1000);
      const rest=page.filter(r=>dueBeforeDay(r.due,job.date));
      const first=rest.length<=50?rest.shift():null;
      const batch=rest.map(({reserve})=>({body:{route:job.route,date:job.date,kind:'reminder',reserve}}));
      if(rows.results.length>1000)batch.unshift({body:{...job,cursor:{gen,after:page.at(-1).reserve}}});
      check(await generation()===gen&&job.date===day(Date.now()));
      for(let i=0;i<batch.length;i+=50)await noticeQueue.sendBatch(batch.slice(i,i+50));
      if(!first)return {};
      const outcome=await notifier.process(actor,{reserve:first.reserve,channel},job.date);
      check(await generation()===gen&&job.date===day(Date.now()));
      return {[outcome]:1};
    }
    // A first page has no cursor. Pin it to the scheduled UTC day too,
    // even if account or generation lookup crosses midnight.
    const {counts,next}=await notifier.daily(actor,channel,start,job.date);
    check(await generation()===gen&&job.date===day(Date.now()));
    if(next)await noticeQueue.send({...job,cursor:{gen:next.gen,after:next.after}});
    return counts;
  }
  return Object.freeze({scheduled:safe(scheduled),queue:safe(queue)});
}

// Authenticated operator-only changes. This path remains available without
// a relay, delivery jobs, source connection or positive consent refresh.
export function createPrivateNoticeRevocations({db,pilot}={}) {
  const importer=createNoticeImporter({db,pilot});
  const {org,site,baseline,admissions=[],noticeRecipients=[]}=structuredClone(pilot);
  const versions=new Map([...admissions,...noticeRecipients].map(p=>[p.actor,p.roleVersion]));
  return safe(async input=>{
    const change=structuredClone(input);
    if(change?.kind==='destination'){
      check(exact(change,['kind','channel','target'])&&key(change.target));
      return suppressNoticeDestination(db,change.channel,change.target);
    }
    check(change?.kind==='membership'&&exact(change,['kind','actor','revision','channel']));
    const {actor,channel,revision}=change;
    check(versions.has(actor)&&['email','push','both'].includes(channel)&&Number.isSafeInteger(revision)&&revision>0);
    try{await importer.revoke(actor,channel,revision);}
    catch{ /* A lost acknowledgement is safe only with an exact primary confirmation below. */ }
    const result=await db.withSession('first-primary').prepare(`SELECT count(*) AS blocked
      FROM bt_notice_policies p WHERE org=? AND site=? AND baseline=? AND actor=? AND revision=?
        AND role_version=? AND (?='both' OR channel=?) AND target IS NULL AND opted_out=1 AND expires=?
        AND NOT EXISTS(SELECT 1 FROM bt_notice_policies n WHERE n.org=p.org AND n.site=p.site
          AND n.baseline=p.baseline AND n.actor=p.actor AND n.channel=p.channel AND n.revision>p.revision)`)
      .bind(org,site,baseline,actor,revision,versions.get(actor),channel,channel,Number.MAX_SAFE_INTEGER).first();
    check(result?.blocked===(channel==='both'?2:1));
    return {blocked:true};
  });
}
