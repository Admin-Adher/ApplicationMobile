import {strict as assert} from 'node:assert';
import {createHash,randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,it,vi} from 'vitest';
import {createPlanCommandSender,createPlanReserve} from '../vercel-app/lib/plan-command-v3';
import type {PlanCommandPort} from '../vercel-app/lib/plan-command-intent-v3';

const holder=vi.hoisted(()=>({reader:undefined as unknown,auth:vi.fn()}));
vi.mock('../vercel-app/lib/plan-journal-primary-v3.mjs',()=>({primaryJournalReader:()=>holder.reader}));
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:holder.auth}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));
const cleanup:(()=>void)[]=[];
afterEach(()=>{
  while(cleanup.length)cleanup.pop()!();
  vi.unstubAllEnvs();vi.unstubAllGlobals();holder.reader=undefined;holder.auth.mockReset();
});
type Row=Record<string,unknown>;
type Kind=Parameters<ReturnType<typeof createPlanCommandSender>>[0];
const source=(name:string)=>pathToFileURL(resolve(import.meta.dirname,'../cloudflare/'+name+'.mjs')).href;
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const result=(proof:unknown)=>({command:'SELECT',rowCount:1,rows:[{proof}]});
const origin='https://commands.fixture.workers.dev',live='https://live.fixture.workers.dev';
const commandSecret='ab'.repeat(32),readerSecret='bc'.repeat(32),syncSecret='ca'.repeat(32);
const created={status:'ok',reserve_id:'pin',version:1,plan_number:21};

