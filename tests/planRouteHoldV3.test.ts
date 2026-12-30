import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {POST} from '../vercel-app/app/api/cron/plan-route-hold/route';

const mocks=vi.hoisted(()=>({service:vi.fn(),rpc:vi.fn(),fetch:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:mocks.service}));

const nonce=()=>randomBytes(16).toString('hex');
const secret=()=>randomBytes(32).toString('hex');
const jobs=['legacy-routes','live-readers-only'];
const credentials=['READER','SYNC','PHOTO','MEDIA'];
const origin='https://buildtrack-mobile.vercel.app';
const reader='https://reader.example.workers.dev',command='https://writer.example.workers.dev';
const pin=(name:string)=>({name,version:randomUUID()});
const inv={account:nonce(),database:randomUUID(),reader:pin('reader'),command:pin('writer'),fence:pin('fence'),private:[]};
const pilot={org:randomUUID(),site:'pilot',baseline:randomUUID(),reader,command,
  adapters:Object.fromEntries(jobs.map(resource=>[resource,randomUUID()]))};
const root={PLAN_ROUTE_HOLD_MODE:'locked-v1',PLAN_ROUTE_HOLD_SCOPE:JSON.stringify(pilot),
  PLAN_ROUTE_HOLD_ORIGIN:origin,PLAN_ROUTE_COMMIT:randomBytes(20).toString('hex')};
const legacy=secret(),live=secret();
const keys=Object.fromEntries(credentials.map(k=>[k,secret()]));
const epoch=randomUUID(),installation=randomUUID();
const take=(resource:string)=>({org:pilot.org,site:pilot.site,domain:'ingress',resource,
  adapter:pilot.adapters[resource],installation,challenge:nonce()});
const inspect=(resource:string)=>({...take(resource),epoch,baseline:pilot.baseline,hold:randomUUID()});
const journalRoutes={PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_SYNC_MODE:'complete-v1',
  PLAN_JOURNAL_PHOTO_MODE:'eu-v1',PLAN_PDF_EU_MODE:'inventory-v1'};
const minimum={org:pilot.org,site:pilot.site,epoch:pilot.baseline,generation:randomUUID(),revision:'0',digest:secret()};
const channelOrigin='https://controller-test-only.vercel.app';
const serverEnv={PLAN_CHANNEL_ROLE:'ingress',PLAN_CHANNEL_ORIGIN:channelOrigin,
  PLAN_CHANNEL_PIN:createHash('sha256').update(channelOrigin).digest('hex'),
  PLAN_CHANNEL_KEY:secret(),PLAN_CHANNEL_PROTECTION:nonce(),PLAN_STORAGE_DUAL_MODE:'eu-v1',PLAN_STORAGE_DUAL_PIN:secret(),
  ...root,...journalRoutes,PLAN_JOURNAL_MODE:'independent-v1',PLAN_JOURNAL_READ_PG:'fixture',
  PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(minimum),PLAN_NOTICE_V3_LEGACY:'fenced',PLAN_ROUTE_CONTROL_TOKEN:secret(),PLAN_ROUTE_INVENTORY:JSON.stringify(inv),PLAN_ROUTE_LIVE_SECRET:live,PLAN_ROUTE_LEGACY_SECRET:legacy,
  VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:root.PLAN_ROUTE_COMMIT,PLAN_READER_V3_ORG:pilot.org,
  PLAN_READER_V3_SITE:pilot.site,BUILDTRACK_PLAN_COMMAND_ORIGIN:command,BUILDTRACK_PLAN_COMMAND_SECRET:secret(),
  BUILDTRACK_PLAN_LIVE_READER_ORIGIN:reader,PLAN_REPORT_V3_NATIVE_MODE:'active',
  ...Object.fromEntries(['WRITES','READER','SYNC','REPORT','MEDIA','PHOTO','WEB_MEDIA','LIVE_READS']
    .map(k=>['PLAN_'+k+'_V3_MODE','active'])),
  ...Object.fromEntries(credentials.flatMap(k=>[['BUILDTRACK_PLAN_'+k+'_ORIGIN',reader],['BUILDTRACK_PLAN_'+k+'_SECRET',keys[k]]]))};

