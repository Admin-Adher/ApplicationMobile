import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { nativePlanMediaV3, resolvePilotPdfs } from '../lib/nativePlanMediaV3';
import { clearPlanCache, getPlanCacheStats, openPilotPdf, syncPilotPdfs } from '../lib/planCache';

const state = vi.hoisted(() => ({
  platform:{OS:'android'}, owner:'', session:vi.fn(), send:vi.fn<typeof fetch>(), legacy:vi.fn(),
  disk:new Map<string,string>(), download:vi.fn(), save:vi.fn(),
}));
vi.mock('react-native', () => ({Platform:state.platform}));
vi.mock('../lib/supabaseRest', () => ({ getSupabaseAuthenticatedSession:state.session }));
vi.mock('../lib/supabase', () => ({supabase:{}}));
vi.mock('../lib/clientVersion', () => ({
  privateMediaClientHeaders:() => ({'X-BuildTrack-Client':state.platform.OS,'X-BuildTrack-Build':'1000'}),
}));
vi.mock('../lib/media', () => ({
  currentMediaCacheUserId:()=>state.owner, resolveMediaRef:state.legacy, resolveMediaRefs:state.legacy,
}));
vi.mock('expo-crypto', async () => {
  const {createHash,randomUUID} = await import('node:crypto');
  return {CryptoDigestAlgorithm:{SHA256:'sha256'},randomUUID,
    digestStringAsync:async (alg:string,data:string) => createHash(alg).update(data).digest('hex')};
});
vi.mock('expo-file-system/legacy', () => ({
  documentDirectory:'file:///mock/', downloadAsync:state.download, writeAsStringAsync:state.save,
  makeDirectoryAsync:async () => {}, readAsStringAsync:async (p:string) => state.disk.get(p),
  deleteAsync:async (p:string) => {for (const path of state.disk.keys()) if (path.startsWith(p)) state.disk.delete(path);},
  getInfoAsync:async (p:string) => ({exists:state.disk.has(p),size:state.disk.get(p)?.length}),
}));

const actor={id:'11111111-2222-4333-8444-555555555555',role:'conducteur',organizationId:'33333333-2222-4333-8444-555555555555'};
const assetId='22222222-2222-4333-8444-555555555555';
const plan={id:'one',name:'test',chantierId:'site',fileType:'pdf' as const,uri:'btmedia://'+assetId,uploadedAt:'v1'};
const legacy={...plan,id:'two',uri:'https://files.invalid/bare.pdf'};
const url='https://fixtures.r2.cloudflarestorage.com/test.pdf?X-Amz-Signature='+'1'.repeat(64)+'&X-Amz-Expires=120';
const grant=(ref=plan.uri) => ({ref,url,assetId,expiresAt:Date.now()+120000});
const current=()=>true;
const open=(online=true) => openPilotPdf(actor,plan,online,current);

beforeEach(()=>{
  vi.stubEnv('EXPO_PUBLIC_API_URL','https://server.invalid');
  vi.stubEnv('EXPO_PUBLIC_PLAN_MEDIA_V3_ORG',actor.organizationId);
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG',actor.organizationId);
  vi.stubEnv('EXPO_PUBLIC_PLAN_MEDIA_V3_SITE',plan.chantierId);
  vi.stubGlobal('fetch',state.send);
  state.platform.OS='android';state.disk.clear();state.owner=actor.id;
  state.session.mockResolvedValue({userId:actor.id,accessToken:'token'});
  state.save.mockImplementation(async (path:string,body:string) => {state.disk.set(path,body);});
  state.download.mockImplementation(async (_:string,path:string)=>{
    state.disk.set(path,'mock bytes');return {status:200,uri:path};
  });
  state.send.mockImplementation(async () => Response.json({assets:[grant()]}));
});
afterEach(()=>{
  assert.equal(state.legacy.mock.calls.length,0);
  vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();
});

it('stays dormant outside the pilot, with explicit mobile activation only',()=>{
  assert.equal(nativePlanMediaV3(actor),true);
  assert.equal(nativePlanMediaV3({...actor,organizationId:'other'}),false);
  state.platform.OS='web';assert.equal(nativePlanMediaV3(actor),false);
  state.platform.OS='ios';assert.equal(nativePlanMediaV3(actor),true);
  vi.stubEnv('EXPO_PUBLIC_PLAN_MEDIA_V3_ORG','');assert.equal(nativePlanMediaV3(actor),false);
});

