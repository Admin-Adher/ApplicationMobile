import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fixture} from './plan-d1-fixture.mjs';
import {createPlanService} from './plan-service-v3.mjs';

test('D1 requires a photo registry even for installations created before photos were supported',async t=>{
  const {opts,open}=await fixture(t);
  for(const flag of [false,null,undefined,0,'true']){
    const pilot={...opts.pilot,requirePhotoRegistry:flag};
    if(flag===undefined)delete pilot.requirePhotoRegistry;
    assert.throws(()=>createPlanService({...opts,pilot}),/DISABLED/);
  }
  assert.ok(await open());
});

test('missing photo verification keeps both lists and the drawing closed even with zero reservations',async t=>{
  let db;
  await assert.rejects(fixture(t,undefined,{afterImport({sql}){
    db=sql;
    sql.exec(readFileSync(new URL('./plan-photo-v3.sql',import.meta.url),'utf8'));
  }}),/PHOTO_UNSEALED/);
  assert.equal(db.prepare("SELECT count(*) n FROM bt_generations WHERE state='active'").get().n,0);
});