type Intercept=(path:string,data:any)=>void;
async function setup(resource:string,intercept:Intercept=()=>{},change?:(req:Request)=>Request|Response,extra=0){
  const moduleName='../cloudflare/plan-exclusion-routes-v3.mjs';
  const protocol='../cloudflare/plan-exclusion-routes-v3.protocol.mjs';
  const {createRouteDriver}=await import(moduleName);
  const {readerProof}=await import(protocol);
  const versions=[inv.reader,inv.command,inv.fence,pin('preview'),...Array.from({length:extra},(_,i)=>pin('other-'+i))];
  const workers=versions.map((p,i)=>({name:p.name,id:nonce(),references:{domains:[]},
    subdomain:{enabled:i<2,previews_enabled:false,url:'https://'+p.name+'.example.workers.dev'}}));
  const liveReader:any={...journalRoutes,PLAN_ROUTE_VERSION:{id:inv.reader.version},PLAN_LIVE_READS_V3_MODE:'active',PLAN_ROUTE_PROBE_MODE:'locked-v1',
    PLAN_ACCOUNT_MODE:'projection-v1',PLAN_FENCE:{verifyFence:vi.fn()},PLAN_DB:{withSession:vi.fn()},
    PLAN_ACCOUNTS:{connectionString:'postgresql://test.invalid/db'},PLAN_AUTH_ISSUER:'https://test.invalid/auth/v1',
    PLAN_COMMAND_PILOT:JSON.stringify({...pilot,admissions:[{}],issuer:'https://test.invalid/auth/v1'}),
    ...Object.fromEntries(credentials.map(k=>['PLAN_'+k+'_SECRET',keys[k]]))};
  const guard:any={...root,PLAN_ROUTE_HOLD_RESOURCE:resource,...(resource===jobs[0]?{PLAN_ROUTE_LEGACY_SECRET:legacy}:{
    PLAN_ROUTE_LIVE_SECRET:live,
    PLAN_ROUTE_LIVE:{proveReaders:(r:any)=>({version:inv.reader.version,proof:readerProof(liveReader,r)})}})};
  const send=vi.fn(async(target:string,init:RequestInit)=>{
    if(target===origin+'/api/cron/plan-route-hold'){
      const req=new Request(target,init);
      const dispatch=change?change(req):req;
      return dispatch instanceof Response?dispatch:POST(dispatch);
    }
    throw Error('unexpected Worker request');
  });
  const control=vi.fn(async(target:string,init:RequestInit)=>{
    const base='https://api.cloudflare.com/client/v4/accounts/'+inv.account;
    if(!target.startsWith(base+'/'))throw Error('wrong origin');
    const path=target.slice(base.length).split('?')[0];
    if(init.method!=='GET'||new Headers(init.headers).get('authorization')!=='Bearer '+serverEnv.PLAN_ROUTE_CONTROL_TOKEN)
      throw Error('wrong control plane method or credential');
    const pages=path==='/pages/projects';
    if(pages&&!target.endsWith('?page=1&per_page=10'))throw Error('wrong page size');
    const paged=(result:any[])=>({result,result_info:{page:1,per_page:pages?10:100,
      ...(pages?{total_pages:0}:{}),total_count:result.length,count:result.length}});
    const inventory=()=>{
      if(path==='/workers/workers')return paged(workers);
      if(path==='/workers/scripts')return {result:workers.map(w=>({id:w.name}))};
      if(path==='/pages/projects'||path.endsWith('/previews'))return paged([]);
      if(path==='/workers/dispatch/namespaces')return {result:[]};
      const index=workers.findIndex(w=>path.includes('/'+w.id+'/')||path.includes('/'+w.name+'/'));
      const role=versions[index];
      if(path.endsWith('/deployments'))return {result:{deployments:[{versions:[{version_id:role.version,percentage:100}]}]}};
      if(role&&path.endsWith('/versions/'+role.version))return {result:{id:role.version,resources:{bindings:[]}}};
      if(!path.endsWith('/versions'))throw Error('unknown');
      const bindings:any[]=[{name:'PLAN_DB',type:'d1',database_id:index>=3?randomUUID():inv.database}];
      if(index<2)bindings.push({name:'PLAN_FENCE',type:'service',service:inv.fence.name});
      if(!index)bindings.push({name:'PLAN_ROUTE_VERSION',type:'version_metadata'},...credentials.map(k=>({name:'PLAN_'+k+'_SECRET',type:'secret_text'})));
      return paged([{id:role.version,bindings,env:Object.fromEntries(bindings.map(b=>[b.name,{...b}]))}]);
    };
    const envelope={success:true,errors:[],...inventory()};
    intercept(path,envelope);
    return Response.json(envelope,{status:(envelope as any).status??200});
  });
  vi.stubGlobal('fetch',control);
  return {driver:createRouteDriver(guard,send),guard,send,liveReader,control};
}
beforeEach(()=>{
  vi.resetAllMocks();vi.stubGlobal('fetch',mocks.fetch);
  for(const [k,v] of Object.entries(serverEnv))vi.stubEnv(k,v);
  mocks.service.mockReturnValue({rpc:mocks.rpc});
  mocks.rpc.mockImplementation(async(_name,{p_challenge,p_installation,p_resource})=>({
    data:{epoch,challenge:p_challenge,installation:p_installation,resource:p_resource},error:null}));
});
afterEach(()=>{
  expect(mocks.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();
});

it.each(jobs)('checks the current primary epoch on every %s call without exposing an application request',async resource=>{
  const {driver,send,control}=await setup(resource);
  const a=take(resource),q=inspect(resource),cmd={...take(resource),request:randomUUID(),token:nonce(),epoch};
  expect(await driver.takeOwnership(a)).toEqual({...a,epoch,inFlight:0});
  expect(await driver.inspectOwnership(q)).toEqual({...q,inFlight:0});
  expect(await driver.execute(cmd,'no transmission')).toEqual({...cmd,outcome:'declined',expires:null});
  expect(await driver.resolve(cmd)).toEqual({...cmd,outcome:'declined',expires:null});
  expect(mocks.rpc).toHaveBeenCalledTimes(4);
  expect(mocks.rpc.mock.calls.map(x=>x[1].p_epoch)).toEqual([null,epoch,epoch,epoch]);
  expect(send).toHaveBeenCalledTimes(4);
  expect(control.mock.calls.filter(([url])=>url.includes('/workers/workers?'))).toHaveLength(resource===jobs[0]?0:4);
  for(const [url,opts] of [...send.mock.calls,...control.mock.calls]){
    expect(opts).toMatchObject({redirect:url.startsWith(origin+'/')?'manual':'error',cache:'no-store',credentials:'omit'});
    expect(opts.body).toBeUndefined();
    const h=new Headers(opts.headers);
    if(url.startsWith(origin+'/'))expect(h.has('authorization')).toBe(false);
    else expect(h.get('authorization')).toBe('Bearer '+serverEnv.PLAN_ROUTE_CONTROL_TOKEN);
    for(const value of [cmd.token,'no transmission',legacy,live,pilot.org,...Object.values(keys)])
      expect(JSON.stringify([...h])).not.toContain(value);
  }
});

it('refuses stale, mixed or unsigned replies and never falls back to another origin',async()=>{
  for(const change of [
    (r:Request)=>new Request(r,{body:'unexpected'}),
    (r:Request)=>new Request(r.url+'?fallback=1',{headers:r.headers,method:'POST'}),
    (r:Request)=>{r.headers.set('x-route-resource',jobs[1]);return r;},
    (r:Request)=>{r.headers.set('x-route-time',String(Date.now()-11000));return r;},
    ()=>new Response(null,{status:204,headers:{'x-route-epoch':epoch}}),
  ]){
    const {driver}=await setup(jobs[0],undefined,change);
    await expect(driver.takeOwnership(take(jobs[0]))).rejects.toThrow('PLAN_ROUTE_CLOSED');
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
  const {guard,driver,send}=await setup(jobs[0]);
  guard.PLAN_ROUTE_HOLD_ORIGIN='https://alternate.invalid';
  await expect(driver.inspectOwnership(inspect(jobs[0]))).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it('rejects altered SQL results, stale challenge, account, pilot and publication changes',async()=>{
  const {driver,guard}=await setup(jobs[0]);
  for(const bad of [{error:{}},{error:null,data:{installation,epoch,challenge:nonce(),resource:jobs[0]}}]){
    mocks.rpc.mockResolvedValueOnce(bad);
    await expect(driver.takeOwnership(take(jobs[0]))).rejects.toThrow();
  }
  await expect(driver.inspectOwnership({...inspect(jobs[0]),epoch:randomUUID()})).rejects.toThrow();
  for(const change of [{resource:jobs[1]},{org:randomUUID()},{hold:null},{baseline:randomUUID()},{extra:true}]){
    await expect(driver.inspectOwnership({...inspect(jobs[0]),...change})).rejects.toThrow();
  }
  guard.PLAN_ROUTE_HOLD_MODE=undefined;
  await expect(driver.takeOwnership(take(jobs[0]))).rejects.toThrow();
  expect(mocks.rpc).toHaveBeenCalledTimes(3);
});

it('requires all five live reader paths, matching service keys, deployment and production scope',async()=>{
  const {driver,liveReader}=await setup(jobs[1]);
  for(const change of ['PLAN_REPORT_V3_MODE','PLAN_REPORT_V3_NATIVE_MODE','PLAN_WEB_MEDIA_V3_MODE','PLAN_LIVE_READS_V3_MODE',
    'PLAN_READER_V3_SITE','PLAN_READER_V3_ORG','BUILDTRACK_PLAN_PHOTO_ORIGIN','VERCEL_GIT_COMMIT_SHA','VERCEL_ENV']){
    const initial=process.env[change];vi.stubEnv(change,'changed');
    await expect(driver.takeOwnership(take(jobs[1]))).rejects.toThrow();
    vi.stubEnv(change,initial);
  }
  for(const key of credentials){
    liveReader['PLAN_'+key+'_SECRET']=secret();
    await expect(driver.takeOwnership(take(jobs[1]))).rejects.toThrow();
    liveReader['PLAN_'+key+'_SECRET']=keys[key];
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('queries authoritative bindings and rejects alternate readers, incomplete inventory, preview and split deployments',async()=>{
  for(const alter of [
    (p:string,r:any)=>{if(p==='/workers/workers')r.result_info.total_count++;},
    (p:string,r:any)=>{if(p==='/workers/workers')r.result[0].subdomain.previews_enabled=true;},
    (p:string,r:any)=>{if(p==='/workers/dispatch/namespaces')r.result.push({});},
    (p:string,r:any)=>{if(p.endsWith('/previews'))r.result.push({});},
    (p:string,r:any)=>{if(p.endsWith('/versions'))delete r.result[0].env;},
    (p:string,r:any)=>{if(p.endsWith('/versions'))r.result[0].bindings=r.result[0].bindings.filter((b:any)=>b.name!=='PLAN_ROUTE_VERSION');},
    (p:string,r:any)=>{if(p.endsWith('/versions'))r.result[0].bindings[0].database_id=inv.database;},
    (p:string,r:any)=>{if(p.endsWith('/versions'))r.result[0].bindings[0].database_id=randomUUID();},
    (p:string,r:any)=>{if(p.endsWith('/versions'))r.result[0].bindings=r.result[0].bindings.filter((b:any)=>b.name!=='PLAN_MEDIA_SECRET');},
    (p:string,r:any)=>{if(p.endsWith('/deployments'))r.result.deployments[0].versions[0].percentage=50;},
    (p:string,r:any)=>{if(p.endsWith('/deployments'))r.result.deployments[0].versions[0].version_id=randomUUID();},
    (p:string,r:any)=>{if(p==='/workers/scripts')r.success=false;},
  ]){
    const {driver}=await setup(jobs[1],alter);
    await expect(driver.inspectOwnership(inspect(jobs[1]))).rejects.toThrow();
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('bounds control-plane requests on Vercel and checks missing binding arrays independently',async()=>{
  const {driver,send,control}=await setup(jobs[1],(path,r)=>{
    if(path.endsWith('/versions')&&r.result[0].bindings[0].database_id!==inv.database){
      delete r.result[0].bindings;
      delete r.result[0].env;
    }
  },undefined,20);
  await expect(driver.takeOwnership(take(jobs[1]))).resolves.toMatchObject({epoch,inFlight:0});
  expect(send).toHaveBeenCalledTimes(1);
  expect(control).toHaveBeenCalledTimes(4+24*2+3+21);
  const large=await setup(jobs[1],undefined,undefined,50);
  await expect(large.driver.takeOwnership(take(jobs[1]))).rejects.toThrow();
  expect(large.control).toHaveBeenCalledTimes(4);
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});

it('refuses inaccessible namespaces, unknown versions and unsigned inventory requests before SQL',async()=>{
  for(const status of [403,429,503]){
    const {driver,control}=await setup(jobs[1],(path,r)=>{
      if(path==='/workers/dispatch/namespaces')r.status=status;
    });
    await expect(driver.takeOwnership(take(jobs[1]))).rejects.toThrow();
    expect(control).toHaveBeenCalledTimes(4);
  }
  const {driver,liveReader,control}=await setup(jobs[1]);
  liveReader.PLAN_ROUTE_VERSION.id=randomUUID();
  await expect(driver.takeOwnership(take(jobs[1]))).rejects.toThrow();
  expect(control).not.toHaveBeenCalled();
  const tampered=await setup(jobs[1],undefined,r=>{r.headers.set('x-route-version',randomUUID());return r;});
  await expect(tampered.driver.inspectOwnership(inspect(jobs[1]))).rejects.toThrow();
  expect(tampered.control).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('never accepts a redirected receipt with an otherwise valid route proof',async()=>{
  for(const kind of ['status','location','url','redirected']){
    const {driver,send}=await setup(jobs[0]);
    send.mockImplementationOnce(async(target,init)=>{
      const good=await POST(new Request(target,init));
      const reply=new Response(null,{status:kind==='status'?307:204,headers:good.headers});
      if(kind==='location')reply.headers.set('location','https://other.invalid');
      if(kind==='url')Object.defineProperty(reply,'url',{value:'https://other.invalid'});
      if(kind==='redirected')Object.defineProperty(reply,'redirected',{value:true});
      return reply;
    });
    await expect(driver.takeOwnership(take(jobs[0]))).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  }
});

it('cannot close either old route with a mismatched journal scope, duplicate sender or partial EU reader',async()=>{
  for(const name of jobs){
    const {driver,liveReader}=await setup(name);
    for(const env of [{PLAN_JOURNAL_MODE:'off'},{PLAN_JOURNAL_PROJECT_PG:'extra'},{PLAN_SUBCONTRACTOR_SYNC:'enabled'},
      {PLAN_JOURNAL_READ_MINIMUM:JSON.stringify({...minimum,epoch:randomUUID()})},
      {PLAN_NOTICE_V3_LEGACY:'guarded'},{PLAN_JOURNAL_READ_PG:''},
      {PLAN_STORAGE_DUAL_MODE:'off'},{PLAN_STORAGE_DUAL_PIN:''},{PLAN_CHANNEL_ROLE:'writer'},
      {PLAN_CHANNEL_PIN:secret()},{PLAN_CHANNEL_KEY:serverEnv.BUILDTRACK_PLAN_COMMAND_SECRET},{PLAN_CHANNEL_PROTECTION:''},
      ...Object.keys(journalRoutes).map(k=>({[k]:'off'}))]){
      const key=Object.keys(env)[0],previous=process.env[key];
      vi.stubEnv(key,String(Object.values(env)[0]));
      await expect(driver.takeOwnership(take(name))).rejects.toThrow();
      vi.stubEnv(key,previous);
    }
    if(name===jobs[1])for(const field of Object.keys(journalRoutes)){
      const old=liveReader[field];
      liveReader[field]='off';
      await expect(driver.takeOwnership(take(name))).rejects.toThrow();
      liveReader[field]=old;
    }
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
});
