// Private operator only. Obtain the scope and adapters from a trusted binding.
// The source projects booleans for opt-outs and endpoint availability. No
// address, token, subscription or provider credential leaves the source.
import {randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual as same} from 'node:util';

const check=ok=>{if(!ok)throw Error('NOTICE_IMPORT');};
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=255&&x.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(x);
const uuid=x=>id(x)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const opaque=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const channels=['email','push'];
const fields=channel=>[channel+'_enabled',...['created','status','overdue','critical'].map(k=>'reserve_'+k+'_'+channel)];
const hours=['quiet_hours_start','quiet_hours_end','quiet_hours_timezone'];
const flags=['critical_always_push','quiet_hours_enabled'];

export async function opaqueCompanyKey(companyKey,{org,site,baseline},kind,value) {
  check(['alias','company'].includes(kind)&&id(value));
  const key=await companyKey(Object.freeze({org,site,baseline,kind,value:kind==='alias'?value.toLowerCase():value}));
  check(opaque(key));
  return key;
}

const siteQuery=`SELECT 1 AS ok,c.company_ids FROM public.chantiers c
  WHERE c.organization_id=$1::uuid AND c.id::text=$2 AND c.deleted_at IS NULL
    AND NOT pg_catalog.pg_is_in_recovery() AND current_setting('transaction_read_only')='on'
    AND current_setting('row_security')='off'`;
const companiesQuery=`SELECT c.id,c.name,c.organization_id FROM public.companies c
  WHERE c.organization_id=$1::uuid ORDER BY c.id`;
// Only constant, allow-listed column names are interpolated. The source schema
// has one notification_preferences row per user. Do not copy in-app or admin
// fields or interpret a missing preference row as a new opt-in.
const membersQuery=`SELECT m.user_id,m.organization_id,m.company_id,m.role,m.role_version,
    n.user_id AS preference_actor,
    ${[...channels.flatMap(fields),...flags,...hours].map(k=>'n.'+k).join(',')},
    (nullif(lower(btrim(p.email)), '') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.email_optouts o WHERE lower(btrim(o.email))=lower(btrim(p.email))
    )) AS email_available,
    (EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id=m.user_id
         AND t.organization_id=m.organization_id AND t.enabled IS TRUE)
      OR EXISTS (SELECT 1 FROM public.web_push_subscriptions s WHERE s.user_id=m.user_id
         AND s.organization_id=m.organization_id)) AS push_available
  FROM public.organization_memberships m
  JOIN public.profiles p ON p.id=m.user_id AND p.organization_id=m.organization_id
    AND p.company_id IS NOT DISTINCT FROM m.company_id AND p.role=m.role
  LEFT JOIN public.notification_preferences n ON n.user_id=m.user_id AND n.organization_id=m.organization_id
  WHERE m.organization_id=$1::uuid AND m.user_id=ANY($2::uuid[]) AND m.status='active'
    AND m.role IN ('admin','conducteur','chef_equipe','sous_traitant') ORDER BY m.user_id`;

// An offline recipient must still be a live, confirmed account. A session
// is deliberately neither joined nor minted for this private operator check.
const accountQuery=`SELECT 1 AS ok FROM auth.users u WHERE u.id=$1::uuid
  AND u.role='authenticated' AND u.confirmed_at IS NOT NULL AND u.deleted_at IS NULL
  AND u.is_anonymous IS FALSE AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())`;

async function readSource(pool,{org,site},actors,checkAccount=false) {
  const conn=await pool.connect();
  let discard=true;
  try {
    await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // A login subject to RLS must fail instead of silently missing opt-outs.
    await conn.query('SET LOCAL row_security=off');
    const siteRows=(await conn.query(siteQuery,[org,site])).rows;
    check(siteRows.length===1&&siteRows[0].ok===1);
    if(checkAccount) {
      check(actors.length===1);
      const live=(await conn.query(accountQuery,actors)).rows;
      check(live.length===1&&live[0].ok===1);
    }
    const companies=(await conn.query(companiesQuery,[org])).rows;
    const members=(await conn.query(membersQuery,[org,actors])).rows;
    check((await conn.query('COMMIT')).command==='COMMIT');
    discard=false;
    return {companies,members,companyIds:siteRows[0].company_ids};
  } finally {
    if(discard)try {await conn.query('ROLLBACK');}catch { /* discard below */ }
    conn.release(discard);
  }
}

