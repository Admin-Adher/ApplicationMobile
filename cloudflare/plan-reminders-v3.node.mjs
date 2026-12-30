import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actor,org,site,token,req,create,status,fixture} from './plan-d1-fixture.mjs';
import {createPlanNotifier,planReminder,suppressNoticeDestination,noticeDeliveryCounts} from './plan-reminders-v3.mjs';
import {invalidateSite} from './plan-projection-v3.mjs';

const user={actor,org,site,companyId:'firm',role:'conducteur'};
const clock=Date.parse('2026-02-01T22:10:00Z');
const policy={
  companies:[{id:'firm',name:'A',org,site}],optedOut:false,
  preferences:{email_enabled:true,push_enabled:true,reserve_overdue_email:true,reserve_overdue_push:true,
    reserve_status_email:true,reserve_status_push:true,reserve_created_email:true,reserve_created_push:true,
    reserve_critical_email:true,reserve_critical_push:true,critical_always_push:true,quiet_hours_enabled:false},
};
const row={organization_id:org,chantier_id:site,companies:[' a '],priority:'low',deadline:'30/01/2026',status:'open'};
const due=(values={},u=user,p=policy,channel='email',streak=0,now=clock)=>
  planReminder({...row,...values},u,p,channel,now,streak);
const preferences=patch=>({...policy,preferences:{...policy.preferences,...patch}});

test('daily UTC slots validate calendar dates, channel clocks, tenant and assignment',()=>{
  const reminder={kind:'overdue',day:'2026-02-01',slot:'day/2026-02-01',daysLate:2,streak:1};
  assert.deepEqual(due(),reminder);
  assert.deepEqual(due({companies:null,company:'A',deadline:'2026-01-30'}),reminder);
  assert.equal(due({deadline:'1/1/2026'}).daysLate,31);
  for(const deadline of ['31/02/2025','2025-02-29','2026-02-01','2026-02-02','—','garbage','01/02/2025x',null])
    assert.equal(due({deadline}),null);
  for(const patch of [{deleted_at:'past'},{archived_at:'past'},{status:'verification'},{status:'closed'},
    {status:'unknown'},{organization_id:randomUUID()},{chantier_id:'other'},{companies:[]},
    {overdue_last_notified_date:'2026-02-01'},{overdue_last_notified_date:'2026-02-02'},
    {overdue_last_notified_date:'invalid'},{overdue_reminder_count:-1}])
    assert.equal(due(patch),null);
  const duplicate={...policy,companies:[...policy.companies,{...policy.companies[0],name:'a',id:'other'}]};
  assert.equal(due({},user,duplicate),null);
  assert.equal(due({},{...user,role:'sous_traitant'}),null);
  assert.throws(()=>due({},user,{...policy,companies:[{...policy.companies[0],org:randomUUID()}]}));
  assert.equal(due({},{...user,companyId:'other'}),null);
  assert.equal(due({},user,{...policy,optedOut:true}),null);
  assert.equal(due({},user,{...policy,optedOut:undefined}),null);
  assert.equal(due({},user,{...policy,preferences:null}),null);
});

test('seven consecutive accepted reminders escalate to admitted admins per channel and reset on a gap',()=>{
  const admin={...user,role:'admin',companyId:null};
  const prior={overdue_last_notified_date:'2026-01-31',overdue_reminder_count:7};
  assert.equal(due({...prior,overdue_reminder_count:6}).streak,7);
  assert.equal(due(prior),null);
  assert.equal(due(prior,admin).kind,'escalation');
  assert.equal(due(prior,user,policy,'push').streak,1);
  assert.equal(due({...prior,overdue_last_notified_date:'2026-01-30'}).streak,1);
  assert.equal(due({},admin,policy,'push',7).kind,'escalation');
  assert.equal(due({},user,policy,'push',7),null);
  assert.equal(due({},user,policy,'email',5).streak,6);
  assert.equal(due({overdue_push_last_notified_date:'2026-02-01'},user,policy,'push'),null);
});

