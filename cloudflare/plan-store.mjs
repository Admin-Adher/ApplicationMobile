// Existing split store or frozen, read-only packed store. No HTTP write
// operation is allowed for a packed object, even with a valid signature.
// No bucket listing, client credentials, redirects or public CDN routes.
const path=/^\/private\/plan-v2\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/(?:packed-v1\.bin|image\.jpg|(?:geometry|detail)\.json\.gz)$/;
const hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
const enc=new TextEncoder();
// Keep the shared converter available to other sites. Check the revision
// after authentication but before either write, including a delayed retry.
async function mayWrite(env,id){
  const raw=env.PLAN_SOURCE_KV_GROUPS,pin=env.PLAN_SOURCE_KV_PIN;
  if(raw===undefined&&pin===undefined)return true;
  if(typeof raw!=='string'||raw.length>20000||typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin))return false;
  const groups=raw.split(',');
  if(groups.length>500||!groups.every((g,i)=>/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(g)
    &&(!i||groups[i-1]<g)))return false;
  return hex(await crypto.subtle.digest('SHA-256',enc.encode(raw)))===pin&&!groups.includes(id.split('/')[2]);
}
const reply=(status,body=null)=>new Response(body,{status,headers:{
  'Content-Type':'application/octet-stream','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin'
}});
export default {
  async fetch(request,env) {
    try {
      const url=new URL(request.url), method=request.method;
      const packed=env.PLAN_KV_LAYOUT==='packed-v1';
      if((!packed&&env.PLAN_KV_LAYOUT!==undefined)||packed!==url.pathname.endsWith('/packed-v1.bin')||
        (packed&&method!=='GET'))return reply(403);
      const timestamp=request.headers.get('x-bt-time')||'', signature=request.headers.get('x-bt-sig')||'';
      const checksum=request.headers.get('x-bt-content')||'';
      if(!['GET','PUT','DELETE'].includes(method)||url.search||!path.test(url.pathname)||
        !env.STORE_SECRET || env.STORE_SECRET.length<60 || !/^[0-9]{13}$/.test(timestamp)||
        Math.abs(Date.now()-Number(timestamp))>30000 || !/^[0-9a-f]{64}$/.test(signature)||
        (method==='PUT'?!/^[0-9a-f]{64}$/.test(checksum):checksum!=='-'))return reply(403);
      const key=await crypto.subtle.importKey('raw',enc.encode(env.STORE_SECRET),{name:'HMAC',hash:'SHA-256'},false,['verify']);
      const signed=[method,url.pathname,timestamp,checksum].join('\n');
      const sig=Uint8Array.from(signature.match(/../g),s=>parseInt(s,16));
      if(!await crypto.subtle.verify('HMAC',key,sig,enc.encode(signed)))return reply(403);
      const id=url.pathname.substring(1);
      if(method==='GET') {
        const part=await env.PARTS.get(id,'stream');
        return part?reply(200,part):reply(404);
      }
      if(!await mayWrite(env,id))return reply(403);
      if(method==='DELETE'){
        await env.PARTS.delete(id);
        return reply(204);
      }
      const n=Number(request.headers.get('content-length'));
      if(!Number.isSafeInteger(n)||n<1||n>(id.endsWith('.jpg')?1050000:2000000))return reply(413);
      const data=await request.arrayBuffer();
      if(data.byteLength!==n||hex(await crypto.subtle.digest('SHA-256',data))!==checksum)return reply(400);
      await env.PARTS.put(id,data);
      return reply(204);
    } catch {return reply(503)}
  }
}
