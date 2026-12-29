import { strict as assert } from 'node:assert';
import { createHash, createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { resolvePlanFiles } from '../vercel-app/lib/plan-media-v3';

const {auth,gate,rate,sign}=vi.hoisted(()=>({auth:vi.fn(),gate:vi.fn(),rate:vi.fn(),sign:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:auth,checkPrivateMediaClient:gate}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:rate}));
vi.mock('../vercel-app/lib/r2',()=>({presignR2Read:sign,r2EndpointHost:()=> 'fixtures.r2.cloudflarestorage.com'}));
const org='11111111-2222-4333-8444-555555555555',site='school';
const actor='22222222-3333-4444-8555-666666666666',assetId='33333333-4444-4555-8666-777777777777';
const origin='https://files.fixture.workers.dev', path='/private/plan-v3/media', key='73'.repeat(32);
const plans=[{id:'one',ref:'btmedia://'+assetId},{id:'two',ref:'https://files.invalid/b.pdf'}];
const config={
  PLAN_READER_V3_MODE:'active', PLAN_SYNC_V3_MODE:'active', PLAN_MEDIA_V3_MODE:'active',
  PLAN_READER_V3_ORG:org, PLAN_READER_V3_SITE:site, BUILDTRACK_PLAN_MEDIA_ORIGIN:origin,
  BUILDTRACK_PLAN_MEDIA_SECRET:key, BUILDTRACK_PLAN_READER_SECRET:'26'.repeat(32),
  BUILDTRACK_PLAN_SYNC_SECRET:'18'.repeat(32),
};
const doc=()=>({actor,org,site,role:'conducteur',control:{enabled:true,documents_private:true,photos_private:true,details:{minimum_media_protocol:1}},
  validUntil:Date.now()+300000,assets:plans.map(({id,ref},i)=>({id,ref,candidate:{
    resource_id:id,resource_type:'site_plans',organization_id:org,asset_id:i?actor:assetId,object_key:id+'.pdf',
    bucket:'documents',provider:'r2',status:i?'legacy':'ready',legacy_url:i?ref:null,
  }}))});
const send=vi.fn<typeof fetch>();
function req(body=JSON.stringify({site,plans}),extra:Record<string,string>={},signal?:AbortSignal) {
  return new Request('https://app.invalid/api/plan-media-v3',{method:'POST',signal,body,headers:{
    Authorization:'Bearer session','Content-Type':'application/json','x-buildtrack-client':'android',
    'x-buildtrack-build':'1000','x-buildtrack-media-protocol':'1',...extra,
  }});
}
beforeEach(()=>{
  for(const [k,v] of Object.entries(config))vi.stubEnv(k,v);
  auth.mockResolvedValue({authUser:{id:actor},token:'private'});
  gate.mockReturnValue({allowed:true});
  rate.mockReturnValue({allowed:true});
  sign.mockImplementation(async (object:string,ttl:number)=>({expiresIn:ttl,
    url:'https://fixtures.r2.cloudflarestorage.com/'+object+'?X-Amz-Signature=fixture&X-Amz-Expires='+ttl}));
  send.mockImplementation(async()=>Response.json(doc()));
  vi.stubGlobal('fetch',send);
});
afterEach(()=>{ vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks(); });

it('round trips a published D1 generation through the signed Worker and stops after revocation',async()=>{
  const file=(name:string)=>pathToFileURL(resolve(import.meta.dirname,'../cloudflare/'+name)).href;
  const {default:worker}=await import(file('plan-media-v3.mjs'));
  const demo=await import(file('plan-d1-fixture.mjs'));
  const cleanups:Array<()=>void>=[];
  try {
    const {opts,open,sql}=await demo.fixture({after:(fn:()=>void)=>cleanups.push(fn)});
    const {visible}=await open();
    vi.stubEnv('PLAN_READER_V3_ORG',demo.org);
    vi.stubEnv('PLAN_READER_V3_SITE',demo.site);
    auth.mockResolvedValue({authUser:{id:demo.actor}});
    send.mockImplementation(async (url,init)=>worker.fetch(new Request(url,init),{
      PLAN_DB:opts.db,PLAN_MEDIA_SECRET:key,
    }));
    const body=JSON.stringify({site:demo.site,plans:[{id:demo.plan,ref:visible.plan.uri}]});
    const response=await resolvePlanFiles(req(body));
    assert.equal(response.status,200);
    const assets=(await response.json()).assets;
    assert.equal(assets.length,1);
    assert.equal(assets[0].ref,visible.plan.uri);
    assert.equal(sign.mock.calls[0][0],'plans/a');
    sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
    assert.equal((await resolvePlanFiles(req(body))).status,403);
    assert.equal(sign.mock.calls.length,1);
  } finally {for(const fn of cleanups)fn();}
});