async function setup(real=false){
  const transport=vi.fn<typeof fetch>();
  vi.stubGlobal('fetch',transport);
  const demo=await import(source('plan-d1-fixture'));
  const {createPlanJournalReader}=await import(source('plan-journal-projection-v3'));
  const {org,site,actor,token,create}=demo;
  const x=real?await demo.fixture({after:(fn:()=>void)=>cleanup.push(fn)}):undefined;
  const active=()=>x?.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get()?.gen;
  const epoch=x?.opts.pilot.baseline??randomUUID(),scope={org,site,epoch};
  let head={...scope,generation:active()??randomUUID(),revision:'9007199254740993',digest:sha('old')};
  const flags={PLAN_JOURNAL_MODE:'independent-v1',PLAN_JOURNAL_READ_MODE:'primary-v1',
    PLAN_JOURNAL_SYNC_MODE:'complete-v1',PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(head),PLAN_JOURNAL_READ_PG:'stub',
    PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_WRITES_V3_MODE:'active',PLAN_LIVE_READS_V3_MODE:'active',
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_COMMAND_ORIGIN:origin,
    BUILDTRACK_PLAN_LIVE_READER_ORIGIN:live,BUILDTRACK_PLAN_READER_ORIGIN:live,BUILDTRACK_PLAN_SYNC_ORIGIN:live,
    BUILDTRACK_PLAN_COMMAND_SECRET:commandSecret,BUILDTRACK_PLAN_READER_SECRET:readerSecret,BUILDTRACK_PLAN_SYNC_SECRET:syncSecret};
  for(const [k,v] of Object.entries(flags))vi.stubEnv(k,v);
  holder.auth.mockResolvedValue({token,authUser:{id:actor,is_anonymous:false}});
  const fault:{record?:Row;receipt?:Row;worker?:Row;before?:Row;after?:Row;lost?:string;legacy?:boolean}={};
  const order:string[]=[],seen=new Set<string>(),challenges=new Set<string>();
  let recorded:Row={},expected:Row=created,projected=false;
  holder.reader=createPlanJournalReader({minimum:head,pool:{async query({values}:{values:string[]}){
    const [, ,challenge]=values;
    order.push('head');assert.ok(!challenges.has(challenge));challenges.add(challenge);
    return result({...head,observedAt:Date.now(),challenge,...(projected?fault.after:fault.before)});
  }}});
  const port:PlanCommandPort={
    async record(entry){
      order.push('record');
      assert.ok(Object.isFrozen(entry)&&!JSON.stringify(entry).includes(token));
      const {inputJson,...intent}=entry;
      assert.equal(intent.requestHash,sha(JSON.stringify([1,org,site,epoch,actor,intent.kind,JSON.parse(inputJson)])));
      assert.equal(intent.expectedRevision,fault.before?.revision??head.revision);
      assert.equal(intent.previous,fault.before?.generation??head.generation);assert.equal(intent.priorDigest,head.digest);
      assert.match(intent.intentNonce,/^[a-f0-9]{32}$/);
      if(seen.has(intent.operation)||fault.lost==='record')throw Error('UNAVAILABLE');
      seen.add(intent.operation);recorded=intent;projected=false;
      return {...intent,state:'recorded',observedAt:Date.now(),...fault.record};
    },
    async receipt(query){
      order.push('receipt');
      assert.deepEqual(Object.keys(query).sort(),['challenge','epoch','operation','org','site']);
      assert.equal(query.operation,recorded.operation);
      if(fault.lost==='receipt')throw Error('UNAVAILABLE');
      assert.ok(projected&&Object.isFrozen(query)&&query.challenge!==recorded.intentNonce);
      return {...recorded,challenge:query.challenge,state:'projected',...head,resultHash:sha(JSON.stringify(expected)),
        observedAt:Date.now(),...fault.receipt};
    },
  };
  const publish=(generation:string)=>{
    projected=true;
    head={...scope,revision:String(BigInt(head.revision)+BigInt(1)),generation,digest:sha('next'+generation)};
  };
  if(real){
    const {createPlanCommandHandler}=await import(source('plan-command-v3'));
    const {createJournalControl}=await import(source('plan-journal-control-v3'));
    const pilot={...x.opts.pilot,journal:'independent-v1'};
    const journal=createJournalControl({pilot,
      readPool:{async query(_:string,values:string[]){return result({...head,challenge:values[2],observedAt:Date.now()});}},
      authorizePool:{async query(_:string,args:string[]){
        order.push('authorize');
        const [o,s,e,operation,user,kind,requestHash,revision,nonce]=args;
        assert.deepEqual([o,s,e,operation,user,kind,requestHash,revision],
          [org,site,epoch,recorded.operation,actor,recorded.kind,recorded.requestHash,head.revision]);
        return result({...scope,operation,actor,kind,requestHash,expectedRevision:revision,nonce,
          state:'pending',revision:String(BigInt(revision)+BigInt(1)),generation:null,digest:null});
      }},
      projection:{async approveTiming(claim:Row){
        const businessAt=Date.now();
        return {...claim,timing:{businessAt,validUntil:businessAt+90000}};
      },async confirmGeneration({grant,generation}:{grant:Row;generation:string}){
        order.push('project');assert.equal(generation,active());publish(generation);
        return {...grant,...head,state:'projected'};
      }}});
    const worker=createPlanCommandHandler({...x.opts,pilot,journal,commandSecret,readerSecret,syncSecret});
    const legacy=createPlanCommandHandler({...x.opts,commandSecret,readerSecret,syncSecret});
    transport.mockImplementation(async(url,init)=>{
      order.push('worker');
      return (fault.legacy?legacy:worker)(new Request(url,init));
    });
  }else transport.mockImplementation(async(url,init)=>{
    order.push('worker');
    const body=JSON.parse(String(init?.body));
    assert.deepEqual(body.journal,{mode:'independent-v1',epoch,previous:head.generation});
    assert.equal(url,origin+'/private/plan-v3/create');
    assert.equal(body.input.operation,recorded.operation);
    assert.ok(!JSON.stringify(body).includes(String(recorded.intentNonce)));
    publish(randomUUID());
    return Response.json({actor,operation:recorded.operation,result:created,refresh:'published',
      generation:head.generation,...fault.worker});
  });
  const input={...create,operation:randomUUID()};
  const request=(body=input,client='web',signal?:AbortSignal)=>new Request('https://app.invalid/api/plan-command/create',
    {method:'POST',signal,headers:{authorization:'Bearer '+token,'content-type':'application/json','x-buildtrack-client':client,
      'x-buildtrack-media-protocol':'3','x-buildtrack-build':'2026'},body:typeof body==='string'?body:JSON.stringify(body)});
  const send=createPlanCommandSender(port);
  const call=(kind:Kind='create',body=input,client='web',want:Row=created)=>{
    expected=want;return send(kind,request(body,client));
  };
  return {call,send,request,input,port,order,fault,transport,demo,x,active,flags,head:()=>head};
}