function preferences(row,channel) {
  if(!row||row.preference_actor==null)return null;
  check(row.preference_actor===row.user_id);
  if(row[channel+'_available']!==true||row[channel+'_enabled']!==true)return null;
  const keys=fields(channel);
  if(channel==='push')keys.push(...flags);
  check(keys.every(k=>typeof row[k]==='boolean'));
  const prefs=Object.fromEntries(keys.map(k=>[k,row[k]]));
  if(channel==='push'&&prefs.quiet_hours_enabled){
    const time=x=>typeof x==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x);
    check(time(row.quiet_hours_start)&&time(row.quiet_hours_end)&&id(row.quiet_hours_timezone));
    const timeZone=new Intl.DateTimeFormat('en-GB',{timeZone:row.quiet_hours_timezone}).resolvedOptions().timeZone;
    Object.assign(prefs,{quiet_hours_start:row.quiet_hours_start,quiet_hours_end:row.quiet_hours_end,
      quiet_hours_timezone:timeZone});
  }
  return prefs;
}

function tombstone({actor,roleVersion},channel) {
  return {actor,channel,roleVersion,target:null,prefs:{},off:1};
}

// Each bulk refresh installs one complete directory and both policies for
// every pinned admission in the same D1 batch. Never re-use a revision.
// Fail the whole batch via NOT NULL if consent changed or the lock expired.
const directorySql=`INSERT INTO bt_notice_directories(org,site,baseline,revision,companies,expires)
  VALUES(?,?,?,CASE WHEN ?>unixepoch('subsec')*1000 AND NOT EXISTS(
    SELECT 1 FROM bt_notice_policies WHERE org=? AND site=? AND baseline=? AND revision>=?
  ) THEN ? END,?,?)`;
const policiesSql=`INSERT INTO bt_notice_policies(org,site,baseline,actor,channel,revision,role_version,
    target,preferences,opted_out,expires)
  SELECT ?,?,?,json_extract(value,'$.actor'),json_extract(value,'$.channel'),
    CASE WHEN ?>unixepoch('subsec')*1000 THEN ? END,
    json_extract(value,'$.roleVersion'),json_extract(value,'$.target'),json_extract(value,'$.prefs'),
    json_extract(value,'$.off'),? FROM json_each(?)`;

async function write(db,scope,revision,expires,policies,companies) {
  const {org,site,baseline}=scope;
  const key=[org,site,baseline],statements=[],sizes=[];
  if(companies!==null) {
    const json=JSON.stringify(companies);
    check(Buffer.byteLength(json)<=98304);
    statements.push(db.prepare(directorySql).bind(...key,expires,...key,revision,revision,json,expires));
    sizes.push(1);
  }
  let chunk=[],bytes=2;
  const flush=()=>{
    statements.push(db.prepare(policiesSql).bind(...key,expires,revision,expires,'['+chunk.join(',')+']'));
    sizes.push(chunk.length);
    chunk=[];bytes=2;
  };
  for(const policy of policies) {
    const body=JSON.stringify(policy),n=Buffer.byteLength(body)+1;
    check(n+2<=98304);
    if(bytes+n>98304)flush();
    bytes+=n;chunk.push(body);
  }
  if(chunk.length)flush();
  check(expires>Date.now()&&policies.length>0);
  const results=await db.batch(statements);
  check(results?.length===sizes.length&&results.every((r,i)=>r?.success===true&&r.meta?.changes===sizes[i]));
  const suppressed=policies.filter(p=>p.off===1).length;
  return Object.freeze({companies:companies?.length??0,policies:policies.length,suppressed});
}

