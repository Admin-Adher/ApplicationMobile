import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {journalNoticeEnv,withNoticeJournal} from './plan-journal-notice-runtime-v3.mjs';

const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const scope={org:uid(1),site:'site',baseline:uid(2)};
const attempt={...scope,gen:uid(3)};
const pilot={...scope,mode:'active',noticeQueueName:'unit',
  noticeRecipients:[{actor:uid(4),role:'admin',roleVersion:1,companyId:null}],expo:'vault',overdue:'individual'};
const env={PLAN_NOTICE_PILOT:JSON.stringify(pilot),PLAN_NOTICES_V3_MODE:'active',
  PLAN_JOURNAL_MODE:'independent-v1',PLAN_NOTICE_DELIVERY_MODE:'expo-only-v1'};
const fail={message:'NOTICE_JOURNAL'};
const stages={
  queue:env,
  authority:{...env,PLAN_NOTICE_DELIVERY:{submit(){assert.fail('never invoke transport');}}},
  delivery:{...env,PLAN_JOURNAL_READ:{connectionString:'postgres://unit.invalid'}},
};
for(const [stage,valid] of Object.entries(stages)){
  test('active '+stage+' needs the independent journal and forbids direct transport',()=>{
    assert.equal(journalNoticeEnv(valid,stage),valid);
    for(const patch of [{PLAN_JOURNAL_MODE:undefined},{PLAN_JOURNAL_MODE:'off'},
      {PLAN_JOURNAL_AUTHORIZE:{}},{PLAN_JOURNAL_PROJECT:{}},
      {PLAN_NOTICE_PILOT:JSON.stringify({...pilot,expo:'standard'})},
      {PLAN_NOTICE_PILOT:JSON.stringify({...pilot,expo:'bearer'})},
      stage==='delivery'?{PLAN_JOURNAL_READ:undefined}:{PLAN_JOURNAL_READ:{}},
      stage==='authority'?{PLAN_NOTICE_DELIVERY:undefined}:{PLAN_NOTICES_V3_MODE:'preview'}])
      assert.throws(()=>journalNoticeEnv({...valid,...patch},stage),fail);
  });
}
test('preview never admits delivery and does not require the journal login',()=>{
  const cfg={PLAN_NOTICE_PILOT:JSON.stringify({...pilot,mode:'preview'}),PLAN_NOTICES_V3_MODE:'preview'};
  assert.equal(journalNoticeEnv(cfg,'queue'),cfg);
  assert.throws(()=>journalNoticeEnv(cfg,'delivery'),fail);
});
function fixture(change){
  const events=[],challenges=[];
  const conn=new EventEmitter();
  conn.release=bad=>events.push(bad?'discard':'release');
  conn.query=async(sql,params)=>{
    if(sql.startsWith('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE')){
      events.push('begin');return {command:'BEGIN'};
    }
    if(sql.startsWith('SET LOCAL idle_in_transaction_session_timeout'))return {};
    if(sql==='COMMIT'){events.push('commit');return {command:change==='commit'?'ROLLBACK':'COMMIT'};}
    assert.match(sql,/plan_journal_api_v3\.plan_v3_journal_read/);
    assert.match(sql,/pg_catalog\.has_schema_privilege/);
    const [org,site,challenge]=params;
    assert.equal(org,scope.org);assert.equal(site,scope.site);assert.match(challenge,/^[a-f0-9]{32}$/);
    challenges.push(challenge);events.push('proof');
    if(change==='pending')throw Error('journal unavailable');
    const proof={org,site,challenge,epoch:scope.baseline,generation:attempt.gen,revision:'2',
      digest:'a'.repeat(64),observedAt:Date.now(),...(typeof change==='object'?change:{})};
    return {command:'SELECT',rowCount:1,rows:[{proof}]};
  };
  const inspect=run=>withNoticeJournal({connect:async()=>conn},attempt,Date.now()+10000,
    new AbortController().signal,run);
  return {events,challenges,conn,inspect};
}

test('holds the primary transaction during the final callback and obtains a different challenge on recheck',async()=>{
  const {events,challenges,inspect}=fixture();
  await inspect(()=>null);
  const marker=await inspect(signal=>{
    assert.equal(signal.aborted,false);
    events.push('checked');
    return 17;
  });
  assert.equal(marker,17);assert.equal(new Set(challenges).size,2);
  assert.deepEqual(events,['begin','proof','commit','release','begin','proof','checked','commit','release']);
});
test('a stale, wrong, incomplete, unconfirmed or pending generation stops before the callback',async()=>{
  for(const change of ['pending',{epoch:uid(9)},{generation:uid(8)},{observedAt:Date.now()-4000},
    {org:uid(6)},{site:'wrong'},{challenge:'wrong'},{digest:null},{revision:'0001'}]){
    const {events,inspect}=fixture(change);
    await assert.rejects(inspect(()=>events.push('forbidden')),fail);
    assert.deepEqual(events,['begin','proof','discard']);
  }
});
test('connection loss aborts the handoff and never retries a late or lost result',async()=>{
  for(const kind of ['end','error','commit']){
    const {events,conn,inspect}=fixture(kind);
    let count=0;
    await assert.rejects(inspect(signal=>{
      count++;
      if(kind!=='commit'){
        conn.emit(kind);
        assert.equal(signal.aborted,true);
      }
    }),fail);
    assert.equal(count,1);
    assert.equal(events.at(-1),'discard');
  }
});
