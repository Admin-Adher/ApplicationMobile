// Deny-only private drivers for the pilot. Source locks, an immutable
// packed snapshot and the primary job seals have distinct authorities.
// Inventory hashes or elapsed PUT lifetimes alone never grant a hold.
import {dualStorage} from './plan-exclusion-storage-v3.dual.mjs';
import {sealParts} from './plan-exclusion-storage-v3.parts.mjs';
import {storageHeadBatch} from './plan-exclusion-storage-v3.heads.mjs';
import {probeUploads} from './plan-exclusion-storage-v3.uploads.mjs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {networkIsolated} from './plan-network-access-v3.mjs';
import {commandStorage} from './plan-storage-client-v3.mjs';
import {id,uuid,safeKey,validTag} from './plan-photo-types-v3.mjs';
import {layerTuple,checkLayers} from './plan-batch-layers-v3.mjs';

const deny=()=>{throw Error('PLAN_STORAGE_CLOSED');};
const check=v=>{if(!v)deny();};
const digest=x=>createHash('sha256').update(x).digest('hex');
const fresh=()=>randomBytes(16).toString('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const uid=s=>uuid(s)&&s!=='00000000-0000-0000-0000-000000000000';
const exact=(v,keys)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const resources=['r2-writers','kv-writers','signed-uploads','media-jobs'];
const common=['org','site','domain','resource','adapter','installation','challenge'];

const primary=`select plan_storage_api_v3.plan_storage_source_v3($1,$2,$3,$4,$5) as source
  from pg_catalog.pg_roles r where r.rolname=session_user and current_user=session_user
    and r.rolname::text=$6 and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls
    and not r.rolcreatedb and not r.rolcreaterole and not r.rolreplication
    and r.rolname not in ('anon','authenticated','service_role','authenticator','postgres')
    and not exists(select from pg_catalog.pg_auth_members m where m.member=r.oid)
    and not has_schema_privilege(r.oid,'private','USAGE')
    and not has_schema_privilege(r.oid,'plan_storage_api_v3','CREATE')
    and not exists(select from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema'
      and p.oid<>'plan_storage_api_v3.plan_storage_source_v3(uuid,text,uuid,text,bigint)'::regprocedure
      and has_schema_privilege(r.oid,p.pronamespace,'USAGE') and has_function_privilege(r.oid,p.oid,'EXECUTE'))
    and not exists(select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('private','public','auth','storage') and c.relkind in ('r','p','v','f')
        and (has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')
          or has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')))
    and ${networkIsolated}`;

function settings(env){
  const raw=env.PLAN_STORAGE_SCOPE,connectionString=env.PLAN_STORAGE_PG?.connectionString;
  check(env.PLAN_STORAGE_MODE==='source-locks-v1'&&typeof raw==='string'&&raw.length<=2048&&
    typeof connectionString==='string'&&/^postgres(?:ql)?:\/\//.test(connectionString));
  const scope=JSON.parse(raw);
  check(JSON.stringify(scope)===raw&&exact(scope,['org','site','baseline','login','adapters'])&&
    uid(scope.org)&&id(scope.site)&&uid(scope.baseline)&&typeof scope.login==='string'&&
    /^[a-z][a-z0-9_]{0,62}$/.test(scope.login)&&exact(scope.adapters,resources)&&
    resources.every(k=>uid(scope.adapters[k]))&&
    new Set([scope.org,scope.baseline,...Object.values(scope.adapters)]).size===6);
  return {raw,scope,connectionString};
}

async function source(pool,scope,env){
  const challenge=fresh(),{org,site,baseline,login}=scope;
  const {rows}=await pool.query(primary,[org,site,baseline,challenge,Date.now(),login]);
  const s=rows[0]?.source;
  check(rows.length===1&&exact(s,['epoch','challenge','catalog','pending','media'])&&uid(s.epoch)&&
    s.challenge===challenge&&typeof s.pending==='boolean'&&typeof s.media==='boolean'&&
    Array.isArray(s.catalog)&&s.catalog.length>0&&s.catalog.length<=100);
  const plans=new Set(),assets=new Set(),groups=new Set(),objects=new Map(),entries=[];
  for(const row of s.catalog){
    check(Array.isArray(row)&&row.length===5);
    const [plan,asset,key,etag,manifest]=row,tuple=layerTuple(manifest);
    check(id(plan)&&!plans.has(plan)&&uid(asset)&&!assets.has(asset)&&safeKey(key)&&
      !key.startsWith('private/plan-v2/')&&validTag(etag)&&!objects.has(key)&&!groups.has(tuple[2]));
    checkLayers(tuple,org,site,plan,asset,etag);
    plans.add(plan);assets.add(asset);objects.set(key,etag);groups.add(tuple[2]);
    entries.push([plan,asset,key,etag,tuple]);
  }
  const keys=[...objects.keys()].map(digest).sort().join(','),ids=[...groups].sort().join(',');
  check(keys===env.PLAN_SOURCE_R2_KEYS&&digest(keys)===env.PLAN_SOURCE_R2_PIN&&
    ids===env.PLAN_SOURCE_KV_GROUPS&&digest(ids)===env.PLAN_SOURCE_KV_PIN);
  entries.sort(([a],[b])=>a<b?-1:1);
  // Same canonical inventory as the independently pinned packed HEAD batch.
  const inventory=digest(JSON.stringify([2,org,site,baseline,entries]));
  check(inventory===env.PLAN_HEAD_BATCH_PIN);
  return {objects,entries,media:s.media,pending:s.pending,fingerprint:digest(JSON.stringify([inventory,s.epoch]))};
}

// Bound the response even when the API sends chunked JSON.
async function providerResult(response){
  const reader=response.body.getReader(),data=new Uint8Array(262144);
  let length=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      check(value?.byteLength&&length+value.byteLength<=data.length);
      data.set(value,length);
      length+=value.byteLength;
    }
  }finally{await reader.cancel().catch(()=>{});}
  const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,length)));
  check(body?.success===true&&Array.isArray(body.errors)&&!body.errors.length&&body.result);
  return body.result;
}