async function closed(response:Response,code=503){
  assert.equal(response.status,code);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal(await response.text(),'');
}

for(const client of ['web','android'])it('authenticates, records, commits and independently checks all six '+client+' commands',async()=>{
  const t=await setup(true),{create,edit,status,plan,at}=t.demo;
  const sourceRef=t.x.list('site_plans')[0][2].uri;
  const actions:[Kind,Row,Row][]=[
    ['create',create,created],['edit',edit,{status:'ok',reserve_id:'pin',version:2}],
    ['status',status,{status:'ok',reserve_id:'pin',version:3}],
    ['delete',{reserve:'pin',baseVersion:3,deletedAt:at},{status:'ok',reserve_id:'pin',version:4}],
    ['annotate',{plan,added:[{id:'one',text:'Note'}],removed:[]},{status:'ok'}],
    ['progress',{plan,sourceRef,changes:[{target:'calibrations',key:plan+':1',before:null,after:0.03}]},{status:'ok',replayed:false}],
  ];
  for(const [kind,input,expected] of actions){
    const before=t.order.length;
    const r=await t.call(kind,{...input,operation:randomUUID()},client,expected);
    assert.deepEqual(t.order.slice(before),['head','record','worker','authorize','project','receipt','head'],kind);
    assert.equal(r.status,200,kind);
    assert.deepEqual(await r.json(),{refresh:'published',result:expected});
    assert.equal(t.active(),t.head().generation);
  }
});

it('a journal route cannot be activated by flags, a client header or a Next context alone',async()=>{
  const t=await setup();
  await closed(await createPlanReserve(t.request()));
  for(const key of ['PLAN_JOURNAL_MODE','PLAN_JOURNAL_READ_MODE','PLAN_JOURNAL_READ_PG','PLAN_JOURNAL_READ_MINIMUM',
    'PLAN_JOURNAL_SYNC_MODE','PLAN_LIVE_READS_V3_MODE','BUILDTRACK_PLAN_LIVE_READER_ORIGIN']){
    vi.stubEnv(key,undefined);await closed(await t.call());vi.stubEnv(key,t.flags[key as keyof typeof t.flags]);
  }
  await closed(await t.call('assigned-lift'));await closed(await t.call('read-progress'));
  await closed(await t.call('create',t.input,'ios'),426);
  assert.deepEqual(t.order,[]);assert.equal(t.transport.mock.calls.length,0);
});

it('does not register duplicate JSON keys, anonymous users, absent identities or an aborted request',async()=>{
  const t=await setup();
  await closed(await t.call('create',JSON.stringify(t.input).replace('{','{"operation":"dupe",')),400);
  holder.auth.mockResolvedValueOnce(null);await closed(await t.call(),401);
  holder.auth.mockResolvedValueOnce({token:'a.b.c',authUser:{id:t.demo.actor,is_anonymous:true}});
  await closed(await t.call(),403);
  await closed(await t.send('create',t.request(t.input,'web',AbortSignal.abort())),400);
  assert.deepEqual(t.order,[]);
});

it('requires a current primary and durable intent before any dispatch',async()=>{
  for(const failure of [{before:{revision:'0'}},{before:{challenge:'stale'}},{record:{actor:randomUUID()}},
    {record:{requestHash:sha('other')}},{record:{expectedRevision:'1'}},{record:{intentNonce:'bad'}},
    {record:{state:'pending'}},{record:{observedAt:0}},{lost:'record'}]){
    const t=await setup();Object.assign(t.fault,failure);
    await closed(await t.call());assert.equal(t.transport.mock.calls.length,0);
  }
});

it('rejects mismatched Worker mode and stale signed generation before reserving or writing',async()=>{
  for(const failure of [{legacy:true},{before:{generation:randomUUID(),revision:'9007199254740994'}}]){
    const t=await setup(true),prior=t.active();
    Object.assign(t.fault,failure);
    await closed(await t.call());assert.equal(t.active(),prior);assert.equal(t.x.list('reserves').length,0);
    assert.deepEqual(t.order,['head','record','worker']);
    assert.equal(t.transport.mock.calls.length,1);
  }
});