it('blocks missing settings, wrong site, stale or local input and another account before any request',async()=>{
  for (const change of [{chantierId:'foreign'},{uri:'file:///mock/other.pdf'},{uri:'https://files.invalid/a.pdf?token=x'},
    {deletedAt:'removed'},{fileDeletedAt:'removed'},{isLatestRevision:false},{fileType:'image' as const}]) {
    await assert.rejects(openPilotPdf(actor,{...plan,...change},true,current));
  }
  state.session.mockResolvedValueOnce({userId:'other',accessToken:'private'});
  await assert.rejects(open());
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG','other');
  assert.equal(nativePlanMediaV3(actor),true);
  await assert.rejects(open());
  assert.equal(state.send.mock.calls.length,0);
});

it('sends one scoped batch, including bare HTTPS as a reference only and no credentials to R2',async()=>{
  state.platform.OS='ios';
  state.send.mockResolvedValueOnce(Response.json({assets:[grant(),grant(legacy.uri)]}));
  await syncPilotPdfs(actor,[plan,legacy],current);
  const [[endpoint,options]]=state.send.mock.calls;
  assert.equal(endpoint,'https://server.invalid/api/plan-media-v3');
  assert.equal(options?.method,'POST');assert.equal(options?.redirect,'error');
  assert.equal(options?.credentials,'omit');assert.equal(options?.cache,'no-store');
  assert.equal(new Headers(options?.headers).get('authorization'),'Bearer token');
  assert.equal(new Headers(options?.headers).get('x-buildtrack-client'),'ios');
  assert.deepEqual(JSON.parse(String(options?.body)),{site:'site',plans:[plan,legacy].map(p=>({id:p.id,ref:p.uri}))});
  assert.equal(state.download.mock.calls.length,2);
  assert.ok(state.download.mock.calls.every(args=>args.length===2 && args[0]===url));
  assert.doesNotMatch([...state.disk.values()].join(''),/https|token|btmedia|Signature/);
  assert.equal((await open(false)).localUri,state.download.mock.calls[0][1]);
  assert.equal(state.send.mock.calls.length,1);
});

it('rejects invalid URLs, expiry, order, scope and partial responses before downloading',async()=>{
  for (const invalid of [{url:legacy.uri},{url:url.replace('https','http')},{url:url.replace('120','55')},
    {url:url.replace('.com/','.com@bad.invalid/')},{url:url.replace('Signature','bad')},
    {expiresAt:Date.now()-1},{expiresAt:Date.now()+999999},{assetId:actor.id},{ref:legacy.uri},{extra:1}]) {
    state.send.mockResolvedValueOnce(Response.json({assets:[{...grant(),...invalid}]}));
    await assert.rejects(open());
  }
  state.send.mockResolvedValueOnce(Response.json({assets:[grant(legacy.uri),grant()]}));
  await assert.rejects(resolvePilotPdfs(actor,[plan,legacy],current));
  await assert.rejects(syncPilotPdfs(actor,[plan,legacy],current));
  assert.equal(state.download.mock.calls.length,0);
});

it('revalidates each online open, invalidates a prior file before refusal and never retries',async()=>{
  await open();await open();
  assert.equal(state.download.mock.calls.length,1);
  state.send.mockResolvedValueOnce(new Response(null,{status:403}));
  await assert.rejects(open());await assert.rejects(open(false));
  await syncPilotPdfs(actor,[plan],current);
  assert.equal(state.send.mock.calls.length,3);
  assert.equal(state.download.mock.calls.length,1);
});

it('limits offline access to a valid isolated grant and the same revision, role, owner and generation',async()=>{
  vi.useFakeTimers();
  await open();
  for (const modified of [{revisionNumber:2},{uploadedAt:'v2'},{uri:legacy.uri}])
    await assert.rejects(openPilotPdf(actor,{...plan,...modified},false,current));
  await assert.rejects(openPilotPdf({...actor,role:'admin'},plan,false,current));
  state.owner='other'; await assert.rejects(open(false)); state.owner=actor.id;
  await open(false);vi.advanceTimersByTime(120001);await assert.rejects(open(false));
  await open();await clearPlanCache();await assert.rejects(open(false));
});

it('denies malformed on-disk grants, substituted assets and a clock rollback without network fallback',async()=>{
  await open();
  const path = [...state.disk.keys()].find(p=>p.endsWith('.manifest.json'))!;
  const saved = state.disk.get(path)!;
  for (const change of [{expiresAt:'invalid'}, {expiresAt:String(Date.now()+60_000)},
    {assetId:'invalid'}, {assetId:actor.id}, {lastAccess:Date.now()+60_000}, {pending:''}]) {
    const manifest = JSON.parse(saved);
    const key = Object.keys(manifest.entries)[0];
    Object.assign(manifest.entries[key], change);
    state.disk.set(path, JSON.stringify(manifest));
    await assert.rejects(open(false));
  }
  state.disk.set(path,saved);
  await open(false);
  assert.equal(state.send.mock.calls.length,1);
});

