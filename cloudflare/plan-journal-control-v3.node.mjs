import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createJournalControl,createJournalProjector,commandDigest} from './plan-journal-control-v3.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {fixture,org,site,actor,plan,create,edit,status,at,req} from './plan-d1-fixture.mjs';

const fresh=data=>({...data,operation:randomUUID()});
const sha=value=>createHash('sha256').update(value).digest('hex');
const result=proof=>({command:'SELECT',rowCount:1,rows:[{proof}]});
async function setup(t){
  const x=await fixture(t),mode={};
  const active=()=>x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get()?.gen;
  const pilot={...x.opts.pilot,journal:'independent-v1'},epoch=pilot.baseline;
  const scope={org,site,epoch},used=new Set(),calls=[];
  let head={...scope,generation:active(),revision:'0',digest:sha('origin')},pending;
  const readPool={async query(sql,[o,s,challenge]){
    assert.match(sql,/journal_read/);assert.deepEqual([o,s],[org,site]);
    calls.push('read');if(pending)throw Error('BUSY');
    const proof={...head,challenge,observedAt:Date.now()};
    return result({...proof,...mode.read});
  }};
  const authorizePool={async query(sql,args){
    assert.match(sql,/journal_authorize/);
    const [o,s,e,operation,user,kind,requestHash,expectedRevision,nonce]=args;
    assert.deepEqual([o,s,e,user],[org,site,epoch,actor]);
    calls.push('authorize');
    if(pending||used.has(operation)||expectedRevision!==head.revision)throw Error('BUSY');
    used.add(operation);
    pending={...scope,operation,actor,kind,requestHash,expectedRevision,nonce,revision:String(BigInt(expectedRevision)+1n)};
    return result({...pending,state:'pending',generation:null,digest:null,...mode.authorize});
  }};
  const projectPool={async query(sql,args){
    assert.match(sql,/journal_project/);
    const [o,s,e,op,user,kind,hash,rev,nonce,generation,digest]=args;
    assert.deepEqual([o,s,e,op,user,kind,hash,rev,nonce],[org,site,epoch,pending.operation,actor,pending.kind,
      pending.requestHash,head.revision,pending.nonce]);
    assert.equal(generation,active());
    calls.push('project');
    const ack={...pending,state:'projected',generation,digest};
    head={...scope,revision:pending.revision,generation,digest};pending=null;
    if(mode.lose)throw Error('LOST');
    return result(ack);
  }};
  const projection=createJournalProjector({pilot,projectPool,async inspectTransition({operation,generation}){
    calls.push('verify');assert.equal(generation,active());
    assert.equal(pending.operation,operation);
    const {nonce,revision,...intent}=pending;
    return {...intent,previous:head.generation,priorDigest:head.digest,generation,
      digest:sha(JSON.stringify([generation,x.list('reserves'),x.list('site_plans')])),...mode.verify};
  }});
  const journal=createJournalControl({pilot,readPool,authorizePool,projection:{
    approveTiming(claim){
      const businessAt=Date.now();
      return {...claim,timing:{businessAt,validUntil:businessAt+300000},...mode.timing};
    },
    confirmGeneration({timing,result,...claim}){
      assert.ok(timing.validUntil>Date.now()&&result);
      return projection.confirmGeneration(claim);
    },
  }});
  const opts={...x.opts,pilot,journal};
  return {...x,opts,active,mode,calls,used,head:()=>head,pending:()=>pending,cmd:createPlanService(opts).commands};
}

