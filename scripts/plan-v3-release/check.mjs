// Private release diagnostic, not an activation mechanism. Inspect build inputs
// in the operator process. Never put server variables into a client manifest.
// The result contains no values from the environments, including scope IDs.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {mobilePlanInputs,requireMobileEndpoints} from './mobile.mjs';

const config=file=>JSON.parse(readFileSync(new URL('../../'+file,import.meta.url),'utf8'));
const {expo}=config('app.json');
const production=config('eas.json').build.production;
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const siteId=s=>typeof s==='string'&&s.length>0&&s.length<=255&&s.trim()===s&&
  s!=='*'&&!/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
const worker=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const services=['READER','SYNC','COMMAND','MEDIA','PHOTO'];
const modes=['READER','SYNC','WRITES','MEDIA','WEB_MEDIA','PHOTO','REPORT','LIVE_READS'];
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);

function serverReady(env,org,site){
  if(!object(env)||env.VERCEL_ENV!=='production'||env.PLAN_READER_V2!=='1'||
    env.PLAN_READER_V3_ORG!==org||env.PLAN_READER_V3_SITE!==site||
    !modes.every(k=>env['PLAN_'+k+'_V3_MODE']==='active')||
    env.PLAN_REPORT_V3_NATIVE_MODE!=='active'||env.PLAN_NOTICE_V3_LEGACY!=='fenced')return false;
  const keys=services.map(k=>env['BUILDTRACK_PLAN_'+k+'_SECRET']);
  return keys.every(k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k))&&new Set(keys).size===keys.length&&
    services.every(k=>{
      const origin=env['BUILDTRACK_PLAN_'+k+'_ORIGIN'];
      return typeof origin==='string'&&worker.test(origin)&&
        (k==='COMMAND'?origin!==env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN:origin===env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN);
    })&&['R2_ACCOUNT_ID','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET']
    .every(k=>typeof env[k]==='string'&&env[k].trim().length>0);
}

function clientReady(build,platform,{org,site,sha,apiOrigin}){
  if(build?.platform!==platform||build.sha!==sha||!object(build.env))return false;
  const {env}=build,native=platform!=='web';
  const prefix=native?'EXPO_PUBLIC_':'NEXT_PUBLIC_';
  // Only the public projection of a client's build environment is accepted.
  if(!Object.keys(env).every(k=>k.startsWith(prefix)&&!/(?:SECRET|_TOKEN|SERVICE_ROLE|R2_ACCESS_KEY|PLAN_(?:JOURNAL|INTENT|CHANNEL)_)/.test(k)))return false;
  const flags=prefix+'PLAN_';
  const groups=native?['WRITES','MEDIA','PHOTO','REPORT']:['WRITES','MEDIA','PHOTO'];
  if(env[flags+'SYNC_V3_ORG']!==org||!groups.every(k=>env[flags+k+'_V3_ORG']===org&&
    env[flags+k+'_V3_SITE']===site))return false;
  if(!native)return true;
  const origin=env.EXPO_PUBLIC_API_URL||env.EXPO_PUBLIC_APP_URL;
  return env.EXPO_PUBLIC_PLAN_READER_V2==='1'&&typeof origin==='string'&&
    origin.replace(/\/+$/,'')===apiOrigin&&build.runtimeVersion===expo.version&&
    build.projectId===expo.extra.eas.projectId&&build.channel===production.channel;
}

// Pin org, site, sha and apiOrigin independently of the four observed inputs.
// server.env stays local to the server. Client env fields are public-only.
// A pass only confirms configuration. It does not prove a linked Worker,
// live authority, delivery, device eligibility, or a successful publication.
function inspect(input,platforms){
  try{
    const {org,site,sha,apiOrigin,server}=input;
    if(!uuid(org)||!siteId(site)||typeof sha!=='string'||!/^([a-f0-9]{40})$/.test(sha)||
      typeof apiOrigin!=='string'||new URL(apiOrigin).origin!==apiOrigin||!apiOrigin.startsWith('https://')||
      expo.runtimeVersion.policy!=='appVersion'||production.channel!=='production'||
      expo.updates.requestHeaders['expo-channel-name']!==production.channel||
      !uuid(expo.extra.eas.projectId)||expo.updates.url!=='https://u.expo.dev/'+expo.extra.eas.projectId)
      throw Error('SCOPE');
    const blocked=[];
    if(server?.sha!==sha||!serverReady(server.env,org,site))blocked.push('server');
    for(const platform of platforms){
      if(!clientReady(input[platform],platform,{org,site,sha,apiOrigin}))blocked.push(platform);
    }
    return {configurationReady:blocked.length===0,blocked};
  }catch{return {configurationReady:false,blocked:['scope']};}
}

