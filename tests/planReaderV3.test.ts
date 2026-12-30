import { strict as assert } from 'node:assert';
import { createHash, createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, it, vi } from 'vitest';

const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-reader-v3.ts')).href;
const org='11111111-2222-4333-8444-555555555555', actor='88888888-2222-4333-8444-555555555555';
const site='sample-site', plan='plan-été', origin='https://test-reader.test-account.workers.dev';
const key='a3'.repeat(32);
const fixture=()=>({
  visible:{actor,org,site:{id:site},plan:{id:plan}},
  service:{authority:{user_id:actor,organization_id:org},project:site,plan},
});
let read:(a:string,s:string,p:string,c:boolean,signal:AbortSignal)=>Promise<unknown>;
const run=(signal=new AbortController().signal)=>read(actor,site,plan,false,signal);
const transport=vi.fn<typeof fetch>();
const headers={'Content-Type':'application/json; charset=utf-8'};
const json=()=>Response.json(fixture());
beforeAll(async()=>{
  ({readPlanProjection:read}=await import(/* @vite-ignore */ url));
});
beforeEach(()=>{
  vi.stubGlobal('fetch',transport);
  vi.stubEnv('PLAN_READER_V3_MODE','shadow');
  vi.stubEnv('PLAN_READER_V3_ORG',org);
  vi.stubEnv('PLAN_READER_V3_SITE',site);
  vi.stubEnv('BUILDTRACK_PLAN_READER_ORIGIN',origin);
  vi.stubEnv('BUILDTRACK_PLAN_READER_SECRET',key);
});
afterEach(()=>{
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  transport.mockReset();
});

it('does not contact an unconfigured service or a non-canonical Worker origin', async()=>{
  const invalid:Record<string,(string|undefined)[]>={
    PLAN_READER_V3_MODE:[undefined,'','enabled','Active','shadow '],
    PLAN_READER_V3_ORG:[undefined,'','*',org+' ',org+'x',org+'\n'],
    PLAN_READER_V3_SITE:[undefined,'','*',site+' ',site+'x',site+'\n'],
    BUILDTRACK_PLAN_READER_SECRET:[undefined,key.toUpperCase(),key.slice(1),key+'0',key+'\n'],
    BUILDTRACK_PLAN_READER_ORIGIN:[undefined,'',origin+'/',origin+'/path',origin+':443',origin+'?a',
      origin+'#fragment',origin+'\n',origin+'.invalid',origin.replace('https','http'),
      'https://user@a.b.workers.dev','https://a.b.c.workers.dev','https://a.workers.dev',
      'https://-a.b.workers.dev','https://a.b-.workers.dev','https://127.0.0.1'],
  };
  for (const [name,values] of Object.entries(invalid)) {
    const valid=process.env[name];
    for (const value of values) {
      vi.stubEnv(name,value);
      assert.equal(await run(),null);
    }
    vi.stubEnv(name,valid);
  }
  for(const id of ['',' leading','trailing ','site\nname','x'.repeat(256)]) {
    assert.equal(await read(actor,id,plan,false,new AbortController().signal),null);
  }
  assert.equal(transport.mock.calls.length,0);
});

it('signs the exact UTF-8 bytes with fresh nonces and no forwarded credentials',async()=>{
  transport.mockImplementation(async()=>json());
  const nonces=new Set<string>();
  for (const compare of [false,true]) {
    vi.stubEnv('PLAN_READER_V3_MODE',compare?'active':'shadow');
    assert.deepEqual(await read(actor,site,plan,compare,new AbortController().signal),fixture());
    const [target,options]=transport.mock.calls[nonces.size];
    const path='/private/plan-v3/read';
    assert.equal(target,origin+path);
    assert.ok(options?.signal);
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(options.credentials,'omit');
    const sent=new Headers(options.headers);
    assert.deepEqual([...sent.keys()].sort(),['content-type','x-bt-nonce','x-bt-sig','x-bt-time']);
    assert.equal(sent.get('content-type'),'application/json');
    const timestamp=sent.get('x-bt-time')!, nonce=sent.get('x-bt-nonce')!;
    assert.match(timestamp,/^[0-9]{13}$/);
    assert.ok(Math.abs(Number(timestamp)-Date.now())<10000);
    assert.match(nonce,/^[a-f0-9]{32}$/);
    nonces.add(nonce);
    const body=JSON.stringify({actor,org,site,plan,compare});
    assert.equal(options.body,body);
    const digest=createHash('sha256').update(Buffer.from(body)).digest('hex');
    const expected=createHmac('sha256',Buffer.from(key,'utf8'))
      .update('POST\n'+path+'\n'+timestamp+'\n'+nonce+'\n'+digest).digest('hex');
    assert.equal(sent.get('x-bt-sig'),expected);
  }
  assert.equal(nonces.size,2);
  assert.equal(transport.mock.calls.length,2);
});

