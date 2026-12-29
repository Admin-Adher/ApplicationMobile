import {progressSelection,progressView} from './plan-journal-progress-v3.mjs';
import {activeProgressD1} from './plan-d1-sheet-v3.mjs';
import {fenceKind} from './plan-journal-fence-v3.mjs';
import {readJournalPhotoCandidate} from './plan-journal-photo-mirror-v3.mjs';
// The live entry always supplies its own verifier. No environment flag or
// request can select the old signed-only verifier inside this Worker.
import {createHash,randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual as same} from 'node:util';
import {createReader as plan,signedBytes} from './plan-reader-v3.mjs';
import {createReader as sync} from './plan-sync-reader-v3.mjs';
import {createReader as photo} from './plan-photo-v3.mjs';
import {createReader as media} from './plan-media-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createSubcontractorReserveReader,validSubcontractorPin} from './plan-subcontractor-v3.mjs';
import {supabaseAuth} from './plan-command-worker-v3.mjs';
import {uuid,id} from './plan-photo-types-v3.mjs';

const routes=new Map([
  ['/private/plan-v3/read',plan],
  ['/private/plan-v3/sync',sync],
  ['/private/plan-v3/reserve-report',sync],
  ['/private/plan-v3/photo',photo],
  ['/private/plan-v3/media',media],
]);
const guards=['legacyRoutesFenced','mediaWritersFenced','sourceWritesFenced',
  'membershipsFenced','reviewsFenced','liveReadersOnly'];
const exact=(x,keys)=>x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
  Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const live=x=>Number.isSafeInteger(x)&&x>Date.now();
const check=ok=>{if(!ok)throw Error('READ_DISABLED');};
const deny=(status=403)=>new Response(null,{status,headers:{'cache-control':'private, no-store',
  'x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin'}});

