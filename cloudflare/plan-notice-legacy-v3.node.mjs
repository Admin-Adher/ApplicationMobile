import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const org=randomUUID(),site='school';
const row={id:'r',version:1,organization_id:org,chantier_id:site,deadline:'2020-01-01',status:'open'};
const fence={PLAN_NOTICE_V3_LEGACY:'fenced',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site};

// Load the actual route bodies without Next, a network, or provider imports.
// The only available database rows are the synthetic user and reserve.
function load(path,method,context){
  const source=readFileSync(new URL('../vercel-app/'+path+'.ts',import.meta.url),'utf8');
  const code=stripTypeScriptTypes(source).replace(/^import\s+\{[^}]*\}\s+from\s+'[^']+';/gm,'')
    .replace(/^import crypto from 'crypto';/gm,'').replace(/^export /gm,'');
  return runInNewContext(code+'\n'+method,context);
}
function gate(env){
  return load('lib/plan-notice-legacy-v3','legacyReserveNoticeAllowed',{process:{env}});
}
function handler(route,method){
  const env={...fence,CRON_SECRET:'synthetic'};
  const tables=[];
  const from=table=>{
    tables.push(table);
    assert.ok(['reserves','profiles'].includes(table));
    const query={
      select(columns){
        if(table==='reserves'){
          assert.match(columns,/organization_id/);
          assert.match(columns,/chantier_id/);
          if(route==='send-email')assert.match(columns,/\bpriority\b/);
        }
        return query;
      },
      eq(){return query;},not(){return query;},lt(){return query;},
      data:[row],
      async maybeSingle(){return {data:table==='reserves'?row:{id:'user'}};},
    };
    return query;
  };
  const ctx={
    process:{env},legacyReserveNoticeAllowed:gate(env),NextResponse:Response,
    createServiceClient:()=>({from}),checkRateLimit:()=>({allowed:true}),
    authenticateRequest:async()=>({authority:{userId:'user',organizationId:org}}),
  };
  const run=load('app/api/'+route+'/route',method,ctx);
  const request=async(type,auth='Bearer synthetic')=>{
    const response=await run({headers:new Headers({authorization:auth}),
      json:async()=>({type,reserveId:row.id,chantier_id:'forged',organization_id:randomUUID()})});
    return {status:response.status,body:await response.json()};
  };
  return {request,tables};
}

test('the legacy gate is off by default and scopes an explicit cutover to the trusted reserve',()=>{
  assert.equal(gate({})(row),true);
  const allowed=gate(fence);
  assert.equal(allowed(row),false);
  assert.equal(allowed({...row,chantier_id:'another'}),true);
  assert.equal(allowed({...row,organization_id:randomUUID()}),true);
  assert.equal(allowed({...row,chantier_id:null}),false);
  assert.equal(allowed({...row,organization_id:null}),false);
  for(const patch of [{PLAN_NOTICE_V3_LEGACY:'broken'},{PLAN_READER_V3_ORG:undefined},{PLAN_READER_V3_SITE:'*'}])
    assert.throws(()=>gate({...fence,...patch})(row),/NOTICE_CONFIGURATION/);
});

test('legacy reserve requests stop before recipient lookup even if the body names a different site',async()=>{
  for(const route of ['send-email','send-push'])for(const type of ['reserve-created','reserve-status-changed']){
    const {request,tables}=handler(route,'POST');
    const {status,body}=await request(type);
    assert.equal(status,200);
    assert.equal((body.stats??body).suppressed,true);
    assert.deepEqual(tables,route==='send-email'?['reserves']:['profiles','reserves']);
  }
});

test('both legacy daily routes filter the fenced reserve before looking up recipients or writing counters',async()=>{
  for(const [route,method] of [['send-push','POST'],['cron/overdue-reserves','GET']]){
    const {request,tables}=handler(route,method);
    assert.equal((await request('reserve-overdue','Bearer wrong')).status,401);
    assert.deepEqual(tables,[]);
    const {body,status}=await request('reserve-overdue');
    assert.equal(status,200);
    assert.equal(body.stats.scanned,0);
    assert.deepEqual(tables,['reserves']);
  }
});

