import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,it,vi} from 'vitest';

const auth=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:auth}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));
// Resolve the Next.js alias inside the Expo test runner to the real API adapter.
vi.mock('@/lib/plan-command-v3',()=>import('../vercel-app/lib/plan-command-v3'));
const file=(path:string)=>pathToFileURL(resolve(import.meta.dirname,'..',path)).href;
const cleanup:Array<()=>void>=[];
const origin='https://commands.fixture.workers.dev';
const commandSecret='42'.repeat(32),readerSecret='17'.repeat(32),syncSecret='18'.repeat(32);

afterEach(()=>{
  while(cleanup.length)cleanup.pop()!();
  vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();
});

async function setup(client:string) {
  // Even an unexpected dispatch can never leave this process.
  const send=vi.fn<typeof fetch>();
  vi.stubGlobal('fetch',send);
  const {createPlanCommandHandler}=await import(file('cloudflare/plan-command-v3.mjs'));
  const demo=await import(file('cloudflare/plan-d1-fixture.mjs'));
  const {org,site,actor,token}=demo;
  const {opts,flags,list,open,sql}=await demo.fixture({after:(fn:()=>void)=>cleanup.push(fn)});
  const worker=createPlanCommandHandler({...opts,commandSecret,readerSecret,syncSecret});
  const settings={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_WRITES_V3_MODE:'active',
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_COMMAND_ORIGIN:origin,
    BUILDTRACK_PLAN_COMMAND_SECRET:commandSecret,BUILDTRACK_PLAN_READER_SECRET:readerSecret,
    BUILDTRACK_PLAN_SYNC_SECRET:syncSecret};
  for(const [key,value] of Object.entries(settings))vi.stubEnv(key,value);
  auth.mockResolvedValue({token,authUser:{id:actor,is_anonymous:false}});
  send.mockImplementation(async(url,init)=>worker(new Request(url,init)));
  async function post(name:string,input:object) {
    const {POST}=await import(file('vercel-app/app/api/plan-command/'+name+'/route.ts'));
    const req=new Request('https://app.invalid/api/plan-command/'+name,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json','x-buildtrack-client':client,
        'x-buildtrack-media-protocol':'3',...(client==='android'?{'x-buildtrack-build':'2026'}:{})},
      body:JSON.stringify(input)});
    const before=send.mock.calls.length;
    const response:Response=await POST(req);
    assert.equal(send.mock.calls.length,before+1);
    assert.equal(send.mock.calls[before][0],origin+'/private/plan-v3/'+name);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    return response;
  }
  return {demo,list,open,flags,post,sql};
}

for(const client of ['web','android','ios'])it('round trips every signed plan route through D1 for '+client,async()=>{
  const {demo,list,open,post}=await setup(client);
  const {create,edit,status,plan,at}=demo;
  const sourceRef=list('site_plans')[0][2].uri;
  async function write(name:string,input:object) {
    const response=await post(name,{...input,operation:randomUUID()});
    assert.equal(response.status,200,name);
    const ack=await response.json();
    assert.deepEqual(Object.keys(ack).sort(),['refresh','result']);
    assert.equal(ack.refresh,'published');
    assert.equal(ack.result.status,'ok');
    return ack.result;
  }
  assert.equal((await write('create',create)).plan_number,21);
  assert.equal((await write('edit',edit)).version,2);
  assert.equal((await open()).visible.pins[0].plan_x,edit.patch.plan_x);
  const closed=await write('status',status);
  assert.equal(list('reserves')[0][2].status,'closed');
  const added=[{id:'one',text:'Annoté'}];
  await write('annotate',{plan,added,removed:[]});
  assert.deepEqual(list('site_plans')[0][2].annotations,added);
  const changes=[{target:'calibrations',key:plan+':1',before:null,after:0.03}];
  assert.equal((await write('progress',{plan,sourceRef,changes})).replayed,false);
  const read=await post('read-progress',{plan,sourceRef});
  assert.equal(read.status,200);
  assert.equal((await read.json()).document.calibrations[plan+':1'],0.03);
  await write('delete',{reserve:create.reserve,baseVersion:closed.version,deletedAt:at});
  assert.equal(list('reserves')[0][2].deleted_at,at);
  assert.deepEqual((await open()).visible.pins,[]);
});

it('keeps a confirmed receipt when publication fails and prevents another delivery after quarantine',async()=>{
  const {demo,open,post,flags,sql}=await setup('android');
  flags.assets=false;
  const input={...demo.create,operation:randomUUID()};
  const response=await post('create',input);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{refresh:'pending',
    result:{reserve_id:input.reserve,status:'ok',version:1,plan_number:21}});
  assert.equal(await open(),null);
  const blocked=await post('create',input);
  assert.equal(blocked.status,503);
  assert.equal(await blocked.text(),'');
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='receipts'").get().n,1);
});
