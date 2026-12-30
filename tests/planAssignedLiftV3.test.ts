import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,it,vi} from 'vitest';

const auth=vi.hoisted(()=>vi.fn());
const rate=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:auth}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:rate}));
vi.mock('@/lib/plan-command-v3',()=>import('../vercel-app/lib/plan-command-v3'));
const file=(path:string)=>pathToFileURL(resolve(import.meta.dirname,'..',path)).href;
const cleanup:Array<()=>void>=[];
const origin='https://commands.fixture.workers.dev',live='https://live.fixture.workers.dev';

afterEach(()=>{
  while(cleanup.length)cleanup.pop()!();
  vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();
});

async function setup(client='web'){
  const send=vi.fn<typeof fetch>();
  vi.stubGlobal('fetch',send);
  const {createPlanCommandHandler}=await import(file('cloudflare/plan-command-v3.mjs'));
  const {actor,org,site,setup:fixture,commandSecret}=await import(file('cloudflare/plan-assigned-lift-fixture.mjs'));
  const x=await fixture({after:(fn:()=>void)=>cleanup.push(fn)});
  const {token,input}=x;
  const worker=createPlanCommandHandler(x.options);
  const settings={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_WRITES_V3_MODE:'active',
    PLAN_SUBCONTRACTOR_LIFTS:'assigned-text-v1',PLAN_LIVE_READS_V3_MODE:'active',
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_COMMAND_ORIGIN:origin,
    BUILDTRACK_PLAN_LIVE_READER_ORIGIN:live,BUILDTRACK_PLAN_SYNC_ORIGIN:live,
    BUILDTRACK_PLAN_COMMAND_SECRET:commandSecret,BUILDTRACK_PLAN_READER_SECRET:'17'.repeat(32),
    BUILDTRACK_PLAN_SYNC_SECRET:'18'.repeat(32)};
  for(const [key,value] of Object.entries(settings))vi.stubEnv(key,value);
  auth.mockResolvedValue({token,authUser:{id:actor,is_anonymous:false}});
  rate.mockReturnValue({allowed:true});
  send.mockImplementation(async(url,init)=>worker(new Request(url,init)));
  const {POST}=await import(file('vercel-app/app/api/plan-command/assigned-lift/route.ts'));
  async function post(body=JSON.stringify(input),platform=client):Promise<Response>{
    const req=new Request('https://app.invalid/api/plan-command/assigned-lift',{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json','x-buildtrack-client':platform,
        'x-buildtrack-media-protocol':'3',...(platform==='android'?{'x-buildtrack-build':'2026'}:{})},body});
    return POST(req);
  }
  return {...x,post,send,actor,settings,worker};
}

for(const client of ['web','android'])it('authenticates, signs and redacts the assigned lift for '+client,async()=>{
  const x=await setup(client);
  const response=await x.post();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(await response.json(),{refresh:'published',result:{reserve_id:'pin',status:'ok',version:3}});
  assert.equal(x.send.mock.calls.length,1);
  assert.equal(x.send.mock.calls[0][0],origin+'/private/plan-v3/assigned-lift');
  assert.equal(x.events(),1);
  assert.equal(x.latest().comments[0].authorId,x.actor);
  assert.equal(x.latest().status,'verification');
});

it('rejects disabled live sync, forged scopes, ambiguous keys, media and stale or anonymous callers before dispatch',async()=>{
  const x=await setup(),wire=JSON.stringify(x.input);
  for(const key of ['PLAN_SUBCONTRACTOR_LIFTS','PLAN_READER_V3_MODE','PLAN_SYNC_V3_MODE','PLAN_WRITES_V3_MODE',
    'PLAN_LIVE_READS_V3_MODE','BUILDTRACK_PLAN_LIVE_READER_ORIGIN','BUILDTRACK_PLAN_SYNC_ORIGIN'] as const){
    vi.stubEnv(key,undefined);
    assert.equal((await x.post()).status,503);
    vi.stubEnv(key,x.settings[key]);
  }
  for(const fields of [{plan:'other'},{reserve:'*'},{site:'other'},{company:'other'},{photo:'b'},
    {actor:x.actor},{fromStatus:'closed'},{reason:''},{reason:'x'.repeat(500)},{baseVersion:0}])
    assert.equal((await x.post(JSON.stringify({...x.input,...fields}))).status,400);
  assert.equal((await x.post(wire.replace('{','{"reserve":"other",'))).status,400);
  assert.equal((await x.post(wire,'ios')).status,426);
  assert.equal(auth.mock.calls.length,0);
  auth.mockResolvedValueOnce(null);
  assert.equal((await x.post()).status,401);
  auth.mockResolvedValueOnce({token:x.token,authUser:{id:x.actor,is_anonymous:true}});
  assert.equal((await x.post()).status,403);
  rate.mockReturnValueOnce({allowed:false});
  assert.equal((await x.post()).status,429);
  assert.equal(x.send.mock.calls.length,0);
  assert.equal(x.events(),0);
});

it('never retries a lost reply and cannot turn the receipt into another user’s acknowledgement',async()=>{
  const x=await setup();
  x.send.mockImplementationOnce(async(url:RequestInfo|URL,init?:RequestInit)=>{
    const response=await x.worker(new Request(url,init));
    assert.equal(response.status,200);
    throw Error('disconnected');
  });
  const result=await x.post();
  assert.equal(result.status,503);
  assert.equal(await result.text(),'');
  assert.equal(x.send.mock.calls.length,1);
  assert.equal(x.events(),1);
  const claims=x.claimsCount();
  auth.mockResolvedValueOnce({token:x.token,authUser:{id:randomUUID(),is_anonymous:false}});
  assert.equal((await x.post()).status,503);
  assert.equal((await x.post(JSON.stringify({...x.input,reason:'other'}))).status,503);
  assert.equal((await x.post()).status,200);
  assert.equal(x.events(),1);
  assert.equal(x.claimsCount(),claims);
  const ack={actor:x.actor,operation:x.input.operation,refresh:'published',result:{status:'ok',reserve_id:'pin',version:3}};
  for(const bad of [{...ack,actor:randomUUID()},{...ack,operation:randomUUID()},
    {...ack,result:{...ack.result,version:2}},{...ack,result:{...ack.result,reserve_id:'other'}}]){
    x.send.mockResolvedValueOnce(Response.json(bad));
    const reply=await x.post();
    assert.equal(reply.status,503);
    assert.equal(await reply.text(),'');
  }
});
