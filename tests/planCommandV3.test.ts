import {strict as assert} from 'node:assert';
import {createHash,createHmac} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeAll,beforeEach,it,vi} from 'vitest';

const auth=vi.hoisted(()=>vi.fn());
const rate=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:auth}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:rate}));
const transport=vi.fn<typeof fetch>();
const org='11111111-2222-4333-8444-555555555555',site='school';
const actor='22222222-3333-4444-8555-666666666666',token='fixture.access.token';
const operation='33333333-4444-4555-8666-777777777777',reserve='réserve-a';
const identity={authUser:{id:actor,is_anonymous:false},token};
const input={operation,reserve,event:{reserve_id:reserve,actor_id:actor,to_status:'closed'}};
const result={status:'ok',reserve_id:reserve,version:4};
const ack={operation,actor,refresh:'published',result};
const key='a3'.repeat(32),origin='https://commands.fixture.workers.dev';
const env={
  PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_WRITES_V3_MODE:'active',
  PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_COMMAND_ORIGIN:origin,
  BUILDTRACK_PLAN_COMMAND_SECRET:key,BUILDTRACK_PLAN_READER_SECRET:'b2'.repeat(32),
  BUILDTRACK_PLAN_SYNC_SECRET:'c4'.repeat(32),
};
let send:(request:Request)=>Promise<Response>;
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-command-v3.ts')).href;
  ({sendPlanStatus:send}=await import(/* @vite-ignore */ url));
});
beforeEach(()=>{
  for(const [name,value] of Object.entries(env))vi.stubEnv(name,value);
  auth.mockResolvedValue(identity);
  rate.mockReturnValue({allowed:true});
  vi.stubGlobal('fetch',transport);
});
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  auth.mockReset();rate.mockReset();transport.mockReset();
});

function request(options:RequestInit={}) {
  const headers=new Headers({
    authorization:'Bearer '+token,'content-type':'application/json; charset=utf-8',
    'x-buildtrack-client':'android','x-buildtrack-media-protocol':'3','x-buildtrack-build':'2026',
    'x-bt-sig':'client-forgery','x-bt-nonce':'client-forgery',cookie:'session=private',
  });
  new Headers(options.headers).forEach((value,k)=>headers.set(k,value));
  return new Request('https://app.invalid/api/plan-command/status',
    {method:'POST',body:JSON.stringify(input),...options,headers});
}
async function rejected(req:Request,status=503) {
  const response=await send(req);
  assert.equal(response.status,status);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal(response.headers.get('x-content-type-options'),'nosniff');
  assert.equal(await response.text(),'');
}

it('requires all three active switches, an exact pilot and a dedicated key before authentication',async()=>{
  const cases:Partial<Record<keyof typeof env,(string|undefined)[]>>={
    PLAN_READER_V3_MODE:['shadow'],PLAN_SYNC_V3_MODE:['shadow'],PLAN_WRITES_V3_MODE:[undefined,'shadow'],
    PLAN_READER_V3_ORG:['*','bad'],PLAN_READER_V3_SITE:['*',' school'],
    BUILDTRACK_PLAN_COMMAND_SECRET:[undefined,'AB'.repeat(32),'0'.repeat(63),
      env.BUILDTRACK_PLAN_SYNC_SECRET,env.BUILDTRACK_PLAN_READER_SECRET],
    BUILDTRACK_PLAN_COMMAND_ORIGIN:[origin+'/',origin+'.invalid',origin+'?extra',origin+':443',
      origin.replace('https','http'),'https://user@a.b.workers.dev','https://a.workers.dev'],
  };
  for(const name of Object.keys(cases) as (keyof typeof env)[]) {
    for(const value of cases[name]!) {
      vi.stubEnv(name,value);
      await rejected(request());
    }
    vi.stubEnv(name,env[name]);
  }
  assert.equal(auth.mock.calls.length,0);
  assert.equal(transport.mock.calls.length,0);
});

it('rejects invalid client gates, extra scope, different reserves and oversized UTF-8 before Auth',async()=>{
  await rejected(request({method:'GET',body:null}),405);
  for(const [key,value] of [['client','unknown'],['media-protocol','0'],['media-protocol','123456789'],
    ['build',''],['build','0'],['build','12345678901']])
    await rejected(request({headers:{['x-buildtrack-'+key]:value}}),426);
  const invalidBodies:RequestInit[]=[{body:null},{body:'{'},{headers:{'content-type':'text/plain'}},
    {headers:{'content-encoding':'gzip'}},{headers:{'content-length':'65537'}}];
  for(const options of invalidBodies)await rejected(request(options),400);
  for(const data of [null,[],{...input,org},{...input,actor},{...input,site},{...input,operation:[operation]},
    {...input,operation:'id'},{...input,event:[]},{...input,reserve:'other'},
    {...input,event:{...input.event,note:'é'.repeat(33000)}}])
    await rejected(request({body:JSON.stringify(data)}),400);
  assert.equal(auth.mock.calls.length,0);
  assert.equal(transport.mock.calls.length,0);
});

