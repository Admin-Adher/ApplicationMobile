// Private server runtime. Never derive bindings, the scope, an issuer or the
// session roster from a plan command. Only signed operations from
// createPlanCommandHandler can be reached.
import {Buffer} from 'node:buffer';
import {publicationHeads} from './plan-head-batch-v3.mjs';
import {commandStorage} from './plan-storage-client-v3.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {createPlanCommandHandler} from './plan-command-v3.mjs';
import {fenceKind} from './plan-journal-fence-v3.mjs';
import {createJournalControl} from './plan-journal-control-v3.mjs';
import {createRenewalControl} from './plan-journal-renew-control-v3.mjs';
import {renewCompactJournal} from './plan-journal-renew-worker-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {id,uuid,safeKey} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_RUNTIME');};
const exact=(x,fields)=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
  Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const digest=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const expiry=n=>Number.isSafeInteger(n)&&n>Date.now();
const reject=()=>new Response(null,{status:503,headers:{'cache-control':'private, no-store',
  'x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin'}});
const text=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const layers={image:'image.jpg',geometry:'geometry.json.gz',detail:'detail.json.gz'};
const guards=['legacyRoutesFenced','sourceWritesFenced','mediaWritersFenced',
  'membershipsFenced','reviewsFenced'];

async function bytes(body,limit) {
  const reader=body?.getReader();
  check(reader);
  const buffer=Buffer.alloc(limit);
  let length=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&length+value.length<=limit);
      buffer.set(value,length);
      length+=value.length;
    }
    return buffer.subarray(0,length);
  } finally {await reader.cancel().catch(()=>{});}
}

// Same v2 manifest and application decoder as the API. Read the actual
// bound bucket and KV, including the original document ETag. No presigned
// URL, remote object path, credential forwarding or preparation queue.
function preparedReader(env,pilot,preparedPart,AwsClient,send){
  const batch=publicationHeads(env,pilot,send),kv=env.PLAN_PARTS;
  const packed=env.PLAN_KV_LAYOUT==='packed-v1';
  check(typeof kv?.get==='function');
  const bind=bucket=>bindReader(bucket,kv,pilot,preparedPart,packed);
  if(!batch)return bind(commandStorage(env,AwsClient,send));
  const closed=async()=>{throw Error('PLAN_HEAD_BATCH');};
  closed.forPublication=async(catalog,nonce)=>{
    const result=await batch(catalog,nonce);
    return env.PLAN_HEAD_BATCH_LAYERS==='packed-v1'?result:bind(result);
  };
  return Object.freeze(closed);
}

function bindReader(bucket,kv,pilot,preparedPart,packed){
  return async (client,stored,asset,site,plan,canonical,comparison)=>{
    check(client===null&&canonical===false&&comparison===false&&site===pilot.site&&id(plan)&&
      asset?.resource_type==='site_plans'&&asset.resource_id===plan&&asset.organization_id===pilot.org&&
      asset.bucket==='documents'&&asset.provider==='r2'&&['ready','legacy'].includes(asset.status)&&
      uuid(asset.asset_id)&&safeKey(asset.object_key)&&stored?.assetId===asset.asset_id&&stored.version===2&&
      id(stored.etag));
    const m=stored.manifest;
    check(m?.version===2&&['r2','kv'].includes(m.store)&&typeof m.id==='string'&&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4})-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(m.id)&&
      m.binding===digest(JSON.stringify([2,pilot.org,site,plan,stored.assetId,stored.etag,1])));
    for(const k of Object.keys(layers)){
      const n=m[k]?.bytes;
      check(Number.isSafeInteger(n)&&n>0&&n<=(k==='image'?1050000:2000000)&&hex(m[k].sha256));
    }
    const total=m.image.bytes+m.geometry.bytes+m.detail.bytes;
    check(total<=2000000);
    const head=await bucket.head(asset.object_key,stored.etag,plan,asset.asset_id);
    check(head?.etag===stored.etag);
    const root='private/plan-v2/'+m.id+'/';
    function checked(k,data){
      check(data.length===m[k].bytes&&digest(data)===m[k].sha256);
      return data;
    }
    async function read(k){
      const path=root+layers[k];
      const body=m.store==='kv'?await kv.get(path,'stream'):(await bucket.get(path,m[k].bytes))?.body;
      return checked(k,await bytes(body,m[k].bytes));
    }
    async function readLayers(){
      if(packed&&m.store==='kv'){
        // The manifest alone defines the boundaries. Never retry a missing
        // or corrupt packed value against the independent legacy keys.
        const data=await bytes(await kv.get(root+'packed-v1.bin','stream'),total);
        check(data.length===total);
        const a=m.image.bytes,b=a+m.geometry.bytes;
        return [checked('image',data.subarray(0,a)),checked('geometry',data.subarray(a,b)),
          checked('detail',data.subarray(b))];
      }
      const results=await Promise.allSettled(Object.keys(layers).map(read));
      check(results.every(r=>r.status==='fulfilled'));
      return results.map(r=>r.value);
    }
    const [image,geometry,detail]=await readLayers();
    const unpack=b=>JSON.parse(text(gunzipSync(b,{maxOutputLength:2000000})));
    const {pageCount,width,height,features,partial}=unpack(geometry);
    const {pages,...extra}=unpack(detail);
    const entry={version:1,assetId:stored.assetId,planId:plan,page:1};
    const raw={images:['data:image/jpeg;base64,'+image.toString('base64')],pages,pageCount,
      analysis:{...extra,width,height,features,partial}};
    const part=preparedPart({...entry,part:raw},plan,stored.assetId,1);
    check(part);
    return {...entry,part};
  };
}

