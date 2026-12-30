// Service binding only. The guard has no send method, destination cache or
// network transport. A separately scoped vault owns the last-mile adapter.
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {noticeEndpoints} from './plan-notice-authority-v3.mjs';
import {privateNoticeRecipients} from './plan-notice-import-v3.mjs';
import {validAttempt} from './plan-notice-relay-v3.mjs';
import {legacyHistory} from './plan-reminders-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';

const deny=()=>{throw Error('CONSENT_CLOSED');};
const check=v=>{if(!v)deny();};
const safe=fn=>async(...args)=>{try{return await fn(...args);}catch{deny();}};
const exact=(v,fields)=>v&&Object.getPrototypeOf(v)===Object.prototype&&
  same(Object.keys(v).sort(),[...fields].sort());
const positive=v=>Number.isSafeInteger(v)&&v>0;
const timestamp=v=>(typeof v==='string'||typeof v==='number')&&/^[1-9]\d*$/.test(String(v))&&positive(Number(v));
const nonce=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const opaque=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const today=()=>new Date().toISOString().slice(0,10);
const core=['org','site','baseline','day','nonce'];
const projection=`SELECT m.user_id AS actor,m.company_id,m.role,m.role_version::text AS version,
    n.user_id IS NOT NULL AS preference, n.email_enabled,n.push_enabled,
    u.confirmed_at IS NOT NULL AND u.role='authenticated' AND u.deleted_at IS NULL
      AND u.is_anonymous IS FALSE AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()) AS live
  FROM public.organization_memberships m
  JOIN public.profiles p ON p.id=m.user_id AND p.organization_id=m.organization_id
    AND p.company_id IS NOT DISTINCT FROM m.company_id AND p.role=m.role
  LEFT JOIN public.notification_preferences n ON n.user_id=m.user_id AND n.organization_id=m.organization_id
  LEFT JOIN auth.users u ON u.id=m.user_id
  WHERE m.organization_id=$1 AND m.user_id=ANY($2::uuid[]) AND m.status='active'
    AND m.role IN ('admin','conducteur','chef_equipe','sous_traitant')
    AND NOT EXISTS(SELECT FROM public.organization_memberships x WHERE x.user_id=m.user_id
      AND x.status='active' AND x.organization_id<>m.organization_id AND
      (x.is_primary IS NULL OR m.is_primary IS NULL OR x.updated_at IS NULL OR m.updated_at IS NULL
       OR (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at))) LIMIT 65`;

// Compute the destination fingerprint independently. Raw addresses are only
// visible inside the private server. Ambiguous owners are never approved.
const destinations=`SELECT 'expo' AS kind,t.id::text AS ref,t.updated_at::text AS version,t.token AS address,
    NOT EXISTS(SELECT FROM public.push_tokens x WHERE x.enabled IS TRUE AND x.id<>t.id
      AND split_part(x.token,'[',2)=split_part(t.token,'[',2)) AS sole
  FROM public.push_tokens t WHERE t.user_id=$1 AND t.organization_id=$2 AND t.enabled IS TRUE AND $3='push'
  UNION ALL SELECT 'web',w.endpoint_hash,w.updated_at::text,w.subscription::text,
    NOT EXISTS(SELECT FROM public.web_push_subscriptions x WHERE x.endpoint_hash=w.endpoint_hash
      AND (x.user_id,x.organization_id) IS DISTINCT FROM (w.user_id,w.organization_id))
    FROM public.web_push_subscriptions w WHERE w.user_id=$1 AND w.organization_id=$2 AND $3='push'
  UNION ALL SELECT 'email',p.id::text,u.updated_at::text,lower(btrim(p.email)),
    NOT EXISTS(SELECT FROM public.profiles x WHERE x.id<>p.id AND lower(btrim(x.email))=lower(btrim(p.email)))
    FROM public.profiles p JOIN auth.users u ON u.id=p.id WHERE p.id=$1 AND p.organization_id=$2 AND $3='email'
      AND u.email_confirmed_at IS NOT NULL AND lower(btrim(u.email))=lower(btrim(p.email))
      AND NOT EXISTS(SELECT FROM public.email_optouts o WHERE lower(btrim(o.email))=lower(btrim(p.email)))
  ORDER BY 1,2 LIMIT 101`;