function mockLegacy({reply,problem,deviceAliases=false,truncated=false,guarded=false}={}){
  const reg={id:'reg1',user_id:'usr1',organization_id:org,updated_at:'2026-01-01',token:'ExpoPushToken[abc123]'};
  const rows={
    reserves:[{...row,company:'Example'}],profiles:[{id:'owner'}],
    companies:[{id:'company',organization_id:org,name:'Example'}],
    push_tokens:[reg,...(deviceAliases?[{...reg,id:'reg2',token:'ExponentPushToken[abc123]'}]:[])],
    notification_preferences:[{user_id:'usr1',push_enabled:true,email_enabled:true,reserve_overdue_push:true}],
    email_notification_log:[],email_optouts:[],chantiers:[],
  };
  const writes=[],sent=[],email=[];
  function from(table){
    assert.ok(Object.hasOwn(rows,table));
    const data=rows[table];
    const query={
      data,count:data.length,error:null,select(_fields,opts){
        if(table===problem){
          if(truncated)query.count++;
          else query.error={message:'offline'};
        }
        return query;
      },
      eq(key,value){if(query.filters)query.filters[key]=value;return query;},
      update(patch){writes.push([table,patch]);return query;},
      delete(){query.filters={};writes.push([table,query.filters]);return query;},
      insert(patch){writes.push([table,patch]);return query;},
      lt(){return query;},not(){return query;},in(){return query;},
      async maybeSingle(){return {data:data[0]??null,error:query.error};},
    };
    return query;
  }
  const attempts = new Set(),pending=new Set();
  const env=guarded?{...fence,PLAN_NOTICE_V3_LEGACY:'guarded'}:{};

  async function rpc(name, payload) {
    if (guarded && name==='server_ack_legacy_notice') {
      if(problem==='lost-ack')return {data:null,error:{}};
      return {data:pending.delete(payload.p_ticket)};
    }
    assert.equal(name,guarded?'server_begin_legacy_notice':'server_claim_legacy_reminder');
    assert.equal(payload.p_org,org);
    assert.equal(payload.p_site,site);
    assert.equal(payload.p_reserve,'r');
    assert.equal(payload.p_day,new Date().toISOString().slice(0,10));
    assert.equal(payload.p_version,1);
    const identity=JSON.stringify([payload.p_channel,payload.p_email,payload.p_kind]);
    if (attempts.has(identity)) return {data:guarded?null:false};
    attempts.add(identity);
    if(guarded){
      const ticket=randomUUID();
      pending.add(ticket);
      if(problem==='malformed')return {data:'invalid'};
      if(problem!=='claim')return {data:ticket};
    }
    if (problem==='claim') return {error:{message:'unconfirmed'},data:null};
    return {data:true};
  }
  const ctx={
    parseReminderDeadline:load('lib/plan-notice-legacy-v3','parseReminderDeadline',{}),
    runLegacyDispatch:load('lib/plan-notice-legacy-v3','runLegacyDispatch',{process:{env}}),
    process:{env:{CRON_SECRET:'synthetic'}},NextResponse:Response,legacyReserveNoticeAllowed:gate(env),
    createServiceClient:()=>({from,rpc}),authenticateRequest:async()=>({authority:{userId:'owner',organizationId:org}}),
    checkRateLimit:()=>({allowed:true}),getReserveStatusLabel:()=>'',deliverBrowserPush:async()=>({webSent:0,webExpired:0}),
    isOptedOut:async()=>false,OPTOUT_EXEMPT_EMAIL_TYPES:new Set(),EmailQueueError:class extends Error{},
    getOrganizationUsers:async()=>[{id:'usr1',organizationId:org,companyId:'company',role:'conducteur',email:'qa@example.invalid'}],
    fetch:async(_url,options)=>{
      const batch=JSON.parse(options.body);
      sent.push(batch);
      return reply?reply(batch):Response.json({data:[{status:'ok',id:'ticket1'}]});
    },
    reserveOverdueEmail:()=>({subject:'test',html:'test'}),withUnsubscribeFooter:()=>'',listUnsubscribeHeaders:()=>({}),
    APP_URL:'https://example.invalid',buildReserveUrl:()=>'',sendEmail:async m=>{email.push(m);return {success:true};},
  };
  return {rows,writes,sent,email,ctx,from,attempts,pending,run:async(type='reserve-overdue',manualFields={})=>{
    const route=type==='cron'?'cron/overdue-reserves':type==='manual'?'send-email':'send-push';
    const run=load('app/api/'+route+'/route',type==='cron'?'GET':'POST',{...ctx});
    const response=await run({headers:new Headers({authorization:'Bearer synthetic'}),json:async()=>type==='manual'
        ?{type:'reserve-overdue',reserveId:'r',email:'qa@example.invalid',recipientName:'QA',
          reserveTitle:'test',deadline:'2020-01-01',daysLate:1,companyName:'Example',...manualFields}
        :{type,reserveId:'r'}});
    return {code:response.status,body:await response.json()};
  }};
}