export function inspectPlanRelease(input){
  return inspect(input,['web','android','ios']);
}

// Compare the independent scope of the command Worker with the Vercel
// configuration. The private Worker signing secret stays on the Worker.
// Endpoint availability, the signature exchange and live delivery still
// require separate tests on the deployed versions.
function batchReady(env,batch){
  const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  const label=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v);
  if(!object(env)||!object(batch)||!uuid(batch.baseline)||!hex(batch.pin)||
    typeof batch.origin!=='string'||!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(batch.origin)||
    env.PLAN_HEAD_BATCH_MODE!=='active'||env.PLAN_HEAD_BATCH_BASELINE!==batch.baseline||
    env.PLAN_HEAD_BATCH_PIN!==batch.pin||env.NODE_DEBUG||!label(env.R2_BUCKET)||
    !['R2_ACCOUNT_ID','R2_ACCESS_KEY_ID'].every(k=>typeof env[k]==='string'&&/^[a-f0-9]{32}$/.test(env[k]))||
    Object.keys(env).some(k=>k==='PLAN_OBJECTS'||k.startsWith('PLAN_R2_')))return false;
  const keys=[env.PLAN_HEAD_BATCH_SECRET,env.BUILDTRACK_PLAN_STORE_SECRET,env.BUILDTRACK_PLAN_PACKED_SECRET,env.R2_SECRET_ACCESS_KEY,
    ...services.map(k=>env['BUILDTRACK_PLAN_'+k+'_SECRET'])];
  return keys.every(hex)&&new Set([...keys,batch.pin]).size===keys.length+1&&
    Object.keys(env).every(k=>k==='PLAN_HEAD_BATCH_SECRET'||!/(?:SECRET|TOKEN|_KEY|FINGERPRINT)/.test(k)||
      env[k]!==env.PLAN_HEAD_BATCH_SECRET);
}

// Compare inventories observed on the two legacy services against an
// independently captured, pre-drain receipt. Keep the lists private.
function sourceReady({server,source,batch,command}){
  const env=server?.env;
  if(!only(source,['PLAN_SOURCE_KV_GROUPS','PLAN_SOURCE_KV_PIN'])||
    ![undefined,'packed-v1'].includes(env.PLAN_HEAD_BATCH_LAYERS)||
    command?.PLAN_HEAD_BATCH_LAYERS!==env.PLAN_HEAD_BATCH_LAYERS)return false;
  function pinned(raw,actual,expected,count,max,format){
    if(typeof raw!=='string'||!raw||raw.length>max||actual!==expected||
      createHash('sha256').update(raw,'utf8').digest('hex')!==expected)return false;
    const list=raw.split(',');
    return list.length===count&&list.every((v,i)=>format.test(v)&&(!i||list[i-1]<v));
  }
  return batch.groups<=500&&pinned(source.PLAN_SOURCE_KV_GROUPS,source.PLAN_SOURCE_KV_PIN,
    batch.kvPin,batch.groups,20000,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)&&
    pinned(env.PLAN_SOURCE_R2_KEYS,env.PLAN_SOURCE_R2_PIN,batch.r2Pin,batch.objects,65000,/^[a-f0-9]{64}$/);
}

// For an OTA, observe the completed build-apk.yml push and its jobs on the
// merge SHA before manual dispatch. A successful run by itself is ambiguous:
// it can also mean the automatic, shared OTA has already been published.
const releaseJobs=['Publish OTA Update (EAS)','Build APK','Signed APK for new installations',
  'Publish new-install APK outside latest'];
function webOnlyRun(run,sha){
  if(!Number.isSafeInteger(run?.id)||run.id<=0||run.path!=='.github/workflows/build-apk.yml'||
    run.event!=='push'||run.head_branch!=='main'||run.head_sha!==sha||
    run.status!=='completed'||run.conclusion!=='success'||!Array.isArray(run.jobs))return false;
  return releaseJobs.every(name=>{
    const jobs=run.jobs.filter(job=>job?.name===name);
    return jobs.length===1&&jobs[0].run_id===run.id&&jobs[0].head_sha===sha&&
      jobs[0].status==='completed'&&jobs[0].conclusion==='skipped';
  });
}

