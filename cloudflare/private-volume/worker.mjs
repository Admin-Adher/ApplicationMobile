// A separate read-only capability. VIEWS is a dedicated private EU bucket.
// Neither the user's decryption key nor any plan credential reaches the Worker.
const headers={
  'Cache-Control':'private, no-store, max-age=0',
  'X-Content-Type-Options':'nosniff',
  'Content-Type':'application/octet-stream',
  'Vary':'Origin'
};
const hex = data=>Array.from(new Uint8Array(data),b=>b.toString(16).padStart(2,'0')).join('');
const digest = value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const utf8 = new TextEncoder();

function permitted(env,id) {
  return env.SYNC_ID===id && JSON.parse(env.VIEW_GRANTS)?.[id]===0;
}

// Bound the response even if the origin streams it without a Content-Length.
async function readPacket(response) {
  const length=response.headers.get('Content-Length');
  if(!response.body||(length!==null&&(!/^\d+$/.test(length)||Number(length)>=524288)))return;
  const packet=new Uint8Array(524288);
  let size=0;
  for await(const chunk of response.body) {
    if(size+chunk.length>=packet.length)return;
    packet.set(chunk,size);
    size+=chunk.length;
  }
  if(length!==null&&Number(length)!==size)return;
  // BT2\n + 12-byte IV + nonempty ciphertext + 16-byte GCM tag.
  if(size>32&&packet[0]===66&&packet[1]===84&&packet[2]===50&&packet[3]===10)
    return packet.subarray(0,size);
}

// Only the scheduled handler can replace the existing permanent grant's pair.
// The signed result binds a single invocation, its input revision and every byte.
async function refresh(env,report) {
  const {SYNC_ID:id,SYNC_AUTH:auth,WEB_ORIGIN:origin,VIEWS:bucket}=env;
  if(!digest(id)||!digest(auth)||typeof origin!=='string'||!origin.startsWith('https://')||
    new URL(origin).origin!==origin)return 'config-error';
  if(!permitted(env,id))return 'revoked';
  report.status='storage-error';
  const path='view-v1/'+id;
  const before=await bucket.head(path);
  if(!before?.etag)return 'missing';
  const prior=digest(before.customMetadata?.input)?before.customMetadata.input:'';
  if(prior&&before.uploaded instanceof Date)report.lastPublished=before.uploaded.toISOString();

  report.status='source-error';
  const key=await crypto.subtle.importKey('raw',utf8.encode(auth),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const time=String(Date.now()),nonce=crypto.randomUUID();
  const challenge=utf8.encode(['bt-sync-1',time,nonce,prior].join('\n'));
  const signature=hex(await crypto.subtle.sign('HMAC',key,challenge));
  const response=await fetch(origin+'/api/cron/volume-refresh',{
    method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(55_000),
    headers:{'X-BT-Time':time,'X-BT-Nonce':nonce,'X-BT-Prior':prior,'X-BT-Sig':signature}
  });
  report.http=response.status;
  if(response.redirected)return 'invalid';
  if(response.status===204)return prior?'unchanged':'invalid';
  if(response.status!==200) {
    const phase=response.headers.get('X-BT-Phase');
    if(/^\d{1,6}$/.test(phase))report.phase=Number(phase);
    return 'source-error';
  }
  report.status='invalid';
  const input=response.headers.get('X-BT-Input'),seal=response.headers.get('X-BT-Seal');
  if(!digest(input)||input===prior||!digest(seal)||
    response.headers.get('Content-Type')!=='application/octet-stream')return 'invalid';
  const bytes=await readPacket(response);
  if(!bytes)return 'invalid';
  const hash=hex(await crypto.subtle.digest('SHA-256',bytes));
  const message=utf8.encode(['bt-result-1',nonce,input,hash].join('\n'));
  if(!await crypto.subtle.verify('HMAC',key,Uint8Array.from(seal.match(/../g),s=>parseInt(s,16)),message))
    return 'invalid';

  report.status='storage-error';
  if(!permitted(env,id))return 'revoked';
  const saved=await bucket.put(path,bytes,{onlyIf:{etagMatches:before.etag},customMetadata:{input}});
  if(!saved)return 'conflict';
  report.lastPublished=(saved.uploaded??new Date()).toISOString();
  return 'published';
}

export default {
  // The */2 * * * * trigger is provisioned separately. Never echo exceptions,
  // credentials, object paths, model metadata or upstream bodies into status.
  async scheduled(_controller,env,_ctx) {
    const report={at:new Date().toISOString(),status:'config-error'};
    try {report.status=await refresh(env,report);} catch { /* retain only the operation's failure code */ }
    try {await env.VIEWS.put('internal/sync-status',JSON.stringify(report));} catch { /* best effort */ }
  },
  async fetch(request,env) {
    const url=new URL(request.url);
    const origin=request.headers.get('Origin');
    if(url.pathname!=='/v1/view'||url.search||url.protocol!=='https:'||
      !origin||origin!==env.WEB_ORIGIN||!origin.startsWith('https://')) {
      return new Response(null,{status:404,headers});
    }
    const cors={...headers,'Access-Control-Allow-Origin':origin,'Access-Control-Expose-Headers':'ETag'};
    const reply=status=>new Response(null,{status,headers:cors});
    if(request.method==='OPTIONS'){
      return new Response(null,{status:204,headers:{...cors,
        'Access-Control-Allow-Methods':'GET, HEAD',
        'Access-Control-Allow-Headers':'Authorization',
        'Access-Control-Max-Age':'300'}});
    }
    if(!['GET','HEAD'].includes(request.method))return reply(405);
    const token=request.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if(!token)return reply(403);
    try {
      // Only a second digest is used for the administrative allowlist and
      // storage address. No user-controlled object name, version or range.
      const id=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('bt-object-1/'+token)));
      const grants=JSON.parse(env.VIEW_GRANTS);
      const expiry=grants[id];
      if(!Number.isSafeInteger(expiry)||expiry<0||(expiry!==0&&expiry<=Date.now()))return reply(403);
      const key='view-v1/'+id;
      const obj=request.method==='HEAD'?await env.VIEWS.head(key):await env.VIEWS.get(key);
      if(!obj||(expiry!==0&&expiry<=Date.now()))return reply(403);
      if(!Number.isSafeInteger(obj.size)||obj.size<32||obj.size>524288)return reply(503);
      if(obj.httpEtag||obj.etag)cors.ETag=obj.httpEtag||'"'+obj.etag+'"';
      return new Response(request.method==='HEAD'?null:obj.body,{status:200,headers:cors});
    } catch {return reply(503);}
  }
};