test('quiet hours span midnight, use the configured timezone, and never override a global refusal',()=>{
  const quiet={quiet_hours_timezone:'Europe/Paris',quiet_hours_enabled:true,
    quiet_hours_start:'19:00',quiet_hours_end:'07:00'};
  const push=(p,values={},at=clock)=>due(values,user,preferences({...quiet,...p}),'push',0,at);
  const critical={priority:'critical'};
  assert.equal(push({}),null);
  assert.ok(push({},critical));
  assert.equal(push({push_enabled:false},critical),null);
  assert.equal(push({critical_always_push:false},critical),null);
  assert.equal(push({reserve_critical_push:false},critical),null);
  assert.equal(push({quiet_hours_enabled:false,reserve_overdue_push:false}),null);
  assert.equal(push({},row,Date.parse('2026-02-01T18:00:00Z')),null);
  assert.ok(push({},row,Date.parse('2026-02-01T06:00:00Z')));
  assert.equal(push({quiet_hours_start:'22:00',quiet_hours_end:'23:30'}),null);
  assert.throws(()=>push({quiet_hours_timezone:'invalid'}));
  assert.throws(()=>push({quiet_hours_start:'25:00'}));
  assert.equal(due(critical,user,preferences({email_enabled:false})),null);
  assert.ok(due(critical,user,preferences({reserve_overdue_email:false})));
});

const companyKey=({kind,value})=>createHash('sha256').update('synthetic-'+kind+value).digest('hex');
const session={token};
const input={reserve:create.reserve,channel:'email'};
async function setup(t,seed=true) {
  const x=await fixture(t,async({inventory,opts})=>{
    inventory.sheets.companies.push({id:'firm',name:'A',organization_id:org});
    inventory.sheets.site.company_ids=['firm'];
    inventory.sheets.expected.companies=1;
    opts.pilot.admissions[0].companyId='firm';
    const conn=await opts.pool.connect();
    (await conn.query('select * from public.organization_memberships')).rows[0].company_id='firm';
    conn.release();
  });
  const sql=readFileSync(new URL('./plan-reminders-v3.sql',import.meta.url),'utf8');
  x.sql.exec(sql);x.sql.exec(sql);
  const sent=[],reads=[];
  const scope=[org,site,x.opts.pilot.baseline],expires=Date.now()+60000;
  const directory=x.sql.prepare('INSERT INTO bt_notice_directories VALUES (?,?,?,?,?,?)');
  const consent=x.sql.prepare('INSERT INTO bt_notice_policies VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const update=(revision,{role=5,disabled=0,end=expires,channel='email',preferences=policy.preferences,
      target='a'.repeat(64)}={})=>consent.run(...scope,actor,channel,revision,role,
    target,JSON.stringify(preferences),disabled,end);
  const firms=(revision,list=[{id:'firm',name:'A'}])=>directory.run(...scope,revision,
    JSON.stringify(list.map(c=>({id:companyKey({kind:'company',value:c.id}),
      alias:companyKey({kind:'alias',value:c.name.toLowerCase()})}))),expires);
  if(seed){firms(1);update(1);update(1,{channel:'push'});}
  const opts={...x.opts,companyKey,pilot:{...x.opts.pilot,notices:'active'},
    async verifyNoticeFence(attempt) {
      reads.push(attempt);
      return {attempt,expires,complete:true,legacyFenced:true,suppressed:false};
    },
    async deliverNotice(value) {
      sent.push(value);
      return {outcome:'accepted',claim:value.claim};
    }};
  const operation=randomUUID();
  const result=await x.cmd.createReserve(req,{...create,operation,fields:{...create.fields,company:'A',deadline:'2020-01-01'}});
  assert.equal(result.refresh,'published');
  const dbRows=()=>x.sql.prepare('SELECT * FROM bt_notice_claims LEFT JOIN bt_notice_results USING(id)').all();
  const run=(o=opts,r=input)=>createPlanNotifier(o).process(session,r);
  return {...x,opts,operation,reads,sent,dbRows,run,update,firms};
}