it('returns a miss without retrying on access denials, upstream faults or bad frames',async()=>{
  const good=JSON.stringify(fixture());
  const responses=[
    ...[301,403,429,500,206].map(status=>new Response(good,{status,headers})),
    new Response(good),new Response('{',{headers}),
    new Response(good,{headers:{...headers,'content-length':'5'}}),
    new Response(new Uint8Array([0xff,0xff]),{headers}),
    Object.defineProperty(json(),'redirected',{value:true}),
    Response.json([]),Response.json({visible:[],service:null}),Response.json({}),
  ];
  for (const response of responses) {
    transport.mockResolvedValueOnce(response);
    assert.equal(await run(),null);
  }
  transport.mockRejectedValueOnce(Error('read failed'));
  assert.equal(await run(),null);
  assert.equal(transport.mock.calls.length,responses.length+1);
});

it('requires both projection halves to belong to the requested actor, org, site and sheet',async()=>{
  for(const change of [
    (x:ReturnType<typeof fixture>)=>{x.visible.actor='other';},
    (x:ReturnType<typeof fixture>)=>{x.visible.org='other';},
    (x:ReturnType<typeof fixture>)=>{x.visible.site.id='other';},
    (x:ReturnType<typeof fixture>)=>{x.visible.plan.id='other';},
    (x:ReturnType<typeof fixture>)=>{x.service.authority.user_id='other';},
    (x:ReturnType<typeof fixture>)=>{x.service.authority.organization_id='other';},
    (x:ReturnType<typeof fixture>)=>{x.service.project='other';},
    (x:ReturnType<typeof fixture>)=>{x.service.plan='other';},
  ]) {
    const data=fixture();
    change(data);
    transport.mockResolvedValueOnce(Response.json(data));
    assert.equal(await run(),null);
  }
});

it('reads valid split UTF-8 and bounds streaming bodies even without content-length',async()=>{
  const data=new TextEncoder().encode(JSON.stringify(fixture()));
  const split=data.indexOf(0xc3)+1;
  assert.ok(split>0);
  transport.mockResolvedValueOnce(new Response(new ReadableStream({
    start(c){ c.enqueue(data.slice(0,split)); c.enqueue(data.slice(split)); c.close(); },
  }),{headers}));
  assert.deepEqual(await run(),fixture());
  for (const declared of [true,false]) {
    let cancelled=false;
    const stream=new ReadableStream<Uint8Array>({
      start(c) {
        if (!declared) {
          c.enqueue(new Uint8Array(1_048_576));
          c.enqueue(new Uint8Array([1]));
        }
      },
      cancel(){cancelled=true;},
    });
    transport.mockResolvedValueOnce(new Response(stream,{headers:declared?
      {...headers,'content-length':'1048577'}:headers}));
    assert.equal(await run(),null);
    assert.ok(cancelled);
  }
});

it('propagates caller cancellation before or during a request without waiting on the transport',async()=>{
  const controller=new AbortController();
  const reason=Error('abandoned');
  transport.mockImplementationOnce(()=>new Promise<Response>(()=>{}));
  const result=run(controller.signal);
  controller.abort(reason);
  await assert.rejects(result,err=>err===reason);
  assert.ok(transport.mock.calls[0][1]?.signal?.aborted);
  await assert.rejects(run(controller.signal),err=>err===reason);
  assert.equal(transport.mock.calls.length,1);
});

it('stops stalled fetch and body reads within a single bounded window',async()=>{
  let cancelled=false;
  transport.mockImplementationOnce(()=>new Promise<Response>(()=>{}));
  transport.mockResolvedValueOnce(new Response(new ReadableStream({
    cancel(){cancelled=true;},
  }),{headers}));
  const start=Date.now();
  assert.deepEqual(await Promise.all([run(),run()]),[null,null]);
  assert.ok(Date.now()-start<3000);
  assert.ok(cancelled);
  assert.equal(transport.mock.calls.length,2);
  for (const [,init] of transport.mock.calls) assert.ok(init?.signal?.aborted);
});
