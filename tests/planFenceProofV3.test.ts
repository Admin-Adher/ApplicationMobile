import {randomBytes,randomUUID} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {POST} from '../vercel-app/app/api/cron/plan-fence-proof/route';
import {fenceObservation} from '../cloudflare/plan-fence-epoch-v3.mjs';

const mocks=vi.hoisted(()=>({service:vi.fn(),rpc:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:mocks.service}));
const target={org:randomUUID(),site:'demo',baseline:randomUUID()};
const epoch=randomUUID()+'/128';
const env={PLAN_FENCE_MODE:'epoch-v1',PLAN_FENCE_SECRET:randomBytes(32).toString('hex'),
  PLAN_FENCE_ORIGIN:'https://buildtrack-mobile.vercel.app'};
const read=()=>fenceObservation(env,target);
let messages:Request[];
beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubEnv('PLAN_FENCE_MODE',env.PLAN_FENCE_MODE);
  vi.stubEnv('PLAN_FENCE_TARGET',JSON.stringify(target));
  vi.stubEnv('PLAN_FENCE_SECRET',env.PLAN_FENCE_SECRET);
  messages=[];
  vi.stubGlobal('fetch',async (url:string,init:RequestInit)=>{
    const req=new Request(url,init);
    messages.push(req.clone());
    return POST(req);
  });
  mocks.service.mockReturnValue({rpc:mocks.rpc});
  mocks.rpc.mockImplementation(async (_name:string,q:{p_challenge:string})=>
    ({data:{challenge:q.p_challenge,epoch,observed:Date.now()},error:null}));
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers();});

it('binds the signed receipt to this probe of the configured primary without disclosing a site',async()=>{
  expect(await read()).toBe(epoch);
  expect(messages).toHaveLength(1);
  const request=messages[0],challenge=request.headers.get('x-fence-challenge');
  expect(challenge).toMatch(/^[a-f0-9]{32}$/);
  expect(request.body).toBeNull();
  expect(mocks.rpc).toHaveBeenCalledWith('server_plan_fence_probe_v3',{p_org:target.org,
    p_site:target.site,p_baseline:target.baseline,p_challenge:challenge});
  const response=await POST(request.clone());
  expect(response.status).toBe(204);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(response.body).toBeNull();
  expect(JSON.stringify([...request.headers,...response.headers])).not.toContain(target.org);
  vi.stubGlobal('fetch',async()=>response);
  await expect(read()).rejects.toThrow('PLAN_FENCE_CLOSED');
});

it('does not open a client when unconfigured, unsigned, modified, expired or addressed to another site',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  await read();
  mocks.service.mockClear();
  const valid=messages[0];
  for(const init of [{method:'GET'},{body:'x'},{headers:{}},{headers:{...Object.fromEntries(valid.headers),'x-fence-at':'0'}}]){
    expect((await POST(new Request(valid.clone(),init))).status).toBe(403);
  }
  await expect(fenceObservation(env,{...target,site:'other'})).rejects.toThrow('PLAN_FENCE_CLOSED');
  vi.setSystemTime(Date.now()+3000);
  expect((await POST(valid.clone())).status).toBe(403);
  vi.stubEnv('PLAN_FENCE_MODE','off');
  expect((await POST(valid.clone())).status).toBe(404);
  vi.stubEnv('PLAN_FENCE_MODE','epoch-v1');
  vi.stubEnv('PLAN_WAKEUP_SECRET',env.PLAN_FENCE_SECRET);
  expect((await POST(valid.clone())).status).toBe(404);
  expect(mocks.service).not.toHaveBeenCalled();
});
it('refuses incomplete database checks, stale times and injected fields',async()=>{
  for(const drift of [{epoch:0},{epoch:randomUUID()+'/0'},{challenge:'wrong'},{observed:Date.now()-4000},{role:'admin'}]){
    mocks.rpc.mockImplementationOnce(async (_:string,q:{p_challenge:string})=>
      ({data:{challenge:q.p_challenge,epoch,observed:Date.now(),...drift}}));
    await expect(read()).rejects.toThrow('PLAN_FENCE_CLOSED');
  }
  mocks.rpc.mockResolvedValueOnce({data:null,error:new Error('private error')});
  await expect(read()).rejects.toThrow('PLAN_FENCE_CLOSED');
  expect(mocks.rpc).toHaveBeenCalledTimes(6);
});