test('disabled by default, preview has no outbox or sender effects, scope and fence cannot be overridden',async t=>{
  const {opts,dbRows,sent,run,flags}=await setup(t);
  for(const notices of [undefined,false,true,'yes','wrong'])assert.throws(
    ()=>createPlanNotifier({...opts,pilot:{...opts.pilot,notices}}),/DISABLED/);
  assert.throws(()=>createPlanNotifier({...opts,deliverNotice:null}),/DISABLED/);
  assert.equal(await run({...opts,pilot:{...opts.pilot,notices:'preview'},deliverNotice:null}),'eligible');
  await assert.rejects(run(opts,{...input,actor:randomUUID()}),/NOTICE_SCOPE/);
  await assert.rejects(run(opts,{...input,channel:'sms'}),/NOTICE_SCOPE/);
  await assert.rejects(run(opts,{...input,reserve:'outside'}),/NOT_VISIBLE/);
  flags.live=false;
  await assert.rejects(run(),/SESSION/);
  flags.live=true;flags.fenced=false;
  await assert.rejects(run(),/FENCE/);
  assert.deepEqual(dbRows(),[]);assert.deepEqual(sent,[]);
});

test('one claim per destination and actor under concurrent delivery, no contact details in D1',async t=>{
  const {opts,run,dbRows,sent,sql,service,update}=await setup(t);
  const a=await Promise.all([run(),run(),run()]);
  assert.deepEqual(a.sort(),['accepted','duplicate','duplicate']);
  assert.equal(sent.length,1);
  assert.equal(dbRows().length,1);
  assert.equal(dbRows()[0].outcome,'accepted');
  assert.equal(dbRows()[0].streak,1);
  assert.equal(await run(opts,{...input,channel:'push'}),'accepted');
  await service.rebuild();
  assert.equal(await run(),'duplicate');
  update(2,{target:'b'.repeat(64)});
  assert.equal(await run(),'duplicate');
  assert.equal(dbRows()[0].policy_revision,1);
  assert.equal(dbRows()[0].directory_revision,1);
  assert.equal(dbRows()[0].role_version,5);
  assert.equal(sent.length,2);
  assert.equal(dbRows().length,2);
  assert.doesNotMatch(JSON.stringify([...dbRows(),...sent]),/Reader|Bearer|@|2020-01-01|btmedia|photos|title|token|deadline_utc/);
  assert.throws(()=>sql.exec("UPDATE bt_notice_claims SET slot='day/2000-01-01'"));
  assert.throws(()=>sql.exec('DELETE FROM bt_notice_claims'));
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_notice_claims SELECT * FROM bt_notice_claims'));
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_notice_results SELECT * FROM bt_notice_results'));
  assert.throws(()=>sql.exec('DELETE FROM bt_notice_results'));
  assert.throws(()=>sql.exec("UPDATE bt_notice_results SET outcome='declined'"));
});

test('only an exact committed creation or status change generates an event, never a self-push or imported replay',async t=>{
  const {run,operation,opts,cmd,sent}=await setup(t);
  const creation={...input,operation};
  assert.equal(await run(opts,creation),'accepted');
  assert.equal(await run(opts,creation),'duplicate');
  assert.equal(await run(opts,{...creation,channel:'push'}),'skipped');
  assert.equal(await run(opts,{...input,operation:randomUUID()}),'skipped');
  const op=randomUUID();
  const close=await cmd.changeReserveStatus(req,{...status,operation:op});
  assert.equal(close.refresh,'published');
  assert.equal(await run(opts,creation),'skipped');
  assert.equal(await run(opts,{...input,operation:op}),'accepted');
  assert.equal(await run(),'skipped');
  assert.deepEqual(sent.map(x=>x.kind),['created','status']);
});