// The purpose-specific registry is never used as pilot.admissions. It
// cannot create a grant, a token, a sync page or a plan reader.
export function privateNoticeRecipients(pilot) {
  const {noticeRecipients,privateNotices}=pilot;
  if(privateNotices===undefined&&noticeRecipients===undefined)return new Map();
  check(['preview','active'].includes(privateNotices)&&Array.isArray(noticeRecipients)&&noticeRecipients.length);
  const pins=new Map();
  for(const entry of noticeRecipients) {
    check(uuid(entry?.actor)&&positive(entry.roleVersion)&&!pins.has(entry.actor)&&
      ['admin','conducteur','chef_equipe','sous_traitant'].includes(entry.role)&&
      (id(entry.companyId)||(entry.role==='admin'&&entry.companyId===null)));
    pins.set(entry.actor,entry);
  }
  return pins;
}

// Compare the live primary against the imported policy rather than relying
// on a stale account snapshot. No raw membership or names are returned.
export async function checkNoticeRecipient(pool,scope,pin,channel,prefs,reserve,companyId) {
  const {companies,members,companyIds}=await readSource(pool,scope,[pin.actor],true);
  check(companyIds===null||(Array.isArray(companyIds)&&companyIds.every(id)));
  if(!['admin','conducteur'].includes(pin.role)&&companyIds?.length)check(companyIds.includes(pin.companyId));
  const row=members[0];
  check(members.length===1&&row.user_id===pin.actor&&row.organization_id===scope.org&&
    row.role===pin.role&&String(row.role_version)===String(pin.roleVersion)&&row.company_id===pin.companyId);
  const current=preferences(row,channel);
  check(current&&same(prefs,{...current,private_role:pin.role,private_company:companyId}));
  if(pin.companyId===null)return;
  const firms=companies.filter(c=>c.id===pin.companyId&&c.organization_id===scope.org);
  check(firms.length===1&&id(firms[0].name));
  const name=firms[0].name;
  check(companies.filter(c=>id(c.name)&&c.name.toLowerCase()===name.toLowerCase()).length===1);
  // Preserve the narrower reserve_matches_current_user_company SQL policy
  // for subcontractors. No fuzzy match, case folding or generic assignee.
  const list=Array.isArray(reserve.companies)?reserve.companies:[];
  if(pin.role==='sous_traitant')check((typeof reserve.company==='string'&&reserve.company.trim()===name)||
    list.includes(pin.companyId)||list.includes(name));
  else if(pin.role!=='admin')check([reserve.company,...list].some(s=>typeof s==='string'&&
    (s===pin.companyId||s.trim().toLowerCase()===name.toLowerCase())));
}

