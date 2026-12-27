import test from 'node:test';
import assert from 'node:assert/strict';
import {memoryD1} from '../scripts/plan-v3-postgres/sqlite.mjs';
import {createSheetWriter} from './plan-sheet-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555';
const scope={org,site:'builder'},issuer='https://project.invalid/auth/v1',plan='a';
const jwt={iss:issuer,aud:'authenticated',role:'authenticated',sub:actor,session_id:org,exp:Math.floor(Date.now()/1000)+600};
const session={token:'qa.'+Buffer.from(JSON.stringify(jwt)).toString('base64url')+'.fixture'};
const progress={...scope,plan,operation:org,sourceRef:'sheet',changes:[{id:'1'}]};
const annotation={...scope,plan,added:[{id:'a',x:10}],removed:['b']};
function setup(t,flags={}) {
  // Unpublished export left by a pre-coordinator database.
  const {db,sqlite}=memoryD1(sqlite=>{
    sqlite.prepare("insert into bt_generations (gen,org,site,site_name,ai,expected_plans,expected_pins) values ('old',?,?,?,0,1,0)").run(org,scope.site,'test');
  });
  t.after(()=>sqlite.close());
  const log=[];
  const primary={async query(){return {rows:[{locked:true}]};},async connect(){
    let role=false,receipt=false;
    return {release(){},async query(q,args) {
      log.push(q);
      if(q==='COMMIT')return {command:'COMMIT'};
      if(q.includes('plan_v3_actor_live'))return {rows:[{live:true}]};
      if(q.includes('plan_v3_admit_sheet')){
        assert.equal(sqlite.prepare("select state from bt_generations").get().state,'blocked');
        assert.equal(role,false);
        assert.equal(sqlite.prepare("select nonce from bt_plan_writers where status='held'").get().nonce,args[3]);
        assert.deepEqual(args.slice(0,3),[org,scope.site,plan]);
        receipt=true;
        return {rows:[{nonce:flags.deleted?null:args[3]}]};
      }
      if(q.startsWith('SET LOCAL ROLE'))role=true;
      if(q.startsWith('select p.id')) {
        assert.ok(role);
        assert.deepEqual(args.slice(0,4),[org,scope.site,plan,actor]);
        return {rows:flags.hidden||receipt&&flags.changed?[]:[{id:plan}]};
      }
      if(q.startsWith('select public.apply_')) {
        assert.ok(receipt&&role);
        assert.equal(args[4],actor);
        if(flags.err)throw Object.assign(Error('failed'),{code:flags.err});
        if(q.includes('apply_plan_progress')) {
          assert.deepEqual(args.slice(0,4),[org,plan,'sheet',JSON.stringify(progress.changes)]);
          return {rows:[{data:{applied:true,replayed:true}}]};
        }
        assert.ok(q.includes('apply_web_plan_annotations'));
        assert.deepEqual(args.slice(0,4),[plan,org,JSON.stringify(annotation.added),annotation.removed]);
        return {rows:[{data:{id:plan,organization_id:org,chantier_id:flags.mismatch?'other':scope.site,uri:'private'}}]};
      }
      return {rows:[]};
    }};
  }};
  const writer=createSheetWriter({db,pool:primary,pilot:{...scope,issuer,enabled:true},
    auth:{async getUser(){return {data:{user:{id:actor}}};}},
    verifyExternalFence:async x=>({...x,mediaWritersFenced:true,legacyRoutesFenced:true,ddlFenced:true,validUntil:Date.now()+60000})},
    async(...args)=>{
      assert.deepEqual(args,[org,scope.site]);
      assert.equal(log.at(-1),'COMMIT');
      assert.equal(sqlite.prepare('select status from bt_plan_writers').get().status,'released');
      if(flags.unavailable)throw Error('rebuild');
      return {gen:'new'};
    });
  return {writer,log,sqlite};
}
test('annotations preserve verified site, hide file references and rebuild only after COMMIT',async t=>{
  const {writer}=setup(t);
  const x=structuredClone(annotation);
  const started=writer.annotatePlan(session,x);
  x.added[0].x=0;
  assert.deepEqual(await started,{result:{status:'ok'},refresh:'published',generation:'new'});
});
test('a progress replay uses the same operation ID, a failed publication does not retry the write',async t=>{
  const {writer,log}=setup(t,{unavailable:true});
  assert.deepEqual(await writer.applyProgress(session,progress),{result:{status:'ok',replayed:true},refresh:'pending'});
  assert.equal(log.filter(q=>q.includes('apply_plan_progress')).length,1);
});
test('missing sheet, rights drift and native RPC rejection roll the receipt back',async t=>{
  for(const [flags,status] of [[{deleted:true},'not_found'],[{changed:true},'forbidden'],[{err:'42501'},'forbidden'],[{err:'22023'},'invalid_or_stale']]){
    const {writer,log}=setup(t,flags);
    const x=await writer.annotatePlan(session,annotation);
    assert.equal(x.result.status,status);
    assert.equal(x.refresh,'published');
    assert.ok(log.includes('ROLLBACK TO SAVEPOINT before_sheet'));
  }
});
test('uncertain or cross-site results quarantine the claim',async t=>{
  const {writer,sqlite}=setup(t,{mismatch:true});
  await assert.rejects(writer.annotatePlan(session,annotation),/RESULT/);
  assert.equal(sqlite.prepare('select status from bt_plan_writers').get().status,'uncertain');
});
test('invalid inputs and invisible plans cannot block the active site',async t=>{
  const {writer,sqlite}=setup(t,{hidden:true});
  for(const change of [{operation:'x'},{sourceRef:''},{changes:[]},{actor}]){
    await assert.rejects(writer.applyProgress(session,{...progress,...change}),/INPUT/);
  }
  await assert.rejects(writer.annotatePlan(session,{...annotation,added:[{}]}),/INPUT/);
  await assert.rejects(writer.annotatePlan(session,annotation),/FORBIDDEN/);
  assert.equal(sqlite.prepare('select state from bt_generations').get().state,'staging');
});
