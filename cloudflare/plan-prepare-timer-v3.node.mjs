import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import worker,{planTimer} from './plan-prepare-timer-v3.mjs';

const origin='https://test-stub.vercel.app',pin=createHash('sha256').update(origin).digest('hex');
const start=Date.UTC(2026,0,1),key=randomBytes(32).toString('hex');
const closed=/^Error: PLAN_TIMER_CLOSED$/;
function ok(init,mode='active',verb='ACK'){
  const h=init.headers;
  const ack=createHmac('sha256',Buffer.from(key,'hex'))
    .update(['v2',verb,'/api/cron/plan-wakeups',h['x-plan-tick'],mode,h['x-plan-nonce']].join('\n')).digest('hex');
  return new Response(null,{status:204,headers:{'x-plan-ack':ack}});
}
function fixture(mode='shadow',offset=2400){
  const env={PLAN_WAKEUP_RECEIPT:'nonce-v2',PLAN_WAKEUP_ORIGIN:origin,PLAN_WAKEUP_MODE:mode,PLAN_WAKEUP_SECRET:key};
  const log=[],sleep=[],attempts=[];
  let time=start+offset;
  const event={scheduledTime:start-5000,cron:'* * * * *',noRetry(){log.push('noRetry');}};
  const options={pin,now:()=>time,async delay(ms){
    const gate=Promise.withResolvers();
    const target=time+ms;
    sleep.push({after:ms,wake:()=>{time=target;gate.resolve();}});
    await gate.promise;
  },async send(url,init){
    attempts.push({url,init});
    return ok(init,mode);
  }};
  const run=()=>planTimer(event,env,options);
  return {run,log,attempts,env,event,options,sleep};
}
const turn=()=>new Promise(resolve=>setTimeout(resolve,2));
async function until(fn){
  for(let i=0;i<2500;i++){if(fn())return;await turn();}
  assert.fail('pending timer');
}
for(const mode of ['active','shadow'])test('two bound server checks without client data in '+mode,async()=>{
  const f=fixture(mode);
  const run=f.run();
  await until(()=>f.attempts.length===1&&f.sleep.length===1);
  assert.equal(f.sleep[0].after,29100);
  f.sleep[0].wake();
  await run;
  assert.deepEqual(f.log,['noRetry']);
  assert.equal(f.attempts.length,2);
  for(const [i,{url,init}] of f.attempts.entries()){
    assert.equal(url,origin+'/api/cron/plan-wakeups');
    const tick=String(start/30000+i);
    const nonce=init.headers['x-plan-nonce'];
    assert.match(nonce,/^[a-f0-9]{32}$/);
    if(i)assert.notEqual(nonce,f.attempts[0].init.headers['x-plan-nonce']);
    const proof=createHmac('sha256',Buffer.from(key,'hex'))
      .update('v2\nPOST\n/api/cron/plan-wakeups\n'+tick+'\n'+mode+'\n'+nonce).digest('hex');
    assert.deepEqual(init.headers,{'x-plan-tick':tick,'x-plan-nonce':nonce,'x-plan-proof':proof});
    assert.deepEqual([init.method,init.body,init.redirect,init.cache],['POST',undefined,'manual','no-store']);
  }
});

test('no client route and no dispatch from unconfigured, stale or foreign triggers',async()=>{
  assert.equal(worker.fetch().status,404);
  for(const patch of [{PLAN_WAKEUP_RECEIPT:'v1'},{PLAN_WAKEUP_MODE:''},{PLAN_WAKEUP_MODE:'test'},{PLAN_WAKEUP_SECRET:undefined},
    {PLAN_WAKEUP_MODE:'handoff@60000000',PLAN_WAKEUP_RECEIPT:undefined},{PLAN_WAKEUP_MODE:'handoff@60000000 '},
    {PLAN_WAKEUP_MODE:'handoff@06000000'},{PLAN_WAKEUP_MODE:'handoff@1800000000'},
    {PLAN_WAKEUP_SECRET:key+'0'},{PLAN_WAKEUP_SECRET:'Z'.repeat(64)}]){
    const f=fixture();Object.assign(f.env,patch);
    await assert.rejects(f.run(),closed);
    assert.deepEqual(f.attempts,[]);
  }
  for(const patch of [{cron:'* * * *'},{cron:'*/2 * * * *'},{scheduledTime:start-60000},{scheduledTime:start+60000},
    {scheduledTime:NaN},{noRetry:undefined}]){
    const f=fixture();Object.assign(f.event,patch);
    await assert.rejects(f.run(),closed);
    assert.deepEqual(f.attempts,[]);
  }
});