test('legacy scheduler and reserve handler fail visibly when FCM credentials are refused',async()=>{
  for(const type of ['reserve-overdue','reserve-created','reserve-status-changed']){
    const x=mockLegacy({reply:()=>Response.json({data:[{status:'error',details:{error:'InvalidCredentials'}}]})});
    const {code,body}=await x.run(type);
    assert.equal(code,502);
    assert.equal(body.ok,false);
    assert.equal(body.retryable,false);
    assert.equal(body.stats.configurationError,true);
    assert.equal(body.stats.sent,0);
    assert.equal(body.stats.rejected,1);
    assert.equal(x.sent.length,1);
    assert.deepEqual(x.writes,[]);
  }
});

test('legacy Expo requests deduplicate aliases without leaking registration details',async()=>{
  const x=mockLegacy({deviceAliases:true});
  const {code,body}=await x.run();
  assert.equal(code,200);
  assert.equal(body.stats.sent,1);
  assert.equal(x.sent[0].length,1);
  assert.equal(x.sent[0][0].registration,undefined);
  assert.equal(x.writes.length,1);
  assert.equal(x.writes[0][0],'reserves');
});

test('legacy push rejects incomplete, contradictory and ambiguous acknowledgments without deleting a device',async()=>{
  for(const reply of [
    ()=>Response.json({data:[{status:'ok'}]}),
    ()=>Response.json({data:[{status:'ok',id:'x',details:{error:'DeviceNotRegistered'}}]}),
    ()=>Response.json({data:[{status:'ok',id:'x'},{status:'ok',id:'x'}]}),
    ()=>Response.json({data:[]}),
    ()=>new Response('{"data":[{"status":"error","status":"ok","id":"x"}]}',{headers:{'content-type':'application/json'}}),
    ()=>Response.redirect('https://example.invalid/',307),
    ()=>Promise.reject(Error('offline')),
  ]){
    const x=mockLegacy({reply});
    const {code,body}=await x.run();
    assert.equal(code,502);
    assert.equal(body.stats.unconfirmed,1);
    assert.equal(body.stats.sent,0);
    assert.deepEqual(x.writes,[]);
  }
});

test('permanent device rejection is scoped to the exact owner and registration version',async()=>{
  const x=mockLegacy({reply:()=>Response.json({data:[{status:'error',details:{error:'DeviceNotRegistered'}}]})});
  const {code,body}=await x.run();
  assert.equal(code,502);
  assert.equal(body.stats.rejected,1);
  assert.deepEqual(x.writes,[['push_tokens',{organization_id:org,id:'reg1',user_id:'usr1',
    token:'ExpoPushToken[abc123]',updated_at:'2026-01-01',enabled:true}]]);
});

test('legacy daily sender requires complete history, opt-outs and preferences',async()=>{
  for(const problem of ['email_notification_log','email_optouts','notification_preferences']){
    for(const truncated of [true,false]){
      const x=mockLegacy({problem,truncated});
      const {code,body}=await x.run('cron');
      assert.equal(code,500);
      assert.equal(body.ok,false);
      assert.equal(x.email.length,0);
      assert.equal(x.writes.length,0);
    }
  }
  const y=mockLegacy();
  assert.equal((await y.run('cron')).body.stats.emailsSent,1);
  assert.equal(y.email.length,1);
});

test('legacy email lookup fails closed when opt-outs or preferences are unavailable',async()=>{
  const x=mockLegacy({problem:'email_optouts'});
  const check=load('lib/emailOptout','isOptedOut',x.ctx);
  await assert.rejects(check({from:x.from},'qa@example.invalid'),/NOTICE_OPTOUTS/);
  const y=mockLegacy({problem:'notification_preferences'});
  const allowed=load('app/api/send-email/route','shouldSendConfigurableEmail',y.ctx);
  await assert.rejects(allowed('reserve-created','qa@example.invalid','medium'),/NOTICE_PREFERENCES/);
});

