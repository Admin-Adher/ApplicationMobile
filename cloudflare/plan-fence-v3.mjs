// Online readers and commands only. Import, maintenance and recovery require
// separate operator controls. This service cannot create or release any hold.
import {independentFence} from './plan-journal-fence-v3.mjs';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';
import {fenceObservation} from './plan-fence-epoch-v3.mjs';

const deny=()=>{throw Error('PLAN_FENCE_CLOSED');};
const check=value=>{if(!value)deny();};
const exact=(x,keys)=>x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
  Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const nonce=()=>randomBytes(16).toString('hex');
const fields=['org','site','baseline','operation','nonce'];
const resources={
  control:['d1-ddl','postgres-ddl','cutover','membership-writers','review-writers'],
  ingress:['legacy-routes','legacy-jobs','live-readers-only'],
  storage:['r2-writers','kv-writers','signed-uploads','media-jobs'],
};
const domains=Object.keys(resources);

// An operator's cutover credential must never be given to this service.
// The dedicated probe can execute the existing shared-lock check only.
// The READ WRITE transaction is required by SELECT FOR SHARE, not for DML.
const postgres=`select pg_backend_pid() as backend,$4::text as challenge,
    floor(extract(epoch from clock_timestamp())*1000)::bigint as observed
  from pg_catalog.pg_roles r
  where r.rolname=session_user and current_user=session_user and r.rolname::text=$5
    and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls and not r.rolcreatedb
    and not r.rolcreaterole and not r.rolreplication
    and r.rolname not in ('anon','authenticated','service_role','authenticator','postgres')
    and not pg_is_in_recovery() and current_setting('transaction_read_only')='off'
    and current_setting('transaction_isolation')='read committed'
    and not exists(select from pg_catalog.pg_auth_members m where m.member=r.oid)
    and not exists(select from pg_catalog.pg_proc p where p.pronamespace='private'::regnamespace
      and left(p.proname,8)='plan_v3_' and p.oid<>'private.plan_v3_d1_locked(uuid,text,uuid)'::regprocedure
      and has_function_privilege(r.oid,p.oid,'EXECUTE'))
    and not exists(select from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('private','public','auth','storage') and c.relkind in ('r','p','v','f')
        and has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))
    and ${networkIsolated}
    and private.plan_v3_d1_locked($1::uuid,$2::text,$3::uuid) is true`;

// One primary statement. Never treat a free slot, an uncertain claim, a
// released nonce, a staging snapshot or the original import as ownership.
const ownership=`WITH c AS (SELECT ? AS org,? AS site,? AS baseline,? AS operation,? AS nonce)
  SELECT seed.nonce AS seed, seed.started_at AS started, b.valid_until AS deadline,
    a.gen AS active, a.valid_until AS activeUntil
  FROM c JOIN bt_plan_writers seed ON seed.org=c.org AND seed.site=c.site
    AND seed.d1_seed=1 AND seed.d1_baseline=c.baseline AND seed.status='released'
  JOIN bt_generations b ON b.gen=c.baseline AND b.org=c.org AND b.site=c.site
    AND b.state='blocked' AND b.valid_until>unixepoch('subsec')*1000
  JOIN bt_photo_sets p ON p.baseline=b.gen AND p.org=b.org AND p.site=b.site AND p.sealed=1
  JOIN bt_journal_commits j ON j.nonce=seed.nonce AND j.org=c.org AND j.site=c.site AND j.revision=0 AND j.sealed=1
  JOIN bt_sheet_commits s ON s.org=c.org AND s.site=c.site AND s.revision=0 AND s.sealed=1
  LEFT JOIN bt_generations a ON a.org=c.org AND a.site=c.site AND a.state='active'
  LEFT JOIN bt_plan_writers w ON w.org=c.org AND w.site=c.site AND w.status!='released'
  WHERE CASE WHEN c.operation='authorize' THEN
      w.nonce IS NULL AND a.valid_until>unixepoch('subsec')*1000 AND a.valid_until<=b.valid_until
      AND EXISTS(SELECT 1 FROM bt_plan_reservations r JOIN bt_plan_writers h ON h.nonce=r.nonce
        WHERE r.gen=a.gen AND h.org=c.org AND h.site=c.site AND h.d1_baseline=c.baseline
          AND h.operation='publish' AND h.status='released')
    ELSE w.nonce=c.nonce AND w.status='held' AND w.d1_baseline=b.gen AND w.d1_seed=0
      AND w.operation=c.operation AND (c.operation='publish' OR a.gen IS NULL)
      AND NOT EXISTS(SELECT 1 FROM bt_generations g WHERE g.org=c.org AND g.site=c.site AND g.state='staging'
        AND (c.operation!='publish' OR NOT EXISTS(
          SELECT 1 FROM bt_plan_reservations r WHERE r.gen=g.gen AND r.nonce=w.nonce)))
    END`;