test('all six typed D1 operations pass the independent gate and old operation ids cannot invalidate a newer generation',async t=>{
  const x=await setup(t),sourceRef=x.list('site_plans')[0][2].uri;
  const actions=[['createReserve',create],['editReserve',edit],['changeReserveStatus',status],
    ['deleteReserve',{reserve:create.reserve,baseVersion:3,deletedAt:at}],
    ['annotatePlan',{plan,added:[{id:'one',text:'Note'}],removed:[]}],
    ['applyProgress',{plan,sourceRef,changes:[{target:'calibrations',key:plan+':1',before:null,after:0.03}]}]];
  for(const [name,value] of actions){
    const body=fresh(value),before=x.active();
    const response=await x.cmd[name](req,body,actor);
    assert.equal(response.refresh,'published');
    assert.equal(x.head().generation,response.generation);
    assert.notEqual(before,x.active());
    assert.deepEqual(x.calls.slice(-5),['read','authorize','verify','project','read']);
    await assert.rejects(x.cmd[name](req,body,actor));
    assert.equal(x.active(),response.generation);
  }
  assert.equal(x.head().revision,'6');
  assert.equal(x.used.size,6);
});
test('a stale primary, foreign actor, revoked user, corrupt grant or missing binding cannot invalidate a generation',async t=>{
  const x=await setup(t),before=x.active();
  assert.throws(()=>createPlanService({...x.opts,journal:undefined}));
  assert.throws(()=>createPlanService({...x.opts,pilot:{...x.opts.pilot,journal:undefined}}));
  await assert.rejects(x.cmd.createReserve(req,fresh(create),randomUUID()));
  x.flags.live=false;await assert.rejects(x.cmd.createReserve(req,fresh(create),actor));x.flags.live=true;
  assert.equal(x.calls.length,0);
  for(const read of [{epoch:randomUUID()},{generation:randomUUID()},{challenge:'a'.repeat(32)},
    {observedAt:Date.now()-20000},{revision:'01'},{revision:'9223372036854775807'},{site:'other'},{digest:null}]){
    x.mode.read=read;
    await assert.rejects(x.cmd.createReserve(req,fresh(create),actor));
  }
  assert.equal(x.used.size,0);
  x.mode.read={};x.mode.authorize={state:'projected'};
  await assert.rejects(x.cmd.createReserve(req,fresh(create),actor));
  assert.equal(x.active(),before);assert.equal(x.list('reserves').length,0);
});
test('concurrent attempts cannot both reserve or apply the same command',async t=>{
  const x=await setup(t),command=fresh(create);
  const results=await Promise.allSettled([1,2].map(()=>x.cmd.createReserve(req,command,actor)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(x.list('reserves').length,1);assert.equal(x.used.size,1);
});
test('an unverified transition remains pending and blocks follow-up operations',async t=>{
  const x=await setup(t);
  x.mode.verify={priorDigest:sha('wrong')};
  await assert.rejects(x.cmd.createReserve(req,fresh(create),actor));
  assert.equal(x.head().revision,'0');assert.ok(x.pending());
  await assert.rejects(x.cmd.editReserve(req,fresh(edit),actor));
  assert.equal(x.list('reserves').length,1);assert.ok(!x.calls.includes('project'));
});
test('a lost final acknowledgment does not mint another grant or advance a second revision',async t=>{
  const x=await setup(t),command=fresh(create);x.mode.lose=true;
  await assert.rejects(x.cmd.createReserve(req,command,actor));
  await assert.rejects(x.cmd.createReserve(req,command,actor));
  assert.equal(x.head().revision,'1');assert.equal(x.used.size,1);
});
test('intent binds the full validated payload, subject, command and epoch',()=>{
  const scope={org,site,epoch:randomUUID()},body=fresh(create);
  const hash=commandDigest(scope,actor,'create',body);
  for(const value of [commandDigest({...scope,epoch:randomUUID()},actor,'create',body),
    commandDigest(scope,randomUUID(),'create',body),commandDigest(scope,actor,'edit',body),
    commandDigest(scope,actor,'create',{...body,fields:{...body.fields,title:'Other'}})])assert.notEqual(value,hash);
});

test('missing verifier time or an approval for another reservation cannot invalidate the active generation',async t=>{
  const pilot={org,site,baseline:randomUUID(),journal:'independent-v1'};
  assert.throws(()=>createJournalControl({pilot,readPool:{query(){}},authorizePool:{query(){}},
    projection:{confirmGeneration(){}}}),/PLAN_JOURNAL_CLOSED/);
  for(const bad of [{timing:null},{previous:randomUUID()},{grant:{operation:randomUUID()}}]){
    const x=await setup(t),before=x.active();
    x.mode.timing=bad;
    await assert.rejects(x.cmd.createReserve(req,fresh(create)),/PLAN_JOURNAL_CLOSED/);
    assert.equal(x.active(),before);assert.equal(x.pending().kind,'create');
    assert.equal(x.list('reserves').length,0);assert.ok(!x.calls.includes('project'));
  }
});