for(const [type,preference] of [['reserve-created','reserve_created_email'],
  ['reserve-status-changed','reserve_status_email'],['reserve-overdue','reserve_overdue_email']]){
  test(type+' email uses only the stored priority for consent and display',async()=>{
    for(const [stored,requested,criticalEnabled,emailEnabled,expected] of [
      ['medium','critical',true,true,0],['critical','low',true,true,1],
      ['critical',undefined,true,true,1],['critical','critical',false,true,0],
      ['critical','critical',true,false,0],
    ]){
      const x=mockLegacy({guarded:true});
      x.rows.reserves[0].priority=stored;
      x.rows.profiles[0].id='usr1';
      Object.assign(x.rows.notification_preferences[0],{[preference]:false,
        reserve_critical_email:criticalEnabled,email_enabled:emailEnabled});
      x.ctx.reserveCreatedEmail=x.ctx.reserveOverdueEmail=({priority})=>({subject:priority,html:'test'});
      x.ctx.reserveStatusChangedEmail=()=>({subject:'status',html:'test'});
      const payload={type,priority:requested,createdBy:'QA',changedBy:'QA',newStatus:'open'};
      const {code,body}=await x.run('manual',payload);
      assert.equal(code,200);
      assert.equal(!!body.suppressed,!expected);
      assert.equal(x.attempts.size,expected);
      assert.equal(x.pending.size,0);
      assert.equal(x.email.length,expected);
      if(expected&&type!=='reserve-status-changed')assert.equal(x.email[0].subject,stored);
    }
  });
}

test('archived and removed reserves never trigger the event or scheduled senders',async()=>{
  for(const field of ['deleted_at','archived_at']){
    for(const action of ['cron','reserve-overdue','reserve-created','reserve-status-changed']){
      const x=mockLegacy();
      x.rows.reserves[0][field]='2026-03-02';
      assert.equal((await x.run(action)).code,200);
      assert.equal(x.sent.length+x.email.length+x.writes.length,0);
    }
  }
});

test('legacy reserve push never uses a registration from a different organization',async()=>{
  for(const action of ['reserve-overdue','reserve-created','reserve-status-changed']){
    const x=mockLegacy();
    x.rows.push_tokens[0].organization_id=randomUUID();
    assert.equal((await x.run(action)).code,200);
    assert.equal(x.sent.length+x.writes.length,0);
  }
});

test('daily reminders cannot assume the channel is enabled without a preference record',async()=>{
  for(const action of ['cron','reserve-overdue']){
    const x=mockLegacy();
    x.rows.notification_preferences.length=0;
    assert.equal((await x.run(action)).code,200);
    assert.equal(x.sent.length+x.email.length+x.writes.length,0);
  }
});

test('two legacy daily jobs share one irreversible claim per channel and recipient',async()=>{
  for(const kind of ['reserve-overdue','cron']){
    const x=mockLegacy();
    const results=await Promise.all([x.run(kind),x.run(kind)]);
    assert.equal(results.every(r=>r.code===200),true);
    assert.equal(results.reduce((total,x)=>total+x.body.stats.notified,0),1);
    assert.equal(x.attempts.size,1);
    assert.equal(x.sent.length+x.email.length,1);
  }
  const y=mockLegacy();
  await Promise.all([y.run('cron'),y.run('reserve-overdue')]);
  assert.equal(y.attempts.size,2);
  assert.equal(y.sent.length,1);
  assert.equal(y.email.length,1);
});

test('direct legacy overdue email and scheduled reminder use the same normalized recipient key',async()=>{
  const x=mockLegacy();
  x.rows.profiles[0].email='qa@example.invalid';
  const direct=await x.run('manual');
  assert.equal(direct.code,200);
  assert.equal(x.email.length,1);
  assert.equal((await x.run('cron')).body.stats.emailsSent,0);
  assert.equal(x.email.length,1);
  assert.equal(x.attempts.size,1);
});

test('unknown claim or lost provider response cannot trigger a second submission',async()=>{
  for(const kind of ['reserve-overdue','cron']){
    const x=mockLegacy({problem:'claim'});
    assert.equal((await x.run(kind)).body.ok,false);
    await x.run(kind);
    assert.equal(x.email.length+x.sent.length+x.writes.length,0);
    const y=mockLegacy({reply:()=>Promise.reject(Error('offline'))});
    y.ctx.sendEmail=async m=>{y.email.push(m);throw Error('offline');};
    assert.equal((await y.run(kind)).body.ok,false);
    await y.run(kind);
    assert.equal(y.email.length+y.sent.length,1);
    assert.equal(y.writes.length,0);
  }
});

