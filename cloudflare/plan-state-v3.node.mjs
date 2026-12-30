import test from 'node:test';
import assert from 'node:assert/strict';
import {mutationRequest,d1MutationRequest,bindSubject} from './plan-mutations-v3.mjs';
import {reduceReserve} from './plan-state-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',site='school',reserve='pin',plan='sheet';
const actor='22222222-2222-4333-8444-555555555555',actorName='Tester';
const sessionId='33333333-2222-4333-8444-555555555555';
const now='2026-02-01T10:00:00.123Z';
const ctx={now,actorName,planNumber:42,latestEvent:null};
const fields={title:'Paint',created_at:'2026-01-31',plan_x:0,plan_y:100};
const person={actor,actorName,sessionId,org,site,reserve,plan,allowed:true};
function command(kind,values) {
  return bindSubject(mutationRequest(kind,{org,site,reserve,operation:'op-'+kind,...values}),person);
}
const create=command('create',{plan,fields});
const edit=(patch,baseVersion=1)=>command('edit',{patch,baseVersion});
const trash=command('delete',{deletedAt:now,baseVersion:1});
const history={id:'entry1',author:actorName,createdAt:now,action:'Done'};
const status=changes=>command('status',{event:{id:'b',reserve_id:reserve,from_status:'open',
  to_status:'closed',actor_name:actorName,occurred_at:now,...changes}});
const first=()=>reduceReserve(create,null,ctx).row;
const latest={id:'a',organization_id:org,reserve_id:reserve,to_status:'open',occurred_at:now,created_at:now};
function rejected(result,code) {
  assert.equal(result.receipt.status,code);
  assert.equal(result.row,null);
  assert.equal(result.event,null);
}

test('creates a full mobile row with a server allocated permanent number and no event',()=>{
  const {row,receipt,event}=reduceReserve(create,null,ctx);
  assert.deepEqual(receipt,{status:'ok',reserve_id:reserve,version:1,plan_number:42});
  assert.equal(event,null);
  assert.deepEqual({...row,...fields},row);
  assert.deepEqual([row.organization_id,row.chantier_id,row.id,row.plan_id,row.plan_number],
    [org,site,reserve,plan,42]);
  assert.deepEqual([row.status,row.priority,row.kind,row.deleted_at,row.archived_at,row.version],
    ['open','medium','reserve',null,null,1]);
  assert.deepEqual([row.history,row.comments,row.photos,row.overdue_reminder_count],[[],[],null,0]);
  // Complete public.reserves snapshot including post-schema migrations,
  // especially 20260520143000 which separates push and email reminders.
  assert.deepEqual(row,{
    id:reserve,organization_id:org,chantier_id:site,plan_id:plan,plan_number:42,version:1,
    ...fields,description:null,priority:'medium',status:'open',kind:'reserve',deadline:null,
    building:null,zone:null,level:null,building_id:null,level_id:null,lot_id:null,visite_id:null,
    linked_task_id:null,company:null,companies:null,responsable_nom:null,
    comments:[],history:[],photo_uri:null,photos:null,photo_annotations:null,
    enterprise_signature:null,enterprise_signataire:null,enterprise_acknowledged_at:null,
    company_signatures:null,closed_at:null,closed_by:null,archived_at:null,archived_by:null,
    deleted_at:null,deleted_by:null,overdue_notified_for_deadline:null,
    overdue_last_notified_date:null,overdue_reminder_count:0,
    overdue_push_last_notified_date:null,overdue_push_reminder_count:0,
  });
  const withData=command('create',{plan,fields:{...fields,companies:['Electrician'],kind:'observation',
    priority:'critical',responsable_nom:'Fixture',zone:'North',deadline:'2026-02-05'}});
  const next=reduceReserve(withData,null,ctx).row;
  assert.deepEqual({...next,...withData.fields},next);
  next.companies.push('Other');
  assert.deepEqual(withData.fields.companies,['Electrician']);
  rejected(reduceReserve(create,row,ctx),'conflict');
  for(const planNumber of [undefined,0,-1,'1',1.25,2**31]) {
    assert.throws(()=>reduceReserve(create,null,{...ctx,planNumber}),/COUNTER/);
  }
});

