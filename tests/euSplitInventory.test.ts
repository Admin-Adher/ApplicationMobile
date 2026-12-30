import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {describe,expect,it} from 'vitest';
const {documentInventory}=createRequire(import.meta.url)('../vercel-app/scripts/verify-eu-read.cjs');
const sha=(str:string)=>createHash('sha256').update(str).digest('hex');
const plan={key:'document',n:12000,etag:'1'.repeat(32)};
const desc={key:'private/pr197/bindings-v2/'+sha('source')+'/'+sha('metadata')+'.json',n:457,etag:'2'.repeat(32)};
const pin=sha(JSON.stringify([[sha(desc.key),desc.n,desc.etag]]));
describe('split preview keeps separate pinned manifests and media',()=>{
  it('keeps every ordinary document for the usual inventory and content probes',()=>{
    const extra={...plan,key:'elsewhere/file.json'};
    expect(documentInventory([desc,plan,extra],pin)).toEqual([plan,extra]);
  });
  it('rejects unknown paths, extra objects, missing or altered descriptors',()=>{
    for(const delta of [{n:9},{key:desc.key+'x'},{key:'private/pr197/other'},{etag:plan.etag}]){
      expect(()=>documentInventory([plan,{...desc,...delta}],pin)).toThrow();
    }
    for(const rows of [[desc],[plan],[plan,desc,desc],[plan,desc,{...desc,key:desc.key.replace(sha('source'),sha('other'))}]]){
      expect(()=>documentInventory(rows,pin)).toThrow();
    }
  });
});
