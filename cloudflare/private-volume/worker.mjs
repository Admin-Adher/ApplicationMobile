// A separate read-only capability. VIEWS is a dedicated private EU bucket.
// Neither the user's decryption key nor any plan credential reaches the Worker.
const headers={
  'Cache-Control':'private, no-store, max-age=0',
  'X-Content-Type-Options':'nosniff',
  'Content-Type':'application/octet-stream',
  'Vary':'Origin'
};
const hex = data=>Array.from(new Uint8Array(data),b=>b.toString(16).padStart(2,'0')).join('');

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    const origin=request.headers.get('Origin');
    if(url.pathname!=='/v1/view'||url.search||url.protocol!=='https:'||
      !origin||origin!==env.WEB_ORIGIN||!origin.startsWith('https://')) {
      return new Response(null,{status:404,headers});
    }
    const cors={...headers,'Access-Control-Allow-Origin':origin};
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
      return new Response(request.method==='HEAD'?null:obj.body,{status:200,headers:cors});
    } catch {return reply(503);}
  }
};
