import {strict as assert} from 'node:assert';
import {createHash,randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {beforeEach,afterEach,it,vi} from 'vitest';
import {resolveReservePhoto} from '../vercel-app/lib/plan-photo-v3';
import {syncPlanLists} from '../vercel-app/lib/plan-sync-v3';
import rows from '../vercel-app/lib/eu-inventory.json';

const {auth,gate,rate,legacy,state}=vi.hoisted(()=>({auth:vi.fn(),gate:vi.fn(),rate:vi.fn(),legacy:vi.fn(),
  state:{reader:undefined as unknown}}));
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:auth,checkPrivateMediaClient:gate}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:rate}));
vi.mock('../vercel-app/lib/r2',()=>({getPinnedR2Photo:legacy}));
vi.mock('../vercel-app/lib/plan-journal-primary-v3.mjs',()=>({primaryJournalReader:()=>state.reader}));
const origin='https://live.fixture.workers.dev',actor=randomUUID(),org=randomUUID(),site='site',epoch=randomUUID();
const generation=randomUUID(),scope={org,site,epoch,generation,revision:'3'},revision=scope.revision;
const account='a'.repeat(32),bucket='private-media',plans='private-drawings',asset=randomUUID(),reserve='one',plan='a';
const photo='photos/image.jpg',ref='btmedia://'+asset,etag='b'.repeat(32),modified='Fri, 01 Jan 2021 00:00:00 GMT';
const image=new Uint8Array([255,216,255,1,2,3,4,5,6,7,8,9,255,217]);
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const original=rows.slice(),inventory=rows as unknown[];
const control={enabled:true,photos_private:true,documents_private:true};
const headers={'content-type':'application/json','x-buildtrack-client':'android','x-buildtrack-build':'12',
  'x-buildtrack-media-protocol':'1',authorization:'Bearer test.private.token'};