it('binds only the ordered id/reference pairs and user to the Worker without forwarding credentials',async()=>{
  const response=await resolvePlanFiles(req());
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal(send.mock.calls.length,1);
  const [url,init]=send.mock.calls[0];
  assert.equal(url,origin+path);
  assert.equal(init?.credentials,'omit');
  assert.equal(init?.redirect,'error');
  const headers=new Headers(init?.headers);
  assert.equal(headers.has('authorization'),false);
  const raw=JSON.stringify({actor,org,site,plans});
  assert.equal(init?.body,raw);
  const parts=['POST',path,headers.get('x-bt-time'),headers.get('x-bt-nonce'),createHash('sha256').update(raw).digest('hex')];
  assert.equal(headers.get('x-bt-sig'),createHmac('sha256',key).update(parts.join('\n')).digest('hex'));
  const {assets}=await response.json();
  assert.equal(assets.length,2);
  assert.deepEqual(Object.keys(assets[0]).sort(),['assetId','expiresAt','ref','url']);
  assert.deepEqual(assets.map((x:{ref:string})=>x.ref),plans.map(p=>p.ref));
  assert.deepEqual(sign.mock.calls,[['one.pdf',180],['two.pdf',180]]);
});

it('does not contact the Worker on invalid scope, unsupported methods, anonymous users or malformed input',async()=>{
  for (const body of [JSON.stringify({site,plans,actor}),JSON.stringify({site:'other',plans}),
    JSON.stringify({site,plans:[plans[0],plans[0]]}),JSON.stringify({site,plans:[{...plans[1],ref:'ref?private'}]}),
    '{"site":"s","site":"school","plans":[]}',JSON.stringify({site,plans:[]}), 'x'.repeat(70000)]) {
    assert.equal((await resolvePlanFiles(req(body))).status,400);
  }
  assert.equal((await resolvePlanFiles(req(undefined,{'x-buildtrack-build':'NaN'}))).status,426);
  assert.equal((await resolvePlanFiles(new Request('https://app.invalid'))).status,405);
  auth.mockResolvedValueOnce(null).mockResolvedValueOnce({authUser:{id:actor,is_anonymous:true}})
    .mockRejectedValueOnce(Error('temporary'));
  for (const status of [401,403,503])assert.equal((await resolvePlanFiles(req())).status,status);
  rate.mockReturnValueOnce({allowed:false});
  assert.equal((await resolvePlanFiles(req())).status,429);
  for(const name of ['PLAN_MEDIA_V3_MODE','PLAN_SYNC_V3_MODE','PLAN_READER_V3_MODE','BUILDTRACK_PLAN_MEDIA_ORIGIN','BUILDTRACK_PLAN_MEDIA_SECRET']){
    const field=name as keyof typeof config;
    vi.stubEnv(name,'');
    assert.equal((await resolvePlanFiles(req())).status,503);
    vi.stubEnv(name,config[field]);
  }
  vi.stubEnv('BUILDTRACK_PLAN_READER_SECRET',key);
  assert.equal((await resolvePlanFiles(req())).status,503);
  assert.equal(send.mock.calls.length,0);
  assert.equal(sign.mock.calls.length,0);
});

