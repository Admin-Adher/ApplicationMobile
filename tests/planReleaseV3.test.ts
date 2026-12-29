import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {expect,it} from 'vitest';

const root=resolve(import.meta.dirname,'..');
const {expo}=JSON.parse(readFileSync(resolve(root,'app.json'),'utf8'));
const {inspectPlanRelease,inspectWebAndroidRelease}=await import(pathToFileURL(resolve(root,'scripts/plan-v3-release/check.mjs')).href);
const runner=resolve(root,'scripts/plan-v3-release/mobile.mjs');
const {mobilePlanInputs,requireMobileEndpoints}=await import(pathToFileURL(runner).href);
const endpoints={EXPO_PUBLIC_SUPABASE_URL:'https://auth.invalid',EXPO_PUBLIC_APP_URL:'https://app.invalid',
  EXPO_PUBLIC_API_URL:'https://api.invalid',EXPO_PUBLIC_SUPABASE_KEY:'sb_publishable_'+randomUUID()};
const services=['READER','SYNC','COMMAND','MEDIA','PHOTO'];
type Env=Record<string,string>;

function inputs(){
  const org=randomUUID(),site=randomUUID(),sha=randomBytes(20).toString('hex'),apiOrigin='https://app.invalid';
  const env:Env={VERCEL_ENV:'production',PLAN_READER_V2:'1',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_WRITES_V3_MODE:'active',
    PLAN_LIVE_READS_V3_MODE:'active',BUILDTRACK_PLAN_LIVE_READER_ORIGIN:'https://read.fixture.workers.dev',
    PLAN_WEB_MEDIA_V3_MODE:'active',PLAN_MEDIA_V3_MODE:'active',PLAN_PHOTO_V3_MODE:'active',
    PLAN_REPORT_V3_MODE:'active',PLAN_REPORT_V3_NATIVE_MODE:'active',PLAN_NOTICE_V3_LEGACY:'fenced',
    R2_ACCOUNT_ID:'example',R2_ACCESS_KEY_ID:'fixture',R2_SECRET_ACCESS_KEY:'fixture',R2_BUCKET:'sample'};
  for(const name of services){
    env['BUILDTRACK_PLAN_'+name+'_ORIGIN']=name==='COMMAND'?'https://cmd.fixture.workers.dev':env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN;
    env['BUILDTRACK_PLAN_'+name+'_SECRET']=randomBytes(32).toString('hex');
  }
  const client=(platform:string)=>{
    const native=platform!=='web',prefix=(native?'EXPO_PUBLIC_':'NEXT_PUBLIC_')+'PLAN_';
    const env:Env={[prefix+'SYNC_V3_ORG']:org};
    for(const k of ['WRITES','PHOTO','MEDIA']){
      env[prefix+k+'_V3_ORG']=org;
      env[prefix+k+'_V3_SITE']=site;
    }
    if(native)Object.assign(env,{EXPO_PUBLIC_PLAN_REPORT_V3_ORG:org,EXPO_PUBLIC_PLAN_REPORT_V3_SITE:site,
      EXPO_PUBLIC_PLAN_READER_V2:'1',EXPO_PUBLIC_API_URL:apiOrigin});
    return {sha,platform,env,channel:'production',projectId:expo.extra.eas.projectId,runtimeVersion:expo.version};
  };
  return {org,site,sha,apiOrigin,server:{sha,env},web:client('web'),android:client('android'),ios:client('ios')};
}

it('checks the production release for all three clients without changing any input',()=>{
  const config=inputs(),before=structuredClone(config);
  expect(inspectPlanRelease(config)).toEqual({configurationReady:true,blocked:[]});
  expect(config).toEqual(before);
});

it('rejects every missing server or client flag including the prepared transport required on native',()=>{
  for(const target of ['server','android','ios','web'] as const){
    for(const key of Object.keys(inputs()[target].env)){
      const config=inputs();
      delete config[target].env[key];
      expect(inspectPlanRelease(config),key).toEqual({configurationReady:false,blocked:[target]});
    }
  }
});