function settings(env) {
  const raw=env.PLAN_COMMAND_PILOT;
  check(env.PLAN_ACCOUNT_MODE===undefined||env.PLAN_ACCOUNT_MODE==='projection-v1');
  check(env.PLAN_WRITES_V3_MODE==='active'&&typeof raw==='string'&&raw.length<=32768);
  check(env.PLAN_KV_LAYOUT===undefined||env.PLAN_KV_LAYOUT==='packed-v1');
  const cfg=JSON.parse(raw);
  check(JSON.stringify(cfg)===raw&&exact(cfg,['org','site','baseline','issuer','admissions'])&&
    uuid(cfg.org)&&id(cfg.site)&&uuid(cfg.baseline)&&typeof cfg.issuer==='string'&&
    /^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(cfg.issuer)&&cfg.issuer===env.PLAN_AUTH_ISSUER&&
    Array.isArray(cfg.admissions)&&cfg.admissions.length>0&&
    cfg.admissions.every(p=>exact(p,['actor','companyId','roleVersion'])&&uuid(p.actor)&&
      (p.companyId===null||id(p.companyId))&&Number.isSafeInteger(p.roleVersion)&&p.roleVersion>0)&&
    new Set(cfg.admissions.map(p=>p.actor)).size===cfg.admissions.length);
  const commandSecret=env.PLAN_COMMAND_SECRET,reader=env.PLAN_READER_FINGERPRINT,sync=env.PLAN_SYNC_FINGERPRINT;
  check([commandSecret,reader,sync].every(hex)&&new Set([digest(commandSecret),reader,sync]).size===3);
  const db=env.PLAN_DB;
  check(typeof db?.withSession==='function'&&typeof db.prepare==='function'&&typeof db.batch==='function');
  const publication=env.PLAN_PUBLICATION_MODE;
  check(publication===undefined||publication==='directory');
  const compact=env.PLAN_PROJECTION_MODE==='compact';
  check(env.PLAN_PROJECTION_MODE===undefined||compact&&publication==='directory');
  check(publication==='directory'?env.PLAN_ROSTER===undefined:env.PLAN_PUBLICATION_ACCOUNTS===undefined);
  return {db,commandSecret,assignedMode:env.PLAN_SUBCONTRACTOR_LIFTS,assignedRoster:env.PLAN_SUBCONTRACTOR_SYNC,
    pilot:{...cfg,enabled:true,syncLists:true,dataStore:'d1',requirePhotoRegistry:true,
    ...(env.PLAN_ACCOUNT_MODE?{accountMode:env.PLAN_ACCOUNT_MODE}:{}),
    ...(publication?{publication}:{}),...(compact?{compact}:{})}};
}