it('rejects a partial, expired, reordered, cross-site, wrong-policy or substituted projection before signing',async()=>{
  for(const bad of [{actor:org},{org:actor},{site:'elsewhere'},{role:'guest'},{control:{enabled:false}},
    {control:{...doc().control,documents_private:false}},{control:{...doc().control,details:{minimum_android_build:'NaN'}}},
    {validUntil:Date.now()+50000},{assets:doc().assets.slice(0,1)},{assets:doc().assets.reverse()}]){
    send.mockResolvedValueOnce(Response.json({...doc(),...bad}));
    assert.notEqual((await resolvePlanFiles(req())).status,200);
  }
  for(const change of [{resource_id:'one'},{organization_id:actor},{resource_type:'documents'},{legacy_url:'changed'},
    {provider:'supabase'},{status:'removed'},{bucket:'photos'},{object_key:'../other.pdf'}]){
    const v=doc();
    Object.assign(v.assets[1].candidate,change);
    send.mockResolvedValueOnce(Response.json(v));
    assert.equal((await resolvePlanFiles(req())).status,403);
  }
  gate.mockReturnValueOnce({allowed:false,status:426});
  assert.equal((await resolvePlanFiles(req())).status,426);
  assert.equal(sign.mock.calls.length,0);
});

it('never returns partial URLs on signer failure, Worker error, cancellation or expiration',async()=>{
  send.mockRejectedValueOnce(Error('network')).mockResolvedValueOnce(new Response(null,{status:403}));
  sign.mockRejectedValueOnce(Error('signing')).mockResolvedValueOnce({url:'https://wrong.invalid/',expiresIn:180});
  for (const status of [503,403,503]){
    const res=await resolvePlanFiles(req());assert.equal(res.status,status);assert.equal(await res.text(),'');
  }
  const cancel=new AbortController();
  sign.mockImplementationOnce(async()=>{cancel.abort();return {url:'https://wrong.invalid/',expiresIn:180};});
  const aborted=await resolvePlanFiles(req(undefined,{},cancel.signal));
  assert.equal(aborted.status,503);assert.equal(await aborted.text(),'');
  send.mockResolvedValueOnce(Response.json({...doc(),validUntil:Date.now()+90000}));
  const short=await resolvePlanFiles(req(undefined,{'x-buildtrack-client':'ios'}));
  assert.equal(short.status,200);
  assert.ok(sign.mock.calls.slice(-2).every(([,ttl])=>ttl>=60 && ttl<=85));
});

it('requires a separate web switch and a single same-origin request before checking the user',async()=>{
  const body=JSON.stringify({site,plans:plans.slice(0,1)});
  const headers={'x-buildtrack-client':'web','origin':'https://app.invalid','sec-fetch-site':'same-origin'};
  vi.stubEnv('PLAN_WEB_MEDIA_V3_MODE','');
  assert.equal((await resolvePlanFiles(req(body,headers))).status,426);
  vi.stubEnv('PLAN_WEB_MEDIA_V3_MODE','active');
  for(const request of [
    req(body,{'x-buildtrack-client':'web'}), req(body,{...headers,origin:'https://other.invalid'}),
    req(body,{...headers,'sec-fetch-site':'cross-site'}), req(undefined,headers),
    req(body,{...headers,'x-buildtrack-media-protocol':'invalid'}),
    new Request('https://app.invalid/api/plan-media-v3?ref=unsafe',{method:'POST',headers:req(body,headers).headers,body}),
  ]) assert.ok([403,426].includes((await resolvePlanFiles(request)).status));
  assert.equal(auth.mock.calls.length,0);
  assert.equal(send.mock.calls.length,0);
  assert.equal(sign.mock.calls.length,0);
  auth.mockResolvedValueOnce(null);
  assert.equal((await resolvePlanFiles(req(body,headers))).status,401);
  assert.equal(send.mock.calls.length,0);
  send.mockResolvedValueOnce(new Response(null,{status:403}));
  assert.equal((await resolvePlanFiles(req(body,headers))).status,403);
  assert.equal(sign.mock.calls.length,0);
  send.mockResolvedValueOnce(Response.json({...doc(),assets:doc().assets.slice(0,1)}));
  const result=await resolvePlanFiles(req(body,headers));
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  assert.equal((await result.json()).assets[0].ref,plans[0].ref);
  assert.deepEqual(sign.mock.calls,[['one.pdf',180]]);
});