it('cannot approve another environment, a mismatched release or a private value in a public projection',()=>{
  for(const target of ['web','android','ios'] as const){
    const config=inputs();
    config[target].sha=randomBytes(20).toString('hex');
    expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:[target]});
    config[target].sha=config.sha;
    const prefix=target==='web'?'NEXT_PUBLIC_':'EXPO_PUBLIC_';
    config[target].env[prefix+'PLAN_WRITES_V3_SITE']='unrelated';
    expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:[target]});
    config[target].env[prefix+'PLAN_WRITES_V3_SITE']=config.site;
    config[target].env[prefix+'PLAN_READER_SECRET']=config.server.env.BUILDTRACK_PLAN_READER_SECRET;
    expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:[target]});
  }
  for(const target of ['android','ios'] as const){
    for(const field of ['runtimeVersion','projectId','platform','channel'] as const){
      const config=inputs();
      config[target][field]='wrong';
      expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:[target]});
    }
    const config=inputs();
    config[target].env.EXPO_PUBLIC_API_URL='https://other.invalid';
    expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:[target]});
  }
});

it('requires a valid scope, separate service keys, the production server and the legacy notice fence',()=>{
  for(const patch of [{site:'*'},{org:'test'},{sha:'main'},{apiOrigin:'http://app.invalid'}])
    expect(inspectPlanRelease({...inputs(),...patch})).toEqual({configurationReady:false,blocked:['scope']});
  for(const patch of [
    {BUILDTRACK_PLAN_COMMAND_ORIGIN:'https://other.invalid'},
    {BUILDTRACK_PLAN_COMMAND_ORIGIN:'https://read.fixture.workers.dev'},
    {BUILDTRACK_PLAN_PHOTO_ORIGIN:'https://old.fixture.workers.dev'},
    {PLAN_LIVE_READS_V3_MODE:'shadow'},
    {PLAN_READER_V3_MODE:'shadow'},{PLAN_NOTICE_V3_LEGACY:'disabled'},{VERCEL_ENV:'preview'},
  ]){
    const config=inputs();
    Object.assign(config.server.env,patch);
    expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:['server']});
  }
  const config=inputs();
  config.server.env.BUILDTRACK_PLAN_PHOTO_SECRET=config.server.env.BUILDTRACK_PLAN_COMMAND_SECRET;
  expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:['server']});
});

it('keeps an unconfigured release unchanged and blocks incomplete or conflicting mobile scopes',()=>{
  const {org,site}=inputs();
  const pins={BUILDTRACK_PLAN_V3_RELEASE_ORG:org,BUILDTRACK_PLAN_V3_RELEASE_SITE:site};
  for(const kind of ['ota','apk','fresh']){
    expect(mobilePlanInputs({},kind)).toBeNull();
    expect(mobilePlanInputs({BUILDTRACK_PLAN_V3_RELEASE_ORG:'',BUILDTRACK_PLAN_V3_RELEASE_SITE:''},kind)).toBeNull();
    for(const partial of [
      {BUILDTRACK_PLAN_V3_RELEASE_ORG:org},{BUILDTRACK_PLAN_V3_RELEASE_SITE:site},
      {EXPO_PUBLIC_PLAN_SYNC_V3_ORG:org},{...pins,EXPO_PUBLIC_PLAN_WRITES_V3_SITE:'different'},
      {...pins,BUILDTRACK_PLAN_V3_RELEASE_SITE:'*'},{...pins,BUILDTRACK_PLAN_V3_RELEASE_SITE:'x\nBAD=x'},
      {...pins,BUILDTRACK_PLAN_V3_RELEASE_ORG:'bad'},{...pins,EXPO_PUBLIC_PLAN_READER_V2:'0'},
    ])expect(()=>mobilePlanInputs({...partial,EXPO_TOKEN:'fixture'},kind)).toThrow('Incomplete');
  }
  expect(()=>mobilePlanInputs(pins,'ota')).toThrow('Incomplete');
});