test('both daily channels agree on UTC, French dates and invalid calendar days',async()=>{
  for(const kind of ['reserve-overdue','cron']){
    for(const [deadline,expected] of [['31/01/2020',1],['2020-01-31',1],['29/02/2024',1],
      ['31/02/2020',0],['2021-02-29',0],['2020-01-01oops',0],['01/01/2999',0],
      [new Date().toISOString().slice(0,10),0],['—',0]]){
      const x=mockLegacy();
      x.rows.reserves[0].deadline=deadline;
      const result=await x.run(kind);
      assert.equal(result.code,200);
      assert.equal(result.body.stats.scanned,expected);
      assert.equal(x.attempts.size,expected);
      assert.equal(x.sent.length+x.email.length,expected);
    }
  }
});

test('pilot reserves an attempt before all three legacy routes and never sends it twice',async()=>{
  for(const type of ['manual','cron','reserve-overdue','reserve-created','reserve-status-changed']){
    const x=mockLegacy({guarded:true});
    const {code}=await x.run(type);
    assert.equal(code,200,type);
    assert.equal(x.attempts.size,1,type);
    assert.equal(x.pending.size,0,type);
    await x.run(type==='cron'?'manual':type);
    assert.equal(x.sent.length+x.email.length,1,type);
  }
});

test('legacy pilot loses no pending admission on timeout, malformed reply, or lost acknowledgement',async()=>{
  for(const problem of ['claim','malformed','lost-ack']){
    const x=mockLegacy({guarded:true,problem});
    await x.run('reserve-created');
    await x.run('reserve-created');
    assert.equal(x.pending.size,1);
    assert.equal(x.sent.length,problem==='lost-ack'?1:0);
  }
  for(const externallyUnconfirmed of ['expo','web','smtp']){
    const x=mockLegacy({guarded:true,reply:externallyUnconfirmed==='expo'?()=>Response.json({data:[]}):undefined});
    if(externallyUnconfirmed==='web') x.ctx.deliverBrowserPush=async()=>({webSent:0,webUnconfirmed:1});
    if(externallyUnconfirmed==='smtp') x.ctx.sendEmail=async m=>{x.email.push(m);return {success:false};};
    const kind=externallyUnconfirmed==='smtp'?'manual':'reserve-created';
    await x.run(kind);
    await x.run(kind);
    assert.equal(x.pending.size,1,externallyUnconfirmed);
    assert.equal(x.sent.length+x.email.length,1,externallyUnconfirmed);
  }
});

test('guarded legacy admission stays site scoped and refuses an outdated UTC day',async()=>{
  const send=load('lib/plan-notice-legacy-v3','runLegacyDispatch',{process:{env:{...fence,PLAN_NOTICE_V3_LEGACY:'guarded'}}});
  const args=['reserve-created','push',undefined,async()=>true,()=>true];
  assert.equal(await send(null,{...row,chantier_id:'other'},...args),true);
  assert.equal(await send(null,{...row,chantier_id:null},...args),undefined);
  assert.equal(await send(null,row,...args,'1999-01-01'),undefined);
  await assert.rejects(send(null,row,...args),/NOTICE_ADMISSION/);
});

test('journal configuration closes the legacy reserve pilot even with a missing or stale cutover flag',()=>{
  for(const field of ['PLAN_JOURNAL_READ_MODE','PLAN_JOURNAL_READ_PG','PLAN_JOURNAL_READ_MINIMUM','PLAN_JOURNAL_MODE']){
    for(const mode of [undefined,'guarded','fenced']){
      const env={...fence,[field]:'configured',PLAN_NOTICE_V3_LEGACY:mode};
      assert.equal(gate(env)(row),false);
      assert.equal(gate(env)({...row,chantier_id:null}),false);
      assert.equal(gate(env)({...row,chantier_id:'outside'}),true);
      assert.equal(gate(env)({...row,organization_id:randomUUID()}),true);
      assert.throws(()=>gate({...env,PLAN_READER_V3_SITE:undefined})(row),/NOTICE_CONFIGURATION/);
    }
  }
});

test('journal pilot cannot start a claim, call a provider or acknowledge legacy reserve notifications',async()=>{
  for(const mode of [undefined,'guarded']){
    const env={...fence,PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_NOTICE_V3_LEGACY:mode};
    const run=load('lib/plan-notice-legacy-v3','runLegacyDispatch',{process:{env}});
    const forbidden=()=>assert.fail('unexpected external operation');
    for(const kind of ['reserve-created','reserve-status-changed','reserve-overdue']){
      for(const channel of ['push','email']){
        assert.equal(await run({rpc:forbidden},row,kind,channel,undefined,forbidden,forbidden),undefined);
      }
    }
  }
});