it('takes a web selection through the real media Worker, rejects a withdrawn D1 generation and keeps signed links out of the viewer',async()=>{
  const {webPdfClaim,openWebPdf}=await import('../vercel-app/lib/web-plan-media-v3');
  const file=(name:string)=>pathToFileURL(resolve(import.meta.dirname,'../cloudflare/'+name)).href;
  const {default:worker}=await import(file('plan-media-v3.mjs'));
  const demo=await import(file('plan-d1-fixture.mjs'));
  const cleanups:Array<()=>void>=[];
  try {
    const {opts,sql,list}=await demo.fixture({after:(fn:()=>void)=>cleanups.push(fn)});
    for (const [k,v] of Object.entries({
      PLAN_READER_V3_ORG:demo.org, PLAN_READER_V3_SITE:demo.site, PLAN_WEB_MEDIA_V3_MODE:'active',
      NEXT_PUBLIC_PLAN_MEDIA_V3_ORG:demo.org,NEXT_PUBLIC_PLAN_SYNC_V3_ORG:demo.org,
      NEXT_PUBLIC_PLAN_MEDIA_V3_SITE:demo.site,
    })) vi.stubEnv(k,v);
    const claim=webPdfClaim(demo.actor,{id:demo.actor,organization_id:demo.org,role:'conducteur'},
      list('site_plans')[0][2],true);
    assert.ok(claim);
    auth.mockResolvedValue({authUser:{id:demo.actor}});
    const fileUrl='https://fixtures.r2.cloudflarestorage.com/plans/a?X-Amz-Expires=180&X-Amz-Signature='+'1'.repeat(64);
    sign.mockResolvedValue({expiresIn:180,url:fileUrl});
    const requests:string[]=[];
    send.mockImplementation(async (url,init)=>{
      const h=new Headers(init?.headers);
      if (url==='/api/plan-media-v3') {
        requests.push('web');
        assert.equal(h.get('authorization'),'Bearer mock');
        assert.equal(init?.mode,'same-origin');
        h.set('origin','https://app.invalid');
        h.set('sec-fetch-site','same-origin');
        return resolvePlanFiles(new Request('https://app.invalid'+url,{...init,headers:h}));
      }
      assert.equal(h.get('authorization'),null);
      if (url===origin+path) {
        requests.push('worker');
        return worker.fetch(new Request(url,init),{PLAN_DB:opts.db,PLAN_MEDIA_SECRET:key});
      }
      assert.equal(url,fileUrl);
      assert.equal(init?.credentials,'omit');
      assert.equal(init?.cache,'no-store');
      assert.equal(init?.redirect,'error');
      requests.push('object');
      return new Response('%PDF-1.7 fixture');
    });
    function select() {
      return new Promise<{url:string;status:string}>(resolve=>{
        const task=openWebPdf(claim!,async()=>({user:{id:demo.actor},access_token:'mock'}),resolve);
        cleanups.push(task.close);
      });
    }
    const first=await select();
    assert.equal(first.status,'ready');
    assert.match(first.url,/^blob:/);
    assert.doesNotMatch(JSON.stringify(first),/r2\.cloudflarestorage|Signature/);
    cleanups.pop()!();
    sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
    assert.deepEqual(await select(),{status:'error',url:''});
    assert.deepEqual(requests,['web','worker','object','web','worker']);
    assert.equal(sign.mock.calls.length,1);
  } finally {for(const fn of cleanups.reverse())fn();}
});

