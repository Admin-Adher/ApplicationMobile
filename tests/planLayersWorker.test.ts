import {generateKeyPairSync,sign} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';

const origin='https://buildtrack-plan-layers-v1.example-test.workers.dev';
const path='/v1/layers', group='10203040-5060-4789-abcd-ef1020304050';
const now=1_800_000_000_000;
const pair=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const keys=pair(), other=pair();
const publicKey=keys.publicKey.export({format:'der',type:'spki'}).toString('base64');
const read=vi.fn(), network=vi.fn();
const env={ORIGIN:origin,PUBLIC_KEY:publicKey,PARTS:{get:read}};
let worker:{fetch:(request:Request,bindings:typeof env)=>Promise<Response>};
const layerNames=['image.jpg','geometry.json.gz','detail.json.gz'];
const paths=layerNames.map(name=>'private/plan-v2/'+group+'/'+name);
const buffer=(...data:number[])=>new Uint8Array(data).buffer;
const parts=[buffer(0,255,1),buffer(31,139,8),buffer(127,0)];

function headers(options:{uuid?:string;time?:string;url?:string;route?:string;method?:string;
  version?:string;key?:typeof keys.privateKey;der?:boolean}={}){
  const {uuid=group,time=String(now),url=origin,route=path,method='POST',version='buildtrack-layers-v1',
    key=keys.privateKey,der=false}=options;
  const payload=[version,url,method,route,time,uuid].join('\n');
  const signature=sign('sha256',Buffer.from(payload),{key,dsaEncoding:der?'der':'ieee-p1363'});
  return {'X-BT-Group':uuid,'X-BT-Time':time,'X-BT-Sig':signature.toString('base64url')};
}
const request=(init:RequestInit={},url=origin+path)=>new Request(url,{method:'POST',headers:headers(),...init});
async function check(req:Request,status:number,bindings=env){
  const result=await worker.fetch(req,bindings);
  expect(result.status).toBe(status);
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(result.headers.has('access-control-allow-origin')).toBe(false);
  if(status===200)expect(result.headers.get('content-type')).toBe('application/octet-stream');
  else expect(await result.text()).toBe('');
  if(status===403)expect(read).not.toHaveBeenCalled();
  return result;
}

beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../cloudflare/plan-layers.mjs')).href;
  worker=(await import(/* @vite-ignore */ url)).default;
});
beforeEach(()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  vi.stubGlobal('fetch',network);
  read.mockReset().mockImplementation(async (name:string)=>parts[paths.indexOf(name)]);
});
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
});