it('denies unverifiable or anonymous actors, identity substitution and actor throttling without dispatch',async()=>{
  auth.mockResolvedValueOnce(null);
  await rejected(request(),401);
  auth.mockRejectedValueOnce(Error('Auth unavailable'));
  await rejected(request());
  const noActor=JSON.stringify({...input,event:{...input.event,actor_id:undefined}});
  for(const authUser of [{id:actor,is_anonymous:true},{id:'invalid'},{id:[actor]}]) {
    auth.mockResolvedValueOnce({token,authUser});
    await rejected(request({body:noActor}),403);
  }
  await rejected(request({body:JSON.stringify({...input,event:{...input.event,actor_id:org}})}),403);
  assert.equal(rate.mock.calls.length,0);
  rate.mockReturnValueOnce({allowed:false});
  await rejected(request(),429);
  assert.deepEqual(rate.mock.calls,[['plan-write:'+actor,30,60000]]);
  assert.equal(transport.mock.calls.length,0);
});

it('binds exact UTF-8 bytes, verified bearer, client and scope with fresh nonces and redacts the receipt',async()=>{
  const nonces=new Set<string>();
  const hash=(s:string)=>createHash('sha256').update(Buffer.from(s,'utf8')).digest('hex');
  for(const client of ['android','ios','web']) {
    transport.mockResolvedValueOnce(Response.json({...ack,secret:'hidden',result:{...result,private:'hidden'}}));
    const req=request({headers:{'x-buildtrack-client':client}});
    const response=await send(req);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.deepEqual(await response.json(),{refresh:'published',result});
    assert.deepEqual(auth.mock.calls.at(-1),[req,undefined,{reportUnavailable:true,cancelAuthOnDisconnect:true}]);
    const [target,options]=transport.mock.calls.at(-1)!;
    const path='/private/plan-v3/status';
    assert.equal(target,origin+path);
    assert.equal(options?.method,'POST');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    const sent=new Headers(options.headers);
    assert.deepEqual([...sent.keys()].sort(),['authorization','content-type','x-bt-nonce','x-bt-sig','x-bt-time']);
    assert.equal(sent.get('authorization'),'Bearer '+token);
    assert.equal(sent.get('content-type'),'application/json');
    const time=sent.get('x-bt-time')!,nonce=sent.get('x-bt-nonce')!;
    assert.ok(Math.abs(Number(time)-Date.now())<10000);
    assert.match(nonce,/^[a-f0-9]{32}$/);
    nonces.add(nonce);
    const body=JSON.stringify({org,site,actor,client,protocol:'3',build:client==='android'?'2026':null,
      credential:hash(token),input});
    assert.equal(options.body,body);
    const mac=createHmac('sha256',Buffer.from(key,'utf8'))
      .update('POST\n'+path+'\n'+time+'\n'+nonce+'\n'+hash(body)).digest('hex');
    assert.equal(sent.get('x-bt-sig'),mac);
  }
  assert.equal(nonces.size,3);
  assert.equal(transport.mock.calls.length,3);
});

it('accepts a confirmed pending publication and explicit conflicts without retry',async()=>{
  for(const outcome of [result,{reserve_id:reserve,status:'version_conflict'},{reserve_id:reserve,status:'forbidden'}]) {
    transport.mockResolvedValueOnce(Response.json({...ack,refresh:'pending',result:outcome}));
    const response=await send(request());
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{refresh:'pending',result:outcome});
  }
  assert.equal(transport.mock.calls.length,3);
});

it('never replays after upstream errors, ambiguous success or a mismatched receipt',async()=>{
  const bad=[
    ...[301,403,429,500,206].map(status=>Response.json(ack,{status})),
    new Response(JSON.stringify(ack)),new Response('{',{headers:{'content-type':'application/json'}}),
    Response.json({...ack,padding:'é'.repeat(2048)}),
    ...[null,[],{...ack,actor:org},{...ack,operation:actor},{...ack,refresh:'done'},
      {...ack,refresh:['published']},{...ack,result:[]},{...ack,result:{...result,reserve_id:'other'}},
      {...ack,result:{...result,status:'unknown'}},...[undefined,null,0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1]
        .map(version=>({...ack,result:{...result,version}}))].map(data=>Response.json(data)),
  ];
  for(const response of bad) {
    transport.mockResolvedValueOnce(response);
    await rejected(request());
  }
  transport.mockRejectedValueOnce(Error('connection lost'));
  await rejected(request());
  assert.equal(transport.mock.calls.length,bad.length+1);
});