it('requires 65 seconds left on the approval to issue a one-minute PDF link',async()=>{
  const now=Date.now();
  const clock=vi.spyOn(Date,'now').mockReturnValue(now);
  try{
    for(const delta of [60000,64000,64999]){
      send.mockResolvedValueOnce(Response.json({...doc(),validUntil:now+delta}));
      assert.equal((await resolvePlanFiles(req())).status,403);
    }
    assert.equal(sign.mock.calls.length,0);
    send.mockResolvedValueOnce(Response.json({...doc(),validUntil:now+65000}));
    assert.equal((await resolvePlanFiles(req())).status,200);
    assert.deepEqual(sign.mock.calls,[['one.pdf',60],['two.pdf',60]]);
    sign.mockClear();
    clock.mockReturnValue(now+1);
    send.mockResolvedValueOnce(Response.json({...doc(),validUntil:now+65000}));
    assert.equal((await resolvePlanFiles(req())).status,403);
    assert.equal(sign.mock.calls.length,0);
  }finally{clock.mockRestore();}
});

it('routes only the pinned PDF revision to the EU signer after live permission and object checks',async()=>{
  const {pdfPin}=await import('../vercel-app/lib/plan-pdf-eu');
  const account='d'.repeat(32),bucket='private-plans',revision='a'.repeat(64),etag='3'.repeat(32);
  const scope={org,site,id:plans[0].id,assetId,key:'one.pdf',ref:plans[0].ref,revision};
  const pin=pdfPin(account,bucket,scope);
  for(const name of Object.keys(scope))assert.notEqual(pdfPin(account,bucket,{...scope,[name]:'f'.repeat(64)}),pin);
  for(const [k,v] of Object.entries({PLAN_PDF_EU_MODE:'active',PLAN_PDF_EU_ACCOUNT:account,
    PLAN_PDF_EU_BUCKET:bucket,PLAN_PDF_EU_INDEX:pin+':'+etag+':8192',
    PLAN_PDF_EU_ACCESS_KEY:'3'.repeat(32),PLAN_PDF_EU_SECRET:'5'.repeat(64)}))vi.stubEnv(k,v);
  const input=doc();
  for(const a of input.assets)Object.assign(a,{revision});
  let tag=etag;
  const seen:string[]=[];
  send.mockImplementation(async (arg)=>{
    if(typeof arg==='string')return Response.json(input);
    assert.ok(arg instanceof Request);
    seen.push(arg.method);
    assert.equal(arg.url,'https://'+account+'.eu.r2.cloudflarestorage.com/'+bucket+'/one.pdf');
    assert.equal(arg.headers.get('if-match'),'"'+etag+'"');
    assert.match(arg.headers.get('authorization')??'',/if-match/);
    return new Response(null,{headers:{etag:'"'+tag+'"','content-length':'8192','content-type':'application/pdf'}});
  });
  const result=await resolvePlanFiles(req());
  assert.equal(result.status,200);
  const grants=(await result.json()).assets;
  assert.equal(new URL(grants[0].url).hostname,account+'.eu.r2.cloudflarestorage.com');
  assert.equal(new URL(grants[1].url).hostname,'fixtures.r2.cloudflarestorage.com');
  assert.deepEqual(seen,['HEAD']);
  assert.equal(sign.mock.calls.length,1);
  tag='4'.repeat(32);
  assert.equal((await resolvePlanFiles(req())).status,503);
  assert.equal(sign.mock.calls.some(c=>c[0]==='one.pdf'),false);
  Object.assign(input.assets[0],{revision:'b'.repeat(64)});
  assert.equal((await resolvePlanFiles(req())).status,200);
  assert.deepEqual(seen,['HEAD','HEAD']);
  Object.assign(input.assets[0],{revision:undefined});
  assert.equal((await resolvePlanFiles(req())).status,503);
  Object.assign(input.assets[0],{revision});
  input.assets[1].candidate.bucket='photos';
  assert.equal((await resolvePlanFiles(req())).status,403);
  assert.deepEqual(seen,['HEAD','HEAD']);
});

