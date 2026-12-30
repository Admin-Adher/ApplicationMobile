import test from 'node:test';
import assert from 'node:assert/strict';
import * as operations from './plan-notice-operator-v3.mjs';
const {refreshPrivateNoticePolicies:refresh,reconcilePrivateExpoClaim:poll}=operations;
const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const org=uid(1),site='fixture',baseline=uid(2),actor=uid(3),claim=uid(4);
const pilot={org,site,baseline,mode:'preview',expo:'vault',overdue:'individual',noticeQueueName:'fixture',
  noticeRecipients:[{actor,role:'admin',companyId:null,roleVersion:2}]};
const config={PLAN_NOTICE_PILOT:JSON.stringify(pilot),PLAN_NOTICES_V3_MODE:'preview'};
const source={connectionString:'postgres://source.invalid'},review={connectionString:'postgres://review.invalid'};
const receipts={connectionString:'postgres://receipts.invalid'};
const member={user_id:actor,organization_id:org,role:'admin',role_version:2,company_id:null,
  preference_actor:actor,push_available:true,push_enabled:true,critical_always_push:false,quiet_hours_enabled:false,
  reserve_created_push:true,reserve_status_push:false,reserve_overdue_push:true,reserve_critical_push:false,
  email_available:true,email_enabled:true,reserve_created_email:true,reserve_status_email:true,
  reserve_overdue_email:true,reserve_critical_email:false};

