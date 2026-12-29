// Private server component only. No HTTP handler, grant, report, plan,
// media or command entry point. The signed sync adapter must still verify
// the request and apply the independent private-media control before use.
import {Buffer} from 'node:buffer';
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {authenticated,identifyPlanSession} from './plan-authority-v3.mjs';
import {d1Stamp} from './plan-d1-source-v3.mjs';
import {fitsMobileRow} from './plan-d1-capacity-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {readProjectedAccount} from './plan-d1-accounts-v3.mjs';
import {siteLiftTargetSql} from './plan-site-lift-v3.mjs';

const record=x=>!!x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>record(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const positive=x=>Number.isSafeInteger(x)&&x>0;
const live=x=>positive(x)&&x>Date.now();
const check=ok=>{if(!ok)throw Error('READ_DISABLED');};
const guards=['ddlFenced','legacyRoutesFenced','mediaWritersFenced','sourceWritesFenced',
  'membershipsFenced','reviewsFenced','liveReadersOnly'];
const assignedScope='assigned-reserves-v1';
const pinFields=['actor','companyId','roleVersion','expires'];
export function validSubcontractorPin(pin){
  return (exact(pin,pinFields)||(exact(pin,[...pinFields,'scope'])&&pin.scope===assignedScope))&&
    uuid(pin.actor)&&id(pin.companyId)&&positive(pin.roleVersion)&&positive(pin.expires);
}

// Same live account and primary requirements as plan-d1-accounts-v3, with
// a separate role restriction. Never manufacture a full reader principal.
// No business data or reserve RPC on the identity connection.
const sessionSql=`select u.id as actor,s.id as session_id,
    floor(extract(epoch from s.not_after)*1000)::bigint as not_after_ms
  from auth.users u join auth.sessions s on s.user_id=u.id
  where u.id=$1::uuid and s.id=$2::uuid and u.role='authenticated'
    and u.confirmed_at is not null and u.deleted_at is null and u.is_anonymous is false
    and (u.banned_until is null or u.banned_until<=clock_timestamp())
    and (s.not_after is null or s.not_after>clock_timestamp())
    and not pg_catalog.pg_is_in_recovery() and current_setting('transaction_read_only')='on'`;
const membershipSql=`select m.user_id as actor,m.organization_id as org,m.role,m.company_id,m.role_version
  from public.organization_memberships m
  join public.profiles p on p.id=m.user_id and p.organization_id=m.organization_id
  where current_user='authenticated' and auth.uid()=$1::uuid and m.user_id=auth.uid()
    and pg_catalog.row_security_active('public.organization_memberships'::regclass)
    and pg_catalog.row_security_active('public.profiles'::regclass)
    and m.organization_id=$2::uuid and public.auth_user_org()=m.organization_id
    and m.status='active' and m.role='sous_traitant'
    and public.auth_user_role()=m.role and p.role=m.role
    and p.company_id=m.company_id and public.auth_user_company_id()=m.company_id
    and coalesce(p.permissions_override,'{}'::jsonb)=m.permissions_override
    and not exists (
      select from public.organization_memberships x
      where x.user_id=m.user_id and x.status='active' and x.organization_id<>m.organization_id
        and (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
          or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at))
    )`;

async function member(pool,identity,scope,pin,accountMode){
  const {org}=scope;
  const {actor,sessionId}=identity;
  const conn=await pool.connect();
  let discard=true;
  try {
    await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await conn.query("SET LOCAL statement_timeout='5s'");
    const login=accountMode==='projection-v1'
      ?{rows:[await readProjectedAccount(conn,scope,identity)]}
      :await conn.query(sessionSql,[actor,sessionId]);
    const user=login.rows[0];
    check(login.rows.length===1&&user?.actor===actor&&user.session_id===sessionId);
    const end=user.not_after_ms;
    check(end===null||((typeof end==='number'||typeof end==='string')&&/^[1-9]\d*$/.test(String(end))&&live(Number(end))));
    const deadline=Math.min(identity.expires,pin.expires,end===null?Infinity:Number(end));
    check(live(deadline));
    if(accountMode===undefined)await authenticated(conn,identity);
    const {rows}=accountMode==='projection-v1'?login:await conn.query(membershipSql,[actor,org]);
    const row=rows[0];
    check(rows.length===1&&row?.actor===actor&&row.org===org&&row.role==='sous_traitant'&&
      row.company_id===pin.companyId&&(row.role_version===pin.roleVersion||row.role_version===String(pin.roleVersion)));
    check((await conn.query('COMMIT'))?.command==='COMMIT');
    discard=false;
    return deadline;
  } finally {
    if(discard)try{await conn.query('ROLLBACK');}catch{/* discard connection */}
    conn.release(discard);
  }
}

async function rows(db,sql,...args){
  const result=await db.prepare(sql).bind(...args).all();
  check(result?.success===true&&Array.isArray(result.results));
  return result.results;
}

// A mutable journal cannot outlive a generation. Every mutation first
// blocks that generation, and blocked generations can never be reactivated.
const headSql=`SELECT g.gen,g.valid_until AS deadline,
    (SELECT CASE WHEN min(a.control)=max(a.control) AND count(DISTINCT a.gen)=2
      THEN min(a.control) END FROM bt_grants a WHERE a.gen IN(g.gen,b.gen)) AS media,
    (SELECT max(j.revision) FROM bt_journal_commits j WHERE j.org=g.org AND j.site=g.site AND j.sealed=1) AS revision
  FROM bt_generations g
  JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.d1_seed=1 AND w.status='released'
  JOIN bt_generations b ON b.gen=w.d1_baseline AND b.org=g.org AND b.site=g.site AND b.state='blocked'
  JOIN bt_photo_sets s ON s.baseline=b.gen AND s.org=b.org AND s.site=b.site AND s.sealed=1
  JOIN bt_journal_commits j ON j.org=g.org AND j.site=g.site AND j.nonce=w.nonce AND j.revision=0 AND j.sealed=1
  WHERE g.state='active' AND g.org=? AND g.site=? AND b.gen=? AND g.valid_until<=b.valid_until
    AND EXISTS(SELECT 1 FROM bt_plan_reservations r JOIN bt_plan_writers h ON h.nonce=r.nonce
      WHERE r.gen=g.gen AND h.org=g.org AND h.site=g.site AND h.d1_baseline=b.gen
        AND h.operation='publish' AND h.status='released')
    AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x WHERE x.org=g.org AND x.site=g.site AND x.status!='released')
    AND NOT EXISTS(SELECT 1 FROM bt_journal_commits x WHERE x.org=g.org AND x.site=g.site AND x.sealed!=1)
    AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen IN(g.gen,b.gen) AND a.actor=?)`;

async function head(db,{org,site,baseline},actor){
  const list=await rows(db.withSession('first-primary'),headSql,org,site,baseline,actor);
  const h=list[0];
  check(list.length===1&&uuid(h?.gen)&&live(h.deadline)&&Number.isSafeInteger(h.revision)&&h.revision>=0);
  return h;
}

// Only the sealed tenant directory can bind a name to a membership. The
// site roster remains mandatory by default. An explicit assignment-only
// pin follows reserves_select independently of chantier visibility.
async function company(db,{org,site,baseline},companyId,scope){
  check(scope===undefined||scope===assignedScope);
  const parts=await rows(db,`SELECT p.part,p.parts,p.digest,p.payload FROM bt_sheet_parts p
    JOIN bt_sheet_commits j USING(org,site,revision)
    JOIN bt_plan_writers w ON w.org=p.org AND w.site=p.site
    WHERE p.org=? AND p.site=? AND p.kind='scope' AND p.ref=p.site AND p.revision=0 AND j.sealed=1
      AND w.d1_seed=1 AND w.status='released' AND w.d1_baseline=?
    ORDER BY p.part LIMIT 257`,org,site,baseline);
  check(parts.length>=1&&parts.length<=256);
  const bytes=Buffer.concat(parts.map(({part,parts:count,digest,payload},i)=>{
    check(part===i&&count===parts.length&&digest===parts[0].digest&&typeof payload==='string');
    const decoded=Buffer.from(payload,'base64');
    check(decoded.length>0&&decoded.length<=49152&&decoded.toString('base64')===payload);
    return decoded;
  }));
  check(createHash('sha256').update(bytes).digest('hex')===parts[0].digest);
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const directory=JSON.parse(raw);
  check(JSON.stringify(directory)===raw);
  const {companies,firmNames,companyIds}=directory;
  check(Array.isArray(companies)&&companies.every(id)&&Array.isArray(companyIds)&&Array.isArray(firmNames));
  const all=new Set(companies);
  check(all.size===companies.length&&companyIds.every(c=>all.has(c))&&new Set(companyIds).size===companyIds.length&&
    (scope===assignedScope||!companyIds.length||companyIds.includes(companyId))&&
    firmNames.every(f=>Array.isArray(f)&&f.length===2&&all.has(f[0])&&id(f[1]))&&
    new Set(firmNames.map(f=>f[0])).size===firmNames.length);
  const name=firmNames.find(([key])=>key===companyId)?.[1];
  check(id(name));
  // Reject ambiguous identities, including collisions the mobile name
  // comparison would coalesce. Never normalize a token to grant a match.
  const folded=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ');
  const own=new Set([folded(companyId),folded(name)]);
  check(companies.every(key=>key===companyId||!own.has(folded(key)))&&
    firmNames.every(([key,value])=>key===companyId||!own.has(folded(value))));
  return name;
}
export {head as assignedHead,company as assignedCompany};

// Project a separate list for an assignment-only pin. Do not copy plan
// coordinates, media, signatures, third-party companies or nested objects.
// New server columns are private until deliberately added to this list.
const visibleFields=['id','organization_id','chantier_id','kind','status','title','description',
  'building','level','zone','priority','deadline','created_at','updated_at','closed_at','archived_at','deleted_at'];
const link=/(?:[a-z][a-z0-9+.-]{0,20}:\/\/|data:|blob:|btmedia:|(?:^|\s)\/?(?:photos|documents)\/)/i;
function assignedRow(row,name,siteOnly){
  check(!link.test(name));
  // A hint for text-only requests. The command still independently
  // resolves the assignment and all permissions under its own claim.
  const noPlan=siteOnly&&row.plan_id===null&&row.plan_number===null&&row.plan_x===null&&row.plan_y===null;
  const result={version:row.version,company:name,companies:[name],
    assigned_lift_eligible:(id(row.plan_id)||noPlan)&&row.archived_at==null&&row.deleted_at==null&&
      ['open','waiting','in_progress'].includes(row.status)};
  for(const key of visibleFields){
    if(!Object.hasOwn(row,key))continue;
    const value=row[key];
    check(value===null||typeof value==='string');
    if(value!==null&&link.test(value)){
      check(['description','title','building','level','zone'].includes(key));
      result[key]='';
    }else result[key]=value;
  }
  check(fitsMobileRow(result));
  return result;
}

// Match only the latest sealed revision, never the latest matching one.
// PostgreSQL reserve_matches_current_user_company compares BTRIM(company)
// to the name only. The JSON array accepts exact name OR ID tokens. Do not
// read another principal's unrestricted sync pages, even for filtering.
const listSql=`SELECT r.ref,r.body,count(*) OVER () AS visible,
    CASE WHEN ${siteLiftTargetSql} THEN 1 ELSE 0 END AS site_only FROM bt_journal_log r
  JOIN bt_journal_commits j USING(org,site,revision)
  WHERE r.org=? AND r.site=? AND r.kind='reserves' AND j.sealed=1 AND r.revision<=?
    AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
      AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision)
    AND (?=0 OR json_extract(r.body,'$.deleted_at') IS NULL)
    AND ((json_type(r.body,'$.company')='text' AND trim(json_extract(r.body,'$.company'))=?)
      OR (json_type(r.body,'$.companies')='array' AND EXISTS(
        SELECT 1 FROM json_each(r.body,'$.companies') k WHERE k.type='text' AND k.value IN (?,?))))
  ORDER BY coalesce(json_extract(r.body,'$.created_at'),'') DESC,r.ref LIMIT 2001`;

async function project(db,{actor,org,site,kind,known},companyId,name,revision,scope){
  const list=await rows(db,listSql,org,site,revision,scope===assignedScope?1:0,name,companyId,name);
  check(list.length<=2000);
  const seen=new Set(),items=[];
  for(const {ref,body,visible,site_only} of list){
    check(visible===list.length&&typeof body==='string');
    const row=JSON.parse(body);
    check(record(row)&&JSON.stringify(row)===body&&id(ref)&&row.id===ref&&!seen.has(ref)&&
      row.organization_id===org&&row.chantier_id===site&&positive(row.version)&&fitsMobileRow(row));
    const scalar=row.company??'',tokens=row.companies??[];
    check(typeof scalar==='string'&&Array.isArray(tokens)&&tokens.every(v=>typeof v==='string'));
    let start=0,end=scalar.length;
    while(start<end&&scalar[start]===' ')start++;
    while(start<end&&scalar[end-1]===' ')end--;
    check(scalar.slice(start,end)===name||tokens.includes(companyId)||tokens.includes(name));
    check(scope!==assignedScope||row.deleted_at==null);
    const output=scope===assignedScope?assignedRow(row,name,site_only===1):row;
    const stamp=d1Stamp(kind,output);
    seen.add(ref);
    items.push([ref,stamp,Object.hasOwn(known,ref)&&known[ref]===stamp?null:output]);
  }
  const data={owner:actor,kind,org,count:items.length,items};
  check(Buffer.byteLength(JSON.stringify(data))<=4194304);
  return data;
}

// Separate trusted pins are an additional restriction, never a grant.
// The caller supplies only the verified transport token and sync fields.
// Return only the sync data object or null. No fallback on any failure.
export function createSubcontractorReserveReader({db,pool,auth,verifyFence,pilot,accountMode}={}){
  check(accountMode===undefined||accountMode==='projection-v1');
  check(exact(pilot,['org','site','baseline','issuer','subcontractors'])&&
    uuid(pilot.org)&&id(pilot.site)&&uuid(pilot.baseline)&&typeof pilot.issuer==='string'&&
    /^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(pilot.issuer)&&
    Array.isArray(pilot.subcontractors)&&pilot.subcontractors.length>0&&
    typeof db?.withSession==='function'&&typeof pool?.connect==='function'&&
    typeof auth?.getUser==='function'&&typeof verifyFence==='function');
  const {org,site,baseline,issuer,subcontractors}=pilot;
  const scope={org,site,baseline},pins=new Map();
  for(const p of subcontractors){
    check(validSubcontractorPin(p)&&!pins.has(p.actor));
    pins.set(p.actor,Object.freeze({...p,scope:Object.hasOwn(p,'scope')?p.scope:undefined}));
  }
  async function fence(){
    const claim={...scope,operation:'authorize',nonce:randomBytes(16).toString('hex')};
    const proof=await verifyFence({...claim});
    check(Object.entries(claim).every(([k,v])=>proof?.[k]===v)&&guards.every(k=>proof[k]===true)&&live(proof.validUntil));
    return proof.validUntil;
  }
  async function read(session,input,forSync=false){
    try{
      check(exact(session,['token'])&&exact(input,['actor','org','site','kind','known'])&&record(input.known));
      const fields=structuredClone(input);
      const {actor,known}=fields,pin=pins.get(actor);
      // The portal refreshes both lists together. Only the authenticated
      // sync adapter can return an empty plan manifest to evict stale plans.
      const emptyPlans=forSync&&pin?.scope===assignedScope&&fields.kind==='site_plans';
      check(pin&&live(pin.expires)&&fields.org===org&&fields.site===site&&(fields.kind==='reserves'||emptyPlans)&&
        Object.keys(known).length<=2000&&Object.entries(known).every(([k,v])=>id(k)&&typeof v==='string'&&
          v.length<=64&&/^\d+\/\d+\/\(\d+,\d+\)$/.test(v))&&Buffer.byteLength(JSON.stringify(fields))<=270336);
      const identity=await identifyPlanSession(auth,session,issuer);
      check(identity.actor===actor);
      const first=await member(pool,identity,scope,pin,accountMode);
      const start=await fence();
      const before=await head(db,scope,actor);
      check(live(first)&&live(start));
      const primary=db.withSession('first-primary');
      const name=await company(primary,scope,pin.companyId,pin.scope);
      const data=emptyPlans?{owner:actor,kind:'site_plans',org,count:0,items:[]}:
        await project(primary,fields,pin.companyId,name,before.revision,pin.scope);
      let payload;
      if(forSync){
        const control=JSON.parse(before.media);
        check(record(control)&&JSON.stringify(control)===before.media&&control.enabled===true&&
          control.photos_private===true&&control.documents_private===true&&
          (control.details==null||record(control.details))&&
          Number.isSafeInteger(control.details?.minimum_media_protocol??1)&&
          (control.details?.minimum_media_protocol??1)>=0);
        payload=JSON.stringify({control,data});
        check(Buffer.byteLength(payload)<=4194304);
      }
      const end=await fence();
      const last=await member(pool,identity,scope,pin,accountMode);
      check(same(before,await head(db,scope,actor))&&[first,start,before.deadline,end,last].every(live));
      return forSync?payload:data;
    }catch{return null;}
  }
  return Object.freeze({read:(session,input)=>read(session,input),readSync:(session,input)=>read(session,input,true)});
}