// Inspect the actual deployment and both packed readers. A local copy is
// insufficient if either live consumer can still read the old namespace.
async function packedRoutes(env,send){
  const raw=env.PLAN_STORAGE_ROUTES,token=env.PLAN_STORAGE_ROUTE_TOKEN;
  check(typeof raw==='string'&&raw.length<=2048&&typeof token==='string'&&/^[A-Za-z0-9_-]{32,160}$/.test(token)&&
    !Object.keys(env).some(k=>k!=='PLAN_STORAGE_ROUTE_TOKEN'&&env[k]===token));
  const pins=JSON.parse(raw);
  check(JSON.stringify(pins)===raw&&exact(pins,['account','command','packed','custody'])&&hex(pins.account)&&
    typeof pins.custody==='string'&&uid(env.CF_VERSION_METADATA?.id));
  // The custody script cannot know its own immutable version ID before
  // upload. Use the provider's runtime binding and verify the live ID.
  pins.custody={name:pins.custody,version:env.CF_VERSION_METADATA.id};
  const list=[pins.command,pins.packed,pins.custody];
  check(list.every(p=>exact(p,['name','version'])&&typeof p.name==='string'&&/^[a-z0-9][a-z0-9-]{0,62}$/.test(p.name)&&uid(p.version))&&
    new Set(list.map(p=>p.name)).size===3&&new Set(list.map(p=>p.version)).size===3);
  const get=async path=>{
    const url='https://api.cloudflare.com/client/v4/accounts/'+pins.account+'/workers/scripts/'+path;
    const request=new Request(url,{redirect:'manual',cache:'no-store',credentials:'omit',
      signal:AbortSignal.timeout(2000),headers:{authorization:'Bearer '+token}});
    const response=await send(request);
    try{
      check(response.status===200&&!response.redirected&&(!response.url||response.url===url)&&
        !response.headers.has('location')&&/^application\/json(?:;|$)/i.test(response.headers.get('content-type')));
      const result=await providerResult(response);
      check(!request.signal.aborted);
      return result;
    }finally{await response.body?.cancel().catch(()=>{});}
  };
  await Promise.all(list.map(async pin=>{
    const [active,version]=await Promise.all([get(pin.name+'/deployments?page=1&per_page=1'),
      get(pin.name+'/versions/'+pin.version)]);
    const deployments=active.deployments,bindings=version.resources?.bindings;
    check(Array.isArray(deployments)&&deployments.length===1&&deployments[0].strategy==='percentage'&&
      deployments[0].versions?.length===1&&deployments[0].versions[0].percentage===100&&
      deployments[0].versions[0].version_id===pin.version&&version.id===pin.version&&Array.isArray(bindings)&&
      new Set(bindings.map(b=>b.name)).size===bindings.length);
    if(pin===pins.custody){
      check(bindings.some(b=>b.name==='STORAGE_CUSTODY'&&b.type==='durable_object_namespace'&&
        b.class_name==='StorageCustody'&&(!b.script_name||b.script_name===pin.name)));
    }else{
      const target=bindings.find(b=>b.name===(pin===pins.command?'PLAN_PARTS':'PARTS'));
      check(target?.type==='service'&&target.service===pins.custody.name&&target.entrypoint==='SealedParts'&&
        (!target.environment||target.environment==='production')&&
        !bindings.some(b=>b.type==='kv_namespace')&&
        bindings.some(b=>b.name==='PLAN_KV_LAYOUT'&&b.type==='plain_text'&&b.text==='packed-v1'));
    }
  }));
  check(raw===env.PLAN_STORAGE_ROUTES&&token===env.PLAN_STORAGE_ROUTE_TOKEN);
  return digest(JSON.stringify(pins));
}

