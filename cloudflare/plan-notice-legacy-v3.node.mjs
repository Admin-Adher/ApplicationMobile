import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const org=randomUUID(),site='school';
const row={id:'r',organization_id:org,chantier_id:site,deadline:'2020-01-01',status:'open'};
const fence={PLAN_NOTICE_V3_LEGACY:'fenced',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site};

// Load the actual route bodies without Next, a network, or provider imports.
// The only available database rows are the synthetic user and reserve.
function load(path,method,context){
  const source=readFileSync(new URL('../vercel-app/'+path+'.ts',import.meta.url),'utf8');
  const code=stripTypeScriptTypes(source).replace(/^import\s+\{[^}]*\}\s+from\s+'[^']+';/gm,'')
    .replace(/^export /gm,'');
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
