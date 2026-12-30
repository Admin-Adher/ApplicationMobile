import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import store from './plan-store.mjs';
test('the private store binds the verb, body, resource and validity window',async()=>{
 const secret=randomBytes(32).toString('hex'), map=new Map();
 const env={STORE_SECRET:secret,PARTS:{put:(k,v)=>map.set(k,v),get:k=>map.get(k),delete:k=>map.delete(k)}};
 const path='/private/plan-v2/01234567-aaaa-4111-9000-0123456789ab/image.jpg';
 function invoke(method,bytes,opts={}){
   const t=String(Date.now()+(opts.offset||0)),d=bytes?createHash('sha256').update(bytes).digest('hex'):'-';
   const sig=createHmac('sha256',opts.secret||secret).update([opts.verb||method,opts.sign||opts.path||path,t,d].join('\n')).digest('hex');
   return store.fetch(new Request('https://store.invalid'+(opts.path||path),{method,headers:{
   'x-bt-time':t,'x-bt-sig':sig,'x-bt-content':d,'content-length':String(bytes?.length||0)},body:opts.body||bytes}),env)
 }
 for(const opts of [{secret:'bad'},{offset:-31000},{offset:31000},{path:path+'?public=1'},{path:'/private'},{sign:path+'2'},{verb:'PUT'}]){
   assert.equal((await invoke('GET',null,opts)).status,403)
 }
 assert.equal((await invoke('PUT','abc',{body:'xyz'})).status,400)
 assert.equal((await invoke('GET')).status,404)
 assert.equal((await invoke('PUT','abc')).status,204)
 const data=await invoke('GET')
 assert.equal(await data.text(),'abc')
 assert.equal(data.headers.get('cache-control'),'private, no-store')
 const group=path.split('/')[3];
 env.PLAN_SOURCE_KV_GROUPS=group;
 assert.equal((await invoke('DELETE')).status,403);
 env.PLAN_SOURCE_KV_PIN=createHash('sha256').update(group).digest('hex');
 for(const name of ['image.jpg','geometry.json.gz','detail.json.gz']){
   const object=path.replace('image.jpg',name);
   assert.equal((await invoke('PUT','new',{path:object})).status,403);
   assert.equal((await invoke('DELETE',null,{path:object})).status,403);
 }
 assert.equal(await (await invoke('GET')).text(),'abc');
 const other=path.replace(group,'11111111-aaaa-4111-9000-0123456789ab');
 assert.equal((await invoke('PUT','ok',{path:other})).status,204);
 assert.equal((await invoke('DELETE',null,{path:other})).status,204);
 env.PLAN_SOURCE_KV_GROUPS=group+','+group;
 assert.equal((await invoke('PUT','other',{path:other})).status,403);
 delete env.PLAN_SOURCE_KV_GROUPS;
 delete env.PLAN_SOURCE_KV_PIN;
 assert.equal((await invoke('DELETE')).status,204)
 assert.equal(map.size,0)
 const bundle=path.replace(/image\.jpg$/,'packed-v1.bin');
 map.set(bundle.slice(1),'bytes');
 assert.equal((await invoke('GET',null,{path:bundle})).status,403);
 env.PLAN_KV_LAYOUT='packed-v1';
 assert.equal((await invoke('GET',null,{path:bundle,sign:path})).status,403);
 assert.equal((await invoke('GET',null,{path:bundle,secret:'other'})).status,403);
 assert.equal((await invoke('GET',null,{path:bundle})).status,200);
 for(const object of [path,bundle]){
   assert.equal((await invoke('PUT','abc',{path:object})).status,403);
   assert.equal((await invoke('DELETE',null,{path:object})).status,403);
 }
 assert.equal((await invoke('GET')).status,403);
 assert.equal(map.size,1);
 env.PLAN_KV_LAYOUT='';
 assert.equal((await invoke('GET',null,{path:bundle})).status,403);
 assert.equal((await invoke('GET')).status,403);
})