async function locks(env,objects,send){
  const {PLAN_R2_ACCOUNT_ID:account,PLAN_R2_BUCKET:bucket,PLAN_R2_JURISDICTION:region,
    PLAN_R2_LOCK_TOKEN:secret}=env;
  check(hex(account)&&typeof bucket==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)&&
    (region===undefined||region==='eu')&&typeof secret==='string'&&/^[A-Za-z0-9_-]{32,256}$/.test(secret)&&
    !Object.keys(env).some(k=>k!=='PLAN_R2_LOCK_TOKEN'&&env[k]===secret));
  const target='https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/'+bucket+'/lock';
  const request=new Request(target,{method:'GET',redirect:'manual',cache:'no-store',credentials:'omit',
    signal:AbortSignal.timeout(2000),headers:{authorization:'Bearer '+secret,
      ...(region?{'cf-r2-jurisdiction':region}:{})}});
  const response=await send(request);
  try{
    check(response.status===200&&!response.redirected&&(!response.url||response.url===target)&&
      !response.headers.has('location')&&/^application\/json(?:;|$)/i.test(response.headers.get('content-type')));
    const ids=new Set(),matches=new Map();
    const {rules}=await providerResult(response);
    check(Array.isArray(rules)&&rules.length<=1000);
    for(const rule of rules){
      check(id(rule?.id)&&!ids.has(rule.id));
      ids.add(rule.id);
      if(rule.enabled!==true||rule.condition?.type!=='Indefinite'||!objects.has(rule.prefix))continue;
      check(exact(rule.condition,['type'])&&!matches.has(rule.prefix));
      matches.set(rule.prefix,rule.id);
    }
    check(!request.signal.aborted&&matches.size===objects.size);
    return digest(JSON.stringify([account,bucket,region,[...matches].sort(([a],[b])=>a<b?-1:1)]));
  }finally{await response.body?.cancel().catch(()=>{});}
}