async function owner(db,claim) {
  const row=await db.withSession('first-primary').prepare(ownership).bind(...fields.map(k=>claim[k])).first();
  check(row&&/^[a-f0-9]{32}$/.test(row.seed)&&Number.isSafeInteger(row.started)&&row.started>0&&
    row.started*1000<=Date.now()+1000&&Number.isSafeInteger(row.deadline)&&row.deadline>Date.now()&&
    (claim.operation!=='authorize'||(uuid(row.active)&&Number.isSafeInteger(row.activeUntil)&&row.activeUntil>Date.now())));
  return row;
}
const fresh=(time,start)=>Number.isSafeInteger(time)&&time>=start-2000&&time<=Date.now()+2000;
async function primary(conn,scope) {
  const challenge=nonce(),start=Date.now();
  const {rows}=await conn.query(postgres,[scope.org,scope.site,scope.baseline,challenge,scope.login]);
  check(rows.length===1&&rows[0].challenge===challenge&&Number.isInteger(rows[0].backend)&&
    rows[0].backend>0&&fresh(Number(rows[0].observed),start));
  return rows[0].backend;
}

// These are independent, private RPCs to the systems ENFORCING the holds.
// The probe never sends the expected hold IDs, resource lists or deadlines.
// Neither a fresh timestamp nor a sequence of observations is a lock.
async function inspect(bindings,scope,claim,row) {
  const start=Date.now();
  let timer;
  try {
    return await Promise.race([
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TIMEOUT')),2500);}),
      Promise.all(domains.map(async domain=>{
        const query=Object.freeze({...claim,domain,challenge:nonce()});
        const result=await bindings[domain].inspectExclusion(query);
        check(exact(result,[...fields,'domain','challenge','observed','hold','status','release',
          'resources','drainedAt','protectedThrough','inFlight'])&&
          Object.entries(query).every(([k,v])=>result[k]===v)&&fresh(result.observed,start)&&
          result.hold===scope.holds[domain]&&result.status==='held'&&result.release==='quarantine-and-drain'&&
          same(result.resources,scope.journal&&domain==='control'?resources.control.filter(x=>x!=='d1-ddl'):resources[domain])&&result.inFlight===0&&
          Number.isSafeInteger(result.drainedAt)&&result.drainedAt>0&&result.drainedAt<=Math.min(start,row.started*1000)&&
          Number.isSafeInteger(result.protectedThrough)&&result.protectedThrough>=row.deadline);
        return [result.hold,result.drainedAt,result.protectedThrough];
      })),
    ]);
  } finally {clearTimeout(timer);}
}