const file=(name:string)=>pathToFileURL(resolve(import.meta.dirname,'../cloudflare/'+name+'.mjs')).href;
const request=(path:string,data:unknown)=>new Request('https://app.invalid/api/'+path,{method:'POST',headers,body:JSON.stringify(data)});
const trace:string[]=[];
beforeEach(()=>{
  trace.length=0;
  const proof=digest(['eu1',org,asset,'r2','photos',digest(photo),'ready','','','','',''].join('\n'));
  inventory.splice(0,inventory.length,[digest(photo),proof,image.length,etag,false]);
  const env={PLAN_LIVE_READS_V3_MODE:'active',PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',
    PLAN_PHOTO_V3_MODE:'active',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    BUILDTRACK_PLAN_LIVE_READER_ORIGIN:origin,BUILDTRACK_PLAN_PHOTO_ORIGIN:origin,BUILDTRACK_PLAN_SYNC_ORIGIN:origin,
    BUILDTRACK_PLAN_SYNC_SECRET:'a3'.repeat(32),BUILDTRACK_PLAN_PHOTO_SECRET:'b2'.repeat(32),
    PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_READ_PG:'stub',PLAN_JOURNAL_SYNC_MODE:'complete-v1',
    PLAN_JOURNAL_PHOTO_MODE:'eu-v1',BT_EU_MODE:'preview',VERCEL_ENV:'preview',
    BT_EU_ACCOUNT:account,BT_EU_MEDIA:bucket,BT_EU_PLANS:plans,BT_EU_SCOPE_PIN:digest(JSON.stringify(inventory)),
    BT_EU_ACCESS_KEY_ID:'3'.repeat(32),BT_EU_SECRET_ACCESS_KEY:'4'.repeat(64)};
  for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
  gate.mockReturnValue({allowed:true});rate.mockReturnValue({allowed:true});
  auth.mockResolvedValue({authUser:{id:actor},token:'test.private.token'});
});
afterEach(()=>{
  inventory.splice(0,inventory.length,...original);state.reader=undefined;
  vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();
});
async function publish(view:unknown){
  const {buildPlanJournalManifest,createPlanJournalReader}=await import(file('plan-journal-projection-v3'));
  const {head,manifest}=buildPlanJournalManifest(scope,[view]);
  vi.stubEnv('PLAN_JOURNAL_READ_MINIMUM',JSON.stringify(head));
  state.reader=createPlanJournalReader({minimum:head,pool:{async query({values}:{values:string[]}){
    trace.push('primary');
    return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge:values[2],observedAt:Date.now()}}]};
  }}});
  return manifest;
}
it('verifies a complete snapshot larger than one MiB and applies known hints only after verification',async()=>{
  const kind='reserves',query={actor,org,site,kind};
  const items=Array.from({length:60},(_,i)=>['r'+i,'0/1/(1,'+i+')',{id:'r'+i,organization_id:org,
    chantier_id:site,title:'x'.repeat(21000)}]);
  const payload=JSON.stringify({control,data:{owner:actor,kind,org,count:items.length,items}});
  const manifest=await publish({query,payload});
  let changed=false;
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    trace.push('worker');assert.equal(url,origin+'/private/plan-v3/sync');
    assert.deepEqual(JSON.parse(String(init.body)),{...query,known:{}});
    return Response.json({manifest,generation,revision,payload:changed?payload.replace('xxxxx','yyyyy'):payload});
  });
  const run=()=>syncPlanLists(request('plan-sync-v3',{p_known:{r0:items[0][1]},p_owner:actor,p_org:org,p_kind:kind}));
  const reply=await run();assert.equal(reply.status,200);
  const data=await reply.json();
  assert.equal(data.items[0][2],null);assert.deepEqual(data.items[1],items[1]);assert.equal(data.count,60);
  assert.deepEqual(trace,['primary','worker','primary']);
  changed=true;assert.notEqual((await run()).status,200);
  vi.stubEnv('PLAN_JOURNAL_SYNC_MODE',undefined);assert.notEqual((await run()).status,200);
});
it('uses an exact actor photo grant before and after the conditional EU read and never retries legacy storage',async()=>{
  const {createJournalPhotoRegistry}=await import(file('plan-journal-photo-v3'));
  const registry=createJournalPhotoRegistry({rows,scopePin:digest(JSON.stringify(rows)),account,bucket,plans});
  const projection={visible:{actor,org,site:{id:site},plan:{id:plan},pins:[{id:reserve,plan_id:plan}]},
    service:{authority:{user_id:actor,organization_id:org,role:'admin',membership_status:'active'},control,project:site,plan}};
  const view=registry.view(scope,{actor,projections:new Map([[plan,projection]]),
    reserves:{kind:'reserves',org,owner:actor,count:1,items:[[reserve,'0/1/(1,1)',{id:reserve,organization_id:org,
      chantier_id:site,archived_at:null,deleted_at:null,plan_id:plan,photo_uri:ref,photos:[]}]]},
    inventory:{assets:[{id:asset,organization_id:org,status:'ready',bucket:'photos',object_key:photo,provider:'r2',deleted_at:null}],
      links:[{resource_type:'reserves',resource_id:reserve,organization_id:org,asset_id:asset,slot:'photo_uri'}],
      expected:{assets:1,links:1,photos:1}},
    heads:new Map([[photo,{ok:true,account,bucket,key:photo,bytes:image.length,etag,modified,format:'image/jpeg'}]])});
  const manifest=await publish(view),until=Date.now()+60000;
  let invalid=false,reads=0;
  vi.stubGlobal('fetch',async(url:Request|string,init:RequestInit)=>{
    if(typeof url==='string'){
      trace.push('worker');assert.equal(url,origin+'/private/plan-v3/photo');
      const echo=JSON.parse(String(init.body)),nonce=new Headers(init.headers).get('x-bt-nonce')!;
      return Response.json({candidate:{manifest,revision,generation,payload:view.payload},decision:{
        ...echo,gen:generation,asset,plan:invalid&&reads>1?'foreign':plan,key:photo,etag,modified,bytes:image.length,
        format:'image/jpeg',until}},{headers:{'x-bt-photo-nonce':nonce}});
    }
    reads++;trace.push('eu');
    assert.equal(url.url,'https://'+account+'.eu.r2.cloudflarestorage.com/'+bucket+'/'+photo);
    assert.equal(url.headers.get('if-match'),'"'+etag+'"');
    assert.ok(url.headers.get('authorization')?.includes('if-match'));
    return new Response(image,{headers:{'last-modified':modified,etag:'"'+etag+'"',
      'content-type':'image/jpeg','content-length':String(image.length)}});
  });
  const run=()=>resolveReservePhoto(request('plan-photo-v3',{site,reserve,ref}));
  const response=await run();assert.equal(response.status,200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),image);
  assert.deepEqual(trace,['primary','worker','primary','eu','primary','worker','primary']);
  invalid=true;
  const blocked=await run();assert.notEqual(blocked.status,200);assert.equal((await blocked.arrayBuffer()).byteLength,0);
  assert.equal(reads,2);assert.equal(legacy.mock.calls.length,0);
});
