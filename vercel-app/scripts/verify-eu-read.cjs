'use strict';
// A preview has no write credentials on the new storage. The exported index
// contains only opaque fingerprints. Never include a path or a signed URL.
const { createHash } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { AwsClient } = require('aws4fetch');
const sha = value => createHash('sha256').update(value).digest('hex');
const check = ok => { if (!ok) throw Error('EU_STORAGE_CHECK'); };
const tag = (s,k) => (s.split('<'+k+'>')[1]?.split('</'+k+'>')[0] || '')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
  .replaceAll('&apos;', "'").replaceAll('&amp;', '&');
const safe = key => !!key && !/[\\?#\x00-\x1f\x7f]/.test(key) &&
  key.split('/').every(s=>s && s!=='.' && s!=='..');
// The preview stores private, content-addressed manifests in the document
// bucket. Pin their entire inventory separately. Never issue a browser URL
// for metadata, treating even the smallest manifest as a sample PDF.
const bindingPin='1f02a7147ed1f05d6d82ec42247813a0b97a625cd7796ae222ea5ccf55f9f316';
function documentInventory(items,expected) {
  const documents=[],metadata=[];
  for(const item of items){
    const {key,n,etag}=item;
    if(!key.startsWith('private/pr197/')){documents.push(item);continue;}
    check(/^private\/pr197\/bindings-v2\/[a-f0-9]{64}\/[a-f0-9]{64}\.json$/.test(key) && n<=2048);
    metadata.push([sha(key),n,etag]);
  }
  metadata.sort(([a],[b])=>a<b?-1:a>b?1:0);
  check(documents.length>0 && metadata.length>0 &&
    new Set(metadata.map(m=>m[0])).size===metadata.length && sha(JSON.stringify(metadata))===expected);
  return documents;
}
async function collect(client,root,web,plan,active,split=false) {
  const request = await client.sign(root+'?list-type=2&max-keys=1000');
  const response = await fetch(request,{redirect:'error',signal:AbortSignal.timeout(12000)});
  check(response.status===200);
  const xml = await response.text();
  check(xml.length<2500000 && tag(xml,'IsTruncated')==='false');
  const items = xml.split('<Contents>').slice(1).map(text=>{
    const row = text.split('</Contents>')[0];
    const key=tag(row,'Key'), n=Number(tag(row,'Size')), etag=tag(row,'ETag').replaceAll('"','');
    check(safe(key) && Number.isSafeInteger(n) && n>0 && /^[a-f0-9]{32}$/.test(etag));
    return {key,n,etag};
  });
  check(items.length>0 && items.length===Number(tag(xml,'KeyCount')));
  const media=plan && split ? documentInventory(items,bindingPin) : items;
  const sample=media.reduce((a,b)=>a.n<b.n?a:b);
  const url = new URL(root+'/'+sample.key.split('/').map(encodeURIComponent).join('/'));
  // Exercise the same conditional request as the runtime reader. A
  // successful GET alone would not prove the If-Match precondition works.
  if(active){
    const tag='"'+sample.etag+'"';
    for(const matched of [true,false]){
      const expected=matched?tag:'"'+(sample.etag[0]==='f'?'0':'f')+sample.etag.slice(1)+'"';
      const signedHead=await client.sign(url.href,{method:'HEAD',headers:{'if-match':expected},aws:{allHeaders:true}});
      const head=await fetch(signedHead,{redirect:'error',cache:'no-store',credentials:'omit',
        signal:AbortSignal.timeout(4500)});
      check(!head.redirected && head.status===(matched?200:412));
      if(matched){
        check(head.headers.get('etag')===tag && head.headers.get('content-length')===String(sample.n) &&
          !head.headers.has('content-encoding') && head.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
            ===(plan?'application/pdf':'image/jpeg'));
      }
    }
  }
  url.searchParams.set('X-Amz-Expires','60');
  const signed=await client.sign(url.href,{method:'GET',aws:{signQuery:true}});
  const r=await fetch(signed,{redirect:'error',headers:web?{Origin:web}:{},signal:AbortSignal.timeout(10000)});
  check(r.status===200 && !r.redirected && !r.headers.has('content-encoding') &&
    r.headers.get('etag')==='"'+sample.etag+'"' && r.headers.get('content-length')===String(sample.n));
  if(web)check(r.headers.get('access-control-allow-origin')===web);
  if(plan)check(r.headers.get('content-type')?.split(';')[0]==='application/pdf');
  // The verified media inventory consists of JPEGs. A file extension is
  // not proof of the response type returned to a browser.
  if(active && !plan)check(r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='image/jpeg');
  const buffer=Buffer.from(await r.arrayBuffer());
  check(buffer.length===sample.n && createHash('md5').update(buffer).digest('hex')===sample.etag);
  return media.map(({key,n,etag})=>[sha(key),n,etag,plan]);
}
async function build(env=process.env) {
  const {BT_EU_ACCOUNT:account,BT_EU_PLANS:plans,BT_EU_MEDIA:media,
    BT_EU_ACCESS_KEY_ID:accessKeyId,BT_EU_SECRET_ACCESS_KEY:secretAccessKey,
    BT_EU_BINDINGS:bindings,BT_EU_PIN:pin,BT_EU_WEB_ORIGIN:web}=env;
  check(['preview','production'].includes(env.VERCEL_ENV) && env.VERCEL==='1' &&
    /^[a-f0-9]{32}$/.test(account||'') && account!==env.R2_ACCOUNT_ID &&
    [plans,media].every(x=>/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(x||'')) && plans!==media &&
    /^[a-f0-9]{32}$/.test(accessKeyId||'') && accessKeyId!==env.R2_ACCESS_KEY_ID &&
    /^[a-f0-9]{64}$/.test(secretAccessKey||'') && secretAccessKey!==env.R2_SECRET_ACCESS_KEY &&
    /^[a-f0-9]{64}$/.test(pin||'') && bindings && (!web || /^https:\/\/[a-z0-9.-]+$/.test(web)));
  const active=env.BT_EU_MODE==='active'||env.BT_EU_MODE==='preview';
  // A probe may run without a web origin. Activation requires an exact
  // CORS response for the configured HTTPS origin from both buckets.
  if(active)check(web && URL.canParse(web) && new URL(web).origin===web);
  const client=new AwsClient({accessKeyId,secretAccessKey,service:'s3',region:'auto',retries:0});
  const base='https://'+account+'.eu.r2.cloudflarestorage.com/';
  // Drain both probes even when one rejects. Do not leave an in-flight
  // signed request behind a failed build or a restored test transport.
  const split=env.VERCEL_ENV==='preview' && env.VERCEL_GIT_COMMIT_REF==='perf/mobile-drawing-refresh-pressure' && active;
  const results=await Promise.allSettled([collect(client,base+plans,web,true,active,split),collect(client,base+media,web,false,active)]);
  check(results.every(r=>r.status==='fulfilled'));
  const [a,b]=results.map(r=>r.value);
  const list=a.concat(b).sort(([x],[y])=>x<y?-1:x>y?1:0);
  const proof=Buffer.from(bindings,'base64');
  check(new Set(list.map(x=>x[0])).size===list.length && proof.length===32*list.length &&
    proof.toString('base64')===bindings);
  const rows=list.map(([h,n,e],i)=>[h,proof.subarray(32*i,32*(i+1)).toString('hex'),n,e]);
  check(sha(JSON.stringify(rows))===pin);
  // Bind the container class as well. A moved key must never cross from
  // a document to a photo, even when the binary contents are identical.
  const verified=rows.map((row,i)=>[...row,list[i][3]]);
  check(sha(JSON.stringify(verified))===env.BT_EU_SCOPE_PIN);
  return {verified,plans:a.length,media:b.length};
}
if(require.main===module){
  const env=process.env;
  if(env.BT_EU_ACCOUNT || env.BT_EU_MODE==='active'||env.BT_EU_MODE==='preview') {
    build(env).then(({verified,plans,media})=>{
      writeFileSync(join(__dirname,'../lib/eu-inventory.json'),JSON.stringify(verified));
      console.log('[eu-read] verified documents='+plans+' media='+media+' signed reads=2 cors='+
        Boolean(env.BT_EU_WEB_ORIGIN)+' conditional-head='+['preview','active'].includes(env.BT_EU_MODE));
    }).catch(()=>{console.error('[eu-read] validation failed');process.exitCode=1;});
  }
}
module.exports={build,documentInventory};