it('a journal Worker rejects an old signed command before changing the current generation',async()=>{
  const t=await setup(true),prior=t.active();
  for(const key of Object.keys(t.flags))if(key.startsWith('PLAN_JOURNAL_'))vi.stubEnv(key,undefined);
  await closed(await createPlanReserve(t.request()));
  assert.deepEqual(t.order,['worker']);assert.equal(t.active(),prior);
  assert.equal(t.x.list('reserves').length,0);
});

it('cancellation or configuration change during registration cannot dispatch to D1',async()=>{
  for(const failure of ['cancel','config']){
    const t=await setup(),stop=new AbortController();
    const record=t.port.record;
    t.port.record=async(entry,signal)=>{
      const result=await record(entry,signal);
      if(failure==='cancel')stop.abort();else vi.stubEnv('PLAN_JOURNAL_MODE',undefined);
      return result;
    };
    await closed(await t.send('create',t.request(t.input,'web',stop.signal)));
    assert.deepEqual(t.order,['head','record']);assert.equal(t.transport.mock.calls.length,0);
  }
});

it('rejects pending, replayed and modified Worker replies with no retry or leaked result',async()=>{
  for(const worker of [{refresh:'pending'},{generation:null},{generation:randomUUID()},{actor:randomUUID()},
    {operation:randomUUID()},{result:{...created,version:2}},{result:{...created,extra:true}},{extra:true}]){
    const t=await setup();t.fault.worker=worker;
    await closed(await t.call());assert.equal(t.transport.mock.calls.length,1);
  }
  const t=await setup();assert.equal((await t.call()).status,200);
  await closed(await t.call());assert.equal(t.transport.mock.calls.length,1);
});

it('checks every independent receipt binding and the fresh post-commit primary',async()=>{
  for(const receipt of [{state:'pending'},{observedAt:0},{org:randomUUID()},{site:'other'},{epoch:randomUUID()},
    {operation:randomUUID()},{actor:randomUUID()},{kind:'edit'},{requestHash:sha('other')},{resultHash:sha('other')},
    {expectedRevision:'0'},{revision:'9007199254740993'},{generation:randomUUID()},{digest:sha('other')},
    {priorDigest:sha('other')},{previous:randomUUID()},{challenge:'old'},{intentNonce:'old'},{extra:true}]){
    const t=await setup();t.fault.receipt=receipt;
    await closed(await t.call());assert.equal(t.transport.mock.calls.length,1);
  }
  for(const failure of [{lost:'receipt'},{after:{generation:randomUUID()}},{after:{digest:sha('other')}},
    {after:{revision:'1'}},{after:{observedAt:0}},{after:{revision:'9007199254740995'}}]){
    const t=await setup();Object.assign(t.fault,failure);
    await closed(await t.call());assert.equal(t.transport.mock.calls.length,1);
  }
});

it('uses the encrypted private port with the Vercel intent guard and the independent replay',async()=>{
  const {provision}=await import(source('plan-journal-intent-store-fixture'));
  const {createPlanJournalReader}=await import(source('plan-journal-projection-v3'));
  const {beginCommandIntent}=await import('../vercel-app/lib/plan-command-intent-v3');
  const x=await provision({after:(fn:()=>void)=>cleanup.push(fn)});
  holder.reader=createPlanJournalReader({minimum:x.flags.head,pool:x.settings.readPool});
  const signal=AbortSignal.timeout(4500);
  const control=await beginCommandIntent(x.controller.port,'create',x.ref.org,x.ref.site,x.actor,x.input,signal);
  assert.deepEqual(control.journal,{mode:'independent-v1',epoch:x.ref.epoch,previous:x.flags.head.generation});
  const req=await x.prepare();
  await x.projector.confirmGeneration(req);
  const ack={actor:x.actor,operation:x.ref.operation,refresh:'published',generation:req.generation,result:req.result};
  await control.confirm(ack,signal);
  await assert.rejects(control.confirm(ack,signal));
  assert.equal(x.flags.projects,1);assert.equal(x.flags.replays,1);
});