function fixture(t,change=''){
  const seen={pools:0,ends:0,sent:0,batches:[],phases:[],fetches:[],writes:[],queries:[]};
  const tickets=[{position:0,expected:'2',ticket:'test-a',outcome:null},
    {position:1,expected:'2',ticket:'test-b',outcome:'ok'}];
  const db={
    prepare(sql){return {bind:(...args)=>({sql,args})};},
    async batch(statements){
      seen.batches.push(statements);
      assert.equal(statements.length,2);
      assert.match(statements[0].sql,/^INSERT INTO bt_notice_directories/);
      assert.match(statements[1].sql,/^INSERT INTO bt_notice_policies/);
      return [{success:true,meta:{changes:1}},{success:change!=='stale-revision',meta:{changes:2}}];
    },
    withSession(){assert.fail('unexpected D1 read');},
  };
  const interlock={async acquire(request){
    seen.phases.push(structuredClone(request));
    const lock={request,expires:Date.now()+20000,legacyFenced:true,deliveryExclusive:true,policyCutover:true,
      history:{org,site,baseline,day:request.attempt.day,drained:true,complete:true,expected:0,slots:[]},
      optoutsVerified:true,importExclusive:true,companies:0,members:1,preferences:1,
      suppressed:change==='revoked',ownershipVerified:true};
    if(change==='mismatch')lock.request.challenge='other';
    if(change==='expired')lock.expires=Date.now()-1;
    if(change==='overlap')lock.history.drained=false;
    if(change==='missing-guard')lock.deliveryExclusive=false;
    if(change==='wrong-count')lock.members=0;
    if(change==='withdrawn'&&request.phase==='target')lock.importExclusive=false;
    return lock;
  }};
  const imp={...config,PLAN_NOTICE_OPERATOR_MODE:'import-v1',PLAN_NOTICE_DELIVERY_MODE:'expo-only-v1',
    PLAN_NOTICE_IMPORT_SOURCE:source,PLAN_NOTICE_IMPORT_REVIEW:review,PLAN_DB:db,
    PLAN_NOTICE_INTERLOCK:interlock,PLAN_NOTICE_DELIVERY:{submit(){seen.sent++;assert.fail('send forbidden');}},
    PLAN_NOTICE_COMPANY_KEY:'a'.repeat(64),PLAN_NOTICE_ENDPOINT_KEY:'b'.repeat(64)};
  const rec={...config,PLAN_NOTICE_OPERATOR_MODE:'receipts-v1',
    PLAN_NOTICE_RECEIPTS:receipts,PLAN_NOTICE_EXPO_AUTH:'standard'};
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    seen.fetches.push(url);
    assert.equal(url,'https://exp.host/--/api/v2/push/getReceipts');
    assert.equal(init.redirect,'manual');
    assert.deepEqual(JSON.parse(init.body),{ids:['test-a']});
    if(change==='timeout')throw Error('private-detail');
    if(change==='pending')return Response.json({data:{}});
    if(change==='foreign')return Response.json({data:{other:{status:'ok'}}});
    return Response.json({data:{'test-a':{status:'error',details:{error:'DeviceNotRegistered'}}}});
  });
  class Pool {
    constructor({connectionString}){seen.pools++;this.url=connectionString;}
    async end(){seen.ends++;}
    async connect(){
      const url=this.url;
      return {release(){},async query(sql,params){
        seen.queries.push(sql);
        if(url===receipts.connectionString){
          if(sql.startsWith('INSERT INTO private.plan_notice_receipts')){
            assert.match(sql,/ON CONFLICT\(ticket\) DO NOTHING/);
            const records=JSON.parse(params[0]);
            seen.writes.push(...records);
            if(change!=='lost-write')tickets[0].outcome=records[0].outcome;
            return {rowCount:1};
          }
          assert.match(sql,/JOIN private.plan_consent_consumed/);
          assert.match(sql,/expo-only-v1/);
          assert.match(sql,/pg_catalog.has_schema_privilege/);
          assert.deepEqual(params,[org,site,baseline,claim]);
          return {rows:structuredClone(change==='absent'?[]:change==='partial'?tickets.slice(0,1):tickets)};
        }
        if(sql==='BEGIN READ ONLY'||sql==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'||
           sql==='ROLLBACK'||sql==='SET LOCAL row_security=off')return {};
        if(sql==='COMMIT')return {command:'COMMIT'};
        assert.match(sql,/^SELECT /);
        if(sql.includes('pg_catalog.has_schema_privilege'))return {rows:change==='network'?[]:[{ok:1}]};
        if(url===source.connectionString){
          if(sql.includes('FROM public.chantiers'))return {rows:[{ok:1,company_ids:null}]};
          if(sql.includes('FROM public.companies'))return {rows:[]};
          if(sql.includes('FROM public.organization_memberships'))return {rows:[member]};
        }
        if(url===review.connectionString){
          if(sql.includes('plan_v3_d1_locked'))return {rows:[{locked:change!=='unfenced'}]};
          if(sql.includes('plan_notice_daily_holds'))return {rows:change==='holds'?[{reserve:'r',slot:'x',channel:'email'}]:[]};
          if(sql.includes('plan_notice_tickets'))return {rows:[]};
          if(sql.includes('FROM public.push_tokens')){
            const kind=params[2]==='push'?'expo':'email';
            return {rows:[{kind,ref:'fixture',version:'1',
              address:kind==='expo'?'ExpoPushToken[fixture]':'actor@example.invalid'}]};
          }
        }
        assert.fail('unexpected query');
      }};
    }
  }
  t.after(()=>{
    assert.equal(seen.sent,0);
    assert.equal(seen.pools,seen.ends);
    assert(!seen.fetches.some(url=>!url.endsWith('/getReceipts')));
  });
  return {imp,rec,Pool,seen};
}

test('operator exports only two private methods and has no implicit activation',async t=>{
  const {Pool,imp,rec,seen}=fixture(t);
  assert.deepEqual(Object.keys(operations).sort(),['reconcilePrivateExpoClaim','refreshPrivateNoticePolicies']);
  await assert.rejects(refresh(Pool,{...imp,PLAN_NOTICE_OPERATOR_MODE:undefined},3),/NOTICE_OPERATOR/);
  await assert.rejects(poll(Pool,{...rec,PLAN_NOTICE_OPERATOR_MODE:undefined},claim),/NOTICE_OPERATOR/);
  assert.equal(seen.pools,0);
});