test('ambiguous and refused submissions are terminal and cannot be replayed',async t=>{
  const {opts,run,dbRows}=await setup(t);
  let calls=0;
  const unsafe={...opts,deliverNotice:async()=>{calls++;throw Error('offline');}};
  assert.equal(await run(unsafe),'uncertain');
  assert.equal(await run(unsafe),'duplicate');
  assert.equal(calls,1);
  assert.equal(await run({...opts,deliverNotice:async n=>({claim:n.claim,outcome:'declined'})},{...input,channel:'push'}),'declined');
  assert.equal(await run(opts,{...input,channel:'push'}),'duplicate');
  assert.deepEqual(dbRows().map(r=>r.outcome).sort(),['declined','uncertain']);
});

test('a late or ambiguous direct receipt cannot confirm the delivery or release its slot',async t=>{
  const clock=Date.now;
  const now=t.mock.method(Date,'now',clock);
  const {opts,run,dbRows,sent}=await setup(t);
  for(const channel of ['email','push']){
    const request={...input,channel};
    const result=await run({...opts,async deliverNotice({claim,expires}){
      if(channel==='email')now.mock.mockImplementation(()=>expires);
      return channel==='email'?{claim,outcome:'accepted'}:{claim,outcome:'accepted',error:'conflict'};
    }},request);
    now.mock.mockImplementation(clock);
    assert.equal(result,'uncertain');
    assert.equal(await run(opts,request),'duplicate');
  }
  assert.deepEqual(dbRows().map(r=>r.outcome),['uncertain','uncertain']);
  assert.deepEqual(sent,[]);
});

test('denied or incomplete delivery policies and legacy overlap never claim a delivery',async t=>{
  const {opts,run,sent,dbRows,firms,update}=await setup(t);
  assert.throws(()=>createPlanNotifier({...opts,verifyNoticeFence:undefined}),/DISABLED/);
  for(const patch of [{attempt:{}},{complete:false},{expires:0},{legacyFenced:false}]) {
    const bad={...opts,verifyNoticeFence:async s=>({...await opts.verifyNoticeFence(s),...patch})};
    await assert.rejects(run(bad),/NOTICE_POLICY|EXPIRED/);
  }
  assert.equal(await run({...opts,verifyNoticeFence:async s=>({...await opts.verifyNoticeFence(s),suppressed:true})}),'skipped');
  assert.throws(()=>update(2,{target:'address@example.invalid'}));
  update(2,{disabled:1});assert.equal(await run(),'skipped');
  update(3,{target:null});assert.equal(await run(),'skipped');
  update(4,{preferences:{}});assert.equal(await run(),'skipped');
  update(5);firms(2,[]);assert.equal(await run(),'skipped');
  firms(3,[{id:'other',name:'A'}]);assert.equal(await run(),'skipped');
  assert.deepEqual(dbRows(),[]);assert.deepEqual(sent,[]);
});

test('policy, session, generation and external fence are checked again after reservation',async t=>{
  for(const issue of ['optout','endpoint','invalidated','changed','expired','identity','fence']) {
    const {opts,run,sent,dbRows,flags,service,update}=await setup(t);
    let pass=0;
    const notifier={...opts,verifyNoticeFence:async s=>{
      const proof=await opts.verifyNoticeFence(s);
      if(++pass===1) {
        if(issue==='identity')flags.live=false;
        if(issue==='fence')flags.fenced=false;
      } else {
        if(issue==='invalidated')await invalidateSite(opts.db,org,site);
        if(issue==='changed')await service.rebuild();
        if(issue==='optout')update(2,{disabled:1});
        if(issue==='endpoint')update(2,{target:'f'.repeat(64)});
        if(issue==='expired')proof.expires=0;
      }
      return proof;
    }};
    assert.equal(await run(notifier),'revoked',issue);
    assert.deepEqual(sent,[]);
    assert.equal(dbRows()[0].outcome,'revoked');
  }
});