// Accept a single projected delivery target. Never infer Android-only from
// the workflow name, a missing input, or a string such as "false".
const only=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
function androidOnly(input){
  const {sha,push,dispatch,nativeChanged}=input;
  if(!only(input,['org','site','sha','apiOrigin','server','web','android','batch','store','command','source','journal',
    'nativeChanged','push','dispatch','pushRun'])||
    !only(input.android,['sha','platform','env','channel','projectId','runtimeVersion']))return false;
  if(push?.ref!=='refs/heads/main'||push.after!==sha||push.head_commit?.id!==sha||
    typeof push.head_commit.message!=='string'||!push.head_commit.message.includes('[web-only]'))return false;
  // A native change already triggers an APK. Never issue a second build.
  if(nativeChanged==='true')return dispatch===undefined&&!('pushRun' in input);
  if(nativeChanged!=='false'||!only(dispatch,['ref','sha','inputs','event'])||
    dispatch.ref!==push.ref||dispatch.sha!==sha||
    ('event' in dispatch&&dispatch.event!=='workflow_dispatch'))return false;
  const args=dispatch.inputs;
  if(!only(args,['build_apk','publish_ota','android_only','fresh_install','force_ota',
    'allow_native_without_bump','retry_fresh_run'])||
    args.fresh_install!==false||args.force_ota!==false||args.allow_native_without_bump!==false||
    ('retry_fresh_run' in args&&args.retry_fresh_run!==''))return false;
  if(args.publish_ota===false)return args.build_apk===true&&!('pushRun' in input)&&
    (!('android_only' in args)||typeof args.android_only==='boolean');
  return args.publish_ota===true&&args.android_only===true&&args.build_apk===false&&
    dispatch.event==='workflow_dispatch'&&webOnlyRun(input.pushRun,sha);
}