it('passes only the ten public plan settings to OTA and both APK builds, without writing them to logs',()=>{
  const scope=inputs(),key=randomUUID();
  const {EXPO_PUBLIC_API_URL:api,...expected}=scope.android.env;
  expect(api).toBe(scope.apiOrigin);
  const cwd=mkdtempSync(resolve(tmpdir(),'plan-release-'));
  try{
    const eas=resolve(cwd,'eas.json'),fresh={channel:'production',environment:'production',
      android:{buildType:'apk'},env:{EXPO_PUBLIC_API_URL:api}};
    const run=(kind:string,pins:Env)=>{
      const file=resolve(cwd,'scope');
      writeFileSync(file,'');
      writeFileSync(eas,JSON.stringify({build:{fresh}}));
      const result=spawnSync(process.execPath,[runner,kind],{cwd,encoding:'utf8',env:{
        NODE_ENV:'test',GITHUB_ENV:file,GITHUB_REF:'refs/heads/main',EXPO_TOKEN:key,...endpoints,...pins}});
      expect(result.stdout).toEqual('');
      for(const value of [scope.org,scope.site,key])expect(result.stderr).not.toContain(value);
      return {code:result.status,flags:readFileSync(file,'utf8'),profile:JSON.parse(readFileSync(eas,'utf8')).build.fresh};
    };
    for(const kind of ['ota','apk','fresh']){
      const empty=run(kind,{});
      expect(empty).toEqual({code:0,flags:'',profile:fresh});
      const broken=run(kind,{BUILDTRACK_PLAN_V3_RELEASE_ORG:scope.org});
      expect(broken.code).not.toBe(0);
      expect(broken.flags).toBe('');
      expect(broken.profile).toEqual(fresh);
      const res=run(kind,{BUILDTRACK_PLAN_V3_RELEASE_ORG:scope.org,BUILDTRACK_PLAN_V3_RELEASE_SITE:scope.site});
      expect(res.code).toBe(0);
      const flags=Object.fromEntries(res.flags.trim().split('\n').map(line=>line.split('=')));
      expect(flags).toEqual(expected);
      expect(res.profile.env).toEqual(kind==='fresh'?{...fresh.env,...expected}:fresh.env);
      for(const client of [scope.android,scope.ios])client.env={...flags,EXPO_PUBLIC_API_URL:api};
      expect(inspectPlanRelease(scope).configurationReady).toBe(true);
    }
  }finally{rmSync(cwd,{recursive:true,force:true});}
});

it('rejects missing release inputs, credentials in URLs and private key types',()=>{
  expect(()=>requireMobileEndpoints(endpoints)).not.toThrow();
  for(const name of Object.keys(endpoints))
    expect(()=>requireMobileEndpoints({...endpoints,[name]:''})).toThrow('Incomplete');
  for(const role of ['anon','service_role']){
    const key='test.'+Buffer.from(JSON.stringify({role})).toString('base64url')+'.test';
    const run=()=>requireMobileEndpoints({...endpoints,EXPO_PUBLIC_SUPABASE_KEY:key});
    if(role==='anon')expect(run).not.toThrow();else expect(run).toThrow('Incomplete');
  }
  for(const url of ['http://app.invalid','https://user@app.invalid/','https://app.invalid/?key=private'])
    expect(()=>requireMobileEndpoints({...endpoints,EXPO_PUBLIC_API_URL:url})).toThrow('Incomplete');
});

it('wires the optional masked scope only into main release jobs before compilation',()=>{
  const yaml=readFileSync(resolve(root,'.github/workflows/build-apk.yml'),'utf8');
  for(const key of Object.keys(endpoints)){
    const line=yaml.split('\n').find(s=>s.startsWith('  '+key+':'));
    expect(line).toMatch(/: \$\{\{ secrets\.\w+(?: \|\| secrets\.\w+)? \}\}$/);
  }
  for(const [job,kind,step] of [['publish-ota','ota',' update --channel production'],
    ['build','apk','npx expo prebuild'],['fresh-apk','fresh','eas build --local']]){
    const block=yaml.split('\n  '+job+':\n')[1].split(/\n  [a-z-]+:\n/)[0];
    expect(block).toContain('environment: mobile-release');
    expect(block).toContain("github.ref == 'refs/heads/main'");
    const prepare=block.indexOf('node scripts/plan-v3-release/mobile.mjs '+kind);
    expect(prepare).toBeGreaterThan(0);
    expect(block.indexOf(step)).toBeGreaterThan(prepare);
    for(const suffix of ['ORG','SITE']){
      const pin='BUILDTRACK_PLAN_V3_RELEASE_'+suffix;
      expect(block.slice(0,prepare)).toContain(pin+': ${{ secrets.'+pin+' }}');
    }
  }
});