it('binds the full EU inventory to a single authorized revision without legacy fallback on Android and web',async()=>{
  const {pdfPin}=await import('../vercel-app/lib/plan-pdf-eu');
  const {default:inventory}=await import('../vercel-app/lib/eu-inventory.json') as {default:unknown[]};
  const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
  const account='d'.repeat(32),bucket='private-plans',revision='a'.repeat(64),etag='3'.repeat(32);
  const scope={org,site,id:plans[0].id,assetId,key:'no-extension',ref:plans[0].ref,revision};
  const pin=pdfPin(account,bucket,scope);
  const row=[digest(scope.key),digest('opaque'),8192,etag,true];
  const photo=[digest('photo.jpg'),digest('image'),190,'2'.repeat(32),false];
  const setRows=(...rows:unknown[][])=>{
    inventory.splice(0,inventory.length,...rows.sort((a,b)=>String(a[0])<String(b[0])?-1:1));
    vi.stubEnv('BT_EU_SCOPE_PIN',digest(JSON.stringify(inventory)));
  };
  const vars={PLAN_PDF_EU_MODE:'inventory-v1',BT_EU_MODE:'preview',VERCEL_ENV:'preview',BT_EU_ACCOUNT:account,BT_EU_PLANS:bucket,
    BT_EU_MEDIA:'private-media',PLAN_PDF_EU_INDEX:pin+':'+etag+':8192',
    BT_EU_ACCESS_KEY_ID:'3'.repeat(32),BT_EU_SECRET_ACCESS_KEY:'5'.repeat(64),
    PLAN_WEB_MEDIA_V3_MODE:'active',BT_EU_WEB_ORIGIN:'https://app.invalid'};
  for(const [k,v] of Object.entries(vars))vi.stubEnv(k,v);
  const input=doc(),asset=input.assets[0];
  Object.assign(asset,{revision});
  asset.candidate.object_key=scope.key;
  input.assets=[asset];
  const body=JSON.stringify({site,plans:plans.slice(0,1)});
  const web={'x-buildtrack-client':'web',origin:'https://app.invalid','sec-fetch-site':'same-origin'};
  let heads=0;
  send.mockImplementation(async (arg,options)=>{
    if(typeof arg==='string')return Response.json(input);
    assert.ok(arg instanceof Request);
    heads++;
    assert.equal(arg.method,'HEAD');
    assert.equal(options?.redirect,'error');
    assert.equal(options?.cache,'no-store');
    assert.equal(arg.url,'https://'+account+'.eu.r2.cloudflarestorage.com/'+bucket+'/no-extension');
    assert.equal(arg.headers.get('if-match'),'"'+etag+'"');
    return new Response(null,{headers:{etag:'"'+etag+'"','content-length':'8192','content-type':'application/pdf'}});
  });
  const original=inventory.slice();
  try {
    setRows(row,photo);
    for(const headers of [web,{}]){
      const res=await resolvePlanFiles(req(body,headers));
      assert.equal(res.status,200);
      const url=new URL((await res.json()).assets[0].url);
      assert.equal(url.host,account+'.eu.r2.cloudflarestorage.com');
      assert.equal(url.pathname,'/'+bucket+'/no-extension');
      assert.equal(url.searchParams.get('X-Amz-Expires'),'180');
    }
    vi.stubEnv('BT_EU_WEB_ORIGIN','https://other.invalid');
    assert.equal((await resolvePlanFiles(req(body,web))).status,403);
    for(const [k,v] of Object.entries({BT_EU_MODE:'off',VERCEL_ENV:'production',BT_EU_PLANS:'wrong',BT_EU_MEDIA:bucket,
      BT_EU_ACCOUNT:'7'.repeat(32),BT_EU_SCOPE_PIN:digest('wrong'),PLAN_PDF_EU_ACCOUNT:account,
      BT_EU_ACCESS_KEY_ID:'',BT_EU_SECRET_ACCESS_KEY:'',R2_ACCESS_KEY_ID:vars.BT_EU_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY:vars.BT_EU_SECRET_ACCESS_KEY,PLAN_PDF_EU_INDEX:vars.PLAN_PDF_EU_INDEX+',bad'})){
      const previous=process.env[k];
      vi.stubEnv(k,v);
      assert.equal((await resolvePlanFiles(req(body))).status,503,k);
      vi.stubEnv(k,previous);
    }
    for(const rows of [[],[photo],[row,row],[[...row.slice(0,4),false]],[[...row.slice(0,2),1,etag,true]],
      [[...row.slice(0,3),'4'.repeat(32),true]],[[digest('other'),...row.slice(1)]],[row,[...photo.slice(0,4),true]]]){
      setRows(...rows);
      assert.equal((await resolvePlanFiles(req(body))).status,503);
    }
    setRows(row,photo);
    Object.assign(asset,{revision:digest('other version')});
    assert.equal((await resolvePlanFiles(req(body))).status,503);
    assert.equal(heads,2);
    assert.equal(sign.mock.calls.length,0);
    const ios=await resolvePlanFiles(req(body,{'x-buildtrack-client':'ios'}));
    assert.equal(ios.status,200);
    assert.equal(sign.mock.calls.length,1);
  } finally {inventory.splice(0,inventory.length,...original);}
});

