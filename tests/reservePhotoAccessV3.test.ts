import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { fetchReservePhoto, reservePhotoTarget, remotePhotoRef } from '../lib/reservePhotoAccessV3';

const org='11111111-2222-4333-8444-555555555555',actor='22222222-3333-4444-8555-666666666666';
const site='sample',user={id:actor,org,role:'conducteur'},flags={org,site,syncOrg:org},row={id:'one',site,org};
const target=reservePhotoTarget(flags,user,row)!;
const ref='btmedia://33333333-4444-4555-8666-777777777777';
const origin='https://app.invalid',controller=new AbortController();
const send=vi.fn<typeof fetch>();
const valid={userId:actor,accessToken:'private',expiresAt:Math.floor(Date.now()/1000)+600};
const source={origin,headers:{'x-buildtrack-client':'web'},session:vi.fn(async()=>valid)};
const fetchPhoto=(value:unknown=ref)=>fetchReservePhoto(target,value,source,controller.signal);
function image(type='image/jpeg',until=Date.now()+100000){
  return new Response(new Uint8Array(14),{headers:{'content-type':type,'x-bt-photo-until':String(until)}});
}
beforeEach(()=>{vi.stubGlobal('fetch',send);send.mockImplementation(async()=>image());});
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();});

it('keeps pilot off by default and routes partial flags, absent actors and unsupported roles to denial',()=>{
  assert.equal(reservePhotoTarget({},user,row),null);
  assert.equal(reservePhotoTarget(flags,{...user,org:actor},{...row,org:actor,site:'another'}),null);
  assert.equal(target.allowed,true);
  for(const scope of [
    reservePhotoTarget({...flags,syncOrg:actor},user,row),reservePhotoTarget({org},user,row),
    reservePhotoTarget(flags,{},row),reservePhotoTarget(flags,{...user,role:'observateur'},row),
    reservePhotoTarget(flags,user,{...row,org:actor}),reservePhotoTarget(flags,user,{...row,site:'other'}),
    reservePhotoTarget(flags,user,{...row,removed:true}),reservePhotoTarget(flags,user,{...row,id:'*'}),
  ])assert.equal(scope?.allowed,false);
});
it('never dereferences a published local path or signed URL, even while offline',async()=>{
  for(const uri of ['file:///tmp/other','content://media/1','ph://other','blob:https://files.invalid/abc',
    'data:image/jpeg;base64,abc','https://files.invalid/a?token=test','https://user@example.com/a',
    'https://files.invalid/a#x','../other','//other','btmedia://wrong']){
    assert.equal(remotePhotoRef(uri),false);
    await assert.rejects(fetchPhoto(uri));
  }
  assert.equal(source.session.mock.calls.length+send.mock.calls.length,0);
});
it('only sends the bearer to the canonical API, returning a temporary blob with a bounded lifetime',async()=>{
  for(const value of [ref,'https://files.invalid/a']){
    const {blob,deadline}=await fetchPhoto(value);
    assert.equal(blob.type,'image/jpeg');
    assert.ok(deadline>Date.now()&&deadline<=Date.now()+60000);
    const [url,init]=send.mock.calls.at(-1)!;
    assert.equal(url,origin+'/api/plan-photo-v3');
    assert.equal(init?.body,JSON.stringify({site,reserve:row.id,ref:value}));
    assert.equal(init?.cache,'no-store');
    assert.equal(init?.redirect,'error');
    assert.equal(init?.credentials,'omit');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer private');
  }
});
it('never retries a denial or switches accounts while an image is in flight',async()=>{
  source.session.mockResolvedValueOnce({...valid,userId:org});
  await assert.rejects(fetchPhoto());
  assert.equal(send.mock.calls.length,0);
  source.session.mockResolvedValueOnce(valid).mockResolvedValueOnce({...valid,userId:org});
  await assert.rejects(fetchPhoto());
  for(const r of [new Response(null,{status:403}),image('text/html'),image('image/jpeg',Date.now()-1)]){
    send.mockResolvedValueOnce(r);
    await assert.rejects(fetchPhoto());
  }
  assert.equal(send.mock.calls.length,4);
});