it('isolates Metro cache across CI releases including rollback to an unscoped build',()=>{
  const cwd=mkdtempSync(resolve(tmpdir(),'plan-cache-'));
  try{
    const file=resolve(cwd,'scope'),dirs=new Set<string>();
    for(const kind of ['ota','apk','fresh','ota']){
      writeFileSync(file,'');
      const result=spawnSync(process.execPath,[runner,kind],{cwd,encoding:'utf8',env:{
        ...endpoints,NODE_ENV:'test',EXPO_TOKEN:randomUUID(),GITHUB_ACTIONS:'true',GITHUB_ENV:file,
        GITHUB_REF:'refs/heads/main',RUNNER_TEMP:cwd,
      }});
      expect(result.status).toBe(0);
      expect(result.stdout+result.stderr).toBe('');
      const settings=readFileSync(file,'utf8').trim();
      expect(settings.startsWith('TMPDIR='+resolve(cwd,'buildtrack-metro-'))).toBe(true);
      const dir=settings.slice('TMPDIR='.length);
      expect(readdirSync(dir)).toEqual([]);
      dirs.add(dir);
    }
    expect(dirs.size).toBe(4);
  }finally{rmSync(cwd,{recursive:true,force:true});}
});

function apkInputs(){
  const {ios:omitted,...config}=inputs();
  const pin=(raw:string)=>createHash('sha256').update(raw).digest('hex');
  const groups=[randomUUID(),randomUUID()].sort().join(','),keys=pin(randomUUID());
  const sha=config.sha,batch={baseline:randomUUID(),pin:randomBytes(32).toString('hex'),
    kvPin:pin(groups),r2Pin:pin(keys),groups:2,objects:1,
    origin:'https://example.vercel.app'};
  Object.assign(config.server.env,{PLAN_READER_V3_KV_LAYOUT:'packed-v1',R2_ACCOUNT_ID:randomBytes(16).toString('hex'),
    PLAN_SOURCE_R2_KEYS:keys,PLAN_SOURCE_R2_PIN:batch.r2Pin,
    BUILDTRACK_PLAN_PACKED_SECRET:randomBytes(32).toString('hex'),
    R2_ACCESS_KEY_ID:randomBytes(16).toString('hex'),R2_SECRET_ACCESS_KEY:randomBytes(32).toString('hex'),
    BUILDTRACK_PLAN_STORE_SECRET:randomBytes(32).toString('hex'),
    PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_BASELINE:batch.baseline,PLAN_HEAD_BATCH_PIN:batch.pin,
    PLAN_HEAD_BATCH_SECRET:randomBytes(32).toString('hex')});
  Object.assign(config.android.env,endpoints,{EXPO_PUBLIC_API_URL:config.apiOrigin});
  const ref='refs/heads/main';
  return {...config,batch,store:{PLAN_KV_LAYOUT:'packed-v1'},
    source:{PLAN_SOURCE_KV_GROUPS:groups,PLAN_SOURCE_KV_PIN:batch.kvPin},
    command:{PLAN_KV_LAYOUT:'packed-v1',PLAN_PROJECTION_MODE:'compact',PLAN_PUBLICATION_MODE:'directory',
      PLAN_RENEW_MODE:'active',PLAN_PRUNE_MODE:'active'},nativeChanged:'false',push:{ref,after:sha,head_commit:{id:sha,message:'[web-only]'}},
    dispatch:{ref,sha,inputs:{build_apk:true,publish_ota:false,fresh_install:false,force_ota:false,
      allow_native_without_bump:false,retry_fresh_run:''}}};
}

