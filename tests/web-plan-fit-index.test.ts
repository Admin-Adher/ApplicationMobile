import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import type {PreparedPlan} from '../lib/copilot/prepared-plan';

const base='11111111-1111-4111-8111-111111111111';
const id='22222222-2222-4222-8222-222222222222';
const site='test-site',plan='test-plan',etag='"test-revision"';
const asset={asset_id:'test-asset',organization_id:'test-org',provider:'r2',object_key:'test-object',
  resource_type:'site_plans',resource_id:plan,status:'ready'};
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const binding=hash(JSON.stringify([2,asset.organization_id,site,plan,asset.asset_id,etag,1]));
const info=(bytes:Buffer)=>({bytes:bytes.length,sha256:hash(bytes)});
const pack=(value:unknown)=>gzipSync(JSON.stringify(value));
const image=Buffer.from([255,216,255,217]);
const geometry=pack({pageCount:1,width:400,height:300,features:[]});
// Even a matching base stream must not supply its own optional overlay.
const detail=pack({lines:[],pages:[],serviceSymbols:{unverified:true}});
const symbols={version:1,width:400,height:300,items:[['cart',[[10,20],[15,20],[15,24],[10,24]]]]};
const packet=pack(symbols),original=Buffer.concat([image,geometry,detail]);
const edition={base,binding,id,...info(packet)};
const manifest={store:'kv',version:2,id:base,binding,image:info(image),geometry:info(geometry),detail:info(detail)};
const stored={version:2,assetId:asset.asset_id,etag,manifest};

type Reader=(id:string,signal:AbortSignal)=>Promise<Response>;
let fittedEdition:(base:string,binding:string)=>typeof edition|undefined;
let readPlanLayers:(client:object,record:typeof stored,source:typeof asset,site:string,planId:string,
  canonical:boolean,signal:AbortSignal,load:Reader,withSymbols?:boolean)=>Promise<PreparedPlan|undefined>;

beforeAll(async()=>{
  // Keep the Next server module outside Expo's static TypeScript graph.
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-layers.ts')).href;
  ({fittedEdition,readPlanLayers}=await import(/* @vite-ignore */ url));
});
const index=(rows:unknown[])=>vi.stubEnv('BT_PLAN_FIT_INDEX',JSON.stringify(rows));
beforeEach(()=>{
  vi.stubEnv('VERCEL_ENV','production');
  index([edition]);
});
afterEach(()=>{vi.unstubAllEnvs();});

function fixture(prefix=original){
  const calls:string[]=[];
  const load:Reader=async group=>{
    calls.push(group);
    if(group!==base&&group!==id)throw Error('Unexpected layer group');
    const data=group===id?Buffer.concat([prefix,packet]):original;
    return new Response(new Uint8Array(data),{headers:{'content-type':'application/octet-stream',
      'content-length':String(data.length)}});
  };
  const read=(requested?:boolean,record=stored)=>readPlanLayers({},record,asset,site,plan,true,
    new AbortController().signal,load,requested);
  return {calls,read};
}

describe('Optional symbol edition of an authorized prepared plan',()=>{
  it('pins the exact production group and binding and rejects ambiguous entries',()=>{
    expect(fittedEdition(base,binding)).toEqual(edition);
    expect(fittedEdition(id,binding)).toBeUndefined();
    expect(fittedEdition(base,hash('other revision'))).toBeUndefined();
    index([edition,edition]);
    expect(fittedEdition(base,binding)).toBeUndefined();
    index([{...edition,id:base}]);
    expect(fittedEdition(base,binding)).toBeUndefined();
    index([edition]);
    vi.stubEnv('VERCEL_ENV','preview');
    expect(fittedEdition(base,binding)).toBeUndefined();
  });

  it('accepts a verified appended packet while retaining all three original layers',async()=>{
    const {calls,read}=fixture();
    const result=await read(true);
    expect(calls).toEqual([id]);
    expect(result?.part).toEqual({images:['data:image/jpeg;base64,'+image.toString('base64')],pages:[],pageCount:1,
      analysis:{width:400,height:300,features:[],lines:[],serviceSymbols:symbols}});
  });

  it('never requests or exposes symbols without an explicit request',async()=>{
    const {calls,read}=fixture();
    const result=await read();
    expect(calls).toEqual([base]);
    expect(result?.part.analysis).toEqual({width:400,height:300,features:[],lines:[]});
  });

  it('falls back to the original group if the appended packet digest differs',async()=>{
    index([{...edition,sha256:hash('wrong packet')}]);
    const {calls,read}=fixture();
    const result=await read(true);
    expect(calls).toEqual([id,base]);
    expect(result?.part.analysis).toEqual({width:400,height:300,features:[],lines:[]});
  });

  it('ignores a foreign edition and refuses an incorrectly bound manifest before reading',async()=>{
    const other=hash('different asset');
    index([{...edition,binding:other}]);
    const {calls,read}=fixture();
    expect(await read(true,{...stored,manifest:{...manifest,binding:other}})).toBeUndefined();
    expect(calls).toEqual([]);
    const result=await read(true);
    expect(calls).toEqual([base]);
    expect(result?.part.analysis).toEqual({width:400,height:300,features:[],lines:[]});
  });

  it('does not let a valid packet authenticate a changed base image',async()=>{
    const changed=Buffer.from(original);
    changed[0]^=1;
    const {calls,read}=fixture(changed);
    await expect(read(true)).rejects.toThrow('LAYER_INTEGRITY');
    expect(calls).toEqual([id]);
  });
});