// The reconciled function includes legacy attempts even when the previous
// sender never advanced a reserve counter. Without event-level receipts
// conservatively block all earlier reservations on both event channels.
const oldSlots=`SELECT reserve,channel,slot FROM private.plan_notice_daily_holds($1,$2,$3)
  UNION SELECT id,c.channel,'event/*' FROM public.reserves
    CROSS JOIN (VALUES('email'),('push')) c(channel)
    WHERE organization_id=$1 AND chantier_id=$2 LIMIT 8193`;

const digest=value=>createHash('sha256').update(value).digest('hex');
const binding=({attempt,route})=>digest(JSON.stringify([
  Object.entries(attempt).sort(([a],[b])=>a<b?-1:a>b?1:0),route.transport,route.destinations,route.endpointSet]));
const permitted=`SELECT l.expires,x.lease,g.proof,g.versions FROM private.plan_consent_permits l
    JOIN private.plan_notice_grants g USING(claim)
    LEFT JOIN private.plan_notice_checkouts x USING(claim)
    LEFT JOIN private.plan_notice_submissions s USING(claim)
    LEFT JOIN private.plan_consent_consumed k USING(claim)
  WHERE l.claim=$1 AND l.binding=$2 AND g.actor_epoch=$3 AND g.proof->'attempt'=$4::jsonb
    AND l.expires>floor(extract(epoch from clock_timestamp())*1000)
    AND (x.claim IS NOT NULL)=($5::text<>'checkout')
    AND (s.claim IS NOT NULL)=($5 IN ('consume','final'))
    AND (k.claim IS NOT NULL)=($5='final')`;
const ready=`SELECT 1 AS ok FROM bt_notice_relay_ready r
    JOIN bt_notice_provider_approvals a USING(id) JOIN bt_notice_provider_calls c USING(id)
  WHERE r.id=? AND r.org=? AND r.site=? AND r.baseline=? AND r.digest=? AND r.expires=?
    AND a.binding=? AND c.transport='vault' AND c.destinations=?
    AND NOT EXISTS(SELECT 1 FROM bt_notice_relay_receipts WHERE id=r.id)
    AND NOT EXISTS(SELECT 1 FROM bt_notice_provider_reports WHERE id=r.id)`;

async function fenceDeadline(fence,scope,journal){
  check(journal===undefined||journal==='independent-v1');
  const q={...scope,operation:'authorize',nonce:randomBytes(16).toString('hex')};
  const proof=await fence.verifyFence({...q});
  const {validUntil}=proof;
  check(same(proof,{...q,validUntil,...(journal?{journalFenced:true}:{ddlFenced:true}),legacyRoutesFenced:true,sourceWritesFenced:true,
    mediaWritersFenced:true,membershipsFenced:true,reviewsFenced:true,liveReadersOnly:true})&&
    positive(validUntil)&&validUntil>Date.now()&&validUntil<=Date.now()+300000);
  return validUntil;
}