it('matches only complete independently pinned source guards and the same layer verifier',()=>{
  const c=apkInputs();
  const packed={...c.command,PLAN_HEAD_BATCH_LAYERS:'packed-v1'};
  for(const patch of [{source:undefined},{source:{...c.source,PLAN_KV_LAYOUT:'packed-v1'}},
    {source:{...c.source,PLAN_SOURCE_KV_PIN:c.batch.r2Pin}},{command:packed},
    {batch:{...c.batch,groups:1}},{batch:{...c.batch,objects:2}},{batch:{...c.batch,kvPin:c.batch.r2Pin}}]){
    expect(inspectWebAndroidRelease({...c,...patch}).blocked).toEqual(['storage']);
  }
  c.server.env.PLAN_HEAD_BATCH_LAYERS='packed-v1';
  expect(inspectWebAndroidRelease({...c,command:packed}).configurationReady).toBe(true);
  expect(inspectWebAndroidRelease(c).blocked).toEqual(['storage']);
  delete c.server.env.PLAN_HEAD_BATCH_LAYERS;
  for(const key of ['PLAN_SOURCE_R2_KEYS','PLAN_SOURCE_R2_PIN']){
    const changed=structuredClone(c);
    delete changed.server.env[key];
    expect(inspectWebAndroidRelease(changed).blocked).toEqual(['storage']);
  }
  const groups=c.source.PLAN_SOURCE_KV_GROUPS.split(',');
  for(const raw of [[groups[1],groups[0]],[groups[0],groups[0]],['0000',groups[1]]].map(v=>v.join(','))){
    const hash=createHash('sha256').update(raw).digest('hex');
    expect(inspectWebAndroidRelease({...c,batch:{...c.batch,kvPin:hash},
      source:{PLAN_SOURCE_KV_GROUPS:raw,PLAN_SOURCE_KV_PIN:hash}}).blocked).toEqual(['storage']);
  }
});

it('separates web plus Android from the three-platform diagnostic and accepts only one APK build',()=>{
  const config=apkInputs(),before=structuredClone(config);
  expect(inspectWebAndroidRelease(config)).toEqual({configurationReady:true,blocked:[]});
  expect(inspectPlanRelease(config)).toEqual({configurationReady:false,blocked:['ios']});
  expect(inspectWebAndroidRelease({...config,nativeChanged:'true',dispatch:undefined}).configurationReady).toBe(true);
  expect(config).toEqual(before);
});

it('rejects shared OTA, iOS, stale commits, ambiguous APK dispatches and overrides',()=>{
  const c=apkInputs(),{push,dispatch}=c;
  for(const patch of [{ios:inputs().ios},{push:undefined},{push:{...push,ref:'refs/heads/preview'}},
    {push:{...push,after:'other'}},{push:{...push,head_commit:{...push.head_commit,message:'release'}}},
    {dispatch:undefined},{dispatch:{...dispatch,sha:'other'}},{dispatch:{...dispatch,ref:'refs/heads/preview'}},
    {nativeChanged:'true'},{nativeChanged:undefined},
    ...Object.keys(dispatch.inputs).map(name=>({dispatch:{...dispatch,inputs:{...dispatch.inputs,
      [name]:name!=='build_apk'}}}))]){
    expect(inspectWebAndroidRelease({...c,...patch})).toEqual({configurationReady:false,blocked:['distribution']});
  }
});

function otaInputs(){
  const c=apkInputs();
  const id=1234,head_sha=c.sha;
  const pushRun={id,head_sha,path:'.github/workflows/build-apk.yml',head_branch:'main',
    event:'push',status:'completed',conclusion:'success',
    jobs:['Publish OTA Update (EAS)','Build APK','Signed APK for new installations',
      'Publish new-install APK outside latest'].map(name=>({
        name,run_id:id,head_sha,status:'completed',conclusion:'skipped',
      }))};
  return {...c,pushRun,dispatch:{...c.dispatch,event:'workflow_dispatch',
    inputs:{...c.dispatch.inputs,build_apk:false,publish_ota:true,android_only:true}}};
}

it('allows exactly one manual Android OTA after the final web-only push skipped mobile delivery',()=>{
  const c=otaInputs();
  c.push.head_commit.message='[web-only] Merge verified plan changes';
  const before=structuredClone(c);
  expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:true,blocked:[]});
  expect(c).toEqual(before);
});

