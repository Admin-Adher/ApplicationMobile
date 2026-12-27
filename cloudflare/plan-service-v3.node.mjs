import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlanService} from './plan-service-v3.mjs';
const pilot={enabled:true,dataStore:'postgres',org:'00000000-0000-4000-8000-000000000022',
  site:'project',issuer:'https://test.invalid/auth/v1'};
const fail=()=>assert.fail('unexpected database or storage access');
function init(overrides={}) {
  return createPlanService({
    db:{withSession:fail,prepare:fail},pool:{connect:fail,query:fail},
    auth:{getUser:fail},pilot,verifyExternalFence:fail,sessionsForSite:fail,
    readPreparedV2:fail,...overrides,
  });
}
const request=(method='POST',auth='Bearer aa.bb.cc')=>new Request('https://test.invalid',{method,headers:{authorization:auth}});
const cmd={reserve:'r',operation:'op',baseVersion:1,patch:{title:'a'}};
test('the SQL writer requires an explicit mode without D1 admission data',()=>{
  const {dataStore,...unselected}=pilot;
  assert.throws(()=>init({pilot:unselected}),/DISABLED/);
  for(const settings of [null,undefined,{...pilot,dataStore:null},{...pilot,dataStore:'POSTGRES'},
    {...pilot,baseline:'stale'},{...pilot,admissions:[]},Object.create(pilot)])
    assert.throws(()=>init({pilot:settings}),/DISABLED/);
  assert.ok(init({pilot:{...unselected,dataStore}}).commands);
});
test('only explicit signed commands are exposed, with a fixed server scope',async()=>{
  assert.throws(()=>init({readPreparedV2:null}),/DISABLED/);
  assert.throws(()=>init({verifyExternalFence:null}),/DISABLED/);
  assert.throws(()=>init({pilot:{...pilot,enabled:false}}),/DISABLED/);
  const {commands}=init();
  assert.ok(Object.isFrozen(commands));
  assert.deepEqual(Object.keys(commands).sort(),['annotatePlan','applyProgress','changeReserveStatus','createReserve','deleteReserve','editReserve','revokeMembership','updateMembership']);
  for(const send of Object.values(commands)) {
    await assert.rejects(send(request('GET'),cmd),/SCOPE/);
    await assert.rejects(send(request('POST',''),cmd),/SESSION/);
    await assert.rejects(send(request(),{...cmd,org:pilot.org}),/SCOPE/);
    await assert.rejects(send(request(),{...cmd,site:'another'}),/SCOPE/);
  }
  for(const injection of [{actor:'someone'},{nonce:'nonce'},{allowed:true},{fn:'other'},{session:{}}])
    await assert.rejects(commands.editReserve(request(),{...cmd,...injection}),/EDIT/);
});
test('all commands use the original bearer and stop on failed auth before D1 or Postgres',async()=>{
  const tokens=[];
  const {commands}=init({auth:{async getUser(token){tokens.push(token);return {error:true};}}});
  const at='2026-01-03T00:00:00.000Z';
  const base={reserve:'r',operation:'op'};
  const data={
    annotatePlan:{plan:'p',added:[{id:'one'}],removed:[]},
    applyProgress:{plan:'p',operation:'11111111-2222-4333-8444-555555555555',sourceRef:'a',changes:[{id:'one'}]},
    editReserve:cmd,
    createReserve:{...base,plan:'p',fields:{title:'a',created_at:at,plan_x:1,plan_y:2}},
    changeReserveStatus:{...base,event:{id:'e',reserve_id:'r',to_status:'open',occurred_at:at}},
    deleteReserve:{...base,baseVersion:1,deletedAt:at},
    revokeMembership:{userId:'00000000-0000-4000-8000-000000000011',roleVersion:2},
    updateMembership:{userId:'00000000-0000-4000-8000-000000000011',roleVersion:2,
      role:'chef_equipe',companyId:null,permissionsOverride:{canMovePins:false}},
  };
  for(const [name,body] of Object.entries(data))await assert.rejects(commands[name](request(),body),/SESSION/);
  assert.deepEqual(tokens,Array(8).fill('aa.bb.cc'));
});
test('membership updates reject attempts to supply a privilege or a different RPC before authorization',async()=>{
  const {commands}=init();
  const body={userId:'00000000-0000-4000-8000-000000000011',roleVersion:2,
    role:'chef_equipe',companyId:null,permissionsOverride:{canMovePins:false}};
  for(const field of [{is_platform_admin:true},{fn:'other'},{permissionsOverride:{admin:true}},{role:'super_admin'}])
    await assert.rejects(commands.updateMembership(request(),{...body,...field}),/SCOPE|MEMBERSHIP/);
});