export async function verifyPlanFence(env,claim,Pool) {
  const start=Date.now();
  let pool,conn,validUntil,kind,committed=false;
  try {
    const raw=env.PLAN_FENCE_SCOPE;
    check(typeof raw==='string'&&raw.length<=2048);
    const scope=JSON.parse(raw);
    const bindings={control:env.PLAN_CONTROL_GUARD,ingress:env.PLAN_INGRESS_GUARD,storage:env.PLAN_STORAGE_GUARD};
    const db=env.PLAN_DB,connectionString=env.PLAN_FENCE_PG?.connectionString;
    const remote=env.PLAN_FENCE_MODE==='epoch-v1';
    const journal=scope.journal==='independent-v1';
    const independent=env.PLAN_JOURNAL_FENCE;
    check(journal?typeof independent?.observe==='function'&&!Object.values(bindings).includes(independent):
      independent===undefined);
    let permit=null;
    if(journal&&claim?.operation!=='authorize'){
      check(exact(claim,[...fields,'grant']));
      permit=structuredClone(claim.grant);
      const {grant,...base}=claim;
      claim=base;
    }
    check(remote?env.PLAN_FENCE_PG===undefined:
      env.PLAN_FENCE_MODE===undefined&&env.PLAN_FENCE_SECRET===undefined&&env.PLAN_FENCE_ORIGIN===undefined&&
      typeof connectionString==='string'&&/^postgres(?:ql)?:\/\//.test(connectionString)&&
      typeof scope.login==='string'&&/^[a-z][a-z0-9_]{0,62}$/.test(scope.login));
    check(JSON.stringify(scope)===raw&&exact(scope,['org','site','baseline','holds',...(remote?[]:['login']),...(journal?['journal']:[])])&&
      uuid(scope.org)&&id(scope.site)&&uuid(scope.baseline)&&exact(scope.holds,domains)&&
      domains.every(d=>uuid(scope.holds[d])&&typeof bindings[d]?.inspectExclusion==='function')&&
      new Set(Object.values(scope.holds)).size===domains.length&&new Set(Object.values(bindings)).size===domains.length&&
      typeof db?.withSession==='function'&&
      exact(claim,fields)&&claim.org===scope.org&&claim.site===scope.site&&claim.baseline===scope.baseline&&
      ['authorize','publish','mutate'].includes(claim.operation)&&typeof claim.nonce==='string'&&/^[a-f0-9]{32}$/.test(claim.nonce));
    claim=Object.freeze({...claim});
    if(!remote){
      pool=new Pool({connectionString,max:1,connectionTimeoutMillis:2500,query_timeout:3000});
      conn=await pool.connect();
      await conn.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE');
      await conn.query("SET LOCAL statement_timeout='2s'");
      await conn.query("SET LOCAL idle_in_transaction_session_timeout='8s'");
    }
    // No effects or proofs may escape the following observation interval.
    // A revoke and re-enroll changes the epoch even for an identical scope.
    const witness=remote?await fenceObservation(env,scope):await primary(conn,scope);
    const first=await owner(db,claim);
    const pin=journal?await independentFence(independent,claim,first.active,permit):null;
    const before=await inspect(bindings,scope,claim,first);
    check(same(before,await inspect(bindings,scope,claim,first)));
    if(!remote)check(await primary(conn,scope)===witness);
    check(same(first,await owner(db,claim)));
    if(journal)check(same(pin,await independentFence(independent,claim,first.active,permit)));
    kind=journal?{journalFenced:true}:{ddlFenced:true};
    if(remote)check(await fenceObservation(env,scope)===witness);
    else check((await conn.query('COMMIT'))?.command==='COMMIT');
    committed=true;
    validUntil=Math.min(start+300000,first.deadline,claim.operation==='authorize'?first.activeUntil:Infinity);
  } catch {deny();}
  finally {
    if(conn&&!committed)try{await conn.query('ROLLBACK');}catch{}
    try{conn?.release(!committed);}catch{deny();}
    finally{try{await pool?.end();}catch{deny();}}
  }
  const now=Date.now();
  check(now>=start&&now-start<8000&&validUntil>now);
  return {...claim,validUntil,...kind,legacyRoutesFenced:true,sourceWritesFenced:true,
    mediaWritersFenced:true,membershipsFenced:true,reviewsFenced:true,liveReadersOnly:true};
}