it('requires the actual merge commit and completed push jobs, including the shared OTA skip',()=>{
  const c=otaInputs(),{push,pushRun}=c;
  const reject=(patch:object)=>expect(inspectWebAndroidRelease({...c,...patch}))
    .toEqual({configurationReady:false,blocked:['distribution']});
  reject({pushRun:undefined});
  reject({push:{...push,head_commit:{...push.head_commit,message:'Merge PR'},commits:[push.head_commit]}});
  reject({push:{...push,head_commit:{...push.head_commit,id:randomBytes(20).toString('hex')}}});
  for(const patch of [{head_sha:'other'},{head_branch:'preview'},{event:'pull_request'},
    {path:'.github/workflows/security-gates.yml'},{status:'queued'},{conclusion:'failure'},
    {jobs:undefined},{jobs:pushRun.jobs.slice(1)},{jobs:[...pushRun.jobs,pushRun.jobs[0]]}]){
    reject({pushRun:{...pushRun,...patch}});
  }
  for(const job of pushRun.jobs){
    for(const patch of [{status:'in_progress'},{conclusion:'success'},{conclusion:null},
      {conclusion:'failure'},{run_id:999},{head_sha:'other'}]){
      reject({pushRun:{...pushRun,jobs:pushRun.jobs.map(j=>j===job?{...j,...patch}:j)}});
    }
  }
});

it('rejects ambiguous targets, additional artifacts, native changes and shared OTA requests',()=>{
  const c=otaInputs(),{dispatch,android}=c;
  for(const patch of [
    {ios:undefined},{ios:inputs().ios},{artifacts:[android,inputs().ios]},
    {android:{...android,platforms:['android','ios']}},{android:{...android,channels:['production','preview']}},
    {dispatch:{...dispatch,event:undefined}},{dispatch:{...dispatch,sha:'other'}},
    {dispatch:{...dispatch,ref:'refs/heads/preview'}},{dispatch:{...dispatch,channel:'other'}},
    {nativeChanged:'true'},{nativeChanged:false},{nativeChanged:undefined},
    ...[{android_only:false},{android_only:undefined},{android_only:'true'},{publish_ota:'true'},
      {build_apk:true},{build_apk:'false'},{fresh_install:true},{force_ota:true},
      {allow_native_without_bump:true},{retry_fresh_run:'1'},{ios:true}]
      .map(change=>({dispatch:{...dispatch,inputs:{...dispatch.inputs,...change}}})),
  ])expect(inspectWebAndroidRelease({...c,...patch})).toEqual({configurationReady:false,blocked:['distribution']});
});

it('keeps production, V3, credentials and storage checks on the Android OTA path',()=>{
  const c=otaInputs();
  for(const key of ['channel','platform','projectId','sha','runtimeVersion']){
    const android={...c.android,[key]:'other'};
    expect(inspectWebAndroidRelease({...c,android})).toEqual({configurationReady:false,blocked:['android']});
  }
  for(const target of ['android','web','server'] as const){
    for(const key of Object.keys(c[target].env).filter(k=>k.includes('_V3_')||k in endpoints)){
      const changed=structuredClone(c);
      delete changed[target].env[key];
      const failed=key==='PLAN_READER_V3_KV_LAYOUT'?'storage':target;
      expect(inspectWebAndroidRelease(changed),key).toEqual({configurationReady:false,blocked:[failed]});
    }
  }
  expect(inspectWebAndroidRelease({...c,store:{}})).toEqual({configurationReady:false,blocked:['storage']});
});