function configuration(env){
  check(env.PLAN_JOURNAL_READ_PG===undefined&&env.PLAN_JOURNAL_READ_MINIMUM===undefined&&
    (env.PLAN_JOURNAL_READ_MODE===undefined||
      (env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&env.PLAN_ACCOUNT_MODE==='projection-v1')));
  check(env.PLAN_JOURNAL_SYNC_MODE===undefined||(env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&
    env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&env.PLAN_SUBCONTRACTOR_SYNC===undefined));
  check(env.PLAN_JOURNAL_PROGRESS_MODE===undefined||(env.PLAN_JOURNAL_PROGRESS_MODE==='sheet-v1'&&
    env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'));
  check(env.PLAN_JOURNAL_PHOTO_MODE===undefined||(env.PLAN_JOURNAL_PHOTO_MODE==='eu-v1'&&
    env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'));
  const raw=env.PLAN_COMMAND_PILOT;
  const keys=[env.PLAN_READER_SECRET,env.PLAN_SYNC_SECRET,env.PLAN_PHOTO_SECRET,env.PLAN_MEDIA_SECRET];
  check(env.PLAN_LIVE_READS_V3_MODE==='active'&&typeof raw==='string'&&raw.length<=32768&&
    keys.every(k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k))&&new Set(keys).size===keys.length&&
    typeof env.PLAN_FENCE?.verifyFence==='function'&&typeof env.PLAN_DB?.withSession==='function');
  const cfg=JSON.parse(raw);
  check(JSON.stringify(cfg)===raw&&exact(cfg,['org','site','baseline','issuer','admissions'])&&
    uuid(cfg.org)&&id(cfg.site)&&uuid(cfg.baseline)&&typeof cfg.issuer==='string'&&
    /^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(cfg.issuer)&&cfg.issuer===env.PLAN_AUTH_ISSUER&&
    Array.isArray(cfg.admissions)&&cfg.admissions.length&&cfg.admissions.every(p=>
      exact(p,['actor','companyId','roleVersion'])&&uuid(p.actor)&&(p.companyId===null||id(p.companyId))&&
      Number.isSafeInteger(p.roleVersion)&&p.roleVersion>0)&&
    new Set(cfg.admissions.map(p=>p.actor)).size===cfg.admissions.length);
  check(env.PLAN_ACCOUNT_MODE===undefined||env.PLAN_ACCOUNT_MODE==='projection-v1');
  return {...cfg,enabled:true,accountMode:env.PLAN_ACCOUNT_MODE};
}

// Keep the separate, company-scoped path off until every pin, session
// and media control can be checked. A site-wide reader cannot double as
// a subcontractor. No report, document or media path can use this route.
async function restrictedSync(request,env,pilot,mac,token,Pool,send){
  if(!mac||request.signal.aborted||Math.abs(Date.now()-Number(mac.time))>20000)return deny();
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(mac.body);
  const input=JSON.parse(raw);
  if(JSON.stringify(input)!==raw||input?.org!==pilot.org||input.site!==pilot.site)return deny();
  const config=env.PLAN_SUBCONTRACTOR_SYNC;
  check(typeof config==='string'&&config.length<=5120);
  const roster=JSON.parse(config);
  check(JSON.stringify(roster)===config&&exact(roster,['org','site','baseline','issuer','subcontractors'])&&
    ['org','site','baseline','issuer'].every(k=>roster[k]===pilot[k])&&
    Array.isArray(roster.subcontractors)&&roster.subcontractors.length>0&&
    roster.subcontractors.every(p=>validSubcontractorPin(p)&&!pilot.admissions.some(a=>a.actor===p.actor))&&
    new Set(roster.subcontractors.map(p=>p.actor)).size===roster.subcontractors.length);
  if(pilot.admissions.some(p=>p.actor===input.actor))return;
  const pin=roster.subcontractors.find(p=>p.actor===input.actor);
  if(!pin||(input.kind!=='reserves'&&input.kind!=='site_plans'))return deny();
  const connectionString=env.PLAN_ACCOUNTS?.connectionString;
  check(typeof connectionString==='string'&&/^postgres(?:ql)?:\/\//.test(connectionString));
  const pool=new Pool({connectionString,max:1,connectionTimeoutMillis:5000,query_timeout:6000});
  let payload;
  try{
    const reader=createSubcontractorReserveReader({pilot:roster,pool,db:env.PLAN_DB,accountMode:pilot.accountMode,
      auth:supabaseAuth(env,pilot,send),verifyFence:q=>env.PLAN_FENCE.verifyFence(q)});
    payload=await reader.readSync({token},input);
  }finally{await pool.end();}
  if(!payload||request.signal.aborted||Math.abs(Date.now()-Number(mac.time))>20000)return deny();
  return new Response(payload,{headers:{'content-type':'application/json; charset=utf-8',
    'cache-control':'private, no-store','x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin'}});
}

// Check the currently active D1 grant and its immutable predecessor on
// the primary. Company and role version are pinned outside both grants.
const grantSql=`SELECT g.gen,a.role,a.permissions,a.control,
    ba.role AS base_role,ba.permissions AS base_permissions,ba.control AS base_control,
    min(g.valid_until,a.valid_until,b.valid_until,ba.valid_until) AS deadline
  FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
  JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.d1_seed=1 AND w.status='released'
  JOIN bt_generations b ON b.gen=w.d1_baseline AND b.org=g.org AND b.site=g.site AND b.state='blocked'
  JOIN bt_grants ba ON ba.gen=b.gen AND ba.actor=a.actor
  JOIN bt_photo_sets s ON s.baseline=b.gen AND s.org=b.org AND s.site=b.site AND s.sealed=1
  WHERE g.state='active' AND g.org=? AND g.site=? AND a.actor=? AND b.gen=?
    AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x WHERE x.org=g.org AND x.site=g.site AND x.status!='released')
    AND (SELECT count(*) FROM bt_review r WHERE r.gen=g.gen AND r.actor=a.actor)=g.expected_plans
    AND (SELECT count(DISTINCT kind) FROM bt_sync_pages p WHERE p.gen=g.gen AND p.actor=a.actor)=2`;
async function current(db,pilot,user){
  const row=await db.withSession('first-primary').prepare(grantSql)
    .bind(pilot.org,pilot.site,user.actor,pilot.baseline).first();
  check(uuid(row?.gen)&&live(row.deadline)&&row.role===user.role&&row.base_role===user.role&&
    same(JSON.parse(row.permissions),user.permissionsOverride)&&
    same(JSON.parse(row.base_permissions),user.permissionsOverride));
  const control=JSON.parse(row.control);
  check(control?.enabled===true&&control.photos_private===true&&control.documents_private===true&&
    same(control,JSON.parse(row.base_control)));
  return row;
}
async function authorize(env,pilot,user,path){
  const {org,site,baseline}=pilot;
  const pin=pilot.admissions.find(p=>p.actor===user.actor);
  check(user.org===org&&user.site===site&&live(user.expires)&&pin&&
    user.roleVersion===pin.roleVersion&&user.companyId===pin.companyId&&
    (path!=='/private/plan-v3/reserve-report'||user.permissions.canExport===true));
  const claim={org,site,baseline,operation:'authorize',nonce:randomBytes(16).toString('hex')};
  const proof=await env.PLAN_FENCE.verifyFence({...claim});
  check(Object.entries(claim).every(([k,v])=>proof?.[k]===v)&&
    fenceKind(proof,env.PLAN_JOURNAL_READ_MODE==='primary-v1'?'independent-v1':undefined)&&guards.every(k=>proof[k]===true)&&
    live(proof.validUntil));
  const row=await current(env.PLAN_DB,pilot,user);
  return {row,expires:Math.min(row.deadline,user.expires,proof.validUntil)};
}

async function journalEnvelope(db,pilot,gen,result,syncList){
  const record=await db.withSession('first-primary').prepare(`SELECT m.revision,m.manifest
    FROM bt_plan_journal_manifests m JOIN bt_generations g ON g.gen=m.gen
    WHERE m.gen=? AND m.epoch=? AND g.org=? AND g.site=? AND g.state='active'`)
    .bind(gen,pilot.baseline,pilot.org,pilot.site).first();
  const payload=await result.text();
  check(uuid(gen)&&typeof record?.revision==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(record.revision)&&
    typeof record.manifest==='string'&&Buffer.byteLength(record.manifest)<=1048576&&
    Buffer.byteLength(payload)<=(syncList?4194304:1048576));
  const envelope=JSON.stringify({generation:gen,revision:record.revision,manifest:record.manifest,payload});
  check(Buffer.byteLength(envelope)<=(syncList?12582912:4194304));
  return new Response(envelope,{headers:{'content-type':'application/json; charset=utf-8',
    'cache-control':'private, no-store','x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin'}});
}

export function createLiveReader({Pool,send=globalThis.fetch}){
  check(typeof Pool==='function'&&typeof send==='function');
  return {async fetch(request,env){
    try{
      const path=new URL(request.url).pathname,reader=routes.get(path);
      const token=/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(request.headers.get('authorization')??'')?.[1];
      const progress=path==='/private/plan-v3/read-progress'&&env.PLAN_JOURNAL_PROGRESS_MODE==='sheet-v1';
      if((!reader&&!progress)||!token||token.length>16384||request.signal.aborted)return deny();
      const pilot=configuration(env);
      const mode=env.PLAN_JOURNAL_READ_MODE;
      const syncList=path==='/private/plan-v3/sync'&&env.PLAN_JOURNAL_SYNC_MODE==='complete-v1';
      const photos=path==='/private/plan-v3/photo'&&env.PLAN_JOURNAL_PHOTO_MODE==='eu-v1';
      if(mode!==undefined&&!photos&&!progress&&!syncList&&path!=='/private/plan-v3/read'&&
        !(path==='/private/plan-v3/media'&&env.PLAN_PDF_EU_MODE==='inventory-v1'))return deny(503);
      let verified,signature,pool;
      if(path==='/private/plan-v3/sync'&&env.PLAN_SUBCONTRACTOR_SYNC!==undefined){
        signature=await signedBytes(request,env.PLAN_SYNC_SECRET,path,270336,createHash('sha256').update(token).digest('hex'));
        const restricted=await restrictedSync(request,env,pilot,signature,token,Pool,send);
        if(restricted)return restricted;
      }
      const verify=async(req,secret,route,limit)=>{
        const mac=signature??await signedBytes(req,secret,route,limit,createHash('sha256').update(token).digest('hex'));
        if(!mac||request.signal.aborted)return null;
        const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(mac.body);
        const input=JSON.parse(raw);
        if(JSON.stringify(input)!==raw||input?.org!==pilot.org||input.site!==pilot.site||
           !pilot.admissions.some(p=>p.actor===input.actor))return null;
        const connectionString=env.PLAN_ACCOUNTS?.connectionString;
        check(typeof connectionString==='string'&&/^postgres(?:ql)?:\/\//.test(connectionString));
        check(!pool);
        pool=new Pool({connectionString,max:1,connectionTimeoutMillis:5000,query_timeout:6000});
        // Verify this exact JWT once per request. Each resolve still checks
        // its expiry and opens a fresh transaction on the uncached primary.
        const auth=supabaseAuth(env,pilot,send);
        let identity;
        const directory=createAccountDirectory({pilot,pool,auth:{getUser(value){
          check(value===token);
          return identity??=auth.getUser(token);
        }}});
        const user=await directory.resolve({token});
        if(user.actor!==input.actor||request.signal.aborted)return null;
        const {row,expires}=await authorize(env,pilot,user,path);
        if(!live(expires))return null;
        verified={row,user,directory,expires,time:Number(mac.time)};
        return {...mac,expires,...(mode===undefined?{}:{journalGeneration:row.gen})};
      };
      const valid=()=>verified&&live(verified.expires)&&!request.signal.aborted&&Math.abs(Date.now()-verified.time)<=20000;
      let result;
      try{
        if(progress){
          const mac=await verify(request,env.PLAN_READER_SECRET,path,24576);
          if(!mac||!valid())return deny();
          const query=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(mac.body));
          progressSelection(pilot,query);
          const source=await activeProgressD1(env.PLAN_DB,verified.user,query,verified.expires,verified.row.gen);
          check(valid());
          result=new Response(progressView(query,source,{control:JSON.parse(verified.row.control),
            authority:{role:verified.user.role,permissions_override:verified.user.permissionsOverride},
            revision_number:source.revision,uploaded_at:source.uploaded}).payload);
        }else result=await reader(verify).fetch(request,env);
        if(result.status!==200)return result;
        if(photos){
          const nonce=result.headers.get('x-bt-photo-nonce');
          check(nonce&&nonce===request.headers.get('x-bt-nonce'));
          const decision=await result.json();
          const candidate=await readJournalPhotoCandidate(env.PLAN_DB,{org:pilot.org,site:pilot.site,
            epoch:pilot.baseline,generation:verified.row.gen,actor:verified.user.actor});
          check(decision.gen===candidate.generation&&decision.actor===verified.user.actor);
          result=Response.json({decision,candidate},{headers:result.headers});
        }else if(mode!==undefined)result=await journalEnvelope(env.PLAN_DB,pilot,verified.row.gen,result,progress||syncList);
        if(mode!==undefined){
          result.headers.set('x-bt-journal-until',String(verified.expires));
          result.headers.set('x-bt-journal-export',verified.user.permissions.canExport===true?'1':'0');
        }
        // Session, live pin and publication revocations need not change
        // D1. Compare all effective permissions and the original deadline.
        check(valid()&&same(verified.user,await verified.directory.resolve({token})));
      }finally{await pool?.end();}
      // The generation may itself have changed during the second SQL read.
      check(valid()&&same(verified.row,await current(env.PLAN_DB,pilot,verified.user))&&valid()&&
        env.PLAN_JOURNAL_READ_MODE===mode&&(!photos||env.PLAN_JOURNAL_PHOTO_MODE==='eu-v1')&&
        (!progress||env.PLAN_JOURNAL_PROGRESS_MODE==='sheet-v1')&&
        (!(syncList||photos||progress)||(env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&
          env.PLAN_SUBCONTRACTOR_SYNC===undefined)));
      return result;
    }catch{return deny(503);}
  }};
}
