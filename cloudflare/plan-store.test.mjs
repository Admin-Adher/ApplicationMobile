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
   const sig=createHmac('sha256',opts.secret||secret).update([opts.verb||method,opts.sign||path,t,d].join('\n')).digest('hex');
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
 assert.equal((await invoke('DELETE')).status,204)
 assert.equal(map.size,0)
})