// Auth confirms the JWT. The existing account directory independently checks
// the same user/session against a read-only primary transaction and RLS.
export function supabaseAuth(env,pilot,send) {
  const apikey=env.PLAN_AUTH_PUBLISHABLE_KEY;
  check(typeof apikey==='string'&&/^sb_publishable_[a-zA-Z0-9_-]{16,256}$/.test(apikey));
  return {async getUser(token){
    const response=await send(pilot.issuer+'/user',{method:'GET',redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(5000),headers:{apikey,authorization:'Bearer '+token,accept:'application/json'}});
    if(response.status!==200||response.redirected||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??'')){
      await response.body?.cancel().catch(()=>{});
      throw Error('PLAN_RUNTIME');
    }
    const user=JSON.parse(text(await bytes(response.body,131072)));
    check(uuid(user?.id)&&user.is_anonymous===false);
    return {data:{user:{id:user.id,is_anonymous:false}}};
  }};
}

function dependencies(env,request,options,preparedPart,send,AwsClient){
  const {pilot,db}=options,{org,site,baseline,admissions}=pilot;
  const fence=env.PLAN_FENCE,roster=env.PLAN_ROSTER;
  const direct=pilot.publication==='directory';
  const single=request&&admissions.length===1;
  // Only this signed route has no publication step. Its caller still passes
  // through Auth, the live primary account check and the site fence.
  const progress=request&&new URL(request.url).pathname==='/private/plan-v3/read-progress';
  check(typeof fence?.verifyFence==='function'&&(direct||progress||single||typeof roster?.listSessions==='function'));
  const auth=supabaseAuth(env,pilot,send);
  const readPreparedV2=preparedReader(env,pilot,preparedPart,AwsClient,send);
  async function sessionsForSite({org:o,site:s,nonce}){
    check(!progress&&o===org&&s===site&&/^[0-9a-f]{32}$/.test(nonce));
    if(single){
      // Safe only for a one-person roster. The caller has already been
      // verified, and the publisher must reauthenticate this token again.
      const token=/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(request.headers.get('authorization')??'')?.[1];
      check(token);
      return [{token}];
    }
    const result=await roster.listSessions({org,site,baseline,nonce});
    check(exact(result,['org','site','baseline','nonce','expires','sessions'])&&
      result.org===org&&result.site===site&&result.baseline===baseline&&result.nonce===nonce&&
      expiry(result.expires)&&Array.isArray(result.sessions)&&result.sessions.length===admissions.length&&
      result.sessions.every(s=>exact(s,['token'])&&typeof s.token==='string'&&s.token.length<=16384));
    return result.sessions;
  }
  async function verifyExternalFence(claim){
    check(exact(claim,['org','site','baseline','nonce','operation'])&&
      claim.org===org&&claim.site===site&&claim.baseline===baseline);
    const pending=pilot.journalFence&&claim.operation!=='authorize';
    const proof=await fence.verifyFence(pending?{...claim,grant:options.reservation()}:{...claim});
    check(Object.entries(claim).every(([k,v])=>proof?.[k]===v)&&expiry(proof.validUntil)&&
      fenceKind(proof,pilot.journalFence)&&guards.every(k=>proof[k]===true)&&(!direct||proof.liveReadersOnly===true));
    // Catch a disconnected, incomplete or stale roster before invalidating
    // the active generation. Publication obtains a new nonce and live roster.
    if(!direct&&!single&&!progress&&claim.operation==='authorize') {
      const expected=new Map(admissions.map(p=>[p.actor,p]));
      const directory=createAccountDirectory({...options,auth});
      for(const session of await sessionsForSite(claim)){
        const actor=await directory.resolve(session);
        const pin=expected.get(actor.actor);
        check(pin&&pin.companyId===actor.companyId&&pin.roleVersion===actor.roleVersion);
        expected.delete(actor.actor);
      }
      check(expected.size===0&&expiry(proof.validUntil));
    }
    return proof;
  }
  return {...options,db,pilot,auth,verifyExternalFence,readPreparedV2,...(direct?{}:{sessionsForSite})};
}