it('rejects an account switch after dispatch or during download without storing access',async()=>{
  state.send.mockImplementationOnce(async () => {state.owner='other';return Response.json({assets:[grant()]});});
  await assert.rejects(open());assert.equal(state.download.mock.calls.length,0);
  state.owner=actor.id;
  state.download.mockImplementationOnce(async (_:string,path:string)=>{
    state.owner='other';state.disk.set(path,'mock');return {status:200,uri:path};
  });
  await assert.rejects(open());state.owner=actor.id;
  await assert.rejects(open(false));
  assert.ok([...state.disk.keys()].every(p=>!p.endsWith('.pdf')));
});

it('does not request access if invalidation cannot be saved, masks network failures',async()=>{
  state.save.mockRejectedValueOnce(Error('private'));
  await assert.rejects(open(),/PDF indisponible/);
  assert.equal(state.send.mock.calls.length,0);
  state.send.mockRejectedValueOnce(Error('token'));
  await assert.rejects(open(),/PDF indisponible/);
  assert.equal(state.send.mock.calls.length,1);
});

it('a slower accepted response cannot undo a subsequent refusal for the same PDF',async()=>{
  let begin!: () => void, finish!: (value:Response) => void;
  const started = new Promise<void>(resolve => {begin=resolve;});
  state.send.mockImplementationOnce(() => new Promise<Response>(resolve => {finish=resolve;begin();}));
  const stale = open();
  await started;
  state.send.mockResolvedValueOnce(new Response(null,{status:403}));
  await assert.rejects(open());
  finish(Response.json({assets:[grant()]}));
  await assert.rejects(stale);
  await assert.rejects(open(false));
  assert.equal(state.download.mock.calls.length,0);
});

it('a refused download is never retried with the raw reference or cached as a PDF',async()=>{
  state.download.mockImplementationOnce(async (_:string,path:string)=>{
    state.disk.set(path,'forbidden');return {status:403,uri:path};
  });
  await assert.rejects(open());await assert.rejects(open(false));
  assert.equal(state.send.mock.calls.length,1);assert.equal(state.download.mock.calls.length,1);
  assert.ok([...state.disk.keys()].every(p=>!p.endsWith('.pdf')));
});

it('partitions background grants and serializes automatic downloads',async()=>{
  const plans = Array.from({length:21},(_,i)=>({...plan,id:String(i)}));
  state.send.mockImplementation(async (_,options) => {
    const {plans:batch} = JSON.parse(String(options?.body));
    return Response.json({assets:batch.map(()=>grant())});
  });
  await syncPilotPdfs(actor,plans,current);
  assert.deepEqual(state.send.mock.calls.map(([,o])=>JSON.parse(String(o?.body)).plans.length),[10,10,1]);
  assert.equal(state.download.mock.calls.length,21);
  assert.equal(new Set(state.download.mock.calls.map(args=>args[1])).size,21);
});

const drawings = Array.from({length:11},(_,i)=>({...plan,id:String(i)}));
function acceptBatches() {
  state.send.mockImplementation(async (_,options) => {
    const {plans:batch} = JSON.parse(String(options?.body));
    return Response.json({assets:batch.map(()=>grant())});
  });
}
function pilotEntries() {
  const path = [...state.disk.keys()].find(p=>p.endsWith('.manifest.json') && p.includes('media3-'))!;
  return {path, manifest:JSON.parse(state.disk.get(path)!)};
}

it('recovers all eleven drawings on the next sync after the first grant fails, with no automatic retry',async()=>{
  acceptBatches();
  state.send.mockResolvedValueOnce(new Response(null,{status:503}));
  await assert.rejects(syncPilotPdfs(actor,drawings,current));
  assert.equal(state.send.mock.calls.length,1);
  assert.equal(state.download.mock.calls.length,0);
  assert.deepEqual(await getPlanCacheStats(),{count:0,bytes:0});
  assert.doesNotMatch(JSON.stringify(pilotEntries().manifest),/pending/);
  await syncPilotPdfs(actor,drawings,current);
  await syncPilotPdfs(actor,drawings,current);
  assert.equal(state.send.mock.calls.length,3);
  assert.equal(state.download.mock.calls.length,11);
  assert.deepEqual(await getPlanCacheStats(),{count:11,bytes:110});
  assert.equal(await clearPlanCache(),110);
  assert.deepEqual(await getPlanCacheStats(),{count:0,bytes:0});
});

