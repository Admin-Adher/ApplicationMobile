import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {packRevision} from './plan-pack-v3.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
function setup(){
  const org=randomUUID(),asset=randomUUID(),plan='a',site='s',etag='file-v2';
  const manifest={id:randomUUID(),version:2,store:'kv',binding:hash(JSON.stringify([2,org,site,plan,asset,etag,1]))};
  const record={org,site,plan,asset,etag,manifest};
  const root='private/plan-v2/'+manifest.id+'/',dest=root+'packed-v1.bin';
  const map=new Map();
  for(const [i,filename] of ['image.jpg','geometry.json.gz','detail.json.gz'].entries()){
    const bytes=Uint8Array.of(i+1,i+2);
    map.set(root+filename,bytes.buffer);
    manifest[filename.split('.')[0]]={bytes:bytes.length,sha256:hash(bytes)};
  }
  let writes=0,reads=0;
  const kv={
    async get(k,t){reads++;assert.equal(t,'arrayBuffer');return map.get(k)??null;},
    async put(k,v){assert.equal(k,dest);writes++;map.set(k,Uint8Array.from(v).buffer);}
  };
  const ops={kv,record,approvedDigest:hash(JSON.stringify(record)),assertHeld:async()=>true,mode:'stage'};
  return {ops,map,dest,root,counts:()=>[reads,writes]};
}
test('packing is opt-in, immutable, repeatable and verified independently',async()=>{
  const {ops,map,dest,counts}=setup();
  await assert.rejects(packRevision({...ops,mode:'verify'}));
  assert.deepEqual(await packRevision(ops),{state:'staged',bytes:6});
  assert.deepEqual([...new Uint8Array(map.get(dest))],[1,2,2,3,3,4]);
  for(const mode of ['verify','stage'])assert.deepEqual(await packRevision({...ops,mode}),{state:'verified',bytes:6});
  assert.deepEqual(counts(),[16,1]);
  assert.equal(map.size,4);
});
test('a separate operator destination never writes to the source or falls back to original split keys',async()=>{
  const {ops,map,dest,counts}=setup();
  const source={get:ops.kv.get};
  let object=null,writes=0;
  const kv={
    async get(k,type){assert.equal(k,dest);assert.equal(type,'arrayBuffer');return object;},
    async put(k,v){assert.equal(k,dest);writes++;object=Uint8Array.from(v).buffer;}
  };
  const options={...ops,kv,source};
  await assert.rejects(packRevision({...options,mode:'verify'}));
  assert.equal((await packRevision(options)).state,'staged');
  assert.equal((await packRevision({...options,mode:'verify'})).state,'verified');
  object=new ArrayBuffer(6);
  await assert.rejects(packRevision(options));
  assert.equal(map.has(dest),false);
  assert.deepEqual(counts(),[12,0]);
  assert.equal(writes,1);
});
test('a different plan, unapproved revision, invalid size or invalid key is rejected before I/O',async()=>{
  for(const kind of ['scope','pin','size','path','version','store']){
    const {ops,counts}=setup(),m=ops.record.manifest;
    if(kind==='scope')ops.record.site='next';
    if(kind==='pin')ops.record.etag='other';
    if(kind==='size')m.geometry.bytes=2000000;
    if(kind==='path')m.id='../invalid';
    if(kind==='version')m.version=3;
    if(kind==='store')m.store='r2';
    if(kind!=='pin')ops.approvedDigest=hash(JSON.stringify(ops.record));
    await assert.rejects(packRevision(ops));
    assert.deepEqual(counts(),[0,0]);
  }
});
test('no upload or fallback on missing, corrupted or conflicting data, or on a lost lease',async()=>{
  for(const kind of ['corrupt','missing','collision','lost']){
    const {ops,root,dest,map,counts}=setup();
    if(kind==='missing')map.delete(root+'image.jpg');
    if(kind==='corrupt')map.set(root+'detail.json.gz',Uint8Array.of(7,8).buffer);
    if(kind==='collision')map.set(dest,new ArrayBuffer(6));
    if(kind==='lost'){let count=0;ops.assertHeld=async()=>++count<2;}
    await assert.rejects(packRevision(ops));
    assert.equal(counts()[1],0);
  }
});