// Only derived, expired, fully released projections of this baseline.
// Retain the immutable baseline, all unfinished attempts and every journal,
// writer nonce, notification receipt and photo record. Run in small batches
// to avoid locking an active site for the duration of a backlog.
export async function collectExpiredViews(db,{org,site,baseline,compact}){
  check(uuid(org)&&id(site)&&uuid(baseline));
  const result=await db.prepare(`DELETE FROM bt_generations WHERE gen IN (
    SELECT g.gen FROM bt_generations g
    JOIN bt_plan_reservations r ON g.gen=r.gen
    JOIN bt_plan_writers w ON r.nonce=w.nonce AND w.org=g.org AND w.site=g.site
    WHERE g.org=? AND g.site=? AND w.d1_baseline=? AND g.gen<>w.d1_baseline
      AND w.status='released' AND w.operation='publish' AND w.d1_seed=0
      AND g.state='blocked' AND g.valid_until>0 AND g.valid_until<unixepoch('subsec')*1000
      AND EXISTS(SELECT 1 FROM bt_generations a WHERE a.org=g.org AND a.site=g.site
        AND a.state='active' AND a.valid_until>unixepoch('subsec')*1000)
      AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x WHERE x.org=g.org AND x.site=g.site AND x.status!='released')
      AND NOT EXISTS(SELECT 1 FROM bt_photo_sets s WHERE s.baseline=g.gen)
    ${compact===true?'AND NOT EXISTS(SELECT 1 FROM bt_compact_links l WHERE l.payload=g.gen AND l.gen<>g.gen)':''}
    ORDER BY g.valid_until,g.gen LIMIT 2)`).bind(org,site,baseline).run();
  check(result?.success);
}

