import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixture,org} from './plan-d1-fixture.mjs';
import {seedPlanPhotos} from './plan-photo-import-v3.mjs';

export const image=new Uint8Array([255,216,255,1,2,3,4,5,6,7,8,9,255,217]);
export const asset=randomUUID(),url='https://files.invalid/legacy.jpg',key='photos/legacy.jpg';
export const head={ok:true,etag:'one',lastModified:'Sat, 03 Jan 2026 08:03:00 GMT',size:image.length,contentType:'image/jpeg'};
export function registry(){
  return {
    assets:[{id:asset,organization_id:org,bucket:'photos',object_key:key,legacy_url:url,provider:'r2',status:'legacy',
      actual_size:null,etag:null,content_type:'image/jpeg',deleted_at:null}],
    links:['auto','photo_uri','photos','photos:1'].map(slot=>({organization_id:org,resource_id:'one',
      resource_type:'reserves',asset_id:asset,slot})),
    expected:{photos:1,assets:1,links:4},
  };
}
export function photoFixture(t,ref=url,setup,compact=false) {
  return fixture(t,undefined,{compact,photoRef:ref,afterImport:async({opts,inventory,sql})=>{
    sql.exec(readFileSync(new URL('./plan-photo-v3.sql',import.meta.url),'utf8'));
    const bucket={head:async k=>k===key?head:null};
    const seed=()=>seedPlanPhotos({...opts,bucket},inventory.reserves.reserves,registry());
    if(setup)await setup({opts,inventory,sql,bucket,seed});
    else await seed();
  }});
}