test('one fenced import with actual authority and importer, no provider call or claim',async t=>{
  const {Pool,imp,seen}=fixture(t);
  assert.deepEqual(await refresh(Pool,imp,9),{companies:0,policies:2,suppressed:1});
  assert.deepEqual(seen.phases.map(p=>p.phase),['import','target','target']);
  assert.equal(new Set(seen.phases.map(p=>p.attempt.nonce)).size,1);
  assert.equal(new Set(seen.phases.map(p=>p.challenge)).size,3);
  assert(seen.phases.every(p=>p.attempt.revision===9&&p.claim===null));
  assert.equal(seen.fetches.length,0);
  assert.equal(seen.batches.length,1);
  const output=seen.batches[0][1].args.at(-1), [email,push]=JSON.parse(output);
  assert.equal(email.off,1);assert.equal(email.target,null);
  assert.equal(push.off,0);assert.match(push.target,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(output,/ExpoPushToken|example.invalid/);
});
test('revoked destinations generate tombstones',async t=>{
  const {Pool,imp}=fixture(t,'revoked');
  assert.equal((await refresh(Pool,imp,4)).suppressed,2);
});
for(const failure of ['network','unfenced','mismatch','expired','missing-guard','overlap','holds','withdrawn','wrong-count','stale-revision']){
  test('import stops on '+failure,async t=>{
    const {Pool,imp,seen}=fixture(t,failure);
    await assert.rejects(refresh(Pool,imp,4),/NOTICE_OPERATOR/);
    assert.equal(seen.batches.length,failure==='stale-revision'?1:0);
    assert.equal(seen.fetches.length,0);
  });
}
test('roles, modes, transport and arguments fail closed before opening connections',async t=>{
  const {Pool,imp,rec,seen}=fixture(t);
  for(const bad of [{PLAN_NOTICE_QUEUE:{}},{PLAN_NOTICE_EXPO_TOKEN:'unexpected'},
    {PLAN_NOTICE_IMPORT_REVIEW:source},{PLAN_NOTICE_INTERLOCK:undefined},
    {PLAN_NOTICE_DELIVERY_MODE:'other'},{PLAN_NOTICE_ENDPOINT_KEY:imp.PLAN_NOTICE_COMPANY_KEY},
    {PLAN_NOTICE_PILOT:JSON.stringify({...pilot,expo:'standard'})}]){
    await assert.rejects(refresh(Pool,{...imp,...bad},3),/NOTICE_OPERATOR/);
  }
  await assert.rejects(refresh(Pool,imp,0),/NOTICE_OPERATOR/);
  await assert.rejects(poll(Pool,{...rec,PLAN_DB:{}},claim),/NOTICE_OPERATOR/);
  await assert.rejects(poll(Pool,rec,'bad'),/NOTICE_OPERATOR/);
  assert.equal(seen.pools,0);
});

test('reconciliation after dispatch stops reads only unresolved tickets and never overwrites a terminal outcome',async t=>{
  const {Pool,rec,seen}=fixture(t);
  const counts={ok:1,invalid:1,failed:0,pending:0};
  assert.deepEqual(await poll(Pool,rec,claim),counts);
  assert.deepEqual(await poll(Pool,rec,claim),counts);
  assert.equal(seen.fetches.length,1);
  assert.deepEqual(seen.writes,[{ticket:'test-a',outcome:'DeviceNotRegistered'}]);
  assert.equal(seen.batches.length,0);
});
test('unreturned ticket remains pending without replay or insert',async t=>{
  const {Pool,rec,seen}=fixture(t,'pending');
  assert.equal((await poll(Pool,rec,claim)).pending,1);
  assert.equal(seen.fetches.length,1);
  assert.equal(seen.writes.length,0);
});
for(const failure of ['absent','partial','timeout','foreign','lost-write']){
  test('refuses receipt '+failure+' and redacts errors',async t=>{
    const {Pool,rec,seen}=fixture(t,failure);
    await assert.rejects(poll(Pool,rec,claim),{message:'NOTICE_OPERATOR'});
    assert.equal(seen.fetches.length,['absent','partial'].includes(failure)?0:1);
    assert.equal(seen.writes.length,failure==='lost-write'?1:0);
  });
}