describe('Signed private plan layers',()=>{
  it('reads all three binary parts in parallel and joins in fixed order regardless of completion order',async()=>{
    const resolvePart:Array<()=>void>=[];
    read.mockImplementation((name:string)=>new Promise(resolve=>{
      const index=paths.indexOf(name);
      resolvePart[index]=()=>resolve(parts[index]);
    }));
    const pending=check(request(),200);
    await vi.waitFor(()=>expect(read).toHaveBeenCalledTimes(3));
    expect(read.mock.calls).toEqual(paths.map(name=>[name,'arrayBuffer']));
    resolvePart[2]();resolvePart[0]();resolvePart[1]();
    expect(Array.from(new Uint8Array(await (await pending).arrayBuffer()))).toEqual([0,255,1,31,139,8,127,0]);
  });
  it.each([-15000,15000])('accepts a signed zero-byte body exactly at %i ms',async offset=>{
    const signed=headers({time:String(now+offset)});
    await check(request({body:'',headers:{...signed,'Content-Length':'0'}}),200);
  });
  it.each([-15001,15001])('rejects a signature outside the window at %i ms',async offset=>{
    await check(request({headers:headers({time:String(now+offset)})}),403);
  });
  it.each(['GET','HEAD','OPTIONS','PUT','DELETE'])('rejects %s even with a matching signature',async method=>{
    await check(request({method,headers:headers({method})}),403);
  });
  it.each(['?','?foo=bar','#tag','/','/../detail','%2Fdetail'])('rejects a modified path %s',async suffix=>{
    await check(request({},origin+path+suffix),403);
  });
  it('rejects an alternate origin, protocol, or signed path',async()=>{
    for(const url of ['https://test.invalid',origin.replace('https:','http:'),origin+':8080',
      origin.replace('example-test','other-example')]){
      await check(request({headers:headers({url})},url+path),403);
    }
    await check(request({headers:headers({route:'/v2/layers'})},origin+'/v2/layers'),403);
  });
  it('fails closed without a fixed HTTPS Worker origin',async()=>{
    for(const url of ['',origin+'/',origin.replace('https:','http:'),'https://test.invalid',
      origin.replace('buildtrack-plan-layers-v1','another-worker')]){
      await check(request({headers:headers({url})},(url||origin)+path),403,{...env,ORIGIN:url});
    }
  });
  it.each(['Authorization','Proxy-Authorization','Cookie','CF-Access-Jwt-Assertion','CF-Access-Client-Secret'])(
    'rejects credentials in %s',async name=>{
      await check(request({headers:{...headers(),[name]:'invalid'}}),403);
    });
  it('rejects credential forwarding, nonempty bodies and false length declarations',async()=>{
    await check(request({credentials:'include'}),403);
    await check(request({body:'x'}),403);
    await check(request({headers:{...headers(),'Content-Length':'0'},body:'x'}),403);
    await check(request({headers:{...headers(),'Content-Length':'1'}}),403);
  });
  it.each(['X-BT-Time','X-BT-Group','X-BT-Sig'])('requires one %s',async name=>{
    const missing=request();
    missing.headers.delete(name);
    await check(missing,403);
    const repeated=request();
    repeated.headers.append(name,repeated.headers.get(name)!);
    await check(repeated,403);
  });
  it.each([group.toUpperCase(),group.replace('-4','-1'),group.replace('-a','-7'),group+'/',group+'?x',
    group+'\n',group.slice(1),'../private'])('requires a canonical random UUID %j',async uuid=>{
      await check(request({headers:headers({uuid})}),403);
    });
  it('rejects invalid epochs, wrong signed fields, foreign keys, DER and padded signatures',async()=>{
    for(const fields of [{time:'0'+now},{time:now+'.0'},{time:'NaN'},{version:'v2'},{route:'/other'},
      {method:'GET'},{url:'https://test.invalid'},{key:other.privateKey},{der:true}]){
      await check(request({headers:headers(fields)}),403);
    }
    const signed=headers();
    for(const change of [{'X-BT-Time':String(now-1)},{'X-BT-Group':group.replace('1020','2020')},
      {'X-BT-Sig':signed['X-BT-Sig']+'=='},{'X-BT-Sig':'0'.repeat(86)}]){
      await check(request({headers:{...signed,...change}}),403);
    }
    for(const bad of ['',publicKey.slice(1),'not an SPKI']){
      await check(request(),403,{...env,PUBLIC_KEY:bad});
    }
  });
  it.each([0,1,2])('returns no bytes if layer %i is missing',async index=>{
    read.mockImplementation(async (name:string)=>name===paths[index]?null:parts[paths.indexOf(name)]);
    await check(request(),404);
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('allows the exact image and total bounds',async()=>{
    read.mockResolvedValueOnce(new ArrayBuffer(1_050_000)).mockResolvedValueOnce(new ArrayBuffer(949_999))
      .mockResolvedValueOnce(buffer(7));
    const result=new Uint8Array(await (await check(request(),200)).arrayBuffer());
    expect(result.length).toBe(2_000_000);
    expect(result[result.length-1]).toBe(7);
  });
  it.each([[1_050_001,1,1],[1_000_000,900_000,100_001],[0,1,1],[1,0,1],[1,1,0]])(
    'never sends invalid layer sizes %i, %i, %i',async (a,b,c)=>{
      for(const size of [a,b,c])read.mockResolvedValueOnce(new ArrayBuffer(size));
      await check(request(),503);
    });
  it('does not disclose storage errors, log key material, retry or redirect',async()=>{
    const loggers=(['log','info','warn','error','debug'] as const).map(method=>
      vi.spyOn(console,method).mockImplementation(()=>{}));
    read.mockRejectedValueOnce(Error('private'));
    await check(request(),503);
    expect(read).toHaveBeenCalledTimes(3);
    read.mockResolvedValueOnce('unexpected text');
    await check(request(),503);
    for(const logger of loggers)expect(logger).not.toHaveBeenCalled();
  });
});