it('recovers interrupted transfers, skips complete files and never reads a partial download',async()=>{
  acceptBatches();
  let transfers=0;
  state.download.mockImplementation(async (_:string,path:string)=>{
    state.disk.set(path,'mock bytes');
    if (++transfers===4) throw Error('interrupted');
    return {status:200,uri:path};
  });
  await assert.rejects(syncPilotPdfs(actor,drawings,current));
  await assert.rejects(openPilotPdf(actor,drawings[3],false,current));
  assert.deepEqual(await getPlanCacheStats(),{count:10,bytes:100});
  assert.doesNotMatch(JSON.stringify(pilotEntries().manifest),/pending/);
  await syncPilotPdfs(actor,drawings,current);
  assert.equal(transfers,12);
  for (const drawing of drawings) await openPilotPdf(actor,drawing,false,current);
  assert.deepEqual(await getPlanCacheStats(),{count:11,bytes:110});
  state.owner=assetId;
  assert.deepEqual(await getPlanCacheStats(),{count:0,bytes:0});
});

it('reclaims an abandoned reservation after process loss without trusting the old grant',async()=>{
  await open();
  const {path,manifest}=pilotEntries();
  const key=Object.keys(manifest.entries)[0];
  Object.assign(manifest.entries[key],{pending:'dead-process',expiresAt:0,size:0});
  state.disk.delete(state.download.mock.calls[0][1]);
  state.disk.set(path,JSON.stringify(manifest));
  await assert.rejects(open(false));
  await syncPilotPdfs(actor,[plan],current);
  await open(false);
  assert.equal(state.send.mock.calls.length,2);
  assert.equal(state.download.mock.calls.length,2);
});

it('never takes a live manual reservation and never restores a declined grant in background',async()=>{
  let begin!: () => void, finish!: (value:Response) => void;
  const started = new Promise<void>(resolve => {begin=resolve;});
  state.send.mockImplementationOnce(() => new Promise<Response>(resolve => {finish=resolve;begin();}));
  const manual = open();
  await started;
  await syncPilotPdfs(actor,[plan],current);
  assert.equal(state.send.mock.calls.length,1);
  await assert.rejects(open(false));
  finish(Response.json({assets:[grant()]}));
  await manual;
  state.send.mockResolvedValueOnce(new Response(null,{status:403}));
  await assert.rejects(open());
  await syncPilotPdfs(actor,[plan],current);
  await assert.rejects(open(false));
  assert.equal(state.send.mock.calls.length,2);
});

it('does not erase a newer foreground grant when a superseded batch fails',async()=>{
  let begin!: () => void, finish!: (value:Response) => void;
  const started = new Promise<void>(resolve => {begin=resolve;});
  state.send.mockImplementationOnce(() => new Promise<Response>(resolve => {finish=resolve;begin();}));
  const batch = syncPilotPdfs(actor,[plan,legacy],current);
  await started;
  const foreground=await open();
  finish(new Response(null,{status:503}));
  await assert.rejects(batch);
  assert.equal((await open(false)).localUri,foreground.localUri);
  assert.doesNotMatch(JSON.stringify(pilotEntries().manifest),/pending/);
  state.send.mockResolvedValueOnce(Response.json({assets:[grant(legacy.uri)]}));
  await syncPilotPdfs(actor,[plan,legacy],current);
  assert.equal(state.download.mock.calls.length,2);
});

it('does not recreate a cleared manifest when an outstanding request fails',async()=>{
  let begin!: () => void, finish!: (value:Response) => void;
  const started = new Promise<void>(resolve => {begin=resolve;});
  state.send.mockImplementationOnce(() => new Promise<Response>(resolve => {finish=resolve;begin();}));
  const batch = syncPilotPdfs(actor,[plan],current);
  await started;
  await clearPlanCache();
  finish(new Response(null,{status:503}));
  await assert.rejects(batch);
  assert.equal(state.disk.size,0);
});

it('removes a late timed-out download without touching a successful retry',async()=>{
  vi.useFakeTimers();
  let begin!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => {begin=resolve;});
  state.download.mockImplementationOnce((_:string,path:string)=>new Promise(resolve=>{
    finish=()=>{state.disk.set(path,'late bytes');resolve({status:200,uri:path});};
    begin();
  }));
  const timedOut=assert.rejects(open());
  await started;
  await vi.advanceTimersByTimeAsync(20001);
  await timedOut;
  const {localUri}=await open();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual([...state.disk.keys()].filter(p=>p.endsWith('.pdf')),[localUri]);
  assert.equal((await open(false)).localUri,localUri);
});

it('clears private files even when their manifest cannot be parsed',async()=>{
  await open();
  state.disk.set(pilotEntries().path,'invalid');
  await assert.rejects(open(false));
  await clearPlanCache();
  assert.equal(state.disk.size,0);
});