test('an invalidation racing the insert prevents the delivery even if the policy callback returned approval',async t=>{
  const {opts,run,sent,dbRows}=await setup(t);
  const stale={...opts,verifyNoticeFence:async s=>{
    const policy=await opts.verifyNoticeFence(s);
    await invalidateSite(opts.db,org,site);
    return policy;
  }};
  await assert.rejects(run(stale),/notice claim rejected/);
  assert.deepEqual(sent,[]);assert.deepEqual(dbRows(),[]);
});

test('missing durable provider outcome leaves a non-repeatable claim',async t=>{
  const {opts,run,sql,sent,dbRows}=await setup(t);
  sql.exec("CREATE TRIGGER lose_receipt BEFORE INSERT ON bt_notice_results BEGIN SELECT RAISE(ABORT,'missing receipt'); END");
  await assert.rejects(run(),/missing receipt/);
  sql.exec('DROP TRIGGER lose_receipt');
  assert.equal(await run(),'duplicate');
  assert.equal(dbRows()[0].outcome,null);
  assert.equal(sent.length,1);
  assert.equal(await run({...opts,deliverNotice:async()=>({claim:randomUUID(),outcome:'accepted'})},
    {...input,channel:'push'}),'uncertain');
});

test('the daily scheduler pages active rows, keeps independent channels and rejects stale continuations',async t=>{
  const {cmd,opts,sent,service}=await setup(t);
  for(const [reserve,deadline] of [['one','2020-01-01'],['two','1/1/2021'],['z','2099-01-01']]) {
    const write=await cmd.createReserve(req,{...create,reserve,operation:randomUUID(),fields:{...create.fields,company:'A',deadline}});
    assert.equal(write.refresh,'published');
  }
  const api=createPlanNotifier(opts);
  const page=await api.daily(session,'email');
  assert.deepEqual(page.counts,{accepted:2});assert.ok(page.next);
  assert.deepEqual(await api.daily(session,'email',page.next),{counts:{accepted:1},next:null});
  assert.equal(sent.length,3);
  assert.deepEqual((await api.daily(session,'email')).counts,{duplicate:2});
  await assert.rejects(api.daily(session,'push',page.next),/STALE_CURSOR/);
  assert.deepEqual((await api.daily(session,'push')).counts,{accepted:2});
  await service.rebuild();
  await assert.rejects(api.daily(session,'email',page.next),/STALE_CURSOR/);
  await assert.rejects(api.daily(session,'email',{...page.next,actor:randomUUID()}),/STALE_CURSOR/);
});

test('D1 preference snapshots fail closed on opt-out, stale role, expired revisions or provider overlap',async t=>{
  const {opts:provider,run,sql,sent,dbRows,update:install,firms}=await setup(t,false);
  await assert.rejects(run(provider),/NOTICE_POLICY/);
  firms(1);
  install(1,{disabled:1});
  assert.equal(await run(provider),'skipped');
  install(2,{role:6});
  await assert.rejects(run(provider),/NOTICE_POLICY/);
  install(3,{end:1});
  await assert.rejects(run(provider),/NOTICE_POLICY/);
  install(4);
  const limited=patch=>({...provider,verifyNoticeFence:async a=>({...await provider.verifyNoticeFence(a),...patch})});
  await assert.rejects(run(limited({attempt:{}})),/NOTICE_POLICY/);
  await assert.rejects(run(limited({legacyFenced:false})),/NOTICE_POLICY/);
  assert.equal(await run(limited({suppressed:true})),'skipped');
  assert.equal(await run(limited({suppressed:undefined})),'skipped');
  await assert.rejects(run({...provider,verifyNoticeFence:async a=>{install(5);return provider.verifyNoticeFence(a);}}),/NOTICE_POLICY/);
  assert.deepEqual(dbRows(),[]);assert.deepEqual(sent,[]);
  assert.equal(await run(provider),'accepted');
  assert.equal(sent[0].policyRevision,5);assert.equal(sent[0].directoryRevision,1);
  assert.throws(()=>install(3));
  assert.throws(()=>sql.exec('DELETE FROM bt_notice_policies'));
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_notice_directories SELECT * FROM bt_notice_directories'));
});

