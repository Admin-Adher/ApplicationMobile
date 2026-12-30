import {configuredJournalPort} from './plan-journal-channel-v3.mjs';
// Fixed routing protocol. Scope, destinations and credentials only come
// from the deployment. No generic relay or client-controlled signing URL.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';
export const routePath='/api/cron/plan-route-hold';
export const routeResources=['legacy-routes','live-readers-only'];
export const deny=()=>{throw Error('PLAN_ROUTE_CLOSED');};
export const check=v=>{if(!v)deny();};
export const nonce=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
export const key=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export const uid=s=>uuid(s)&&s!=='00000000-0000-0000-0000-000000000000';
export const exact=(v,keys)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export const same=(a,b)=>key(a)&&key(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const mac=(secret,value)=>createHmac('sha256',Buffer.from(secret,'hex')).update(JSON.stringify(value)).digest('hex');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const workerOrigin=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const keys=['READER','SYNC','PHOTO','MEDIA'];
// The report reuses the sync signer. The actual service, not an operator,
// must respond live using every key from the signed Vercel callers.
const journalRoutes=env=>env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&
  env.PLAN_JOURNAL_PHOTO_MODE==='eu-v1'&&env.PLAN_PDF_EU_MODE==='inventory-v1'&&
  env.PLAN_SUBCONTRACTOR_SYNC===undefined&&env.PLAN_SUBCONTRACTOR_LIFTS===undefined&&
  env.PLAN_JOURNAL_PROJECT_PG===undefined&&env.PLAN_JOURNAL_AUTHORIZE_PG===undefined;
const paths=['read','sync','reserve-report','photo','media'];
const proof=(credentials,scope,r)=>{
  check(credentials.every(key)&&new Set(credentials).size===4);
  return digest(paths.map((path,i)=>mac(credentials[[0,1,1,2,3][i]],
    ['route-live-journal-v1','/private/plan-v3/'+path,scope.org,scope.site,scope.baseline,scope.reader,r.version,r.challenge,r.time])));
};

export function readerProof(env,r){
  check(journalRoutes(env)&&env.PLAN_JOURNAL_READ_PG===undefined&&env.PLAN_JOURNAL_READ_MINIMUM===undefined&&
    env.PLAN_ROUTE_PROBE_MODE==='locked-v1'&&env.PLAN_LIVE_READS_V3_MODE==='active'&&
    uid(env.PLAN_ROUTE_VERSION?.id)&&env.PLAN_ACCOUNT_MODE==='projection-v1'&&typeof env.PLAN_FENCE?.verifyFence==='function'&&
    typeof env.PLAN_DB?.withSession==='function'&&typeof env.PLAN_ACCOUNTS?.connectionString==='string'&&
    /^postgres(?:ql)?:\/\//.test(env.PLAN_ACCOUNTS.connectionString)&&
    exact(r,['reader','challenge','time'])&&typeof r.reader==='string'&&workerOrigin.test(r.reader)&&
    nonce(r.challenge)&&Number.isSafeInteger(r.time)&&Math.abs(Date.now()-r.time)<=10000);
  const scope=JSON.parse(env.PLAN_COMMAND_PILOT);
  check(uid(scope.org)&&id(scope.site)&&uid(scope.baseline)&&scope.issuer===env.PLAN_AUTH_ISSUER&&
    typeof scope.issuer==='string'&&Array.isArray(scope.admissions)&&scope.admissions.length>0);
  return proof(keys.map(k=>env['PLAN_'+k+'_SECRET']),{...scope,reader:r.reader},{...r,version:env.PLAN_ROUTE_VERSION.id});
}

export function routeConfig(env,resource,server=false){
  check(routeResources.includes(resource)&&env.PLAN_ROUTE_HOLD_MODE==='locked-v1');
  const raw=env.PLAN_ROUTE_HOLD_SCOPE,live=resource===routeResources[1];
  const field=live?'PLAN_ROUTE_LIVE_SECRET':'PLAN_ROUTE_LEGACY_SECRET',secret=env[field];
  const revision=server?env.VERCEL_GIT_COMMIT_SHA:env.PLAN_ROUTE_COMMIT;
  check(typeof revision==='string'&&/^[a-f0-9]{40}$/.test(revision)&&
    typeof raw==='string'&&raw.length<=2048&&key(secret)&&
    !Object.keys(env).some(k=>k!==field&&/(?:SECRET|TOKEN|_KEY)/.test(k)&&env[k]===secret));
  const scope=JSON.parse(raw);
  check(exact(scope,['org','site','baseline','adapters','reader','command'])&&JSON.stringify(scope)===raw&&
    exact(scope.adapters,routeResources)&&id(scope.site)&&[scope.org,scope.baseline,...Object.values(scope.adapters)].every(uid)&&
    new Set([scope.org,scope.baseline,...Object.values(scope.adapters)]).size===4&&
    typeof scope.reader==='string'&&workerOrigin.test(scope.reader)&&typeof scope.command==='string'&&
    workerOrigin.test(scope.command)&&scope.command!==scope.reader);
  const valid=r=>env.PLAN_ROUTE_HOLD_MODE==='locked-v1'&&raw===env.PLAN_ROUTE_HOLD_SCOPE&&secret===env[field]&&
    revision===(server?env.VERCEL_GIT_COMMIT_SHA:env.PLAN_ROUTE_COMMIT)&&Number.isSafeInteger(r.time)&&
    Math.abs(Date.now()-r.time)<=10000&&uid(r.installation)&&(r.epoch===null||uid(r.epoch))&&nonce(r.challenge);
  const sign=(verb,r,epoch,readers)=>mac(secret,['locked-journal-v1',verb,routePath,raw,resource,revision,
    r.installation,r.epoch,r.challenge,r.time,r.version,epoch,readers]);
  const checkServer=r=>{
    check(server&&journalRoutes(env)&&env.PLAN_JOURNAL_MODE==='independent-v1'&&
      env.PLAN_NOTICE_V3_LEGACY==='fenced'&&typeof env.PLAN_JOURNAL_READ_PG==='string'&&
      !!env.PLAN_JOURNAL_READ_PG&&typeof env.PLAN_JOURNAL_READ_MINIMUM==='string'&&
      env.PLAN_JOURNAL_READ_MINIMUM.length<=2048);
    const port=configuredJournalPort(env,'ingress');
    check(typeof port?.record==='function'&&typeof port?.receipt==='function'&&
      env.PLAN_STORAGE_DUAL_MODE==='eu-v1'&&key(env.PLAN_STORAGE_DUAL_PIN));
    const head=JSON.parse(env.PLAN_JOURNAL_READ_MINIMUM);
    check(exact(head,['org','site','epoch','revision','generation','digest'])&&
      head.org===scope.org&&head.site===scope.site&&head.epoch===scope.baseline&&key(head.digest)&&
      uid(head.generation)&&head.generation!==head.epoch&&typeof head.revision==='string'&&
      /^(0|[1-9][0-9]{0,18})$/.test(head.revision)&&BigInt(head.revision)<=BigInt('9223372036854775807'));
    check(server&&(live?uid(r.version):r.version===null)&&env.VERCEL_ENV==='production'&&valid(r)&&scope.org===env.PLAN_READER_V3_ORG&&
      scope.site===env.PLAN_READER_V3_SITE&&scope.command===env.BUILDTRACK_PLAN_COMMAND_ORIGIN&&
      scope.reader===env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN&&
      ['WRITES','READER','SYNC','REPORT','MEDIA','PHOTO','WEB_MEDIA','LIVE_READS'].every(k=>
        env['PLAN_'+k+'_V3_MODE']==='active')&&env.PLAN_REPORT_V3_NATIVE_MODE==='active'&&
      keys.every(k=>env['BUILDTRACK_PLAN_'+k+'_ORIGIN']===scope.reader));
    const credentials=keys.map(k=>env['BUILDTRACK_PLAN_'+k+'_SECRET']);
    check(key(env.BUILDTRACK_PLAN_COMMAND_SECRET)&&!credentials.includes(env.BUILDTRACK_PLAN_COMMAND_SECRET));
    const result=proof(credentials,scope,r);
    return live?result:null;
  };
  return {scope,valid,sign,checkServer};
}
