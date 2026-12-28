// Private release diagnostic, not an activation mechanism. Inspect build inputs
// in the operator process. Never put server variables into a client manifest.
// The result contains no values from the environments, including scope IDs.
import {readFileSync} from 'node:fs';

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
  if(!Object.keys(env).every(k=>k.startsWith(prefix)&&!/(?:SECRET|_TOKEN|SERVICE_ROLE|R2_ACCESS_KEY)/.test(k)))return false;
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
export function inspectPlanRelease(input){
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
    for(const platform of ['web','android','ios']){
      if(!clientReady(input[platform],platform,{org,site,sha,apiOrigin}))blocked.push(platform);
    }
    return {configurationReady:blocked.length===0,blocked};
  }catch{return {configurationReady:false,blocked:['scope']};}
}
