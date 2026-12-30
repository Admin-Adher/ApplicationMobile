import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {nativeReportTarget,sharePlanReport,cleanReportCache,type ReportType} from '../lib/nativePlanReportsV3';

const org='11111111-2222-4333-8444-555555555555',owner='22222222-2222-4333-8444-555555555555';
const site='sample',user={id:owner,role:'conducteur',organizationId:org},flags={org,site,sync:org};
const entry={id:'R',version:7,chantierId:site,title:'private',photoUri:'btmedia://excluded'};
const session={user:{id:owner},access_token:'test-session',expires_at:Math.floor(Date.now()/1000)+3600};
const origin='https://app.example.invalid',endpoint=origin+'/api/generate-pdf';
const cache='file:///cache/',id='33333333-2222-4333-8444-555555555555';
const sample=(csv:boolean)=>csv?'\uFEFF"ID";"Name"\r\n"R";"Sample"':'%PDF-1.6\nTest\n%%EOF';
function bytes(csv=false,headers:Record<string,string>={},url=endpoint){
  const res=new Response(sample(csv),{headers:{'content-type':csv?'text/csv;charset=utf-8':'application/pdf',
    'x-bt-report-until':String(Date.now()+30000),'x-bt-report-rows':'1',...headers}});
  return Object.defineProperty(res,'url',{value:url});
}
function start(type:ReportType='individual_reserve'){
  const api=vi.fn(async(_url:string,_init:RequestInit)=>bytes(type==='csv_reserves'));
  vi.stubGlobal('fetch',api);
  const control=new AbortController();
  const options={
    type,rows:[entry],language:'fr' as const,target:nativeReportTarget(flags,'android',user,site,true,true)!,
    origin,signal:control.signal,current:vi.fn(()=>true),pending:vi.fn((_id:string)=>false),records:()=>[entry],
    session:vi.fn(async()=>session),available:vi.fn(async()=>true),headers:{
      'X-BuildTrack-Client':'android','X-BuildTrack-Client-Version':'1.2.4',
      'X-BuildTrack-Build':'1350','X-BuildTrack-Media-Protocol':'1',
    },cache,randomId:()=>id,encode:async(blob:Blob)=>Buffer.from(await blob.arrayBuffer()).toString('base64'),
    write:vi.fn(async(_uri:string,_body:string)=>{}),share:vi.fn(async(_uri:string,_mime:string)=>{}),
    remove:vi.fn(async(_uri:string)=>{}),
  };
  return {api,control,options};
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

describe('native pilot report selection and delivery',()=>{
  it('keeps legacy clients separate and closes partial rollouts and disallowed roles',()=>{
    expect(nativeReportTarget({},'android',user,site,true,true)).toBeNull();
    expect(nativeReportTarget(flags,'web',user,site,true,true)).toBeNull();
    expect(nativeReportTarget(flags,'ios',{...user,organizationId:owner},'elsewhere',true,true)).toBeNull();
    for(const config of [{sync:org},{media:org},{org,site},{photo:org},{...flags,photoSite:'other'}])
      expect(nativeReportTarget(config,'android',user,site,true,true)?.allowed).toBe(false);
    for(const role of ['super_admin','observateur','sous_traitant','chef_equipe'])
      expect(nativeReportTarget(flags,'ios',{...user,role},site,true,true)?.allowed).toBe(false);
    expect(nativeReportTarget(flags,'ios',{...user,role:'chef_equipe',permissionsOverride:{canExport:true}},site,true,true)?.allowed).toBe(true);
    expect(nativeReportTarget(flags,'ios',{...user,permissionsOverride:{canExport:false}},site,true,true)?.allowed).toBe(false);
    expect(nativeReportTarget(flags,'ios',user,site,false,true)?.allowed).toBe(false);
    expect(nativeReportTarget(flags,'ios',user,site,true,false)?.allowed).toBe(false);
  });

  it.each(['individual_reserve','global_reserves','csv_reserves'] as const)('shares %s once after revalidating and erases the file',async type=>{
    const {api,options:x}=start(type);
    await sharePlanReport(x);
    const [url,init]=api.mock.calls[0];
    expect(url).toBe(endpoint);
    expect(init).toMatchObject({method:'POST',credentials:'omit',cache:'no-store',redirect:'error'});
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-session');
    expect(JSON.parse(String(init.body))).toEqual({reportV3:true,owner,org,site,role:'conducteur',language:'fr',type,selection:[['R',7]]});
    expect(api).toHaveBeenCalledTimes(1);
    expect(x.session).toHaveBeenCalledTimes(3);
    const csv=type==='csv_reserves',uri=cache+'bt-pilot-report-'+id+(csv?'.csv':'.pdf');
    expect(x.write).toHaveBeenCalledWith(uri,Buffer.from(sample(csv)).toString('base64'));
    expect(x.share).toHaveBeenCalledExactlyOnceWith(uri,csv?'text/csv':'application/pdf');
    expect(x.remove).toHaveBeenCalledExactlyOnceWith(uri);
    expect(x.share.mock.invocationCallOrder[0]).toBeLessThan(x.remove.mock.invocationCallOrder[0]);
  });

  it('never sends a pending edit, wrong site, archive, deleted row, expired login or incomplete selection',async()=>{
    for(const patch of [{version:0},{version:6},{deletedAt:'removed'},{archivedAt:'archived'},{chantierId:'other'}]){
      const {api,options}=start();
      await expect(sharePlanReport({...options,rows:[{...entry,...patch}]})).rejects.toThrow();
      expect(api).not.toHaveBeenCalled();
    }
    const {api,options:x}=start('global_reserves');
    for(const patch of [{rows:[entry,entry]},{pending:()=>true},{cache:null},{origin:'http://app.example.invalid'},
      {session:async()=>({...session,expires_at:0})},{session:async()=>({...session,user:{id:owner,is_anonymous:true}})},
      {headers:{...x.headers,'X-BuildTrack-Build':'0'}},{session:async()=>null}]){
      await expect(sharePlanReport({...x,...patch})).rejects.toThrow();
    }
    expect(api).not.toHaveBeenCalled();
  });

  it('refuses redirects, wrong MIME, incomplete files or expired grants without writing or printing',async()=>{
    for(const response of [new Response(null,{status:403}),bytes(false,{},origin+'/other'),bytes(true),
      bytes(false,{'x-bt-report-rows':'2'}),bytes(false,{'content-length':'5000000'}),
      bytes(false,{'x-bt-report-until':'1000'})]){
      const {api,options:x}=start();api.mockResolvedValueOnce(response);
      await expect(sharePlanReport(x)).rejects.toThrow();
      expect(x.write).not.toHaveBeenCalled();
      expect(x.share).not.toHaveBeenCalled();
    }
  });

  it('erases partial files after write errors, cancelled sharing, changed sessions, revocation and account switches',async()=>{
    for(const action of ['write','cancel','login','revoke','abort','version']){
      const {options:x,control}=start();
      x.write.mockImplementation(async()=>{
        if(action==='write')throw Error('disk');
        if(action==='login')x.session.mockResolvedValue({...session,access_token:'new'});
        if(action==='revoke')x.current.mockReturnValue(false);
        if(action==='version')x.records=()=>[{...entry,version:8}];
        if(action==='abort')control.abort();
      });
      if(action==='cancel')x.share.mockRejectedValueOnce(Error('cancelled'));
      await expect(sharePlanReport(x)).rejects.toThrow();
      expect(x.remove).toHaveBeenCalledWith(x.write.mock.calls[0][0]);
      expect(x.share).toHaveBeenCalledTimes(action==='cancel'?1:0);
    }
  });

  it('cleans abandoned files only, and expires a live export even when the chooser has not closed',async()=>{
    vi.useFakeTimers();
    const {options:x}=start();
    const live='bt-pilot-report-'+id+'.pdf',stale='bt-pilot-report-'+owner+'.csv';
    const list=async()=>[live,stale,'../../'+stale,'photo.jpg','report.pdf','other-file.pdf'];
    x.share.mockImplementation(async()=>{
      await cleanReportCache(cache,list,x.remove);
      expect(x.remove).toHaveBeenCalledExactlyOnceWith(cache+stale);
      await vi.advanceTimersByTimeAsync(30001);
      expect(x.remove).toHaveBeenCalledWith(cache+live);
    });
    await sharePlanReport(x);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the existing three screen handlers connected and prevents legacy media fallbacks',()=>{
    const read=(name:string)=>readFileSync(resolve(import.meta.dirname,'..',name),'utf8');
    for(const name of ['app/(tabs)/plans.tsx','app/(tabs)/reserves.tsx']){
      const screen=read(name);
      expect(screen).toContain("reports.share('global_reserves', rows)");
      expect(screen).toContain('shareListOnly={reports.pilot}');
      expect(screen).toContain('action !== \'share\'');
      expect(screen).toContain('!reports.legacy()');
    }
    const detail=read('app/reserve/[id].tsx');
    expect(detail).toContain("reports.share('individual_reserve', [storedReserve])");
    expect(read('app/(tabs)/reserves.tsx')).toContain("reports.share('csv_reserves', exportBase)");
    expect(read('components/ReportPicker.tsx')).toContain("props.shareListOnly && action !== 'share'");
  });
});

// Simulate Expo subscriptions and the file API while exercising the hook,
// live session checks, transport, explicit user handoff and teardown together.
const sdk=vi.hoisted(()=>({
  write:vi.fn(async()=>{}),share:vi.fn(async()=>{}),erase:vi.fn(async()=>{}),read:vi.fn(async()=>[]),
  remove:vi.fn(),unsubscribe:vi.fn(),onState:(_state:string)=>{},onAuth:(_event:string)=>{},blur:()=>{},
}));
vi.mock('react',()=>({useRef:(current:unknown)=>({current}),useCallback:(fn:unknown)=>fn,
  useLayoutEffect:(fn:()=>void)=>fn()}));
vi.mock('expo-router',()=>({useFocusEffect:(focus:()=>()=>void)=>{sdk.blur=focus();}}));
vi.mock('react-native',()=>({Platform:{OS:'android'},AppState:{currentState:'active',
  addEventListener:(_event:string,fn:typeof sdk.onState)=>{sdk.onState=fn;return {remove:sdk.remove};}}}));
vi.mock('expo-crypto',()=>({randomUUID:()=>id}));
vi.mock('expo-file-system/legacy',()=>({cacheDirectory:'file:///cache/',EncodingType:{Base64:'base64'},
  writeAsStringAsync:sdk.write,deleteAsync:sdk.erase,readDirectoryAsync:sdk.read}));
vi.mock('expo-sharing',()=>({isAvailableAsync:async()=>true,shareAsync:sdk.share}));
vi.mock('../context/AuthContext',()=>({useAuth:()=>({user,permissions:{canExport:true},isSessionValidationPending:false})}));
vi.mock('../context/NetworkContext',()=>({useNetwork:()=>({queue:[],isOnline:true})}));
vi.mock('../lib/supabase',()=>({supabase:{auth:{
  getSession:async()=>({data:{session}}),
  onAuthStateChange:(fn:typeof sdk.onAuth)=>{sdk.onAuth=fn;return {data:{subscription:{unsubscribe:sdk.unsubscribe}}};},
}}}));
vi.mock('../lib/nativePlanCommandsV3',()=>({planCommandPending:()=>false}));
vi.mock('../lib/apiBase',()=>({canonicalApiBaseUrl:()=>origin}));
vi.mock('../lib/clientVersion',()=>({privateMediaClientHeaders:()=>({
  'X-BuildTrack-Client':'android','X-BuildTrack-Client-Version':'1.2.4',
  'X-BuildTrack-Build':'1350','X-BuildTrack-Media-Protocol':'1',
})}));

it('honors navigation, app state and Auth changes before the Expo chooser, with no legacy file I/O',async()=>{
  const {useNativePlanReportsV3}=await import('../lib/useNativePlanReportsV3');
  vi.stubGlobal('FileReader',class {
    result='';onload=()=>{};
    async readAsDataURL(blob:Blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');
      this.onload();
    }
  });
  const api=vi.fn(async()=>bytes());
  vi.stubGlobal('fetch',api);
  try{
    for(const flag of ['REPORT_V3_ORG','REPORT_V3_SITE','SYNC_V3_ORG','WRITES_V3_ORG','MEDIA_V3_ORG',
      'MEDIA_V3_SITE','PHOTO_V3_ORG','PHOTO_V3_SITE'])vi.stubEnv('EXPO_PUBLIC_PLAN_'+flag,'');
    const before=useNativePlanReportsV3(site,[entry],'fr');
    expect(before.legacy()).toBe(true);
    expect(before.pilot).toBe(false);
    expect(sdk.read).not.toHaveBeenCalled();
    await expect(before.share('individual_reserve',[entry])).rejects.toThrow();
    expect(api).not.toHaveBeenCalled();
    vi.stubEnv('EXPO_PUBLIC_PLAN_REPORT_V3_ORG',org);
    vi.stubEnv('EXPO_PUBLIC_PLAN_REPORT_V3_SITE',site);
    vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG',org);
    for(const interrupt of [()=>sdk.blur(),()=>sdk.onState('background'),()=>sdk.onAuth('SIGNED_OUT')]){
      const hook=useNativePlanReportsV3(site,[entry],'fr');
      expect(hook.legacy()).toBe(false);
      sdk.write.mockImplementationOnce(async()=>interrupt());
      await expect(hook.share('individual_reserve',[entry])).rejects.toThrow();
      expect(sdk.share).not.toHaveBeenCalled();
      expect(sdk.erase).toHaveBeenCalledWith(cache+'bt-pilot-report-'+id+'.pdf',{idempotent:true});
    }
    const hook=useNativePlanReportsV3(site,[entry],'fr');
    sdk.share.mockImplementationOnce(async()=>sdk.onState('background'));
    await hook.share('individual_reserve',[entry]);
    expect(sdk.share).toHaveBeenCalledExactlyOnceWith(cache+'bt-pilot-report-'+id+'.pdf',{mimeType:'application/pdf',UTI:'com.adobe.pdf'});
    expect(sdk.remove).toHaveBeenCalledTimes(4);
    expect(sdk.unsubscribe).toHaveBeenCalledTimes(4);
  }finally{vi.unstubAllEnvs();}
});