// Compare the non-secret observations of the cron, reader and fence with
// the pinned private endpoint. The signing keys stay on their own services.
// An independent replay, durable promotion and rollback still need live tests.
function scheduleReady({org,site,server:{env},command:c,store,journal,batch}){
  try{
    const observed=Object.keys({...env,...c,...store}).some(k=>/^PLAN_(?:JOURNAL_|CHANNEL_|INTENT_)/.test(k));
    if(!observed&&journal===undefined)
      return c.PLAN_RENEW_MODE==='active'&&c.PLAN_PRUNE_MODE==='active';
    if(!only(journal,['reader','fence','origin','pin','cron'])||journal.cron!=='* * * * *'||
      !object(journal.reader)||!object(journal.fence)||c.PLAN_RENEW_MODE!=='journal-v1'||
      c.PLAN_PRUNE_MODE!==undefined||c.PLAN_WRITES_V3_MODE!=='active'||c.PLAN_ACCOUNT_MODE!=='projection-v1'||
      c.PLAN_JOURNAL_MODE!=='independent-v1'||env.PLAN_JOURNAL_MODE!==c.PLAN_JOURNAL_MODE||
      c.PLAN_HEAD_BATCH_MODE!=='active'||c.PLAN_HEAD_BATCH_LAYERS!=='packed-v1'||
      c.PLAN_HEAD_BATCH_PIN!==batch.pin||c.PLAN_HEAD_BATCH_ORIGIN!==batch.origin||
      c.PLAN_STORAGE_DUAL_MODE!=='eu-v1'||env.PLAN_STORAGE_DUAL_MODE!==c.PLAN_STORAGE_DUAL_MODE||
      env.PLAN_PDF_EU_MODE!=='inventory-v1'||env.BT_EU_MODE!=='active'||
      !/^[0-9a-f]{64}$/.test(env.PLAN_STORAGE_DUAL_PIN)||env.PLAN_STORAGE_DUAL_PIN!==c.PLAN_STORAGE_DUAL_PIN||
      typeof env.PLAN_JOURNAL_READ_PG!=='string'||!env.PLAN_JOURNAL_READ_PG.trim())return false;
    const {reader,fence,origin,pin}=journal;
    if(typeof origin!=='string'||!/^https:\/\/[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.vercel\.app$/.test(origin)||
      origin===batch.origin||createHash('sha256').update(origin).digest('hex')!==pin||
      reader.PLAN_ACCOUNT_MODE!=='projection-v1'||reader.PLAN_LIVE_READS_V3_MODE!=='active')return false;
    const link=(target,role)=>target.PLAN_CHANNEL_ROLE===role&&target.PLAN_CHANNEL_ORIGIN===origin&&
      target.PLAN_CHANNEL_PIN===pin;
    if(!link(env,'ingress')||!link(c,'writer')||!link(fence,'fence'))return false;
    const floor=JSON.parse(env.PLAN_JOURNAL_READ_MINIMUM);
    const pilot=JSON.parse(c.PLAN_COMMAND_PILOT),guard=JSON.parse(fence.PLAN_FENCE_SCOPE);
    if(![floor,pilot,guard].every(x=>x.org===org&&x.site===site)||
      guard.journal!=='independent-v1'||guard.baseline!==batch.baseline||pilot.baseline!==batch.baseline||
      reader.PLAN_COMMAND_PILOT!==c.PLAN_COMMAND_PILOT||!Array.isArray(pilot.admissions)||!pilot.admissions.length||
      floor.epoch!==batch.baseline||!uuid(floor.generation)||!/^[a-f0-9]{64}$/.test(floor.digest)||
      typeof floor.revision!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(floor.revision)||
      BigInt(floor.revision)>9223372036854775807n)return false;
    if([env,c,reader,fence,store].some(x=>Object.keys(x).some(k=>
      /^PLAN_(?:JOURNAL_PROJECT|INTENT_|SUBCONTRACTOR_)/.test(k)||
      (x!==env&&/^PLAN_JOURNAL_READ_(?:PG|MINIMUM)$/.test(k)))))return false;
    return [env,reader].every(x=>x.PLAN_JOURNAL_READ_MODE==='primary-v1'&&
      x.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&x.PLAN_JOURNAL_PROGRESS_MODE==='sheet-v1'&&
      x.PLAN_JOURNAL_PHOTO_MODE==='eu-v1');
  }catch{return false;}
}

// Preflight only. This neither dispatches nor certifies delivery. For OTA
// include pushRun with its GitHub jobs and the planned manual dispatch.
export function inspectWebAndroidRelease(input){
  const {blocked}=inspect(input,['web','android']);
  if(blocked.includes('scope'))return {configurationReady:false,blocked};
  try{
    if('ios' in input||!androidOnly(input))blocked.push('distribution');
    if(!batchReady(input.server?.env,input.batch)||!sourceReady(input)||input.server.env.PLAN_KV_LAYOUT!==undefined||
      input.server.env.PLAN_READER_V3_KV_LAYOUT!=='packed-v1'||
      input.store?.PLAN_KV_LAYOUT!=='packed-v1'||input.command?.PLAN_KV_LAYOUT!=='packed-v1'||
      input.command?.PLAN_PROJECTION_MODE!=='compact'||input.command?.PLAN_PUBLICATION_MODE!=='directory'||
      !scheduleReady(input))blocked.push('storage');
    // Public build flags are not permissions. Reject a partial rollout
    // before a client can enqueue work the authenticated server will refuse.
    // The operator verifies private actor pins independently on both Workers.
    const lifts=[input.web?.env?.NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS,
      input.android?.env?.EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS,
      input.server?.env?.PLAN_SUBCONTRACTOR_LIFTS,input.command?.PLAN_SUBCONTRACTOR_LIFTS];
    if(lifts.some(v=>v!==undefined)&&(!lifts.every(v=>v==='assigned-text-v1')||
        input.command?.PLAN_ACCOUNT_MODE!=='projection-v1'))blocked.push('assigned-lift');
    if(!blocked.includes('android')){
      try{
        const env=input.android.env;
        requireMobileEndpoints(env);
        // The ten public flags are identical for APK and OTA. The private
        // Expo token check belongs to mobile.mjs on the release runner.
        mobilePlanInputs({...env,BUILDTRACK_PLAN_V3_RELEASE_ORG:input.org,
          BUILDTRACK_PLAN_V3_RELEASE_SITE:input.site},'apk');
      }catch{blocked.push('android');}
    }
    return {configurationReady:blocked.length===0,blocked};
  }catch{return {configurationReady:false,blocked:['scope']};}
}
