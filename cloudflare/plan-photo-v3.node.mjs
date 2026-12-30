import {createHash,createHmac,randomUUID,randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {org,actor,site,req,edit,at} from './plan-d1-fixture.mjs';
import {photoFixture,registry,key,url,asset,head} from './plan-photo-fixture.mjs';
import {preparePlanPhotos} from './plan-photo-import-v3.mjs';
import worker from './plan-photo-v3.mjs';

const secret=randomBytes(32).toString('hex'),path='/private/plan-v3/photo';
const input={actor,org,site,reserve:'one',ref:url,client:'android',protocol:1,build:1000};
function request(q=input,token=secret,time=Date.now()) {
  const nonce=randomBytes(16).toString('hex'),body=typeof q==='string'?q:JSON.stringify(q);
  const digest=createHash('sha256').update(body).digest('hex');
  const sig=createHmac('sha256',token).update(['POST',path,time,nonce,digest].join('\n')).digest('hex');
  return new Request('https://worker.invalid'+path,{method:'POST',body,headers:{
    'Content-Type':'application/json','x-bt-nonce':nonce,'x-bt-time':String(time),'x-bt-sig':sig,
  }});
}
const send=(ctx,req)=>worker.fetch(req,{PLAN_DB:ctx.opts.db,PLAN_PHOTO_SECRET:secret});
async function denied(ctx,req){
  const res=await send(ctx,req);
  assert.equal(res.status,403);
  assert.equal(await res.text(),'');
  assert.equal(res.headers.get('cache-control'),'private, no-store');
}

test('seal exactly one binding per pair, even if four slots point to it',async t=>{
  const ctx=await photoFixture(t);
  const {sql,cmd}=ctx;
  const r=request(),out=await send(ctx,r);
  assert.equal(out.status,200);
  assert.equal(out.headers.get('x-bt-photo-nonce'),r.headers.get('x-bt-nonce'));
  const {gen,until,...item}=await out.json();
  assert.ok(until>Date.now());
  assert.deepEqual(item,{...input,asset,key,etag:head.etag,bytes:head.size,modified:head.lastModified,format:head.contentType});
  assert.equal(sql.prepare('select count(*) n from bt_photo_items').get().n,1);
  for(const statement of ['DELETE FROM bt_photo_items','UPDATE bt_photo_sets SET sealed=0',
    'UPDATE bt_photo_items SET etag=42','INSERT OR REPLACE INTO bt_photo_items SELECT * FROM bt_photo_items',
    'DELETE FROM bt_photo_sets'])assert.throws(()=>sql.exec(statement));
  assert.equal((await cmd.editReserve(req,{...edit,reserve:'one'})).result.version,2);
  const next=await send(ctx,request());
  assert.equal(next.status,200);
  assert.notEqual((await next.json()).gen,gen);
  assert.equal((await cmd.deleteReserve(req,{reserve:'one',operation:'bin',baseVersion:2,deletedAt:at})).result.status,'ok');
  await denied(ctx,request());
});
test('refuse any stale envelope or request not bound to this actor, scope, exact reference and live grant',async t=>{
  const ref='btmedia://'+asset,ctx=await photoFixture(t,ref);
  const q={...input,ref};
  assert.equal((await send(ctx,request(q))).status,200);
  for(const patch of [{actor:randomUUID()},{org:randomUUID()},{site:'tenant'},{reserve:'another'},
    {ref:url},{ref:'file:///tmp/other'},{ref:key},{protocol:0},{build:0},{client:'other'},{url}])
    await denied(ctx,request({...q,...patch}));
  await denied(ctx,request(JSON.stringify(q).replace('"actor":','"actor":"x","actor":')));
  await denied(ctx,request(q,'wrong'));
  await denied(ctx,request(q,secret,Date.now()-40000));
  ctx.sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
  await denied(ctx,request(q));
});
test('reject incomplete, ambiguous or non-R2 inventory without dropping the difficult references',async t=>{
  const {opts}=await photoFixture(t);
  const row={id:'one',organization_id:org,chantier_id:site,plan_id:'a',photo_uri:url,photos:[{uri:url}]};
  const prepare=(reserve,inventory)=>preparePlanPhotos(opts.pilot,[reserve],['a'],inventory);
  assert.equal(prepare(row,registry()).length,1);
  for(const ref of ['file:///tmp/p','content://media/1','data:image/png;base64,xyz',url+'?token=x',url+'#x',
    'https://other.invalid/img.jpg','btmedia://'+randomUUID()]){
    assert.throws(()=>prepare({...row,photo_uri:ref,photos:[]},registry()));
  }
  for(const patch of [{provider:'supabase'},{deleted_at:'yesterday'},{bucket:'documents'},{status:'pending'},
    {legacy_url:'https://other.invalid'},{organization_id:randomUUID()},{object_key:'../other'}]){
    const data=registry();Object.assign(data.assets[0],patch);
    assert.throws(()=>prepare(row,data));
  }
  const multiple=registry(),otherId=randomUUID();
  multiple.assets.push({...multiple.assets[0],id:otherId,object_key:key+'1'});
  multiple.links[0].asset_id=otherId;
  multiple.expected.assets++;
  assert.throws(()=>prepare(row,multiple),/PHOTO_LINK/);
  const wrong=registry();
  wrong.links.forEach(l=>{l.slot='photos:2';});
  assert.throws(()=>prepare(row,wrong),/PHOTO_LINK/);
  const stale=registry();stale.expected.photos++;
  assert.throws(()=>prepare(row,stale),/PHOTO_COUNT/);
  assert.throws(()=>prepare({...row,archived_at:at},registry()),/PHOTO_COUNT/);
});
test('require exact HEAD proof for legacy objects before atomically sealing',async t=>{
  await photoFixture(t,url,async({bucket,seed,sql})=>{
    for(const patch of [{ok:false},{lastModified:null},{etag:null},{size:4194305},{contentType:'text/html'},
      {size:0},{contentType:'image/png'},{contentEncoding:'gzip'}]){
      bucket.head=async()=>({...head,...patch});
      await assert.rejects(seed(),/PHOTO_HEAD/);
      assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_sets').get().n,0);
    }
    bucket.head=async()=>head;
    assert.deepEqual(await seed(),{photos:1,assets:1});
    await assert.rejects(seed(),/baseline mismatch/);
  });
});