test('active mode refuses a missing or invalid receipt protocol before scheduling any request',async()=>{
  for(const protocol of [undefined,'','v1','nonce-v2 ']){
    const f=fixture('active');
    f.env.PLAN_WAKEUP_RECEIPT=protocol;
    await assert.rejects(f.run(),closed);
    assert.deepEqual(f.log,['noRetry']);
    assert.deepEqual(f.sleep,[]);
    assert.deepEqual(f.attempts,[]);
  }
});

test('late arrival skips the missed slot and fails without a catch-up',async()=>{
  const f=fixture('active',32000);
  await assert.rejects(f.run(),closed);
  assert.deepEqual(f.attempts.map(a=>a.init.headers['x-plan-tick']),[String(start/30000+1)]);
  assert.deepEqual(f.sleep,[]);
});

test('slow or ambiguous responses never retry or block the next slot',async()=>{
  for(const failure of [()=>{throw Error('private endpoint');},()=>new Response('private',{status:200}),
    ()=>new Response(null,{status:307}),()=>new Response(null,{status:503}),()=>({status:204,redirected:true})]){
    const f=fixture('active');
    const gate=Promise.withResolvers(),seen=[];
    f.options.send=async(url,init)=>{
      seen.push(init.headers['x-plan-tick']);
      if(seen.length===1){await gate.promise;return failure();}
      return ok(init);
    };
    const pending=f.run();
    await until(()=>seen.length===1&&f.sleep.length===1);
    f.sleep[0].wake();
    await until(()=>seen.length===2);
    gate.resolve();
    await assert.rejects(pending,closed);
    assert.deepEqual(seen,[String(start/30000),String(start/30000+1)]);
  }
});

test('refuses generic 204 responses, reflected proofs and receipts for a different invocation',async()=>{
  for(const respond of [()=>new Response(null,{status:204}),init=>ok(init,'active','POST'),
    init=>ok(init,'shadow'),init=>ok({headers:{...init.headers,'x-plan-nonce':'01'.repeat(16)}})]){
    const early=fixture('active');
    let sent=0;
    early.options.send=async(_,init)=>{sent++;return sent===1?respond(init):ok(init);};
    const run=early.run();
    await until(()=>sent===1&&early.sleep.length===1);
    early.sleep[0].wake();
    await assert.rejects(run,closed);
    assert.equal(sent,2);
  }
});

test('the scheduled entry rejects an unpinned origin before any network call',async()=>{
  for(const candidate of [undefined,origin,origin+'/',origin+'?x=1',origin+'@example.invalid']){
    const f=fixture();
    f.env.PLAN_WAKEUP_ORIGIN=candidate;
    delete f.options.pin;
    await assert.rejects(f.run(),closed);
    assert.deepEqual(f.attempts,[]);
    assert.deepEqual(f.sleep,[]);
  }
});

test('every trigger phase owns two disjoint slots in the next UTC minute, including a delivery across :00',async()=>{
  for (const phase of [0,1000,28500,30000,55000,59999]){
    const f=fixture('shadow',phase+418);
    f.event.scheduledTime=start+phase;
    const run=f.run();
    await until(()=>f.sleep.length===2);
    assert.deepEqual(f.attempts,[]);
    assert.deepEqual(f.sleep.map(g=>g.after),[61500-phase-418,91500-phase-418]);
    f.sleep[0].wake();
    await until(()=>f.attempts.length===1);
    // Both delays started together. Only the remaining 30s now elapse.
    f.sleep[1].wake();
    await run;
    assert.deepEqual(f.attempts.map(a=>a.init.headers['x-plan-tick']),
      [String(start/30000+2),String(start/30000+3)]);
  }
});