// The three independently scoped service calls arrive at one custody DO.
// Only their simultaneous, identical EU HEAD work is shared. Keep pending
// waiters only. Remove the round before sending, never retain a proof,
// and fail all participants on an incomplete or inconsistent observation.
function headRounds(){
  const waiting=new Map();
  return async(round,q,seal,batch)=>{
    let group=waiting.get(round);
    if(!group){
      group={seal,started:Date.now(),claims:new Map(),waiters:[]};
      waiting.set(round,group);
      group.timer=setTimeout(()=>{
        waiting.delete(round);
        for(const w of group.waiters)w.reject(Error('PLAN_STORAGE_CLOSED'));
      },1800);
    }
    const remove=()=>{clearTimeout(group.timer);waiting.delete(round);};
    try{
      check(group.seal===seal&&!group.claims.has(q.resource)&&
        ![...group.claims.values()].some(p=>p.challenge===q.challenge)&&
        Date.now()>=group.started&&Date.now()-group.started<1800);
      group.claims.set(q.resource,q);
      if(group.claims.size<3)return new Promise((resolve,reject)=>group.waiters.push({resolve,reject}));
      remove();
      const claims=['r2-writers','signed-uploads','media-jobs'].map(name=>group.claims.get(name));
      check(claims.every(Boolean));
      await batch.verify(digest(JSON.stringify([round,seal,claims])));
      for(const w of group.waiters)w.resolve();
    }catch{
      if(waiting.get(round)===group)remove();
      for(const w of group.waiters)w.reject(Error('PLAN_STORAGE_CLOSED'));
      deny();
    }
  };
}

async function originals(env,scope,{objects,entries:catalog},AwsClient,send,join){
  const batch=storageHeadBatch(env,scope,catalog,send);
  if(batch){
    const before=await locks(env,objects,send);
    if(join)await join(before,batch);
    else await batch.verify();
    check(await locks(env,objects,send)===before);
    if(join)check(storageHeadBatch(env,scope,catalog,send)?.seal===batch.seal);
    return digest(JSON.stringify([before,batch.seal]));
  }
  // No local R2 binding: it would not prove identity with the API bucket.
  check(!env.PLAN_OBJECTS);
  const client=commandStorage(env,AwsClient,send);
  const before=await locks(env,objects,send);
  const entries=[...objects];
  for(let n=0;n<entries.length;n+=4){
    const results=await Promise.allSettled(entries.slice(n,n+4).map(async([key,etag])=>{
      check((await client.head(key,etag)).etag===etag);
    }));
    check(results.every(r=>r.status==='fulfilled'));
  }
  check(await locks(env,objects,send)===before);
  return before;
}

