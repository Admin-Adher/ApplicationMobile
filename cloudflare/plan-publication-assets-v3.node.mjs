import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyPublicationAssets} from './plan-d1-source-v3.mjs';

const catalog=Array.from({length:75},(_,n)=>({
  meta:{id:'sheet-'+n},candidate:{asset_id:'asset-'+n},prepared:{index:n}
}));
function file(n) {
  return {version:1,page:1,planId:'sheet-'+n,assetId:'asset-'+n,part:{images:['image'],analysis:{}}};
}
test('a full odd catalog is read in pairs without changing any manifest',async()=>{
  let active=0,peak=0;
  const seen=[];
  await verifyPublicationAssets(catalog,'site',async(client,prepared,candidate,scope,plan,a,b)=>{
    assert.deepEqual([client,scope,a,b],[null,'site',false,false]);
    const n=prepared.index;
    assert.equal(plan,'sheet-'+n);
    assert.equal(candidate.asset_id,'asset-'+n);
    candidate.asset_id='changed';
    prepared.index=-1;
    seen.push(n);
    peak=Math.max(peak,++active);
    await Promise.resolve();
    active--;
    return file(n);
  },Date.now()+10000);
  assert.equal(peak,2);
  assert.equal(active,0);
  assert.deepEqual(seen,catalog.map(({prepared})=>prepared.index));
  assert.deepEqual(catalog.map(x=>x.candidate.asset_id),seen.map(n=>'asset-'+n));
});
test('a failing or substituted page drains its sibling and stops the next pair',async()=>{
  for(const bad of [()=>{throw Error('READ');},()=>file(2),()=>null,
    ()=>({...file(0),part:{images:'x',analysis:{}}}),()=>({...file(0),page:2})]){
    const seen=[];
    let drained=false;
    await assert.rejects(verifyPublicationAssets(catalog,'site',async(_,p)=>{
      seen.push(p.index);
      if(!p.index)return bad();
      await new Promise(resolve=>setImmediate(resolve));
      drained=true;
      return file(p.index);
    },Date.now()+10000),/READ|ASSET/);
    assert.deepEqual(seen,[0,1]);
    assert.equal(drained,true);
  }
});
test('lease and independent approvals cover the final read and every wave',async t=>{
  const clock=t.mock.method(Date,'now',()=>1000);
  for(const size of [1,75])for(const approval of [true,false]){
    let count=0;
    clock.mock.mockImplementation(()=>1000);
    const check=()=>verifyPublicationAssets(catalog.slice(0,size),'site',async(_,p)=>{
      count++;
      clock.mock.mockImplementation(()=>2000);
      return file(p.index);
    },approval?3000:2000,approval?2000:3000);
    await assert.rejects(check(),approval?/ACTORS/:/LEASE/);
    assert.equal(count,Math.min(2,size));
    await assert.rejects(check(),approval?/ACTORS/:/LEASE/);
    assert.equal(count,Math.min(2,size));
  }
});
