import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seal } from '../cloudflare/private-volume/seal.mjs';
import worker from '../cloudflare/private-volume/worker.mjs';
import { unlockPair, validKey } from '../vercel-app/lib/private-volume-reader';

const web = 'https://viewer.example.invalid';
const origin = 'https://buildtrack-volume-reader-v1.fixture.workers.dev';
const endpoint = origin + '/v1/view';
const sha = (s:string) => createHash('sha256').update(s).digest('hex');
function models() {
  const ring = [{x:10,y:15},{x:75,y:15},{x:75,y:80},{x:10,y:80}];
  return {version:1, edition:'synthetic-edition', levels:['one','two'].map(id=>({
    id, label:'Synthetic model '+id, width:320, height:240, pins:[],
    rooms:[{id:'room-'+id,kind:'room',label:'Room',x:40,y:40,polygon:ring}],
    structuralWalls:ring.map((a,i)=>({a,b:ring[(i+1)%ring.length]})),
  }))};
}

// Only the browser transport and the bucket are simulated. No live endpoint,
// project credentials, persisted objects or production drawings are used.
function fixture(pair=models()) {
  const {key,id,packet} = seal(pair);
  const proof=sha('bt-read-1/'+key), path='view-v1/'+id;
  const body=Uint8Array.from(packet);
  const object={size:body.length,body};
  const get=vi.fn(async (name:string)=>name===path?object:null);
  const head=vi.fn(async (name:string)=>name===path?{size:object.size}:null);
  const env={WEB_ORIGIN:web, VIEW_GRANTS:JSON.stringify({[id]:0}),VIEWS:{get,head}};
  const send=(method='GET',url=endpoint,headers:Record<string,string>={})=>
    worker.fetch(new Request(url,{method,headers:{Origin:web,Authorization:'Bearer '+proof,...headers}}),env);
  const net=vi.fn(async(url:string,init:RequestInit)=>{
    const headers=new Headers(init.headers);
    headers.set('Origin',web);
    return worker.fetch(new Request(url,{...init,headers}),env);
  });
  vi.stubGlobal('fetch',net);
  const abort=new AbortController();
  const open=(secret=key,host=origin)=>unlockPair(secret,host,abort.signal);
  return {key,id,proof,path,body,object,env,get,head,net,send,open,abort,pair};
}

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

