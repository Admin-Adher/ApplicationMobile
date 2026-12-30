import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {actor as staff,plan,req,at} from './plan-d1-fixture.mjs';
import {setup,actor,companyId,name} from './plan-assigned-lift-fixture.mjs';

for(const assignment of [{companies:[companyId,'Other']},{companies:[name]},{companies:[],company:'  '+name+'  '}]){
  test('signed assigned text lift derives plan, identity and status without a site grant '+JSON.stringify(assignment),async t=>{
    const x=await setup(t,assignment);
    const previous=x.latest(),gen=x.active();
    const response=await x.send();
    assert.equal(response.status,200);
    const ack=await response.json();
    assert.deepEqual(ack,{operation:x.input.operation,actor,refresh:'published',
      result:{status:'ok',reserve_id:'pin',version:3}});
    assert.equal(x.state.tokens,2);
    assert.equal(x.state.checks,2);
    assert.notEqual(x.active(),gen);
    assert.equal(x.events(),1);
    const current=x.latest();
    assert.equal(current.status,'verification');
    assert.equal(current.comments.length,1);
    assert.equal(current.comments[0].authorId,actor);
    assert.equal(current.comments[0].author,x.account.actor_name);
    assert.equal(current.history[0].id,x.input.operation);
    for(const key of Object.keys(previous))if(!['comments','history','status','version'].includes(key))
      assert.deepEqual(current[key],previous[key]);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_grants WHERE actor=?').get(actor).n,0);
    const claims=x.claimsCount();
    assert.deepEqual(await (await x.send()).json(),ack);
    await x.deny({fields:{reason:'changed'}});
    await x.deny({fields:{operation:randomUUID()}});
    x.state.live=false;
    await x.deny();
    assert.equal(x.claimsCount(),claims);
    assert.equal(x.events(),1);
  });
}

test('bad signatures, absent opt-in, stale claims and other operations leave all generations intact',async t=>{
  const x=await setup(t),claims=x.claimsCount();
  for(const cfg of [{assignedMode:undefined},{assignedMode:'active'},{assignedRoster:undefined},
    {pilot:{...x.options.pilot,accountMode:undefined}}])await x.deny({cfg});
  for(const delta of [{scope:undefined},{scope:'all'},{expires:1},{actor:staff},{companyId:'firm-2'},{roleVersion:6}])
    await x.deny({cfg:{assignedRoster:JSON.stringify({...x.roster,subcontractors:[{...x.pin,...delta}]})}});
  for(const fields of [{plan},{actor},{companyId},{status:'closed'},{reason:''},{reason:'x'.repeat(500)},
    {photo:'test'},{action:'reject'},{author:'another'},{baseVersion:2},{fromStatus:'waiting'},
    {fromStatus:'verification'},{reserve:'absent'}])await x.deny({fields});
  for(const extra of [{actor:staff},{org:randomUUID()},{site:'other'},{credential:'0'.repeat(64)},{build:null},{client:'ios',build:null}])
    await x.deny({extra});
  await x.deny({key:randomBytes(32).toString('hex')});
  await x.deny({offset:-22000});
  await x.deny({route:'/private/plan-v3/edit',bodyInput:{operation:x.input.operation,reserve:'pin',baseVersion:1,
    patch:{lift:{action:'request',plan,fromStatus:'open',reason:x.input.reason}}}});
  for(const delta of [{role:'admin'},{role_version:7},{company_id:'firm-2'},{not_after_ms:1},{session_id:randomUUID()},
    {baseline:randomUUID()},{permissions:{canEditOwn:false}},{permissions_override:{canEditOwn:false}}]){
    x.state.resolve=row=>[{...row,...delta}];
    await x.deny();
  }
  x.state.resolve=undefined;
  x.flags.fenced=false;
  await x.deny();
  assert.equal(x.claimsCount(),claims);
  assert.equal(x.events(),0);
  assert.ok(x.active());
});

test('wrong scalar ID, case or whitespace, archives and tombstones cannot claim the site',async t=>{
  for(const patch of [{company:companyId,companies:[]},{companies:[name.toLowerCase()]},{companies:[' '+name]},
    {companies:['x'+companyId]},{company:'\t'+name,companies:null},{companies:[companyId,{}]},
    {company:1},{archived_at:at},{deleted_at:at}]){
    const x=await setup(t,patch),claims=x.claimsCount();
    await x.deny();
    assert.equal(x.claimsCount(),claims);
    assert.equal(x.events(),0);
  }
});

test('a concurrent staff edit after preflight is rejected by the same D1 acquisition statement',async t=>{
  const x=await setup(t);
  const original=x.options.publicationDirectory;
  let active;
  const publicationDirectory={async resolveAll(claim){
    await x.cmd.editReserve(req,{reserve:'pin',operation:'move',baseVersion:1,patch:{plan_x:18}});
    active=x.active();
    return original.resolveAll(claim);
  }};
  await x.deny({cfg:{publicationDirectory}});
  assert.ok(active);
  assert.equal(x.active(),active);
  assert.equal(x.latest().plan_x,18);
  assert.equal(x.events(),0);
});

test('revocation under the mutation fence quarantines the writer and never commits a lift',async t=>{
  const x=await setup(t);
  x.state.resolve=(row,n)=>n===1?[row]:[];
  const result=await x.send();
  assert.equal(result.status,503);
  assert.equal(await result.text(),'');
  assert.equal(x.events(),0);
  assert.equal(x.active(),undefined);
  assert.equal(x.one("SELECT count(*) n FROM bt_plan_writers WHERE status='uncertain'").n,1);
});

test('a lost journal reply after the commit is uncertain and cannot trigger a second lift',async t=>{
  const x=await setup(t);
  const original=x.options.db.batch;
  x.options.db.batch=async statements=>{
    await original(statements);
    throw Error('lost response');
  };
  const result=await x.send();
  assert.equal(result.status,503);
  assert.equal(await result.text(),'');
  assert.equal(x.events(),1);
  assert.equal(x.active(),undefined);
  assert.equal(x.one("SELECT count(*) n FROM bt_plan_writers WHERE status='uncertain'").n,1);
  const claims=x.claimsCount();
  x.options.db.batch=original;
  await x.deny();
  assert.equal(x.claimsCount(),claims);
  assert.equal(x.events(),1);
});

test('a second approved member of the same firm cannot adopt a missing receipt',async t=>{
  const x=await setup(t);
  const first=await x.send();
  assert.equal(first.status,200);
  await first.body.cancel();
  const claims=x.claimsCount();
  const peerPin={...x.pin,actor:x.peer.actor};
  const assignedRoster=JSON.stringify({...x.roster,subcontractors:[x.pin,peerPin]});
  await x.deny({cfg:{assignedRoster},extra:{actor:x.peer.actor},bearer:x.peerToken});
  assert.equal(x.state.peer,true);
  assert.equal(x.claimsCount(),claims);
  assert.equal(x.events(),1);
  assert.equal(x.latest().comments[0].authorId,actor);
});