export function createNoticeImporter({db,pool,pilot,verifyNoticeImport,companyKey,resolveTarget}={}) {
  const pinned=structuredClone(pilot??{});
  const privatePins=privateNoticeRecipients(pinned);
  const {enabled,dataStore,noticeImport,org,site,baseline,admissions=[]}=pinned;
  check(enabled===true&&dataStore==='d1'&&noticeImport===true&&uuid(org)&&uuid(baseline)&&
    id(site)&&site!=='*'&&Array.isArray(admissions)&&(admissions.length>0||privatePins.size>0)&&
    admissions.every(a=>uuid(a?.actor)&&positive(a.roleVersion)&&(a.companyId===null||id(a.companyId)))&&
    new Set(admissions.map(a=>a.actor)).size===admissions.length&&
    typeof db?.batch==='function'&&typeof db?.prepare==='function');
  const scope=Object.freeze({org,site,baseline});
  const byActor=new Map(admissions.map(a=>[a.actor,a]));
  for(const [actor,pin] of privatePins) {
    const other=byActor.get(actor);
    check(!other||(pin.role!=='sous_traitant'&&other.roleVersion===pin.roleVersion&&other.companyId===pin.companyId));
    byActor.set(actor,pin);
  }

  async function refresh(revision) {
    check(positive(revision)&&[pool?.connect,verifyNoticeImport,resolveTarget,companyKey].every(f=>typeof f==='function'));
    const attempt=Object.freeze({...scope,revision,nonce:randomBytes(16).toString('hex')});
    const proof=structuredClone(await verifyNoticeImport(attempt));
    check(same(proof?.attempt,attempt)&&proof.complete===true&&proof.legacyFenced===true&&
      proof.optoutsVerified===true&&positive(proof.expires)&&proof.expires>Date.now());
    let expires=proof.expires;
    const {companies,members}=await readSource(pool,scope,[...byActor.keys()]);
    check(Array.isArray(companies)&&companies.length===proof.companies&&
      Array.isArray(members)&&members.length===proof.members&&
      members.filter(r=>r.preference_actor!=null).length===proof.preferences);
    const directory=[],ids=new Set(),opaqueIds=new Set();
    for(const c of companies) {
      check(c.organization_id===org&&id(c.id)&&!ids.has(c.id)&&id(c.name));
      ids.add(c.id);
      const key=await opaqueCompanyKey(companyKey,scope,'company',c.id);
      const alias=await opaqueCompanyKey(companyKey,scope,'alias',c.name);
      check(!opaqueIds.has(key));
      opaqueIds.add(key);
      // Duplicate normalized names are retained as ambiguous and suppressed
      // by the reader. A directory cannot pick one company arbitrarily.
      directory.push({id:key,alias});
    }
    const active=new Map();
    for(const row of members) {
      const pin=byActor.get(row.user_id);
      check(pin&&row.organization_id===org&&!active.has(row.user_id)&&
        ['admin','conducteur','chef_equipe','sous_traitant'].includes(row.role));
      active.set(row.user_id,row);
    }
    const policies=[];
    for(const pin of byActor.values()) {
      const row=active.get(pin.actor);
      const recipient=privatePins.get(pin.actor);
      const valid=row&&(recipient?row.role===recipient.role:row.role!=='sous_traitant')&&row.company_id===pin.companyId&&(pin.companyId===null||ids.has(pin.companyId))&&
        (Number.isSafeInteger(row.role_version)||typeof row.role_version==='string')&&
        String(pin.roleVersion)===String(row.role_version);
      for(const channel of channels) {
        const prefs=valid&&preferences(row,channel);
        if(!prefs){policies.push(tombstone(pin,channel));continue;}
        if(recipient){
          prefs.private_role=recipient.role;
          prefs.private_company=recipient.companyId===null?null:
            await opaqueCompanyKey(companyKey,scope,'company',recipient.companyId);
        }
        const request=Object.freeze({...attempt,actor:pin.actor,roleVersion:pin.roleVersion,channel});
        const receipt=await resolveTarget(request);
        check(same(receipt?.request,request)&&positive(receipt.expires)&&receipt.expires>Date.now());
        if(receipt.allowed===false){policies.push(tombstone(pin,channel));continue;}
        check(receipt.allowed===true&&opaque(receipt.target));
        expires=Math.min(expires,receipt.expires);
        policies.push({actor:pin.actor,roleVersion:pin.roleVersion,channel,prefs,target:receipt.target,off:0});
      }
    }
    return write(db,scope,revision,expires,policies,directory);
  }

  // Emergency suppression is available even when the source or vault is
  // unreachable. Only a fresh complete import may grant access again.
  async function revoke(actor,channel,revision) {
    const pin=byActor.get(actor);
    check(pin&&positive(revision)&&(channel==='both'||channels.includes(channel)));
    const policies=(channel==='both'?channels:[channel]).map(c=>tombstone(pin,c));
    return write(db,scope,revision,Number.MAX_SAFE_INTEGER,policies,null);
  }
  const safe=fn=>async(...args)=>{try{return await fn(...args);}catch{throw Error('NOTICE_IMPORT');}};
  return Object.freeze({refresh:safe(refresh),revoke:safe(revoke)});
}