// Keep the registration and epoch locks until the guarded operation ends.
// Neither the connection nor the challenge-bound receipt is exposed by RPC.
function projectionCheck({pool,pilot,fence}={}){
  const cfg=structuredClone(pilot);
  const {org,site,baseline,privateNotices:mode}=cfg;
  const pins=privateNoticeRecipients(cfg),actors=[...pins.keys()].sort();
  check(uuid(org)&&id(site)&&uuid(baseline)&&cfg.enabled===true&&cfg.dataStore==='d1'&&
    cfg.privateNoticeSource==='d1'&&cfg.noticeImport===true&&actors.length>0&&actors.length<=64&&
    (cfg.admissions===undefined||cfg.admissions.every(p=>pins.has(p.actor)))&&
    typeof pool?.connect==='function'&&typeof fence?.verifyFence==='function');
  return async(input,run)=>{
    const request=structuredClone(input);
    check(exact(request,['org','site','baseline','actor','roleVersion','channel','revision','day']));
    const {actor,channel,revision,day}=request,pin=pins.get(actor);
    check(request.org===org&&request.site===site&&request.baseline===baseline&&pin&&
      pin.roleVersion===request.roleVersion&&['email','push'].includes(channel)&&positive(revision)&&day===today());
    let expires=await fenceDeadline(fence,{org,site,baseline},cfg.journalFence);
    const conn=await pool.connect();
    let discard=true;
    try{
      await conn.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE');
      await conn.query("SET LOCAL lock_timeout='300ms'");
      await conn.query("SET LOCAL statement_timeout='1200ms'");
      await conn.query("SET LOCAL idle_in_transaction_session_timeout='3s'");
      const current=()=>check(day===today()&&expires>Date.now());
      async function read(){
        current();
        const challenge=randomBytes(16).toString('hex');
        const {rows}=await conn.query(`SELECT challenge,eligible,valid_until_ms,
          floor(extract(epoch from clock_timestamp())*1000)::bigint AS observed
          FROM plan_v3_consent.plan_v3_consent_projection($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [org,site,baseline,actors,actor,pin.role,pin.roleVersion,pin.companyId,channel,mode,revision,day,challenge]);
        const row=rows[0];
        check(rows.length===1&&exact(row,['challenge','eligible','valid_until_ms','observed'])&&
          row.challenge===challenge&&typeof row.eligible==='boolean'&&timestamp(row.valid_until_ms)&&
          timestamp(row.observed)&&Math.abs(Number(row.observed)-Date.now())<=2000);
        expires=Math.min(expires,Number(row.valid_until_ms));
        current();
        return row.eligible;
      }
      const eligible=await read();
      const result=await run({eligible,expires,recheck:async()=>{check(await read());return expires;}});
      current();
      check((await conn.query('COMMIT')).command==='COMMIT');
      discard=false;
      current();
      return result;
    }finally{
      if(discard)try{await conn.query('ROLLBACK');}catch{}
      conn.release(discard);
    }
  };
}

// Standalone eligibility is a snapshot, never a delivery permit.
export function createConsentProjection(options){
  const project=projectionCheck(options);
  return Object.freeze({eligible:safe(input=>project(input,review=>review.eligible))});
}

export function createConsentGuard({pool,pilot,endpointKey,fence,db,projectionPool}={}){
  const cfg=structuredClone(pilot);
  const {org,site,baseline,privateNotices:mode}=cfg;
  const pins=privateNoticeRecipients(cfg),actors=[...pins.keys()].sort();
  const scope={org,site,baseline};
  check(uuid(org)&&id(site)&&site!=='*'&&uuid(baseline)&&cfg.enabled===true&&cfg.dataStore==='d1'&&
    cfg.privateNoticeSource==='d1'&&cfg.noticeImport===true&&actors.length>0&&actors.length<=64&&
    (cfg.admissions===undefined||cfg.admissions.every(p=>pins.has(p.actor)))&&
    typeof pool?.connect==='function'&&typeof fence?.verifyFence==='function'&&opaque(endpointKey));
  // Sending a bearer directly from a queue worker bypasses final revocation.
  check(mode==='preview'||(mode==='active'&&cfg.noticeExpo===undefined));
  // This optional second login is restricted to the private projection.
  // It can add a veto only. The original vault still owns endpoint checks.
  check(projectionPool!==pool);
  const projectionReader=projectionPool===undefined?null:
    projectionCheck({pool:projectionPool,pilot:cfg,fence});

  async function transaction(phase,fn){
    const conn=await pool.connect();
    let ok=false;
    try{
      await conn.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE');
      await conn.query('SET LOCAL row_security=off');
      await conn.query("SET LOCAL lock_timeout='300ms'");
      await conn.query("SET LOCAL statement_timeout='1200ms'");
      await conn.query("SET LOCAL idle_in_transaction_session_timeout='3s'");
      const lock=await conn.query(`SELECT private.plan_consent_lock($1,$2,$3,$4,$5) AS stamp,
        floor(extract(epoch from clock_timestamp())*1000)::bigint AS observed WHERE ${networkIsolated}`,
        [org,site,baseline,actors,phase==='import']);
      const stamp=lock.rows[0]?.stamp;
      check(lock.rows.length===1&&Array.isArray(stamp)&&stamp.length===actors.length&&
        stamp.every(v=>positive(Number(v)))&&Math.abs(Number(lock.rows[0].observed)-Date.now())<=2000);
      const result=await fn(conn,stamp);
      check((await conn.query('COMMIT')).command==='COMMIT');
      ok=true;
      return result;
    }finally{
      if(!ok)try{await conn.query('ROLLBACK');}catch{}
      conn.release(!ok);
    }
  }

  function validate(r){
    check(exact(r,['phase','mode','attempt','claim','route','challenge'])&&r.mode===mode&&nonce(r.challenge));
    const {attempt:a,claim,route,phase}=r;
    check(a.org===org&&a.site===site&&a.baseline===baseline&&a.day===today()&&nonce(a.nonce));
    if(phase==='history'||phase==='import'){
      check(claim===null&&route===null&&(phase==='history'?exact(a,core):
        exact(a,[...core,'revision'])&&positive(a.revision)));
      return;
    }
    const pin=pins.get(a.actor);
    check(pin&&pin.roleVersion===a.roleVersion&&['email','push'].includes(a.channel));
    const identity=[...core,'actor','roleVersion','channel'];
    if(phase==='policy'){
      check(claim===null&&route===null&&exact(a,[...identity,'gen','reserve','operation','directoryRevision','policyRevision','target'])&&
        uuid(a.gen)&&id(a.reserve)&&(a.operation===null||uuid(a.operation))&&opaque(a.target)&&
        positive(a.directoryRevision)&&a.policyRevision===a.directoryRevision);
      return;
    }
    check(exact(route,['target','endpointSet','transport','destinations'])&&opaque(route.target)&&
      opaque(route.endpointSet)&&positive(route.destinations)&&route.destinations<=100&&
      (route.transport==='vault'||(mode==='preview'&&cfg.noticeExpo&&route.transport==='expo')));
    if(phase==='target')check(claim===null&&exact(a,[...identity,'revision'])&&positive(a.revision));
    else check(['authorize','checkout','submit','consume','final'].includes(phase)&&
      (phase==='authorize'&&claim===null||mode==='active'&&uuid(claim))&&
      validAttempt(a,pin,true,cfg.privateOverduePush==='summary')&&a.target===route.target&&
      a.directoryRevision===a.policyRevision);
  }

  async function inspect(r,job,deliver){
    validate(r);
    const {attempt:a,phase}=r;
    const start=Date.now();
    const validUntil=await fenceDeadline(fence,scope,cfg.journalFence);
    const until=Math.min(start+60000,validUntil,Date.parse(a.day+'T00:00:00Z')+86400000);
    // Both external checks precede the transactions. Always lock the
    // projection first, then the primary. Only imports need an exclusive
    // epoch lock, so never nest an import inside a shared projection.
    if(!projectionReader||phase==='history'||phase==='import')return inspectPrimary(r,job,deliver,until);
    const result=await projectionReader({...scope,actor:a.actor,roleVersion:a.roleVersion,channel:a.channel,
      revision:a.directoryRevision??a.revision,day:a.day},
      review=>inspectPrimary(r,job,deliver,Math.min(until,review.expires),review));
    // The primary lease may have expired while the reader committed.
    check(result.expires>Date.now()&&today()===a.day);
    return result;
  }

  async function inspectPrimary(r,job,deliver,deadline,review){
    const {attempt:a,phase,route,claim}=r;
    const eligible=!review||review.eligible;
    check(deadline>Date.now());
    const result=await transaction(phase,async(c,epochs)=>{
      const rows=async(sql,args)=>(await c.query(sql,args)).rows;
      const one=async(sql,args)=>{const items=await rows(sql,args);check(items.length===1);return items[0];};
      const current=await one(`SELECT company_ids,(SELECT count(*)::int FROM public.companies
        WHERE organization_id=$1) AS companies FROM public.chantiers
        WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL`,[org,site]);
      const slots=(await rows(oldSlots,[org,site,a.day])).map(s=>({...s,actor:null,target:null,outcome:'uncertain'}));
      check(slots.length<=8192);
      const history={...scope,day:a.day,drained:true,complete:true,expected:slots.length,slots};
      const overlap=legacyHistory(history,scope);
      const receipt={request:r,expires:deadline,legacyFenced:true,deliveryExclusive:true,policyCutover:true,history};
      if(phase==='history')return receipt;
      if(phase==='import'){
        const members=await rows(projection,[org,actors]);
        check(members.length<=actors.length&&new Set(members.map(m=>m.actor)).size===members.length);
        await one(`INSERT INTO private.plan_consent_imports(org,site,baseline,revision,nonce,mode,actors,epochs,expires)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE NOT EXISTS(
            SELECT FROM private.plan_consent_imports WHERE org=$1 AND site=$2 AND baseline=$3
              AND (revision>=$4 OR (actors=$7 AND epochs=$8 AND expires>floor(extract(epoch from clock_timestamp())*1000)))
          ) RETURNING revision`,
          [org,site,baseline,a.revision,a.nonce,mode,actors,epochs,deadline]);
        const opted=await one(`SELECT count(*)::int AS n FROM public.email_optouts o JOIN public.profiles p
          ON lower(btrim(o.email))=lower(btrim(p.email)) WHERE p.organization_id=$1 AND p.id=ANY($2::uuid[])`,[org,actors]);
        check(Number.isSafeInteger(opted.n)&&opted.n>=0&&Number.isSafeInteger(current.companies));
        return {...receipt,importExclusive:true,optoutsVerified:true,companies:current.companies,
          members:members.length,preferences:members.filter(m=>m.preference).length};
      }
      const imported=await one(`SELECT nonce,expires FROM private.plan_consent_imports
        WHERE org=$1 AND site=$2 AND baseline=$3 AND revision=$4 AND mode=$5 AND actors=$6 AND epochs=$7
          AND NOT EXISTS(SELECT FROM private.plan_consent_imports
            WHERE org=$1 AND site=$2 AND baseline=$3 AND revision>$4)`,
        [org,site,baseline,a.directoryRevision??a.revision,mode,actors,epochs]);
      receipt.expires=Math.min(receipt.expires,Number(imported.expires));
      if(phase==='target'){
        check(imported.nonce===a.nonce);
        receipt.importExclusive=true;
      }
      const pin=pins.get(a.actor);
      const members=await rows(projection,[org,[a.actor]]);
      const m=members[0],allowed=members.length===1&&m.actor===a.actor&&m.role===pin.role&&
        m.version===String(pin.roleVersion)&&m.company_id===pin.companyId&&m.preference===true&&
        m.live===true&&m[a.channel+'_enabled']===true&&
        (['admin','conducteur'].includes(pin.role)||current.company_ids===null||
        (Array.isArray(current.company_ids)&&(!current.company_ids.length||current.company_ids.includes(pin.companyId))));
      const resolved=eligible&&allowed?await rows(destinations,[a.actor,org,a.channel]):[];
      let owned=false;
      if(resolved.length&&resolved.every(row=>row.sole===true)){
        const {target,endpointSet}=noticeEndpoints(endpointKey,a,resolved);
        const transport=cfg.noticeExpo&&resolved.every(item=>item.kind==='expo')?'expo':'vault';
        owned=route?same(route,{target,endpointSet,transport,destinations:resolved.length}):target===a.target;
      }
      receipt.ownershipVerified=owned;
      receipt.suppressed=!owned;
      if(phase==='target'||phase==='policy')return receipt;
      check(owned&&!overlap({...a,operation:a.slot.startsWith('event/')?a.slot.slice(6):null}));
      if(a.summary)check(!slots.some(h=>h.channel==='push'&&h.slot==='day/'+a.day));
      receipt.historyClear=true;
      if(claim!==null){
        const seal=binding(r);
        if(phase==='authorize'){
          const {rowCount}=await c.query(`INSERT INTO private.plan_consent_permits(claim,binding,expires)
            VALUES($1,$2,$3)`,[claim,seal,receipt.expires]);
          check(rowCount===1);
        }else{
          const g=await one(permitted,[claim,seal,epochs[actors.indexOf(a.actor)],a,phase]);
          check(g.proof.claim===claim&&same(g.versions,noticeEndpoints(endpointKey,a,resolved).versions)&&
            g.proof.endpointSet===route.endpointSet&&g.proof.transport===route.transport&&
            g.proof.destinations===resolved.length&&positive(g.proof.expires));
          receipt.expires=Math.min(receipt.expires,Number(g.expires),g.proof.expires);
          if(job){
            check(same(g.lease,job.lease)&&same({...job.proof,expires:g.proof.expires},g.proof)&&
              job.lease.expires<=receipt.expires);
            if(phase==='consume'){
              check((await c.query('INSERT INTO private.plan_consent_consumed(claim) VALUES($1)',[claim])).rowCount===1);
            }else{
              const live=await db.withSession('first-primary').prepare(ready)
                .bind(claim,org,site,baseline,digest(a.nonce),job.lease.expires,seal,resolved.length).first();
              // The D1 read may have outlived either transaction. Challenge
              // the same reader again and never extend an earlier deadline.
              if(review)receipt.expires=Math.min(receipt.expires,await review.recheck());
              const identity=await one(projection,[org,[a.actor]]);
              check(live?.ok===1&&same(identity,m)&&identity.live===true&&job.lease.expires<=receipt.expires&&
                receipt.expires>Date.now()&&a.day===today());
              await deliver(receipt.expires,resolved);
            }
          }
        }
        receipt.leaseHeld=true;
      }
      check(receipt.expires>Date.now());
      return receipt;
    });
    check(positive(result.expires)&&Date.now()<result.expires&&today()===a.day);
    return result;
  }

  // Commit irreversible consumption before handing off. A second transaction
  // checks withdrawal after that commit and holds actor epochs through handoff.
  const consume=safe(async(input,submit)=>{
    const job=structuredClone(input),{lease,proof,template}=job;
    const a=proof.attempt;
    check(typeof db?.withSession==='function'&&typeof submit==='function'&&uuid(lease.claim)&&proof.claim===lease.claim&&
      lease.nonce===a.nonce&&lease.summary===(a.summary===true)&&template===(lease.summary?'summary':a.kind)&&
      proof.transport==='vault'&&positive(lease.expires)&&lease.expires<=proof.expires);
    const route={target:a.target,transport:'vault',endpointSet:proof.endpointSet,destinations:proof.destinations};
    const req=phase=>({phase,mode,attempt:a,claim:lease.claim,route,challenge:randomBytes(16).toString('hex')});
    check(lease.expires>Date.now());
    await inspect(req('consume'),job);
    let result;
    await inspect(req('final'),job,async(expires,rows)=>{
      const ms=Math.min(expires,lease.expires)-Date.now();
      check(ms>0);
      const signal=AbortSignal.timeout(Math.min(ms,1200));
      result=await submit({claim:lease.claim,template,rows,signal});
      check(!signal.aborted&&Date.now()<lease.expires&&exact(result,['claim','accepted','declined'])&&result.claim===lease.claim&&
        [result.accepted,result.declined].every(x=>Number.isSafeInteger(x)&&x>=0)&&
        result.accepted+result.declined===rows.length);
    });
    return result;
  });
  const acquire=safe(input=>{
    const r=structuredClone(input);
    check(!['consume','final'].includes(r.phase));
    return inspect(r);
  });
  return Object.freeze({acquire,consume});
}
