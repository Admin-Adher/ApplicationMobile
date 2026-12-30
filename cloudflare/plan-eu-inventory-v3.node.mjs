import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import verify from '../vercel-app/scripts/verify-eu-read.cjs';
const {build}=verify;
const hash=(a,v)=>createHash(a).update(v).digest('hex');
const sha=v=>hash('sha256',v);
const data=Buffer.from('test'),etag=hash('md5',data);
const list=['drawing','photo'].map((k,i)=>[sha(k),sha('opaque-'+i),data.length,etag,i===0]).sort(([a],[b])=>a<b?-1:1);
const config={VERCEL:'1',VERCEL_ENV:'preview',BT_EU_ACCOUNT:'a'.repeat(32),BT_EU_ACCESS_KEY_ID:'b'.repeat(32),
 BT_EU_SECRET_ACCESS_KEY:'c'.repeat(64),BT_EU_PLANS:'drawings',BT_EU_MEDIA:'media',BT_EU_WEB_ORIGIN:'https://demo.invalid',
 BT_EU_BINDINGS:Buffer.from(list.map(x=>x[1]).join(''),'hex').toString('base64'),
 BT_EU_PIN:sha(JSON.stringify(list.map(x=>x.slice(0,4)))),BT_EU_SCOPE_PIN:sha(JSON.stringify(list))};
function fixture(t,change=''){
 t.mock.method(global,'fetch',async(input,init)=>{
   const u=new URL(input.url);
   assert.equal(input.method,'GET');assert.equal(init.redirect,'error');
   assert.equal(u.hostname,config.BT_EU_ACCOUNT+'.eu.r2.cloudflarestorage.com');
   const plan=u.pathname.startsWith('/drawings');
   const key=(change==='swap'?!plan:plan)?'drawing':'photo';
   if(u.searchParams.get('list-type')==='2'){
     assert(input.headers.has('authorization'));
     return new Response('<ListBucketResult><IsTruncated>'+(change==='page')+'</IsTruncated><KeyCount>1</KeyCount>'+
       '<Contents><Key>'+key+'</Key><Size>4</Size><ETag>&quot;'+etag+'&quot;</ETag></Contents></ListBucketResult>');
   }
   assert.equal(u.searchParams.get('X-Amz-Expires'),'60');
   assert(u.searchParams.has('X-Amz-Signature'));
   return new Response(change==='data'?'fail':data,{headers:{'content-type':plan?'application/pdf':'image/jpeg',
     'content-length':'4','etag':'"'+etag+'"','access-control-allow-origin':change==='cors'?'*':config.BT_EU_WEB_ORIGIN}});
 });
}
test('uses signed reads and binds inventory to the two exact containers',async t=>{
 fixture(t);assert.deepEqual((await build(config)).verified,list);
});
for(const fail of ['swap','data','page','cors','pin','legacy','missing']){
 test('rejects '+fail,async t=>{
   fixture(t,fail);
   const env={...config};
   if(fail==='pin')env.BT_EU_PIN='1'.repeat(64);
   if(fail==='legacy')env.R2_ACCOUNT_ID=env.BT_EU_ACCOUNT;
   if(fail==='missing')env.BT_EU_BINDINGS='';
   await assert.rejects(build(env),/EU_STORAGE_CHECK/);
 });
}