// Keep every socket and credential in its own invocation. No shared pg
// pool, global session cache, generic SQL RPC, or HTTP publication path.
export function createPlanCommandWorker({Pool,preparedPart,send=globalThis.fetch,createPublicationDirectory,AwsClient}){
  check([Pool,preparedPart,send].every(x=>typeof x==='function'));
  async function run(env,request,work){
    const config=settings(env);
    const connectionString=env.PLAN_ACCOUNTS?.connectionString;
    check(typeof connectionString==='string'&&/^postgres(?:ql)?:\/\//.test(connectionString));
    const pool=new Pool({connectionString,max:1,connectionTimeoutMillis:5000,query_timeout:6000});
    let publicationPool,journalRead,journalAuthorize;
    try{
      const journalMode=env.PLAN_JOURNAL_MODE;
      const read=env.PLAN_JOURNAL_READ?.connectionString,authorize=env.PLAN_JOURNAL_AUTHORIZE?.connectionString;
      const renewing=env.PLAN_RENEW_MODE==='journal-v1';
      if(renewing||journalMode!==undefined||env.PLAN_JOURNAL_READ!==undefined||env.PLAN_JOURNAL_AUTHORIZE!==undefined||
        env.PLAN_JOURNAL_PROJECTION!==undefined||env.PLAN_JOURNAL_PROJECT!==undefined){
        // Never install the SQL projection login on the command Worker.
        // A legacy timer cannot replace a witnessed generation. The dedicated
        // renewal capability is available only in the scheduled invocation.
        check(journalMode==='independent-v1'&&env.PLAN_JOURNAL_PROJECT===undefined&&
          env.PLAN_JOURNAL_PROJECT_PG===undefined&&env.PLAN_INTENT_PG===undefined&&env.PLAN_INTENT_KEY===undefined&&
          (renewing?config.pilot.compact===true&&config.pilot.accountMode==='projection-v1'&&
            typeof env.PLAN_JOURNAL_PROJECTION?.confirmRenewal==='function':
            request&&env.PLAN_RENEW_MODE===undefined)&&
          !config.assignedMode&&read!==authorize&&[read,authorize].every(address=>
            typeof address==='string'&&/^postgres(?:ql)?:\/\//.test(address)&&
            address!==connectionString&&address!==env.PLAN_PUBLICATION_ACCOUNTS?.connectionString));
        const connect=address=>new Pool({connectionString:address,max:1,connectionTimeoutMillis:3000,query_timeout:5000});
        journalRead=connect(read);
        journalAuthorize=connect(authorize);
        config.pilot.journal=journalMode;
        config.pilot.journalFence=journalMode;
        let permit;
        config.reservation=()=>{check(permit);return permit;};
        const ports={pilot:config.pilot,readPool:journalRead,
          authorizePool:journalAuthorize,projection:env.PLAN_JOURNAL_PROJECTION,
          onReserved(grant){check(!permit);permit=grant;}};
        if(request)config.journal=createJournalControl(ports);
        else config.renewal=createRenewalControl(ports);
      }
      if(config.pilot.publication==='directory'){
        const address=env.PLAN_PUBLICATION_ACCOUNTS?.connectionString;
        check(typeof createPublicationDirectory==='function'&&typeof address==='string'&&
          /^postgres(?:ql)?:\/\//.test(address)&&address!==connectionString);
        publicationPool=new Pool({connectionString:address,max:1,connectionTimeoutMillis:5000,query_timeout:6000});
        config.publicationDirectory=createPublicationDirectory({pool:publicationPool,pilot:config.pilot});
      }
      const deps=dependencies(env,request,{...config,pool},preparedPart,send,AwsClient);
      return await work(deps);
    }finally{
      await journalRead?.end().catch(()=>{});
      await journalAuthorize?.end().catch(()=>{});
      await publicationPool?.end().catch(()=>{});
      await pool.end().catch(()=>{});
    }
  }
  return {
    async fetch(request,env){
      try{return await run(env,request,opts=>createPlanCommandHandler(opts)(request));}
      catch{return reject();}
    },
    async scheduled(event,env){
      try{
        const now=Date.now();
        check(['active','journal-v1'].includes(env.PLAN_RENEW_MODE)&&event.cron==='* * * * *'&&
          Number.isSafeInteger(event.scheduledTime)&&event.scheduledTime<=now&&now-event.scheduledTime<60000);
        await run(env,null,async opts=>{
          const {org,site,baseline}=opts.pilot;
          // Never revive expired, blocked or quarantined publications.
          const row=await opts.db.withSession('first-primary').prepare(
            `SELECT g.gen,g.valid_until AS expires,b.valid_until AS hard_end
             FROM bt_generations g JOIN bt_plan_writers w
               ON w.org=g.org AND w.site=g.site AND w.d1_baseline=? AND w.d1_seed=1
             JOIN bt_generations b ON b.gen=w.d1_baseline AND b.org=w.org AND b.site=w.site AND b.state='blocked'
             WHERE g.org=? AND g.site=? AND g.state='active' AND w.status='released'
               AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x WHERE x.org=g.org AND x.site=g.site AND x.status!='released')`
          ).bind(baseline,org,site).first();
          check(expiry(row?.expires));
          if(opts.renewal)return renewCompactJournal(opts,row);
          // A tuned minute tick usually renews a five-minute compact
          // generation at minute four. Reserve at least a minute for
          // asset checks without increasing TTL or reviving an expiry.
          const windowMs=opts.pilot.compact?80000:120000;
          if(row.expires>Date.now()+windowMs){
            if(env.PLAN_PRUNE_MODE==='active')await collectExpiredViews(opts.db,opts.pilot);
            return;
          }
          check(row.hard_end>row.expires);
          const claim={org,site,baseline,operation:'authorize',nonce:randomBytes(16).toString('hex')};
          const db=opts.db,loader=createD1Source({...opts,directory:createAccountDirectory(opts),
            ...(opts.pilot.compact?{renewFrom:row.gen}:{})});
          await loader.preflight(claim);
          const coordinator=createPlanCoordinator({db,source:loader});
          const grant={gen:row.gen,actors:opts.pilot.admissions.map(a=>a.actor)};
          const writer={verifyFence:coordinator.verifyFence,
            withExclusive:(scope,fn)=>coordinator.withExclusive(scope,fn,grant)};
          await createPlanPublisher({db,loader,writer}).publishSite(org,site);
        });
      }catch{throw Error('PLAN_RENEWAL');}
    },
  };
}
