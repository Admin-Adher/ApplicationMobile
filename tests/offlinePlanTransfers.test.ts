import { it } from 'vitest';
import { strict as assert } from 'node:assert';
import { createOfflinePlanTransfers } from '../lib/offlinePlanTransfers';

it('coordinates project and adjacent automatic transfers without blocking the next job after failure', async () => {
  const post = createOfflinePlanTransfers();
  let active=0,maximum=0;
  const order:string[]=[];
  async function job(name:string,fail=false) {
    return post(async()=>true, async()=>{
      active++;
      maximum=Math.max(maximum,active);
      order.push(name);
      await Promise.resolve();
      active--;
      if(fail) throw Error('unavailable');
      return name;
    });
  }
  const results=await Promise.allSettled([job('project'),job('adjacent',true),job('next')]);
  assert.equal(maximum,1);
  assert.deepEqual(order,['project','adjacent','next']);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected','fulfilled']);
});
it('validates a queued transfer only when it gets its slot',async()=>{
  const post=createOfflinePlanTransfers();
  let owner='A';
  const a=post(async()=>true,async()=>{owner='B';});
  let sent=false;
  const b=post(async()=>owner==='A',async()=>{sent=true;});
  await a;
  await assert.rejects(b,/Cancelled/);
  assert.equal(sent,false);
});