test('validates the final binding and never trusts caller supplied status, links or audit fields',()=>{
  const row=first(),move=edit({plan_x:20,plan_y:25});
  for(const [key,value] of Object.entries({status:'closed',photos:[],deleted_at:now,history:[],
    organization_id:org,plan_number:2,plan_id:plan,version:4,actor_id:actor})) {
    assert.throws(()=>reduceReserve({...move,patch:{[key]:value}},row,ctx));
  }
  for(const fake of [{...move,actor:null},{...move,sessionId:null},{...move,requestHash:undefined},
    {...move,patch:{plan_x:19}},{...trash,patch:{deleted_by:'somebody'}},
    {...create,fields:{...fields,status:'closed'}},{...status(),event:{...status().event,actor_name:'Other'}}]) {
    assert.throws(()=>reduceReserve(fake,row,ctx));
  }
  for(const change of [{id:'foreign'},{organization_id:actor},{chantier_id:'foreign'}]) {
    assert.throws(()=>reduceReserve(move,{...row,...change},ctx),/SCOPE/);
  }
});

test('same-row edit preserves unknown fields, markers, attachments and unaffected values',()=>{
  const original={...first(),photos:[{id:'one'}],extra:{value:'x'},priority:'high',description:'D'};
  const saved=structuredClone(original);
  const update=edit({description:null,deadline:'',building:'B',priority:null});
  const {row,receipt,event}=reduceReserve(update,Object.freeze(original),{...ctx,planNumber:100});
  assert.deepEqual(row,{...original,description:'',deadline:null,building:'B',version:2});
  assert.deepEqual(receipt,{status:'ok',reserve_id:reserve,version:2});
  assert.equal(event,null);
  row.photos[0].id='changed';
  row.extra.value='new';
  assert.deepEqual(original,saved);
  const noOp=reduceReserve(edit({title:fields.title}),original,ctx);
  assert.equal(noOp.row,null);
  assert.equal(noOp.receipt.version,1);
});

test('D1 form history is immutable, actor-bound and hashed without changing legacy parsing',()=>{
  const form={org,site,operation:'create-history',reserve,plan,
    fields:{...fields,history:[{...history,id:'h0',action:'Réserve créée'}]}};
  const patch={org,site,operation:'change-history',reserve,baseVersion:1,
    patch:{title:'New',history:[{...history,id:'entry-889',action:'Modifiée',oldValue:'Paint',newValue:'New'}]}};
  assert.throws(()=>mutationRequest('create',form),/EDIT/);
  assert.throws(()=>mutationRequest('edit',patch),/EDIT/);
  const cmd=bindSubject(d1MutationRequest('create',form),person);
  const changed=bindSubject(d1MutationRequest('edit',patch),person);
  assert.deepEqual(d1MutationRequest('create',{...form,operation:'op-create',fields}),
    mutationRequest('create',{...form,operation:'op-create',fields}));
  assert.ok(Object.isFrozen(cmd.fields.history[0]));
  assert.ok(Object.isFrozen(changed.patch.history));
  assert.throws(()=>bindSubject(d1MutationRequest('edit',patch),{...person,actorName:'Another'}),/FORBIDDEN/);
  assert.throws(()=>reduceReserve(cmd,null,{...ctx,actorName:'Another'}),/FORBIDDEN/);
  const original=structuredClone(form.fields.history);
  form.fields.history[0].action='Forged after verification';
  assert.throws(()=>d1MutationRequest('create',{...form,requestHash:cmd.requestHash}),/DIGEST/);
  const created=reduceReserve(cmd,null,ctx).row;
  assert.deepEqual(created.history,original);
  const result=reduceReserve(changed,created,ctx);
  assert.deepEqual(result.row,{...created,history:[...original,...patch.patch.history],title:'New',version:2});
  assert.equal(result.event,null);
  assert.deepEqual(created.history,original);
  assert.equal(result.receipt.version,2);
  rejected(reduceReserve(changed,result.row,ctx),'version_conflict');
  rejected(reduceReserve(changed,{...created,history:patch.patch.history},ctx),'duplicate_operation_mismatch');
  rejected(reduceReserve(changed,{...created,history:{}},ctx),'invalid_payload');
  rejected(reduceReserve(changed,{...created,title:'New'},ctx),'invalid_payload');
  assert.deepEqual(reduceReserve(changed,{...created,history:null},ctx).row.history,patch.patch.history);
});

