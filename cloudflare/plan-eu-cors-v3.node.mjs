import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import verify from '../vercel-app/scripts/verify-eu-read.cjs';
const {build}=verify;
const sha=value=>createHash('sha256').update(value).digest('hex');
const data=Buffer.from('fixture'), etag=createHash('md5').update(data).digest('hex');
const rows=['drawing','photo.jpg'].map((key,i)=>[sha(key),sha('binding-'+i),data.length,etag,i===0])
  .sort(([x],[y])=>x<y?-1:1);
const config={VERCEL:'1',VERCEL_ENV:'preview',BT_EU_MODE:'active',
  BT_EU_ACCOUNT:'a'.repeat(32),BT_EU_ACCESS_KEY_ID:'b'.repeat(32),BT_EU_SECRET_ACCESS_KEY:'c'.repeat(64),
  BT_EU_PLANS:'drawings',BT_EU_MEDIA:'media',BT_EU_WEB_ORIGIN:'https://demo.invalid',
  BT_EU_BINDINGS:Buffer.from(rows.map(row=>row[1]).join(''),'hex').toString('base64'),
  BT_EU_PIN:sha(JSON.stringify(rows.map(row=>row.slice(0,4)))),BT_EU_SCOPE_PIN:sha(JSON.stringify(rows))};

function fixture(t,env=config,{mime='image/jpeg',cors={},invalidHead=''}={}){
  const origins=[];
  t.mock.method(global,'fetch',async(input,init)=>{
    const url=new URL(input.url);
    const bucket=url.pathname.split('/')[1], plan=bucket===env.BT_EU_PLANS;
    const key=plan?'drawing':'photo.jpg';
    if(url.searchParams.get('list-type')==='2')return new Response(
      '<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>1</KeyCount><Contents><Key>'+
      key+'</Key><Size>'+data.length+'</Size><ETag>&quot;'+etag+'&quot;</ETag></Contents></ListBucketResult>');
    if(input.method==='HEAD'){
      assert.match(input.headers.get('authorization'),/if-match/);
      assert.equal(init.redirect,'error');
      assert.equal(init.cache,'no-store');
      assert.equal(init.credentials,'omit');
      const match=input.headers.get('if-match');
      assert.match(match,/^"[a-f0-9]{32}"$/);
      if(match!=='"'+etag+'"')return new Response(null,{status:invalidHead==='ignored'?200:412});
      return new Response(null,{status:invalidHead==='forbidden'?403:200,headers:{
        'content-length':invalidHead==='size'?'0':String(data.length),
        'etag':invalidHead==='etag'?'other':'"'+etag+'"',
        'content-type':invalidHead==='mime'?'text/plain':plan?'application/pdf':'image/jpeg',
        ...(invalidHead==='encoded'?{'content-encoding':'gzip'}:{})
      }});
    }
    origins.push([bucket,init.headers.Origin]);
    const headers={'content-length':String(data.length),etag:'"'+etag+'"'};
    if(plan || mime!==null)headers['content-type']=plan?'application/pdf':mime;
    const origin=Object.hasOwn(cors,bucket)?cors[bucket]:env.BT_EU_WEB_ORIGIN;
    if(origin)headers['access-control-allow-origin']=origin;
    return new Response(data,{headers});
  });
  return origins;
}

for(const invalidHead of ['forbidden','ignored','etag','size','mime','encoded']){
  test('candidate refuses a broken conditional read: '+invalidHead,async t=>{
    const env={...config,BT_EU_MODE:'preview'};
    fixture(t,env,{invalidHead});
    await assert.rejects(build(env),/EU_STORAGE_CHECK/);
  });
}
for(const VERCEL_ENV of ['preview','production']){
  test('active '+VERCEL_ENV+' sends the exact origin to each signed read without changing the inventory',async t=>{
    const env={...config,VERCEL_ENV};
    const origins=fixture(t,env,{mime:'Image/JPEG; charset=binary'});
    assert.deepEqual((await build(env)).verified,rows);
    assert.deepEqual(origins.sort(),[['drawings',env.BT_EU_WEB_ORIGIN],['media',env.BT_EU_WEB_ORIGIN]]);
  });
}
for(const web of [undefined,'','http://demo.invalid','https://demo.invalid/path','https://127.1']){
  test('active rejects an absent or invalid web origin before reading '+String(web),async t=>{
    const request=t.mock.method(global,'fetch',()=>assert.fail('unexpected network request'));
    await assert.rejects(build({...config,BT_EU_WEB_ORIGIN:web}),/EU_STORAGE_CHECK/);
    assert.equal(request.mock.callCount(),0);
  });
}
for(const bucket of ['drawings','media']){
  for(const origin of [null,'*','https://other.invalid']){
    test('active rejects '+String(origin)+' as the '+bucket+' CORS response',async t=>{
      fixture(t,config,{cors:{[bucket]:origin}});
      await assert.rejects(build(config),/EU_STORAGE_CHECK/);
    });
  }
}
for(const mime of [null,'application/octet-stream','text/html','application/pdf','image/svg+xml','image/png']){
  test('active rejects '+String(mime)+' on a JPEG key even when ETag and size match',async t=>{
    fixture(t,config,{mime});
    await assert.rejects(build(config),/EU_STORAGE_CHECK/);
  });
}
test('a passive verification can still run without the web origin and the JPEG declaration',async t=>{
  const env={...config,BT_EU_MODE:'off',BT_EU_WEB_ORIGIN:undefined};
  fixture(t,env,{mime:null});
  assert.deepEqual((await build(env)).verified,rows);
});
