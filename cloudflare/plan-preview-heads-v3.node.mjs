import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {inspectPlanHeads} from '../vercel-app/scripts/check-plan-heads-v3.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
function setup(){
  const url='https://fixture.'+'supabase.co',org=randomUUID(),site=randomUUID(),sha='a'.repeat(40);
  const env={VERCEL:'1',VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_SHA:sha,
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,NEXT_PUBLIC_SUPABASE_URL:url,
    SUPABASE_SERVICE_ROLE_KEY:randomUUID(),R2_ACCOUNT_ID:'b'.repeat(32),R2_ACCESS_KEY_ID:randomUUID().replaceAll('-',''),
    R2_SECRET_ACCESS_KEY:hash(randomUUID()),R2_BUCKET:'sample'};
  const data={site_plans:[{id:'p',uri:'btmedia://one'},{id:'r',uri:'https://old.invalid/plan'}],
    tenant_media_links:[{resource_id:'r',asset_id:'two',slot:'uri'},{resource_id:'p',asset_id:'one',slot:'auto'}],
    tenant_media_objects:[{id:'one',object_key:'plans/a.pdf'},{id:'two',object_key:'plans/b.pdf',legacy_url:'https://old.invalid/plan'}]};
  const args=[String(Date.now()+300000),'2',hash('one:a,two:b')];
  args.push(hash([sha,org,site,url,...args].join('\n')));
  const state={heads:0,conditional:0,gets:0,tag:'a'};
  class AwsClient {sign(url,options){return new Request(url,{...options,headers:{
    ...options.headers,authorization:'AWS4-HMAC-SHA256 Credential='+env.R2_ACCESS_KEY_ID+'/test',
  }});}}
  const io={AwsClient,async send(req,init){
    if(req instanceof URL){
      state.gets++;
      assert.equal(req.origin,url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
      assert.equal(req.searchParams.get('organization_id'),'eq.'+org);
      return Response.json(data[req.pathname.split('/').at(-1)],{headers:{'content-range':'0-1/2'}});
    }
    const tag='"'+(req.url.endsWith('a.pdf')?state.tag:'b')+'"';
    const conditional=req.headers.has('if-match');
    if(conditional){
      state.conditional++;
      assert.equal(req.headers.get('if-match'),tag);
      assert.equal(req.redirect,'manual');
      assert.equal(init.signal.aborted,false);
    }else{
      state.heads++;
      assert.equal(req.redirect,'error');
    }
    assert.equal(req.method,'HEAD');
    assert.equal(req.headers.has('apikey'),false);
    assert.ok(req.url.startsWith('https://'+env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/sample/plans/'));
    return new Response(null,{headers:{etag:tag,'content-length':'175',...(conditional?state.headers:{})},
      status:conditional?state.status:200});
  }};
  return {env,state,data,args,run:()=>inspectPlanHeads(env,args,io)};
}

test('preview checks both attachment types, reports counts only and checks the independent ETag set',async()=>{
  const x=setup();
  assert.deepEqual(await x.run(),{verified:2});
  assert.equal(x.state.heads,2);assert.equal(x.state.gets,3);assert.equal(x.state.conditional,2);
  x.state.tag='replaced';
  await assert.rejects(x.run(),/PLAN_HEADS/);
  assert.equal(x.state.conditional,2);
});

test('the production HEAD adapter refuses drift, redirects and encoded PDF responses after the inventory check',async()=>{
  for(const patch of [{status:412},{status:302},{headers:{etag:'"changed"'}},
    {headers:{'content-encoding':'gzip'}},{headers:{'content-range':'bytes 0-5/8'}}]){
    const x=setup();
    Object.assign(x.state,patch);
    await assert.rejects(x.run(),/PLAN_STORAGE/);
    assert.equal(x.state.heads,2);
    assert.ok(x.state.conditional>0);
  }
});

test('preview rejects a different release, tenant, host or grant before any request',async()=>{
  for(const key of ['VERCEL_ENV','VERCEL_GIT_COMMIT_SHA','PLAN_READER_V3_ORG','PLAN_READER_V3_SITE',
    'NEXT_PUBLIC_SUPABASE_URL','NODE_DEBUG','R2_BUCKET','VERCEL_TARGET_ENV']){
    const x=setup();
    x.env[key]='other.invalid';
    await assert.rejects(x.run(),/PLAN_HEADS/);
    assert.equal(x.state.heads+x.state.gets,0);
  }
});

test('unverified sources, duplicate links and unsafe keys stop all storage requests',async()=>{
  for(const change of [x=>x.site_plans[0].uri='other',x=>x.tenant_media_links[1].asset_id='two',
    x=>x.tenant_media_objects[0].object_key='../a',x=>x.tenant_media_links[0].slot='other',
    x=>x.tenant_media_objects[0].object_key='private/plan-v2/abc/image.jpg']){
    const x=setup();
    change(x.data);
    await assert.rejects(x.run(),/PLAN_HEADS/);
    assert.equal(x.state.heads,0);
  }
});

test('the preview can exercise the exact batch client and Vercel verifier in memory',async()=>{
  for(const status of [200,412]){
    const x=setup();
    const [one,two]=[randomUUID(),randomUUID()];
    const {tenant_media_objects:assets,tenant_media_links:links,site_plans:plans}=x.data;
    links[1].asset_id=assets[0].id=one;
    links[0].asset_id=assets[1].id=two;
    plans[0].uri='btmedia://'+one;
    x.args[2]=hash([one+':a',two+':b'].sort().join(','));
    x.args.push('batch');
    await assert.rejects(x.run(),/PLAN_HEADS/);
    assert.equal(x.state.heads,0);
    const e=x.env;
    x.args[3]=hash([e.VERCEL_GIT_COMMIT_SHA,e.PLAN_READER_V3_ORG,e.PLAN_READER_V3_SITE,
      e.NEXT_PUBLIC_SUPABASE_URL,...x.args.slice(0,3),'batch'].join('\n'));
    x.state.status=status;
    if(status===200){
      const result=await x.run();
      assert.equal(result.verified,2);
      assert.ok(result.batchMs>=0);
      assert.equal(x.state.conditional,2);
      assert.deepEqual(Object.keys(result),['verified','batchMs']);
    }else await assert.rejects(x.run(),/PLAN_HEAD_BATCH/);
    assert.equal(x.state.heads,2);
  }
});