test('D1 forms reject attempts to replace, erase, spoof or corrupt history and cannot publish history-only edits',()=>{
  const req={org,site,reserve,operation:'form'};
  const add=entries=>d1MutationRequest('create',{...req,plan,fields:{...fields,history:entries}});
  const save=entries=>d1MutationRequest('edit',{...req,baseVersion:1,patch:{title:'ok',history:entries}});
  assert.deepEqual(add([]).fields.history,[]);
  assert.throws(()=>save([]),/EDIT/);
  assert.throws(()=>d1MutationRequest('edit',{...req,baseVersion:1,patch:{history:[history]}}),/EDIT/);
  for(const build of [add,save]) {
    for(const entries of [null,{},'delete',[null],[history,history],[{...history,id:' bad'}],
      [{...history,id:'x'.repeat(256)}],[{...history,authorId:actor}],[{...history,actor_id:actor}],
      [{...history,action:'foo\nbar'}],[{...history,createdAt:'yesterday'}],[{...history,newValue:{}}],
      [{...history,oldValue:'a'.repeat(4097)}]]) assert.throws(()=>build(entries),/EDIT/);
    assert.throws(()=>bindSubject(build([{...history,author:'Someone else'}]),person),/FORBIDDEN/);
  }
});

test('position edits round like numeric(6,3), preserve zero and cannot leave a solitary coordinate',()=>{
  const previous=first();
  for(const [n,expected] of [[0.0005,0.001],[1.0005,1.001],[0.5,0.5],[98.7654321,98.765],[99.9995,100]]) {
    const cmd=command('create',{plan,fields:{...fields,plan_x:n}});
    assert.equal(reduceReserve(cmd,null,ctx).row.plan_x,expected);
    const moved=reduceReserve(edit({plan_x:n}),previous,ctx).row;
    assert.deepEqual([moved.plan_x,moved.plan_y,moved.plan_number],[expected,100,42]);
  }
  for(const n of [-0.01,100.001,NaN,Infinity,'10',undefined]) assert.throws(()=>edit({plan_x:n}));
  rejected(reduceReserve(edit({plan_x:null}),previous,ctx),'invalid_payload');
  const clear=reduceReserve(edit({plan_x:null,plan_y:null}),previous,ctx).row;
  assert.deepEqual([clear.plan_x,clear.plan_y,clear.plan_id,clear.plan_number],[null,null,plan,42]);
});

test('missing, deleted and version-conflicting records cannot mutate or allocate a new number',()=>{
  const row=first();
  const deleted=reduceReserve(trash,row,ctx).row;
  assert.deepEqual(deleted,{...row,deleted_at:now,deleted_by:actor,version:2});
  for(const change of [edit({title:'No'}),trash,status()]) {
    rejected(reduceReserve(change,null,ctx),'not_found');
    rejected(reduceReserve(change,deleted,ctx),'deleted');
  }
  rejected(reduceReserve(create,deleted,ctx),'conflict');
  for(const change of [edit({title:'No'}),trash]) {
    const stale=reduceReserve(change,{...row,version:7},ctx);
    rejected(stale,'version_conflict');
    assert.equal(stale.receipt.current_version,7);
  }
});

test('status updates use the verified actor, clamp future clocks and account for both legacy version bumps',()=>{
  const request=status({occurred_at:'2028-08-03T00:00:00.000Z',closed_by:actorName,history_entry:history});
  const {event,row,receipt}=reduceReserve(request,first(),ctx);
  assert.deepEqual([event.organization_id,event.actor_id,event.operation_id,event.request_hash],
    [org,actor,request.operation,request.requestHash]);
  assert.deepEqual([event.occurred_at,event.created_at,row.closed_at,row.closed_by],[now,now,'2026-02-01',actorName]);
  assert.deepEqual([row.status,row.version,receipt.version,row.history],['closed',3,3,[history]]);
  const reopen=status({id:'c',from_status:'closed',to_status:'in_progress'});
  const next=reduceReserve(reopen,row,{...ctx,latestEvent:event});
  assert.deepEqual([next.row.status,next.row.closed_at,next.row.closed_by,next.row.version],['in_progress',null,null,4]);
  assert.throws(()=>reduceReserve(request,first(),{...ctx,actorName:'Not the actor'}),/FORBIDDEN/);
});

test('older offline status cannot override a newer projection but its event and history survive',()=>{
  const command=status({history_entry:history});
  const prev={...first(),history:null};
  for(const cursor of [{...latest,id:'c'},{...latest,occurred_at:'2026-02-01T10:00:00.123001Z'},
    {...latest,created_at:'2026-02-01T10:00:00.124Z'}]) {
    const result=reduceReserve(command,prev,{...ctx,latestEvent:cursor});
    assert.deepEqual(result.row,{...prev,history:[history],version:2});
    assert.equal(result.event.id,'b');
    const noChange=reduceReserve(status(),prev,{...ctx,latestEvent:cursor});
    assert.equal(noChange.row,null);
    assert.equal(noChange.receipt.version,1);
    assert.equal(noChange.event.to_status,'closed');
  }
  // Equal timestamps use the exact BINARY event ID order.
  assert.equal(reduceReserve(status(),prev,{...ctx,latestEvent:latest}).row.status,'closed');
});