it('stops during Auth but allows an in-flight command to finish after the client disconnects',async()=>{
  const early=new AbortController();
  auth.mockImplementationOnce(async()=>{early.abort();return identity;});
  await rejected(request({signal:early.signal}));
  assert.equal(transport.mock.calls.length,0);
  const late=new AbortController();
  transport.mockImplementationOnce(async()=>{
    late.abort();
    return Response.json(ack);
  });
  const response=await send(request({signal:late.signal}));
  assert.equal(response.status,200);
  assert.equal(transport.mock.calls.length,1);
  assert.equal(transport.mock.calls[0][1]?.signal?.aborted,false);
});

it('bounds dispatch and receipt streaming by the same deadline with no fallback or second attempt',async()=>{
  const timeout=vi.spyOn(AbortSignal,'timeout');
  for(const phase of ['fetch','stream']) {
    const deadline=new AbortController();
    timeout.mockReturnValueOnce(deadline.signal);
    const cancel=vi.fn();
    transport.mockImplementationOnce(async(_,init)=>{
      if(phase==='fetch')return new Promise<Response>((_,reject)=>{
        init?.signal?.addEventListener('abort',()=>reject(Error('timeout')),{once:true});
      });
      return new Response(new ReadableStream({cancel}),{headers:{'content-type':'application/json'}});
    });
    const pending=rejected(request());
    await vi.waitFor(()=>assert.equal(transport.mock.calls.at(-1)?.[1]?.signal,deadline.signal));
    deadline.abort();
    await pending;
    if(phase==='stream')assert.equal(cancel.mock.calls.length,1);
  }
  assert.deepEqual(timeout.mock.calls,[[55000],[55000]]);
  assert.equal(transport.mock.calls.length,2);
});

it('binds each of the five other fixed paths to its own payload and bounded receipt',async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-command-v3.ts')).href;
  const commands=await import(/* @vite-ignore */ url);
  const plan='drawing';
  const cases=[
    ['create','createPlanReserve',{operation,reserve,plan,fields:{title:'A'}},{...result,plan_number:7}],
    ['edit','editPlanReserve',{operation,reserve,baseVersion:1,patch:{title:'B'}},result],
    ['delete','deletePlanReserve',{operation,reserve,baseVersion:2,deletedAt:'2026-03-10T12:00:00.000Z'},result],
    ['annotate','annotatePlan',{operation,plan,added:[{id:'one'}],removed:[]},{status:'ok'}],
    ['progress','applyPlanProgress',{operation,plan,sourceRef:'a',changes:[{id:'x'}]},{status:'ok',replayed:false}],
  ] as const;
  for(const [path,name,data,receipt] of cases){
    const invoke=(payload:unknown):Promise<Response>=>commands[name](request({body:JSON.stringify(payload)}));
    for (const invalid of [input,{...data,actor},{...data,site},{...data,org},{...data,operation:'x'}])
      assert.equal((await invoke(invalid)).status,400);
    transport.mockImplementationOnce(async (resource,init)=>{
      assert.equal(resource,origin+'/private/plan-v3/'+path);
      assert.deepEqual(JSON.parse(String(init?.body)).input,data);
      return Response.json({...ack,result:{...receipt,extra:'private'}});
    });
    const good=await invoke(data);
    assert.equal(good.status,200);
    assert.deepEqual(await good.json(),{refresh:'published',result:receipt});
    for(const bad of [{...ack,actor:org},{...ack,result:{...receipt,status:['ok']}},{...ack,result:{status:'unknown'}}]){
      transport.mockResolvedValueOnce(Response.json(bad));
      assert.equal((await invoke(data)).status,503);
    }
  }
  assert.equal(transport.mock.calls.length,20);
});

it('accepts only progress for the selected sheet, source and current account without financial data',async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-command-v3.ts')).href;
  const {readPlanProgress}=await import(/* @vite-ignore */ url);
  const plan='drawing',sourceRef='btmedia://drawing',data={plan,sourceRef};
  const get=(x:unknown=data):Promise<Response>=>readPlanProgress(request({body:JSON.stringify(x)}));
  const document={elements:[{docId:plan,id:'a'}],calibrations:{'drawing:1':1},billed:{}};
  const row={...data,actor,site,org,document};
  assert.equal((await get({...data,actor})).status,400);
  assert.equal(transport.mock.calls.length,0);
  transport.mockResolvedValueOnce(Response.json({...row,private:true}));
  assert.deepEqual(await (await get()).json(),row);
  assert.equal(transport.mock.calls[0][0],origin+'/private/plan-v3/read-progress');
  for(const payload of [{...row,actor:org},{...row,sourceRef:'other'},{...row,plan:'other'},
      {...row,document:{...document,billed:{a:42}}},{...row,document:{...document,elements:[{docId:plan,price:30}]}}]){
    transport.mockResolvedValueOnce(Response.json(payload));
    assert.equal((await get()).status,503);
  }
});
