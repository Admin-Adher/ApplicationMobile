import test from 'node:test';
import {strict as assert} from 'node:assert';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createD1Admin,inspectD1Catalog} from './plan-exclusion-d1-v3.mjs';
const nonce=()=>randomBytes(16).toString('hex');
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function fixture(t){
  const db=new DatabaseSync(':memory:'),meta=new DatabaseSync(':memory:');
  t.after(()=>{db.close();meta.close();});
  for(const name of ['bt_plan_writers','bt_generations','bt_journal_commits','bt_sheet_commits','bt_grants','bt_photo_sets'])
    db.exec('CREATE TABLE '+name+' (id INTEGER PRIMARY KEY)');
  db.exec("CREATE TRIGGER forbid BEFORE DELETE ON bt_grants BEGIN SELECT RAISE(ABORT,'closed');END");
  const source={withSession(mode){
    assert.equal(mode,'first-primary');
    return {prepare:q=>({all:async()=>({success:true,results:db.prepare(q).all()})})};
  }};
  const storage={
    sql:{exec(q,...args){const rows=meta.prepare(q).all(...args);return {toArray:()=>rows};}},
    transactionSync(fn){meta.exec('BEGIN');try{const r=fn();meta.exec('COMMIT');return r;}
      catch(e){meta.exec('ROLLBACK');throw e;}},
  };
  const database=randomUUID(),member=nonce(),role=nonce();
  const scope={org:randomUUID(),site:'pilot',adapter:randomUUID(),baseline:randomUUID(),
    account:nonce(),database,catalog:await inspectD1Catalog(source),access:digest([[[member,[role]]],[],database])};
  const env={PLAN_DB:source,PLAN_DDL_SCOPE:JSON.stringify(scope),PLAN_DDL_MODE:'sealed-v1',PLAN_DDL_INVENTORY_TOKEN:nonce()};
  const ctl={};
  const send=async(url,init)=>{
    assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
    const path=new URL(url).pathname.split('/').pop();
    if(ctl.denied===path)return new Response(null,{status:403});
    const result=path===database?{uuid:database,version:'production'}:path==='members'?
      [{id:member,status:'accepted',api_access_enabled:false,policies:[],roles:[{id:role,permissions:{
        worker:{edit:false},d1:{edit:Boolean(ctl.edit)}}}]}]:ctl.tokens??[];
    return Response.json({success:true,errors:[],result,result_info:{count:result.length,page:1,total_count:ctl.partial?3:result.length}},
      {status:ctl.redirect?307:200,headers:ctl.location?{location:'https://other.invalid'}:{}});
  };
  const driver=()=>createD1Admin(storage,env,send);
  const q={domain:'control',resource:'d1-ddl',org:scope.org,site:scope.site,adapter:scope.adapter,
    installation:randomUUID(),challenge:nonce()};
  return {db,ctl,driver,q,scope};
}
test('D1 ownership rejects unreviewed changes and quarantines the persisted installation',async t=>{
  const {db,driver,q,scope}=await fixture(t);
  const {epoch}=await driver().takeOwnership(q);
  const claim={...q,epoch,baseline:scope.baseline,hold:randomUUID(),challenge:nonce()};
  assert.equal((await driver().inspectOwnership(claim)).inFlight,0);
  assert.equal((await driver().execute({...q,epoch,token:nonce(),request:randomUUID()},'ignored')).outcome,'declined');
  db.exec('CREATE TABLE other(id integer)');
  await assert.rejects(driver().inspectOwnership(claim));
  db.exec('DROP TABLE other');
  await assert.rejects(driver().inspectOwnership(claim));
});
test('a writable member, unknown token or incomplete control API is never a grant',async t=>{
  const {driver,ctl,q}=await fixture(t);
  for(const s of [{redirect:true},{location:true},{edit:true},{partial:true},{tokens:[{status:'active'}]},{denied:'tokens'},{denied:'members'}]){
    Object.assign(ctl,s);
    await assert.rejects(driver().takeOwnership(q),{message:'PLAN_D1_ADMIN_CLOSED'});
    for(const k in s)delete ctl[k];
  }
  await assert.rejects(driver().takeOwnership({...q,site:'alternate'}));
  await assert.rejects(createD1Admin({},{}).takeOwnership(q));
});