export function createStorageDriver(storage,env,Pool,AwsClient,send=globalThis.fetch){
  const sql=(stmt,...args)=>storage.sql.exec(stmt,...args).toArray();
  const together=headRounds();
  const invoke=async(method,input,round)=>{
    let pool,quarantine;
    try{
      const start=Date.now(),{scope,raw,connectionString}=settings(env);
      const take=method==='take',inspect=method==='inspect';
      check(exact(input,[...common,...(take?[]:inspect?['epoch','baseline','hold']:['epoch','request','token'])]));
      const q=Object.freeze({...input});
      check(q.domain==='storage'&&resources.includes(q.resource)&&q.org===scope.org&&
        q.site===scope.site&&q.adapter===scope.adapters[q.resource]&&uid(q.installation)&&hex(q.challenge)&&
        (take||uid(q.epoch))&&(!inspect||(q.baseline===scope.baseline&&uid(q.hold)))&&
        (take||inspect||(uid(q.request)&&hex(q.token))));
      const state=()=>{
        const [row]=sql('SELECT * FROM originals WHERE resource=?',q.resource);
        check((!row&&take)||(row?.closed===0&&row.installation===q.installation&&
          uid(row.epoch)&&row.epoch!==q.installation&&(take||row.epoch===q.epoch)&&
          (!inspect||row.hold===null||row.hold===q.hold)));
        return row;
      };
      {
        storage.transactionSync(()=>{
          sql(`CREATE TABLE IF NOT EXISTS originals(resource TEXT PRIMARY KEY, config TEXT NOT NULL,
            seal TEXT NOT NULL, installation TEXT NOT NULL, epoch TEXT NOT NULL,
            hold TEXT, closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1)))`);
          state();
        });
        // A missing lock cannot be repaired by restoring a rule with the
        // old identifier. Require offline recovery after any lost proof.
        quarantine=()=>storage.transactionSync(()=>{
          sql('UPDATE originals SET closed=1 WHERE resource=? AND installation=?',q.resource,q.installation);
        });
      }
      const dual=dualStorage(env,'driver');
      pool=new Pool({connectionString,max:1,connectionTimeoutMillis:1500,query_timeout:2500});
      const initial=await source(pool,scope,env);
      const packed=q.resource==='kv-writers',uploads=q.resource==='signed-uploads';
      const needsMedia=uploads||q.resource==='media-jobs';
      if(round!==undefined)check(inspect&&!packed&&hex(round));
      if(needsMedia)check(initial.media&&!initial.pending);
      if(uploads)await probeUploads(env,scope,send);
      const join=dual&&round!==undefined?(before,batch)=>together(round,q,digest(JSON.stringify([
        raw,q.hold,q.baseline,dual.pin,initial.fingerprint,initial.media,initial.pending,before,batch.seal])),batch):undefined;
      const stamp=packed?await packedRoutes(env,send):await originals(env,scope,initial,AwsClient,send,join);
      const fingerprint=digest(JSON.stringify([raw,stamp,initial.fingerprint,...(dual?[dual.pin]:[])]));
      if(packed)await sealParts(storage,env,initial.entries,fingerprint,take);
      if(packed&&take)check(await packedRoutes(env,send)===stamp);
      const current=await source(pool,scope,env);
      check(dualStorage(env,'driver')?.pin===dual?.pin&&current.fingerprint===initial.fingerprint&&
        (!needsMedia||current.media&&!current.pending)&&
        raw===settings(env).raw&&env.PLAN_STORAGE_PG?.connectionString===connectionString&&
        Date.now()>=start&&Date.now()-start<=10000);
      if(uploads){
        // Native rules protect the selected bucket only. In dual mode
        // old PUTs cannot change the EU copies. Legacy GETs (up to 900s)
        // must also age out. SQL forbids new attachments in either case.
        // Also outlive the presigner TTL with a skew margin. The first
        // complete probe only starts a clock. It grants no receipt.
        const ready=storage.transactionSync(()=>{
          sql(`CREATE TABLE IF NOT EXISTS put_drain(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
            installation TEXT NOT NULL, seal TEXT NOT NULL, started INTEGER NOT NULL)`);
          if(take)sql('INSERT INTO put_drain VALUES(1,?,?,?) ON CONFLICT(singleton) DO NOTHING',
            q.installation,fingerprint,Date.now());
          const [row]=sql('SELECT * FROM put_drain WHERE singleton=1');
          check(row?.seal===fingerprint&&row.installation===q.installation&&
            Number.isSafeInteger(row.started)&&row.started>0);
          return start-row.started>610000&&(!dual||start-row.started>910000);
        });
        check(ready);
      }
      const epoch=storage.transactionSync(()=>{
        if(take)sql('INSERT INTO originals(resource,config,seal,installation,epoch) VALUES(?,?,?,?,?) ON CONFLICT(resource) DO NOTHING',
          q.resource,digest(raw),fingerprint,q.installation,randomUUID());
        const row=state();
        check(row.seal===fingerprint);
        if(inspect&&row.hold===null)sql('UPDATE originals SET hold=? WHERE resource=?',q.hold,q.resource);
        return row.epoch;
      });
      return take||inspect?{...q,epoch,inFlight:0}:{...q,outcome:'declined',expires:null};
    }catch{try{quarantine?.();}finally{deny();}}
    finally{try{await pool?.end();}catch{deny();}}
  };
  return Object.freeze({
    takeOwnership:q=>invoke('take',q),
    inspectOwnership:(q,round)=>invoke('inspect',q,round),
    execute:q=>invoke('execute',q),
    resolve:q=>invoke('resolve',q),
  });
}
