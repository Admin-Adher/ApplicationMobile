import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {org,site,actor} from './plan-d1-fixture.mjs';
import {commandDigest} from './plan-journal-control-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {createPrimaryVerifiedPlanProjector} from './plan-journal-transition-v3.mjs';
import {replayCommand,stores,viewsFromFixture} from './plan-journal-transition-fixture.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const active=x=>x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
async function setup(t,{foreign=false}={}){
  const {source,target,pilot,db,epoch,scope,previous,prior,operation,input,kind}=await stores(t);
  const altered={...input,fields:{...input.fields,title:'Unapproved'}};
  const businessAt=Date.now()-50,timing={businessAt,validUntil:businessAt+90000};
  const command={actor,kind,input,timing};
  const result=await replayCommand(target,foreign?altered:input,timing);
  const generation=active(target);
  const current={...scope,generation,revision:'1'};
  const grant={...scope,operation,actor,kind,requestHash:commandDigest(scope,actor,kind,input),
    expectedRevision:'0',nonce:randomUUID().replaceAll('-','')};
  const claim={grant,previous,priorDigest:prior.head.digest};
  const request={...claim,generation,timing,result},ref={...scope,operation};
  const seen=new Set(),logs=[];
  const count=()=>target.sql.prepare('SELECT count(*) n FROM bt_plan_journal_manifests').get().n;
  const settings={wire:JSON.stringify(command),priorManifest:prior.manifest,
    adjustProof:x=>x,adjustViews:x=>x,held:()=>true};
  let views,outcome;
  const options={pilot,db,projectPool:{async query(query,params){
    assert.match(query,/plan_journal_api_v3\.plan_v3_journal_project\(/);
    if(query.includes('NULL::uuid')){
      logs.push('inspect');
      const challenge=params.at(-1).slice('inspect-v1:'.length);
      assert.deepEqual(params,[org,site,epoch,operation,actor,kind,grant.requestHash,'0',grant.nonce,
        'inspect-v1:'+challenge]);
      assert.match(challenge,/^[a-f0-9]{32}$/);
      assert.ok(!seen.has(challenge));seen.add(challenge);
      const proof=settings.adjustProof(structuredClone({...claim,challenge,observedAt:Date.now()}));
      return {command:'SELECT',rowCount:1,rows:[{proof}]};
    }
    assert.match(query,/journal_project/);
    const digest=buildPlanJournalManifest(current,views).head.digest;
    assert.deepEqual(params,[org,site,epoch,operation,actor,kind,grant.requestHash,'0',grant.nonce,generation,digest]);
    assert.equal(count(),1);
    logs.push('project');
    const proof={...grant,generation,revision:'1',digest,state:'projected'};
    return {command:'SELECT',rowCount:1,rows:[{proof}]};
  }},
  async readTimedCommand(key){
    assert.deepEqual(key,ref);
    logs.push('command');
    return settings.wire;
  },
  async replay(event){
    assert.deepEqual(event,{...ref,generation,...command});
    logs.push('replay');
    if(!views){
      outcome=await replayCommand(source,event.input,event.timing);
      views=await viewsFromFixture(source,current);
    }
    return {result:outcome,priorManifest:settings.priorManifest,views:settings.adjustViews(structuredClone(views))};
  },
  async verifyHeld(head){
    assert.deepEqual(head,head.revision==='0'?prior.head:buildPlanJournalManifest(current,views).head);
    return settings.held();
  }};
  const verifier=createPrimaryVerifiedPlanProjector(options);
  return {request,command,altered,settings,logs,count,options,target,claim,
    approve:(c=claim)=>verifier.approveTiming(c),
    run:(r=request)=>verifier.confirmGeneration(r)};
}

test('the verifier checks the pending primary, trusted command and separate replay before staging and confirming',async t=>{
  const x=await setup(t);
  const result=await x.run();
  assert.equal(result.state,'projected');assert.equal(x.count(),1);
  assert.equal(x.target.sql.prepare('select count(*) n from bt_plan_journal_photos').get().n,1);
  assert.deepEqual(x.logs,['inspect','command','replay','inspect','inspect','inspect','project']);
  await deny(x.run());
  assert.equal(x.logs.filter(v=>v==='project').length,1);
});

test('wrong nonce, predecessor, stale clock, challenge and missing dependencies stop before replay',async t=>{
  const x=await setup(t);
  for(const [key,value] of [['readTimedCommand',null],['replay',null],['verifyHeld',null],
    ['pilot',{...x.options.pilot,journal:undefined}]])
    assert.throws(()=>createPrimaryVerifiedPlanProjector({...x.options,[key]:value}),/PLAN_JOURNAL_CLOSED/);
  const {request}=x;
  for(const overrides of [{previous:randomUUID()},{priorDigest:'e'.repeat(64)},
    {grant:{...request.grant,nonce:'f'.repeat(32)}},{digest:'a'.repeat(64)}])await deny(x.run({...request,...overrides}));
  for(const edit of [v=>({...v,challenge:'f'.repeat(32)}),v=>({...v,observedAt:v.observedAt-10000}),
    v=>({...v,observedAt:v.observedAt+10000}),v=>({...v,extra:true})]){
    x.settings.adjustProof=edit;
    await deny(x.run());
  }
  assert.ok(!x.logs.includes('command'));assert.equal(x.count(),0);
});

test('canonical wire and every prior selector including PDF, photo and sync must survive',async t=>{
  const x=await setup(t);
  const {wire,priorManifest}=x.settings;
  for(const bad of [wire+' ',JSON.stringify({...x.command,input:x.altered}),
    JSON.stringify({...x.command,actor:randomUUID()}),JSON.stringify({...x.command,kind:'edit'}),null]){
    x.settings.wire=bad;await deny(x.run());
  }
  assert.ok(!x.logs.includes('replay'));
  x.settings.wire=wire;x.settings.priorManifest+=' ';await deny(x.run());
  x.settings.priorManifest=priorManifest;
  for(const edit of [v=>v.slice(0,-1),v=>v.filter(x=>x.query.kind!=='reserves'),
    v=>{delete v[0].mediaUntil;return v;},v=>v.slice(1),v=>[...v,v[1]]]){
    x.settings.adjustViews=edit;await deny(x.run());
  }
  assert.equal(x.count(),0);assert.ok(!x.logs.includes('project'));
});

test('a different mutation in the target cannot be used as evidence for its own projection',async t=>{
  const x=await setup(t,{foreign:true});
  await deny(x.run());assert.ok(x.logs.includes('replay'));
  assert.equal(x.count(),0);assert.ok(!x.logs.includes('project'));
});

test('revocation after mirror insertion yields no SQL projection or automatic retry',async t=>{
  const x=await setup(t);
  x.settings.adjustProof=v=>{if(x.count())throw Error('revoked');return v;};
  await deny(x.run());assert.equal(x.count(),1);assert.ok(!x.logs.includes('project'));
});

test('approval binds the immutable command, clock and deadline to one live pending request',async t=>{
  const x=await setup(t),{timing}=x.command;
  const {businessAt,validUntil}=timing;
  assert.deepEqual(await x.approve(),{...x.claim,timing});
  for(const bad of [null,{},[],{businessAt},{validUntil},{businessAt,validUntil,extra:true},
    {businessAt:String(businessAt),validUntil},{businessAt,validUntil:validUntil+0.25},
    {businessAt:Date.now()+10000,validUntil},{businessAt,validUntil:businessAt+300001},
    {businessAt:businessAt-21000,validUntil},{businessAt,validUntil:businessAt-1},
    {businessAt,validUntil:businessAt},{businessAt:businessAt-1000,validUntil:businessAt}]){
    x.settings.wire=JSON.stringify({...x.command,timing:bad});
    await deny(x.approve());
  }
  x.settings.wire=JSON.stringify(x.command);
  await deny(x.approve({...x.claim,timing}));
  await deny(x.approve({...x.claim,previous:randomUUID()}));
  x.settings.held=()=>false;
  await deny(x.approve());
  assert.ok(!x.logs.includes('replay'));assert.equal(x.count(),0);
});

test('a different clock, lease, result or upstream command between approval and confirmation cannot be staged',async t=>{
  const x=await setup(t),{timing}=x.command;
  await x.approve();
  for(const bad of [null,{...timing,businessAt:timing.businessAt-1},
    {...timing,validUntil:timing.validUntil-1}]){
    await deny(x.run({...x.request,timing:bad}));
  }
  x.settings.wire=JSON.stringify({...x.command,timing:{...timing,validUntil:timing.validUntil-5}});
  await deny(x.run());
  assert.ok(!x.logs.includes('replay'));
  x.settings.wire=JSON.stringify(x.command);
  await deny(x.run({...x.request,result:{status:'forbidden'}}));
  assert.ok(x.logs.includes('replay'));assert.equal(x.count(),0);assert.ok(!x.logs.includes('project'));
});

test('the real wall clock and a shorter live fence both constrain the approved deadline',async t=>{
  const {source,input}=await stores(t);
  const businessAt=Date.now(),validUntil=businessAt+120000;
  const before=active(source);
  await assert.rejects(replayCommand(source,input,{businessAt:businessAt-1000,validUntil:businessAt}),
    /PLAN_JOURNAL_CLOSED/);
  assert.equal(active(source),before);
  const ceiling=businessAt+60000;
  const verify=source.opts.verifyExternalFence;
  source.opts.verifyExternalFence=async claim=>{
    const proof=await verify(claim);
    return {...proof,validUntil:Math.min(proof.validUntil,ceiling)};
  };
  await replayCommand(source,input,{businessAt,validUntil});
  const row=source.sql.prepare("select valid_until from bt_generations where state='active'").get();
  assert.equal(row.valid_until,ceiling);
});