it('requires pinned document checks, KV access and valid Android endpoints without returning private inputs',()=>{
  for(const key of ['PLAN_HEAD_BATCH_MODE','PLAN_HEAD_BATCH_SECRET','PLAN_HEAD_BATCH_BASELINE',
    'PLAN_HEAD_BATCH_PIN','BUILDTRACK_PLAN_STORE_SECRET','BUILDTRACK_PLAN_PACKED_SECRET','PLAN_READER_V3_KV_LAYOUT']){
    const c=apkInputs();
    delete c.server.env[key];
    expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:['storage']});
  }
  for(const change of [{origin:'https://example.vercel.app/path'},{baseline:randomUUID()},
    {pin:randomBytes(32).toString('hex')}]){
    const c=apkInputs();
    Object.assign(c.batch,change);
    expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:['storage']});
  }
  for(const key of ['R2_SECRET_ACCESS_KEY','BUILDTRACK_PLAN_COMMAND_SECRET','BUILDTRACK_PLAN_STORE_SECRET']){
    const c=apkInputs();
    c.server.env.PLAN_HEAD_BATCH_SECRET=c.server.env[key];
    expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:['storage']});
  }
  for(const key of Object.keys(endpoints)){
    const c=apkInputs();
    delete c.android.env[key];
    expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:['android']});
  }
});

it('denies a shared conversion freeze or matching packed and shared signing keys',()=>{
  const c=otaInputs();
  for(const value of ['','packed-v1','legacy']){
    c.server.env.PLAN_KV_LAYOUT=value;
    expect(inspectWebAndroidRelease(c).blocked).toEqual(['storage']);
  }
  delete c.server.env.PLAN_KV_LAYOUT;
  c.server.env.BUILDTRACK_PLAN_PACKED_SECRET=c.server.env.BUILDTRACK_PLAN_STORE_SECRET;
  expect(inspectWebAndroidRelease(c).blocked).toEqual(['storage']);
});

it('checks the isolated KV layout on all three services and the compact schedule',()=>{
  for(const name of ['store','server','command'] as const){
    const c=apkInputs();
    const env=name==='server'?c.server.env:c[name];
    for(const key of (name==='command'?Object.keys(c.command):['PLAN_KV_LAYOUT'])){
      const saved={...env};
      Object.assign(env,{[key]:'legacy'});
      expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:['storage']});
      Object.assign(env,saved);
    }
  }
});

it('keeps assigned text lifts off unless all delivery targets agree and the private projection is enabled',()=>{
  const flags={EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS:'assigned-text-v1'};
  const c=apkInputs();
  const pins={BUILDTRACK_PLAN_V3_RELEASE_ORG:c.org,BUILDTRACK_PLAN_V3_RELEASE_SITE:c.site};
  expect(()=>mobilePlanInputs(flags,'apk')).toThrow('Incomplete');
  expect(()=>mobilePlanInputs({...pins,EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS:'true'},'apk')).toThrow('Incomplete');
  for(const kind of ['ota','apk','fresh'])
    expect(mobilePlanInputs({...pins,...flags,EXPO_TOKEN:'fixture'},kind)).toMatchObject(flags);
  expect(inspectWebAndroidRelease(c).configurationReady).toBe(true);
  const deployed=[
    [c.android.env,flags],
    [c.web.env,{NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS:'assigned-text-v1'}],
    [c.server.env,{PLAN_SUBCONTRACTOR_LIFTS:'assigned-text-v1'}],
    [c.command,{PLAN_SUBCONTRACTOR_LIFTS:'assigned-text-v1'}],
  ] as const;
  for(const [target,patch] of deployed){
    Object.assign(target,patch);
    expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:['assigned-lift']});
  }
  Object.assign(c.command,{PLAN_ACCOUNT_MODE:'projection-v1'});
  expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:true,blocked:[]});
  Object.assign(c.web.env,{NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS:'off'});
  expect(inspectWebAndroidRelease(c).blocked).toContain('assigned-lift');
});