test('a late opt-out in the database blocks both claim creation and final dispatch',async t=>{
  for(const onClaim of [true,false]){
    const {opts,run,sent,dbRows,update}=await setup(t);
    const original=opts.db.prepare;
    let raced=false;
    opts.db.prepare=q=>{
      if(!raced&&q.includes(onClaim?'INSERT INTO bt_notice_claims':'JOIN bt_notice_current p USING')){
        update(2,{disabled:1});raced=true;
      }
      return original.call(opts.db,q);
    };
    if(onClaim)await assert.rejects(run(),/notice claim rejected/);
    else assert.equal(await run(),'revoked');
    assert.ok(raced);
    assert.deepEqual(sent,[]);
    assert.equal(dbRows().length,onClaim?0:1);
  }
});

test('destination suppression is immutable, channel-specific and survives policy refresh and rebuild',async t=>{
  const {opts,run,sql,reads,update,service,sent,dbRows}=await setup(t);
  const target='a'.repeat(64),block=()=>suppressNoticeDestination(opts.db,'email',target);
  assert.deepEqual(await Promise.all([block(),block()]),[{blocked:true},{blocked:true}]);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_suppressions').get().n,1);
  assert.equal(await run(),'skipped');
  await service.rebuild();
  update(2);
  assert.equal(await run(),'skipped');
  assert.equal(reads.length,0);
  assert.equal(dbRows().length,0);
  assert.equal(await run(opts,{...input,channel:'push'}),'accepted');
  assert.equal(sent.length,1);
  assert.throws(()=>sql.exec('DELETE FROM bt_notice_suppressions'));
  assert.throws(()=>sql.exec('UPDATE bt_notice_suppressions SET blocked_at=1'));
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_notice_suppressions SELECT * FROM bt_notice_suppressions'));
  for(const [ch,value] of [['email','bad@example.invalid'],['sms',target],['email',''],['push',null]]){
    await assert.rejects(suppressNoticeDestination(opts.db,ch,value),e=>
      e.message==='NOTICE_SUPPRESSION_UNCONFIRMED'&&!e.cause);
  }
});

test('retry after a lost suppression acknowledgement confirms the original block, never a new grant',async t=>{
  const {opts,run,sql}=await setup(t);
  const {db}=opts,original=db.prepare;
  let lost=false;
  db.prepare=q=>{
    const statement=original(q);
    if(lost||!q.startsWith('INSERT INTO bt_notice_suppressions'))return statement;
    return {bind(...args){const bound=statement.bind(...args);return {run(){
      bound.run();lost=true;throw Error('private database details');
    }};}};
  };
  const block=()=>suppressNoticeDestination(db,'email','a'.repeat(64));
  await assert.rejects(block(),e=>e.message==='NOTICE_SUPPRESSION_UNCONFIRMED'&&!e.cause);
  assert.equal(await run(),'skipped');
  assert.deepEqual(await block(),{blocked:true});
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_suppressions').get().n,1);
});

test('a late opt-out blocks a claim, the atomic handoff, or the final primary read',async t=>{
  for(const when of ['claim','handoff','verify']) {
    const {opts,run,sent,sql,dbRows}=await setup(t);
    const original=opts.db.prepare;
    let raced=false;
    const step={claim:'INSERT INTO bt_notice_claims',handoff:'INSERT INTO bt_notice_handoffs',
      verify:'SELECT 1 AS ok FROM bt_notice_handoffs'}[when];
    opts.db.prepare=q=>{
      if(!raced&&q.startsWith(step)){
        sql.prepare("INSERT INTO bt_notice_suppressions(channel,target) VALUES('email',?)").run('a'.repeat(64));
        raced=true;
      }
      return original(q);
    };
    if(when==='claim')await assert.rejects(run(),/notice claim rejected/);
    else assert.equal(await run(),'revoked');
    assert.ok(raced);
    assert.deepEqual(sent,[]);
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_handoffs').get().n,when==='verify'?1:0);
    assert.equal(dbRows().length,when==='claim'?0:1);
    assert.equal(await run(),'skipped');
  }
});