const journal=vi.hoisted(()=>({reader:undefined as unknown}));
vi.mock('../vercel-app/lib/plan-journal-primary-v3.mjs',()=>({primaryJournalReader:()=>journal.reader}));

it('verifies the entire journal batch before any EU signature and never retries the previous bucket',async()=>{
  const {pdfPin}=await import('../vercel-app/lib/plan-pdf-eu');
  const {default:inventory}=await import('../vercel-app/lib/eu-inventory.json') as {default:unknown[]};
  const source=pathToFileURL(resolve(import.meta.dirname,'../cloudflare/plan-journal-projection-v3.mjs')).href;
  const {buildPlanJournalManifest,createPlanJournalReader}=await import(source);
  const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
  const role='conducteur',permissions={canEdit:false},grantUntil=Date.now()+240000;
  const epoch='11111111-2222-4333-8444-555555555555',generation='22222222-2222-4333-8444-555555555555';
  const scope={org,site,epoch,generation,revision:'4'};
  const account='d'.repeat(32),bucket='private-plans',etag='3'.repeat(32);
  const {control,assets}=doc();
  const expanded=assets.map(({candidate,id,ref})=>{
    const time='2026-01-03T08:03:00.000Z';
    const binding=digest(JSON.stringify([2,org,site,id,candidate.asset_id,etag,1]));
    const revision=digest(JSON.stringify([1,binding,time,1]));
    const query={actor,org,site,plan:id,compare:false};
    const payload=JSON.stringify({
      visible:{actor,org,site:{id:site},plan:{id,uri:ref,uploaded_at:time,revision_number:1},
        plans:[{id,file_type:'pdf',revision_number:1}]},
      service:{authority:{user_id:actor,organization_id:org,role,permissions_override:permissions,membership_status:'active'},
        control,project:site,plan:id,candidates:[candidate],uri:ref,uploaded_at:time,revision_number:1,
        prepared:{assetId:candidate.asset_id,etag,version:2,manifest:{version:2,binding}}}});
    const pin=pdfPin(account,bucket,{org,site,id,assetId:candidate.asset_id,key:candidate.object_key,ref,revision});
    return {view:{query,payload,mediaUntil:grantUntil},asset:{id,ref,candidate,revision},pin};
  });
  const {head,manifest}=buildPlanJournalManifest(scope,expanded.map(x=>x.view));
  const trace:string[]=[];
  let changed=false,cutover=false;
  journal.reader=createPlanJournalReader({minimum:head,pool:{
    async query({values}:{values:string[]}){
      trace.push('primary');
      return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge:values[2],observedAt:Date.now(),
        ...(cutover&&trace.includes('worker')?{revision:'5'}:{})}}]};
    },
  }});
  const claims=Buffer.from(JSON.stringify({sub:actor,exp:Math.floor(Date.now()/1000)+105})).toString('base64url');
  auth.mockResolvedValue({authUser:{id:actor},token:'synthetic.'+claims+'.test'});
  const original=inventory.slice();
  const rows=assets.map(({candidate})=>[digest(candidate.object_key),digest('opaque'),8192,etag,true]);
  inventory.splice(0,inventory.length,...rows.sort((a,b)=>String(a[0])<String(b[0])?-1:1));
  const vars={PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(head),
    PLAN_JOURNAL_READ_PG:'stub',PLAN_LIVE_READS_V3_MODE:'active',BUILDTRACK_PLAN_LIVE_READER_ORIGIN:origin,
    PLAN_PDF_EU_MODE:'inventory-v1',BT_EU_MODE:'preview',VERCEL_ENV:'preview',BT_EU_ACCOUNT:account,BT_EU_PLANS:bucket,
    BT_EU_MEDIA:'private-media',PLAN_PDF_EU_INDEX:expanded.map(x=>x.pin+':'+etag+':8192').join(','),
    BT_EU_ACCESS_KEY_ID:'3'.repeat(32),BT_EU_SECRET_ACCESS_KEY:'5'.repeat(64),BT_EU_SCOPE_PIN:digest(JSON.stringify(inventory)),
    PLAN_WEB_MEDIA_V3_MODE:'active',BT_EU_WEB_ORIGIN:'https://app.invalid'};
  for(const [k,v] of Object.entries(vars))vi.stubEnv(k,v);
  send.mockImplementation(async (arg,init)=>{
    if(typeof arg==='string'){
      trace.push('worker');
      assert.equal(arg,origin+path);
      const n=JSON.parse(String(init?.body)).plans.length;
      const chosen=structuredClone(expanded.slice(0,n).map(x=>x.asset));
      if(changed)chosen[n-1].revision=digest('other');
      const payload=JSON.stringify({org,site,actor,role,control,validUntil:grantUntil,assets:chosen,permissions,
        generation,grantUntil});
      return Response.json({generation,revision:'4',manifest,payload});
    }
    assert.ok(arg instanceof Request);
    assert.equal(arg.method,'HEAD');
    assert.equal(new URL(arg.url).hostname,account+'.eu.r2.cloudflarestorage.com');
    trace.push('head');
    return new Response(null,{headers:{etag:'"'+etag+'"','content-length':'8192','content-type':'application/pdf'}});
  });
  try{
    const web={'x-buildtrack-client':'web',origin:'https://app.invalid','sec-fetch-site':'same-origin'};
    for(const request of [req(JSON.stringify({site,plans:plans.slice(0,1)}),web),req()]){
      const res=await resolvePlanFiles(request);
      const size=request.headers.get('x-buildtrack-client')==='web'?1:2;
      assert.equal(res.status,200);
      const result=await res.json();
      assert.equal(result.assets.length,size);
      for(const item of result.assets){
        const url=new URL(item.url);
        assert.equal(url.host,account+'.eu.r2.cloudflarestorage.com');
        assert.ok(Number(url.searchParams.get('X-Amz-Expires'))<=100);
      }
      assert.deepEqual(trace.splice(0),['primary','worker','primary',...Array(size).fill('head')]);
    }
    for(const k of ['PLAN_PDF_EU_MODE','PLAN_JOURNAL_READ_MODE','PLAN_JOURNAL_READ_PG','PLAN_JOURNAL_READ_MINIMUM'] as const){
      vi.stubEnv(k,undefined);
      assert.equal((await resolvePlanFiles(req())).status,503);
      vi.stubEnv(k,vars[k]);
    }
    assert.equal((await resolvePlanFiles(req(undefined,{'x-buildtrack-client':'ios'}))).status,503);
    assert.deepEqual(trace,[]);
    changed=true;
    assert.equal((await resolvePlanFiles(req())).status,503);
    assert.deepEqual(trace.splice(0),['primary','worker']);
    changed=false;cutover=true;
    assert.equal((await resolvePlanFiles(req())).status,503);
    assert.deepEqual(trace.splice(0),['primary','worker','primary']);
    assert.equal(sign.mock.calls.length,0);
  }finally{inventory.splice(0,inventory.length,...original);journal.reader=undefined;}
});
