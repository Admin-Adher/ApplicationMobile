import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {createPlanCommandHandler} from './plan-command-v3.mjs';
import {fixture,org,site,plan,at} from './plan-d1-fixture.mjs';

const actor=randomUUID(),sessionId=randomUUID(),companyId='firm-1',name='Équipe A';
const commandSecret=randomBytes(32).toString('hex');
const digest=x=>createHash('sha256').update(x).digest('hex');
const path='/private/plan-v3/assigned-lift';

async function setup(t,overrides={},numbered=overrides.plan_id!==null){
  const x=await fixture(t,({inventory})=>{
    inventory.reserves.assignments=numbered?[{plan,reserve:'pin',number:1}]:[];
    inventory.reserves.expected.assignments=inventory.reserves.assignments.length;
    inventory.sheets.companies=[{id:companyId,name,organization_id:org},{id:'firm-2',name:'Other',organization_id:org}];
    inventory.sheets.expected.companies=2;
    inventory.sheets.site.company_ids=['firm-2'];
  },{compact:true,configurePhotoRows(reserves,pins){
    const pin={id:'pin',kind:'reserve',status:'open',title:'Private',plan_id:plan,plan_number:1,plan_x:10,plan_y:20};
    const row={...pin,organization_id:org,chantier_id:site,version:1,created_at:at,
      deleted_at:null,archived_at:null,comments:[],history:[],companies:[companyId,'Other'],...overrides};
    reserves.push(row);
    if(!row.archived_at&&!row.deleted_at&&row.plan_id===plan)pins.push(pin);
  }});
  const {issuer,baseline}=x.opts.pilot;
  const expires=Date.now()+120000;
  const pin={actor,companyId,roleVersion:5,expires,scope:'assigned-reserves-v1'};
  const roster={org,site,baseline,issuer,subcontractors:[pin]};
  const claims={iss:issuer,sub:actor,session_id:sessionId,exp:Math.floor(expires/1000),
    role:'authenticated',aud:'authenticated'};
  const token='test.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.test';
  const account={actor,org,site,baseline,actor_name:'Worker',session_id:sessionId,not_after_ms:expires,
    role:'sous_traitant',company_id:companyId,role_version:'5',permissions:{canEditOwn:true},permissions_override:{}};
  const peer={...account,actor:randomUUID(),actor_name:'Second worker',session_id:randomUUID()};
  const peerToken='test.'+Buffer.from(JSON.stringify({...claims,sub:peer.actor,session_id:peer.session_id})).toString('base64url')+'.test';
  const state={checks:0,tokens:0};
  const pool={query:()=>assert.fail('Unexpected RPC'),connect:async()=>({
    async query(q,params){
      if(q.includes('from plan_v3_live.plan_v3_live_account')){
        if(params[3]===peer.actor){
          assert.deepEqual(params,[org,site,baseline,peer.actor,peer.session_id]);
          state.peer=true;
          return {rows:[peer]};
        }
        assert.deepEqual(params,[org,site,baseline,actor,sessionId]);
        state.checks++;
        return {rows:state.resolve?state.resolve(account,state.checks):[account]};
      }
      if(q==='COMMIT')return {command:q};
      assert.match(q,/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL statement_timeout|ROLLBACK)/);
      return {};
    },release(){},
  })};
  const options={...x.opts,pool,commandSecret,assignedMode:'assigned-text-v1',
    pilot:{...x.opts.pilot,accountMode:'projection-v1'},assignedRoster:JSON.stringify(roster),
    auth:{getUser:async s=>s===peerToken?{data:{user:{id:peer.actor}}}:
      s===token&&++state.tokens&&state.live!==false?{data:{user:{id:actor}}}:{error:true}}};
  const input={operation:randomUUID(),reserve:'pin',baseVersion:1,fromStatus:'open',reason:'Reprise effectuée'};
  function send({cfg,extra,fields,key=commandSecret,route=path,offset=0,bodyInput=input,bearer=token}={}){
    const handler=createPlanCommandHandler({...options,...cfg});
    const body=JSON.stringify({org,site,actor,client:'android',protocol:'2',build:'1234',credential:digest(bearer),
      input:{...bodyInput,...fields},...extra});
    const time=String(Date.now()+offset),nonce=randomBytes(16).toString('hex');
    const sig=createHmac('sha256',key).update(['POST',route,time,nonce,digest(body)].join('\n')).digest('hex');
    return handler(new Request('https://command.invalid'+route,{method:'POST',body,headers:{
      'content-type':'application/json',authorization:'Bearer '+bearer,'x-bt-time':time,'x-bt-nonce':nonce,
      'x-bt-sig':sig}}));
  }
  const one=q=>x.sql.prepare(q).get();
  const claimsCount=()=>one('SELECT count(*) n FROM bt_plan_writers').n;
  const events=()=>one("SELECT count(*) n FROM bt_journal_log WHERE kind='events'").n;
  const active=()=>one("SELECT gen FROM bt_generations WHERE state='active'")?.gen;
  const latest=()=>JSON.parse(one("SELECT body FROM bt_journal_log WHERE kind='reserves' ORDER BY revision DESC LIMIT 1").body);
  async function deny(patch){
    const response=await send(patch);
    assert.ok([403,503].includes(response.status));
    assert.equal(await response.text(),'');
  }
  return {...x,state,roster,pin,account,options,input,send,deny,one,active,claimsCount,events,latest,token,peer,peerToken};
}

export {setup,actor,companyId,name,commandSecret,org,site};