describe('Private two-model viewer',()=>{
  it('unseals both models locally and verifies continued access with a bodyless HEAD',async()=>{
    const f=fixture();
    expect(validKey(f.key)).toBe(true);
    expect(f.id).toBe(sha('bt-object-1/'+f.proof));
    const view=await f.open();
    expect(view.pair).toEqual(f.pair);
    expect(Object.keys(view).sort()).toEqual(['pair','verify']);
    await view.verify();
    expect(f.net.mock.calls.map(([,init])=>init.method)).toEqual(['GET','HEAD']);
    for(const [url,init] of f.net.mock.calls){
      expect(url).toBe(endpoint);
      expect(init).toMatchObject({credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
      expect(init.body).toBeUndefined();
      expect([...new Headers(init.headers)]).toEqual([['authorization','Bearer '+f.proof]]);
    }
    expect(f.get.mock.calls).toEqual([[f.path]]);
    expect(f.head.mock.calls).toEqual([[f.path]]);
    const visible=JSON.stringify([f.env.VIEW_GRANTS,f.path,f.net.mock.calls]);
    for(const secret of [f.key,f.pair.edition,...f.pair.levels.map(l=>l.label)]){
      expect(visible.includes(secret)).toBe(false);
      expect(Buffer.from(f.body).includes(secret)).toBe(false);
    }
    expect(f.env.VIEW_GRANTS.includes(f.proof)).toBe(false);
    const res=await f.send('HEAD');
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBe(web);
    expect(res.headers.get('vary')).toBe('Origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('enforces explicit revocation on the next check and on every fresh opening',async()=>{
    const f=fixture();
    const view=await f.open();
    await view.verify();
    f.env.VIEW_GRANTS='{}';
    await expect(view.verify()).rejects.toThrow('DENIED');
    await expect(f.open()).rejects.toThrow('DENIED');
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.head).toHaveBeenCalledTimes(1);
  });

  it('expires at the precise deadline, independently of object retention',async()=>{
    const f=fixture(), now=Date.now();
    const clock=vi.spyOn(Date,'now').mockReturnValue(now);
    f.env.VIEW_GRANTS=JSON.stringify({[f.id]:now+1000});
    const view=await f.open();
    clock.mockReturnValue(now+1000);
    await expect(view.verify()).rejects.toThrow('DENIED');
    await expect(f.open()).rejects.toThrow('DENIED');
    expect(f.head).not.toHaveBeenCalled();
    expect(f.get).toHaveBeenCalledTimes(1);
  });

  it.each([-1,1.5,'0',false,null,Number.MAX_SAFE_INTEGER+1])('denies malformed expiry %j before storage',async expiry=>{
    const f=fixture();
    f.env.VIEW_GRANTS=JSON.stringify({[f.id]:expiry});
    await expect(f.open()).rejects.toThrow('DENIED');
    expect(f.get).not.toHaveBeenCalled();
  });

  it('refuses unrelated credentials, direct keys and alternate origins without accessing objects',async()=>{
    const f=fixture();
    for(const key of ['',f.key.slice(1),f.key+' ',f.proof,f.id]){
      expect(validKey(key)).toBe(false);
      await expect(f.open(key)).rejects.toThrow('DENIED');
    }
    for(const host of [web,origin+'/extra',origin+'.invalid',origin.replace('https:','http:')])
      await expect(f.open(f.key,host)).rejects.toThrow('CONFIG');
    expect(f.net).not.toHaveBeenCalled();
    await expect(f.open(seal(models()).key)).rejects.toThrow('DENIED');
    for(const token of [f.key,f.id,'',f.proof.slice(1)]){
      const res=await f.send('GET',endpoint,{Authorization:'Bearer '+token});
      expect(res.status).toBe(403);
      expect(res.body).toBeNull();
    }
    expect(f.get).not.toHaveBeenCalled();
  });

  it('exposes only the exact HTTPS resource and preflight to the expected web origin',async()=>{
    const f=fixture();
    const preflight=await f.send('OPTIONS',endpoint,{Authorization:''});
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, HEAD');
    expect(preflight.headers.get('access-control-allow-headers')).toBe('Authorization');
    for(const url of [endpoint+'?version=1',endpoint+'/other',endpoint.replace('https:','http:')])
      expect((await f.send('GET',url)).status).toBe(404);
    for(const method of ['GET','HEAD','OPTIONS']){
      const res=await f.send(method,endpoint,{Origin:web+'.invalid'});
      expect(res.status).toBe(404);
      expect(res.headers.has('access-control-allow-origin')).toBe(false);
    }
    for(const method of ['POST','PUT','DELETE'])expect((await f.send(method)).status).toBe(405);
    expect(f.get).not.toHaveBeenCalled();
    expect(f.head).not.toHaveBeenCalled();
  });

  it.each(['nonce','ciphertext','tag','substitution'])('detects %s tampering before returning a model',async change=>{
    const f=fixture();
    if(change==='substitution'){
      const other=seal(models());
      f.object.body=Uint8Array.from(other.packet);
      f.object.size=f.object.body.length;
    }else f.body[change==='nonce'?0:change==='tag'?f.body.length-1:13]^=1;
    await expect(f.open()).rejects.toThrow();
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.net).toHaveBeenCalledTimes(1);
  });

  it('fails closed on missing objects, malformed configuration and bucket outages',async()=>{
    const f=fixture();
    f.get.mockResolvedValueOnce(null);
    await expect(f.open()).rejects.toThrow('DENIED');
    const view=await f.open();
    f.head.mockResolvedValueOnce(null).mockRejectedValueOnce(Error('bucket error'));
    await expect(view.verify()).rejects.toThrow('DENIED');
    await expect(view.verify()).rejects.toThrow('SERVICE');
    f.get.mockRejectedValueOnce(Error('bucket error'));
    await expect(f.open()).rejects.toThrow('SERVICE');
    f.env.VIEW_GRANTS='{';
    await expect(f.open()).rejects.toThrow('SERVICE');
    expect(f.get).toHaveBeenCalledTimes(3);
  });

  it('enforces object and stream limits even when the reported size is wrong',async()=>{
    const f=fixture();
    for(const size of [0,31,524289,NaN]){
      f.object.size=size;
      await expect(f.open()).rejects.toThrow('SERVICE');
    }
    f.object.size=128;
    for(const n of [31,524289]){
      f.object.body=new Uint8Array(n);
      await expect(f.open()).rejects.toThrow('SIZE');
    }
  });

  it('rejects HTML, partial responses, redirects and cancellations without retrying',async()=>{
    const f=fixture();
    const headers={'content-type':'application/octet-stream'};
    const redirect=new Response(f.body,{headers});
    Object.defineProperty(redirect,'redirected',{value:true});
    for(const res of [new Response('<html>'),new Response(f.body,{status:206,headers}),redirect]){
      f.net.mockResolvedValueOnce(res);
      await expect(f.open()).rejects.toThrow('SERVICE');
    }
    f.abort.abort();
    await expect(f.open()).rejects.toMatchObject({name:'AbortError'});
    expect(f.net).toHaveBeenCalledTimes(3);
    expect(f.get).not.toHaveBeenCalled();
  });
});

describe('Private geometry provisioning',()=>{
  it('requires exactly two distinct models and rejects an oversized payload',()=>{
    const pair=models(),[a,b]=pair.levels;
    for(const levels of [[],[a],[a,a],[a,b,{...b,id:'third'}]])expect(()=>seal({...pair,levels})).toThrow();
    expect(()=>seal({...pair,version:2})).toThrow();
    expect(()=>seal({...pair,padding:Array(20000).fill('x'.repeat(110))})).toThrow();
  });
  it.each(['texture','quality','source','reviews','references','examples','notes','memory','uri',
    'url','metadata','attachments','reserves','email','__proto__','constructor','prototype'])(
    'rejects nested %s fields before encryption',name=>{
      const pair=models();
      Object.assign(pair.levels[0],{nested:{[name]:'private'}});
      expect(()=>seal(pair)).toThrow();
    });
  it('rejects pins and external references anywhere in the data',()=>{
    for(const value of ['file.pdf','user@example.invalid','https://example.invalid','data:image/png','x'.repeat(141)])
      expect(()=>seal({...models(),edition:value})).toThrow();
    for(const pins of [null,{},[{x:1,y:2}]]){
      const pair=models();
      Object.assign(pair.levels[1],{pins});
      expect(()=>seal(pair)).toThrow();
    }
  });
  it.each([{width:0},{height:-5},{rooms:[]},{structuralWalls:[]}])('never returns incomplete geometry %j',async patch=>{
    const pair=models();
    Object.assign(pair.levels[0],patch);
    const f=fixture(pair);
    await expect(f.open()).rejects.toThrow('INVALID');
  });
});