function journalInputs(){
  const c=apkInputs(),{org,site,batch}=c,baseline=batch.baseline;
  const origin='https://controller.vercel.app';
  const pin=createHash('sha256').update(origin).digest('hex');
  const link=(role:string)=>({PLAN_CHANNEL_ORIGIN:origin,PLAN_CHANNEL_PIN:pin,PLAN_CHANNEL_ROLE:role});
  const read={PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_SYNC_MODE:'complete-v1',
    PLAN_JOURNAL_PROGRESS_MODE:'sheet-v1',PLAN_JOURNAL_PHOTO_MODE:'eu-v1'};
  const dual={PLAN_STORAGE_DUAL_MODE:'eu-v1',PLAN_STORAGE_DUAL_PIN:randomBytes(32).toString('hex'),
    PLAN_HEAD_BATCH_LAYERS:'packed-v1',PLAN_JOURNAL_MODE:'independent-v1'};
  const pilot={PLAN_COMMAND_PILOT:JSON.stringify({org,site,baseline,issuer:'https://auth.invalid/auth/v1',
    admissions:[{actor:randomUUID(),companyId:null,roleVersion:1}]}),PLAN_ACCOUNT_MODE:'projection-v1'};
  Object.assign(c.server.env,link('ingress'),read,dual,{PLAN_PDF_EU_MODE:'inventory-v1',BT_EU_MODE:'active',
    PLAN_JOURNAL_READ_PG:'fixture',PLAN_JOURNAL_READ_MINIMUM:JSON.stringify({org,site,epoch:baseline,
      revision:'0',generation:randomUUID(),digest:randomBytes(32).toString('hex')})});
  const command:Env={...c.command,...link('writer'),...pilot,...dual,PLAN_RENEW_MODE:'journal-v1',
    PLAN_WRITES_V3_MODE:'active',PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_PIN:batch.pin,
    PLAN_HEAD_BATCH_ORIGIN:batch.origin};
  delete command.PLAN_PRUNE_MODE;
  const reader:Env={...read,...pilot,PLAN_LIVE_READS_V3_MODE:'active'};
  const fence:Env={...link('fence'),PLAN_FENCE_SCOPE:JSON.stringify({org,site,baseline,journal:'independent-v1'})};
  return {...c,command,journal:{reader,fence,origin,pin,cron:'* * * * *'}};
}

it('requires a complete scheduled independent journal and rejects partial or legacy bindings',()=>{
  const ready=journalInputs(),before=structuredClone(ready);
  expect(inspectWebAndroidRelease(ready)).toEqual({configurationReady:true,blocked:[]});
  expect(ready).toEqual(before);
  const deny=(changed:unknown)=>expect(inspectWebAndroidRelease(changed).blocked).toContain('storage');
  deny({...ready,journal:undefined});
  deny({...ready,journal:{...ready.journal,cron:'*/2 * * * *'}});
  for(const name of ['command','reader','fence'] as const){
    const fixture=name==='command'?ready.command:ready.journal[name];
    for(const key of Object.keys(fixture)){
      const c=journalInputs();
      delete (name==='command'?c.command:c.journal[name])[key];
      deny(c);
    }
  }
  for(const key of Object.keys(ready.server.env).filter(k=>/^PLAN_(?:JOURNAL|CHANNEL|STORAGE_DUAL)_/.test(k))){
    const c=journalInputs();
    delete c.server.env[key];
    deny(c);
  }
  for(const patch of [{PLAN_RENEW_MODE:'active'},{PLAN_PRUNE_MODE:'active'},{PLAN_JOURNAL_PROJECT_PG:'fixture'},
    {PLAN_SUBCONTRACTOR_SYNC:'on'},{PLAN_CHANNEL_PIN:randomBytes(32).toString('hex')},
    {PLAN_HEAD_BATCH_ORIGIN:ready.journal.origin},{PLAN_JOURNAL_READ_PG:'fixture'}]){
    deny({...ready,command:{...ready.command,...patch}});
  }
  const legacy=apkInputs();
  legacy.server.env.PLAN_JOURNAL_MODE='independent-v1';
  deny(legacy);
  const changed=journalInputs();
  changed.server.env.PLAN_JOURNAL_READ_MINIMUM=ready.server.env.PLAN_JOURNAL_READ_MINIMUM;
  deny(changed);
});

it('refuses private journal settings in either public build without disclosing their values',()=>{
  for(const [client,prefix] of [['android','EXPO_PUBLIC_'],['web','NEXT_PUBLIC_']] as const){
    for(const key of ['PLAN_JOURNAL_READ_PG','PLAN_CHANNEL_KEY','PLAN_INTENT_PG']){
      const c=journalInputs();
      Object.assign(c[client].env,{[prefix+key]:randomUUID()});
      expect(inspectWebAndroidRelease(c)).toEqual({configurationReady:false,blocked:[client]});
    }
  }
});
