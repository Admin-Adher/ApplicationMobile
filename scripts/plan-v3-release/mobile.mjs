// Build-time public settings only. Runner inputs are masked to avoid logging
// project identifiers. Both identifiers will be visible in an enabled bundle.
import {isAbsolute,join} from 'node:path';
import {appendFileSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const check=ok=>{if(!ok)throw Error('Incomplete or inconsistent mobile plan release');};

// Missing build inputs must stop the release before compilation. Never
// print a URL, a key or a parser exception containing its input.
export function requireMobileEndpoints(env){
  for(const name of ['SUPABASE_URL','APP_URL','API_URL']){
    const raw=env['EXPO_PUBLIC_'+name];
    let url;
    try {url=new URL(raw);}catch{check(false);}
    check(url.protocol==='https:'&&[url.origin,url.origin+'/'].includes(raw));
  }
  const key=env.EXPO_PUBLIC_SUPABASE_KEY;
  check(typeof key==='string');
  if(/^sb_publishable_[A-Za-z0-9_-]{16,256}$/.test(key))return;
  check(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key));
  let role;
  try {role=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString('utf8')).role;}catch{check(false);}
  check(role==='anon');
}

export function mobilePlanInputs(env,kind){
  check(['ota','apk','fresh'].includes(kind));
  const org=env.BUILDTRACK_PLAN_V3_RELEASE_ORG,site=env.BUILDTRACK_PLAN_V3_RELEASE_SITE;
  const present=Object.keys(env).filter(k=>/^EXPO_PUBLIC_PLAN_.*_V3_/.test(k)&&env[k]);
  const assigned=env.EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS;
  if(!org&&!site&&!present.length&&assigned===undefined)return null;
  check(assigned===undefined||assigned==='assigned-text-v1');
  check(typeof org==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(org)&&
    typeof site==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,254}$/.test(site));
  check(kind!=='ota'||!!env.EXPO_TOKEN?.trim());
  const settings={EXPO_PUBLIC_PLAN_READER_V2:'1',EXPO_PUBLIC_PLAN_SYNC_V3_ORG:org};
  if(assigned)settings.EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS=assigned;
  for(const name of ['WRITES','MEDIA','PHOTO','REPORT']){
    settings['EXPO_PUBLIC_PLAN_'+name+'_V3_ORG']=org;
    settings['EXPO_PUBLIC_PLAN_'+name+'_V3_SITE']=site;
  }
  check(present.every(k=>Object.hasOwn(settings,k))&&
    Object.entries(settings).every(([k,v])=>!env[k]||env[k]===v));
  return settings;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const kind=process.argv[2];
  const flags=mobilePlanInputs(process.env,kind);
  if(kind!=='ota'||process.env.EXPO_TOKEN)requireMobileEndpoints(process.env);
  if(flags){
    check(process.env.GITHUB_ENV&&process.env.GITHUB_REF==='refs/heads/main');
    if(kind==='fresh'){
      // The local EAS runner receives a generated allowlisted profile.
      const eas=JSON.parse(readFileSync('eas.json','utf8'));
      const build=eas.build?.fresh;
      check(build?.channel==='production'&&build.environment==='production'&&
        build.env&&build.android?.buildType==='apk');
      Object.assign(build.env,flags);
      writeFileSync('eas.json',JSON.stringify(eas,null,2)+'\n');
    }
    appendFileSync(process.env.GITHUB_ENV,Object.entries(flags).map(([k,v])=>k+'='+v+'\n').join(''));
  }
}

// On CI, give the next steps an empty Metro transform cache even on a
// reused runner or after reverting to an unscoped release. Only an opaque
// temp directory is added. No endpoint, credential or tenant in the path.
// GitHub removes the contents of RUNNER_TEMP at the end of the job.
if(process.argv[1]===fileURLToPath(import.meta.url)&&process.env.GITHUB_ACTIONS==='true'){
  const {GITHUB_ENV,GITHUB_REF,RUNNER_TEMP}=process.env;
  check(GITHUB_REF==='refs/heads/main'&&GITHUB_ENV&&RUNNER_TEMP&&isAbsolute(RUNNER_TEMP)&&
    !/[\r\n\0]/.test(RUNNER_TEMP));
  const folder=mkdtempSync(join(RUNNER_TEMP,'buildtrack-metro-'));
  appendFileSync(GITHUB_ENV,'TMPDIR='+folder+'\n');
}