test('a late event folds the same latest closure as the original status trigger on an imported stale row',()=>{
  const previous=first();
  const latestEvent={...latest,id:'later',to_status:'closed',closed_by:'Other user',closed_at:'2026-01-30'};
  const late=status({to_status:'waiting',history_entry:history});
  const {row,receipt,event}=reduceReserve(late,previous,{...ctx,latestEvent});
  assert.deepEqual(row,{...previous,status:'closed',closed_by:'Other user',closed_at:'2026-01-30',
    history:[history],version:3});
  assert.equal(receipt.version,3);
  assert.equal(event.to_status,'waiting');
  const noChange=reduceReserve(late,row,{...ctx,latestEvent});
  assert.equal(noChange.row,null);
  assert.equal(noChange.receipt.version,3);
});

test('refuses collisions and corrupt event cursors, without double appending the same history',()=>{
  const row={...first(),history:[history]};
  const cmd=status({history_entry:history});
  const result=reduceReserve(cmd,row,ctx);
  assert.deepEqual(result.row.history,[history]);
  assert.equal(result.row.version,2);
  rejected(reduceReserve(cmd,row,{...ctx,latestEvent:{...latest,id:'b'}}),'duplicate_operation_mismatch');
  rejected(reduceReserve(status({history_entry:{...history,action:'Forgery'}}),row,ctx),'duplicate_operation_mismatch');
  for(const cursor of [undefined,{}, {...latest,organization_id:actor},{...latest,reserve_id:'other'},
    {...latest,occurred_at:'no'},{...latest,created_at:'2026-02-31T12:00:00.000Z'}]) {
    assert.throws(()=>reduceReserve(cmd,row,{...ctx,latestEvent:cursor}),/JOURNAL/);
  }
});

test('rejects invalid server state, unsafe clocks and version overflow rather than publishing a partial row',()=>{
  for(const invalid of [{version:0},{version:'1'},{plan_id:null},{plan_number:0},{status:'n/a'}]) {
    assert.throws(()=>reduceReserve(trash,{...first(),...invalid},ctx),/STATE/);
  }
  assert.throws(()=>reduceReserve(trash,first(),{...ctx,now:'today'}),/CLOCK/);
  const limit=Number.MAX_SAFE_INTEGER;
  assert.throws(()=>reduceReserve(edit({title:'new'},limit),{...first(),version:limit},ctx),/VERSION/);
  assert.throws(()=>reduceReserve(status({history_entry:history}),{...first(),version:limit-1},ctx),/VERSION/);
});

test('D1 comments require one named delta, operation-bound addition and a stable author id',()=>{
  const operation='44444444-2222-4333-8444-555555555555';
  const base={org,site,reserve,operation,baseVersion:1};
  const add={action:'add',id:operation,content:'À contrôler'};
  const input={...base,patch:{comment:add}};
  const run=(comment,row=first())=>reduceReserve(
    bindSubject(d1MutationRequest('edit',{...base,patch:{comment}}),person),row,ctx);
  assert.throws(()=>mutationRequest('edit',input));
  assert.throws(()=>d1MutationRequest('create',{org,site,reserve,operation,plan,fields:{...fields,comment:add}}));
  for(const patch of [{comment:add,title:'edited'},{comment:add,history:[history]},{comments:[add]},
    ...[{id:'other'},{authorId:actor},{createdAt:now},{author:actorName},{previousContent:'old'},
      {action:'replace'},{content:' '},{content:'a'.repeat(501)},{content:'x\0y'}].map(x=>({comment:{...add,...x}}))])
    assert.throws(()=>d1MutationRequest('edit',{...base,patch}));
  const current={id:'legacy',author:actorName,content:'Initial',createdAt:now};
  const change={action:'edit',id:current.id,content:'À revoir',previousContent:'Initial'};
  const del={action:'delete',id:current.id};
  for(const c of [current,{...current,authorId:org}])for(const action of [change,del])
    rejected(run(action,{...first(),comments:[c]}),'forbidden');
  const owned={...current,authorId:actor};
  for(const op of [change,del]) {
    rejected(run(op,{...first(),comments:[owned,owned]}),'invalid_payload');
    rejected(run(op,{...first(),comments:{}}),'invalid_payload');
    rejected(run(op,{...first(),comments:[owned],deleted_at:now}),'deleted');
  }
  rejected(run(add,{...first(),history:[{...history,id:add.id}]}),'duplicate_operation_mismatch');
  rejected(run(add,{...first(),comments:[add]}),'duplicate_operation_mismatch');
  const original={...first(),comments:[current,owned].map((c,i)=>i?c:{...c,id:'other'})};
  rejected(run({...change,previousContent:'Stale'},original),'conflict');
  assert.equal(run({...change,content:'Initial'},original).row,null);
  const updated=run(change,original).row;
  assert.deepEqual(updated.comments,[original.comments[0],{...owned,content:'À revoir',editedAt:now}]);
  assert.deepEqual(run(del,original).row.comments,[original.comments[0]]);
  assert.equal(original.comments[1].content,'Initial');
});

