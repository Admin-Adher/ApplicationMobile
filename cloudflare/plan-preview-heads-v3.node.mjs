import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {inspectPlanHeads} from '../vercel-app/scripts/check-plan-heads-v3.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
function setup(){
  const url='https://fixture.'+'supabase.co',org=randomUUID(),site=randomUUID(),sha='a'.repeat(40);
  const env={VERCEL:'1',VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_SHA:sha,
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,NEXT_PUBLIC_SUPABASE_URL:url,
    SUPABASE_SERVICE_ROLE_KEY:randomUUID(),R2_ACCOUNT_ID:'b'.repeat(32),R2_ACCESS_KEY_ID:randomUUID(),
    R2_SECRET_ACCESS_KEY:randomUUID(),R2_BUCKET:'sample'};
  const data={site_plans:[{id:'p',uri:'btmedia://one'},{id:'r',uri:'https://old.invalid/plan'}],
    tenant_media_links:[{resource_id:'r',asset_id:'two',slot:'uri'},{resource_id:'p',asset_id:'one',slot:'auto'}],
    tenant_media_objects:[{id:'one',object_key:'plans/a.pdf'},{id:'two',object_key:'plans/b.pdf',legacy_url:'https://old.invalid/plan'}]};
  const args=[String(Date.now()+300000),'2',hash('one:a,two:b')];
  args.push(hash([sha,org,site,url,...args].join('\n')));
  const state={heads:0,gets:0,tag:'a'};
  class AwsClient {sign(url,options){return new Request(url,options);}}
  const io={AwsClient,async send(req,init){
    if(req instanceof URL){
      state.gets++;
      assert.equal(req.origin,url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
      assert.equal(req.searchParams.get('organization_id'),'eq.'+org);
      return Response.json(data[req.pathname.split('/').at(-1)],{headers:{'content-range':'0-1/2'}});
    }
    state.heads++;
    assert.equal(req.method,'HEAD');assert.equal(req.redirect,'error');
    assert.equal(req.headers.has('apikey'),false);
    assert.ok(req.url.startsWith('https://'+env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/sample/plans/'));
    return new Response(null,{headers:{etag:'"'+(req.url.endsWith('a.pdf')?state.tag:'b')+'"','content-length':'175'}});
  }};
  return {env,state,data,args,run:()=>inspectPlanHeads(env,args,io)};
}

test('preview checks both attachment types, reports counts only and checks the independent ETag set',async()=>{
  const x=setup();
  assert.deepEqual(await x.run(),{verified:2});
  assert.equal(x.state.heads,2);assert.equal(x.state.gets,3);
  x.state.tag='replaced';
  await assert.rejects(x.run(),/PLAN_HEADS/);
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
    x=>x.tenant_media_objects[0].object_key='../a',x=>x.tenant_media_links[0].slot='other']){
    const x=setup();
    change(x.data);
    await assert.rejects(x.run(),/PLAN_HEADS/);
    assert.equal(x.state.heads,0);
  }
});