test('the handoff guard atomically rejects a changed policy or generation and bogus receipts',async t=>{
  for(const issue of ['policy','generation']) {
    const {opts,run,sql,update,sent,dbRows}=await setup(t);
    const original=opts.db.prepare;
    let changed=false;
    opts.db.prepare=q=>{
      if(!changed&&q.startsWith('INSERT INTO bt_notice_handoffs')){
        if(issue==='policy')update(2,{disabled:1});
        else sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
        changed=true;
      }
      return original(q);
    };
    assert.equal(await run(),'revoked');
    assert.ok(changed);
    assert.deepEqual(sent,[]);
    assert.equal(dbRows()[0].outcome,'revoked');
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_handoffs').get().n,0);
    assert.throws(()=>sql.prepare('INSERT INTO bt_notice_handoffs(id,expires) VALUES(?,?)')
      .run(dbRows()[0].id,Date.now()+10000));
  }
});

test('a lost handoff acknowledgement leaves an immutable, single-use attempt without a provider call',async t=>{
  const {opts,run,sent,sql}=await setup(t);
  const original=opts.db.prepare;
  let lost=false;
  opts.db.prepare=q=>{
    const statement=original(q);
    if(lost||!q.startsWith('INSERT INTO bt_notice_handoffs'))return statement;
    return {bind(...args){const bound=statement.bind(...args);return {run(){
      bound.run();lost=true;throw Error('network');
    }};}};
  };
  assert.equal(await run(),'revoked');
  assert.equal(await run(),'duplicate');
  assert.deepEqual(sent,[]);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_handoffs').get().n,1);
  assert.throws(()=>sql.exec('UPDATE bt_notice_handoffs SET expires=0'));
  assert.throws(()=>sql.exec('DELETE FROM bt_notice_handoffs'));
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_notice_handoffs SELECT * FROM bt_notice_handoffs'));
});

test('a provider outcome needs a durable handoff and audit counts distinguish both crash windows',async t=>{
  const {opts,run,sql,dbRows,operation,sent}=await setup(t);
  const audit=(s=opts.pilot)=>noticeDeliveryCounts(opts.db,s);
  const original=opts.db.prepare;
  let once=true;
  opts.db.prepare=q=>{
    if(once&&q.startsWith('INSERT INTO bt_notice_handoffs')){once=false;throw Error('no write');}
    return original(q);
  };
  sql.exec("CREATE TRIGGER lose_final BEFORE INSERT ON bt_notice_results BEGIN SELECT RAISE(ABORT,'no final response'); END");
  await assert.rejects(run(),/no final response/);
  await assert.rejects(run(opts,{...input,channel:'push'}),/no final response/);
  sql.exec('DROP TRIGGER lose_final');
  assert.equal(sent.length,1);
  const before=dbRows().find(r=>r.channel==='email');
  assert.throws(()=>sql.prepare("INSERT INTO bt_notice_results(id,outcome) VALUES(?,'accepted')").run(before.id),
    /missing notice handoff/);
  assert.equal(await run({...opts,deliverNotice:async()=>{throw Error('unclear');}},{...input,operation}),'uncertain');
  assert.deepEqual(await audit(),{claims:3,accepted:0,declined:0,uncertain:1,revoked:0,
    missingWithoutHandoff:1,missingWithHandoff:1});
  assert.equal((await audit({...opts.pilot,baseline:randomUUID()})).claims,0);
  await assert.rejects(audit({...opts.pilot,site:'*'}),/NOTICE_AUDIT_FAILED/);
  assert.equal(await run(),'duplicate');
  assert.equal(await run(opts,{...input,channel:'push'}),'duplicate');
});
