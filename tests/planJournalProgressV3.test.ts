import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,it,vi} from 'vitest';
import {readPlanProgress} from '../vercel-app/lib/plan-command-v3';

const holder=vi.hoisted(()=>({reader:undefined as unknown,auth:vi.fn()}));
vi.mock('../vercel-app/lib/plan-journal-primary-v3.mjs',()=>({primaryJournalReader:()=>holder.reader}));
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:holder.auth}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));
const fixture=(file:string)=>resolve(import.meta.dirname,'../cloudflare/'+file);
const load=(name:string)=>import(pathToFileURL(fixture(name+'.mjs')).href);
const cleanup:(()=>void)[]=[];
afterEach(()=>{
  while(cleanup.length)cleanup.pop()!();
  vi.unstubAllEnvs();vi.unstubAllGlobals();holder.reader=undefined;holder.auth.mockReset();
});
type Row=Record<string,unknown>;
const live='https://live.fixture.workers.dev',command='https://command.fixture.workers.dev';
const key='a1'.repeat(32),sync='b2'.repeat(32);
async function setup(){
  const {fixture:build,actor,site,org,token,plan}=await load('plan-d1-fixture');
  const {createPlanJournalReader,buildPlanJournalManifest}=await load('plan-journal-projection-v3');
  const {progressViewFromSource}=await load('plan-journal-progress-v3');
  const {createLiveReader}=await load('plan-live-reader-v3');
  let sheets:unknown;
  const x=await build({after:(fn:()=>void)=>cleanup.push(fn)},({inventory}:{inventory:{sheets:unknown}})=>{
    sheets=structuredClone(inventory.sheets);
  },{compact:true});
  const generation=x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const {baseline,admissions,issuer}=x.opts.pilot,scope={org,site,epoch:baseline,revision:'0',generation};
  const source=progressViewFromSource(sheets,{actor,org,site,plan,compare:false},await x.open(),
    {actor,role:'conducteur'});
  const {head,manifest}=buildPlanJournalManifest(scope,[source]);
  x.sql.exec(readFileSync(fixture('plan-journal-projection-v3.sql'),'utf8'));
  x.sql.prepare('INSERT INTO bt_plan_journal_manifests(gen,epoch,revision,manifest) VALUES(?,?,?,?)')
    .run(generation,baseline,scope.revision,manifest);
  const modes={PLAN_JOURNAL_PROGRESS_MODE:'sheet-v1',PLAN_JOURNAL_SYNC_MODE:'complete-v1',
    PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_LIVE_READS_V3_MODE:'active'};
  const flags={...modes,PLAN_JOURNAL_MODE:'independent-v1',PLAN_JOURNAL_READ_PG:'stub',
    PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(head),PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',
    PLAN_WRITES_V3_MODE:'active',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    BUILDTRACK_PLAN_LIVE_READER_ORIGIN:live,BUILDTRACK_PLAN_READER_ORIGIN:live,BUILDTRACK_PLAN_SYNC_ORIGIN:live,
    BUILDTRACK_PLAN_COMMAND_ORIGIN:command,BUILDTRACK_PLAN_COMMAND_SECRET:'c3'.repeat(32),
    BUILDTRACK_PLAN_READER_SECRET:key,BUILDTRACK_PLAN_SYNC_SECRET:sync};
  for(const [k,v] of Object.entries(flags))vi.stubEnv(k,v as string);
  holder.auth.mockResolvedValue({token,authUser:{id:actor,is_anonymous:false}});
  const fault={primary:false,changed:false,stale:false,tamper:false,disable:false};
  const order:string[]=[];
  holder.reader=createPlanJournalReader({minimum:head,pool:{async query({values}:{values:string[]}){
    if(fault.primary)throw Error('PENDING');
    const changed=fault.changed&&order.at(-1)==='account';
    order.push('journal');
    return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge:values[2],observedAt:Date.now(),
      ...(changed?{generation:randomUUID(),revision:'1'}:{})}}]};
  }}});
  const env={...modes,PLAN_ACCOUNT_MODE:'projection-v1',PLAN_COMMAND_PILOT:JSON.stringify({org,site,baseline,issuer,admissions}),
    PLAN_DB:x.opts.db,PLAN_READER_SECRET:key,PLAN_SYNC_SECRET:sync,PLAN_PHOTO_SECRET:'d4'.repeat(32),
    PLAN_MEDIA_SECRET:'e5'.repeat(32),PLAN_AUTH_ISSUER:issuer,PLAN_AUTH_PUBLISHABLE_KEY:'sb_publishable_'+key,
    PLAN_ACCOUNTS:{connectionString:'postgresql://account.invalid/db'},PLAN_FENCE:{async verifyFence(claim:Row){
      const {ddlFenced,...proof}=await x.opts.verifyExternalFence(claim);
      return {...proof,liveReadersOnly:true,journalFenced:true};
    }}};
  const {session_id}=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
  const account={...x.flags.role,site,baseline,session_id,not_after_ms:Date.now()+100000};
  class Pool {
    async connect(){
      order.push('account');
      return {async query(sql:string){
        if(sql.includes('plan_v3_live_account'))return {rows:[account]};
        if(sql==='COMMIT')return {command:sql};
        assert.match(sql,/^(BEGIN |SET LOCAL |ROLLBACK)/);
      },release(){}};
    }
    async end(){}
  }
  const worker=createLiveReader({Pool,async send(path:string){
    assert.equal(path,issuer+'/user');
    return Response.json({id:actor,is_anonymous:false});
  }});
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    order.push('live');
    assert.equal(url,live+'/private/plan-v3/read-progress');
    assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
    assert.deepEqual(JSON.parse(String(init.body)),source.query);
    const reply=await worker.fetch(new Request(url,init),env);
    if(fault.disable)vi.stubEnv('PLAN_JOURNAL_PROGRESS_MODE',undefined);
    if(fault.stale)reply.headers.set('x-bt-journal-until',String(Date.now()-1));
    if(fault.tamper){
      const data=await reply.json();
      return Response.json({...data,payload:data.payload.replace('"parts":null','"parts":{}')},{headers:reply.headers});
    }
    return reply;
  });
  const call=(client='web',extra:Row={})=>readPlanProgress(new Request('https://app.invalid/api/plan-command/read-progress',
    {method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json','x-buildtrack-client':client,
      'x-buildtrack-media-protocol':'3','x-buildtrack-build':'2026'},
    body:JSON.stringify({plan,sourceRef:source.query.sourceRef,...extra})}));
  return {call,fault,flags,order,expected:{...source.query,document:JSON.parse(source.payload).document}};
}
for(const client of ['web','android'])it(client+' reads only the verified editor projection via the actual live signer and Worker',async()=>{
  const x=await setup();
  const response=await x.call(client);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(await response.json(),x.expected);
  assert.deepEqual(x.order,['journal','live','account','account','journal']);
});
it('no command-reader fallback, incomplete proof, switched generation, expired grant or client-submitted actor',async()=>{
  const x=await setup();
  for(const k of ['PLAN_JOURNAL_PROGRESS_MODE','PLAN_JOURNAL_SYNC_MODE','PLAN_JOURNAL_READ_PG',
    'PLAN_JOURNAL_MODE','PLAN_LIVE_READS_V3_MODE','BUILDTRACK_PLAN_READER_SECRET']){
    vi.stubEnv(k,undefined);assert.equal((await x.call()).status,503);vi.stubEnv(k,x.flags[k as keyof typeof x.flags]);
  }
  assert.equal((await x.call('ios')).status,426);
  assert.equal((await x.call('web',{actor:randomUUID()})).status,400);
  assert.deepEqual(x.order,[]);
  for(const k of ['primary','tamper','stale','disable','changed'] as const){
    x.fault[k]=true;
    const r=await x.call();
    assert.equal(r.status,503,k);
    assert.equal(await r.text(),'');
    x.fault[k]=false;
    vi.stubEnv('PLAN_JOURNAL_PROGRESS_MODE','sheet-v1');
  }
  assert.equal(x.order.filter(k=>k==='live').length,4);
});