test('staff lift is D1-only and indivisible even with stale journal order or imported ID collisions',()=>{
  const operation='12345678-2222-4333-8444-555555555555';
  const lift={plan,action:'request',fromStatus:'open',reason:'Contrôle'};
  const input={org,site,reserve,operation,baseVersion:1,patch:{lift}};
  assert.throws(()=>mutationRequest('edit',input),/EDIT/);
  const m=bindSubject(d1MutationRequest('edit',input),person);
  const before=first();
  for(const existing of [{archived_at:now},{plan_id:'moved'},{status:'verification'}])
    rejected(reduceReserve(m,{...before,...existing},ctx),'conflict');
  rejected(reduceReserve(m,{...before,deleted_at:now},ctx),'deleted');
  for(const key of ['history','comments']){
    rejected(reduceReserve(m,{...before,[key]:[{id:operation}]},ctx),'duplicate_operation_mismatch');
    rejected(reduceReserve(m,{...before,[key]:{}},ctx),'invalid_payload');
  }
  for(const latestEvent of [{...latest,to_status:'closed'},{...latest,occurred_at:now.slice(0,-1)+'001Z'}])
    rejected(reduceReserve(m,before,{...ctx,latestEvent}),'conflict');
  for(const fromStatus of ['waiting','in_progress','open']) {
    const req=d1MutationRequest('edit',{...input,patch:{lift:{...lift,fromStatus}}});
    const row={...before,status:fromStatus,photos:[{id:'proof'}],comments:[{id:'past'}],history:[{id:'old'}]};
    const next=reduceReserve(bindSubject(req,person),row,ctx);
    assert.equal(next.event.from_status,fromStatus);
    assert.equal(next.row.status,'verification');
    assert.equal(next.row.comments.length,2);
    assert.equal(next.row.history.length,2);
    assert.deepEqual(next.row.photos,row.photos);
    assert.equal(row.comments.length,1);
  }
});

test('foreign keys are D1 creation fields only, require catalogue evidence and participate in the hash',()=>{
  const keys={building:'A',building_id:'building',level:'2',level_id:'second',lot_id:'trade'};
  const input={org,site,plan,reserve,operation:'linked',fields:{...fields,...keys}};
  assert.throws(()=>mutationRequest('create',input),/EDIT/);
  const linked=bindSubject(d1MutationRequest('create',input),person);
  rejected(reduceReserve(linked,null,ctx),'invalid_payload');
  const row=reduceReserve(linked,null,{...ctx,referencesChecked:true}).row;
  for(const [k,v] of Object.entries(keys))assert.equal(row[k],v);
  for(const key of ['building_id','level_id','lot_id']){
    const next=d1MutationRequest('create',{...input,fields:{...input.fields,[key]:'new'}});
    assert.notEqual(next.requestHash,linked.requestHash);
    assert.throws(()=>d1MutationRequest('edit',{org,site,reserve,operation:'move',baseVersion:1,patch:{[key]:'new'}}),/EDIT/);
  }
  assert.throws(()=>d1MutationRequest('create',{...input,fields:{...fields,level:'2',level_id:'second'}}),/EDIT/);
});

test('a relink cannot bypass the sealed catalogue or rewrite a signed or visit-bound reserve',()=>{
  const input={org,site,reserve,operation:sessionId,baseVersion:1,patch:{history:[history],relink:{plan,lot_id:'trade'}}};
  assert.throws(()=>mutationRequest('edit',input),/EDIT/);
  const change=bindSubject(d1MutationRequest('edit',input),person);
  rejected(reduceReserve(change,first(),ctx),'invalid_payload');
  for(const fields of [{archived_at:now},{visite_id:'visit'},{linked_task_id:'task'},{status:'closed'},
    {enterprise_signature:'x'},{enterprise_acknowledged_at:now},{company_signatures:{trade:{}}},{plan_id:'different'}])
    rejected(reduceReserve(change,{...first(),...fields},{...ctx,referencesChecked:true}),'conflict');
});
