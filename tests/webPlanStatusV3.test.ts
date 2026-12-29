import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { addPlanStatus, canDiscardFieldOperation, canDiscardReserveChange, listWebOperations, listWorkspaceOperations,
  transitionPlanStatus, type WebQueuedOperation } from '../vercel-app/lib/web-outbox';
import { assignedLiftMatches, canWritePlanComment, planCommentMatches, holdLegacyPlanWrite, planCreateFields, planEditFields, planStatusEnabled, queueWebPlanWrite, sendWebPlanStatus, webPlanWriteScope,
  touchesPlanReserve, touchesReserveStatus } from '../vercel-app/lib/web-plan-status';
import { assertProgressSettled, readWebPlanProgress } from '../vercel-app/lib/web-plan-sheet';

const org = '00000000-0000-4000-8000-000000000022';
const operation = '11111111-2222-4333-8444-555555555555';
const owner = 'alice:' + org;
const scope = {organization_id:org, chantier_id:'site', plan:'sheet', id:operation, reserveId:'r'};
const payload = {
  ...scope,
  event:{id:'e',reserve_id:'r',from_status:'open',to_status:'waiting',
    occurred_at:'2026-01-10T00:00:00.000Z',history_entry:{id:'h',action:'changed',author:'A'}},
};
const access = {
  owner, org, canEdit:true, current:()=>true,
  getSession:async()=>({access_token:'fixture',user:{id:'alice'}}),
};
const ack = {result:{status:'ok',reserve_id:'r',version:4},refresh:'published'};

// Model IndexedDB's sequential read/write transactions including the
// interval between a put and oncomplete. No persistent browser state.
function fakeDatabase() {
  const rows = new Map<string,WebQueuedOperation>();
  let tail = Promise.resolve();
  let committed = new Map<string,WebQueuedOperation>();
  function transaction() {
    let remaining=0;
    const tx = { objectStore:()=>store, oncomplete:()=>{}, onabort:()=>{} };
    function request(read:()=>unknown) {
      remaining++;
      let success = ()=>{};
      const req = {result:undefined as unknown,addEventListener:(_:string,f:()=>void)=>{success=f;}};
      tail = tail.then(async()=>{
        try {
          req.result = structuredClone(read());
          success();
          await Promise.resolve();
          if (--remaining) return;
          committed=structuredClone(rows);
          tx.oncomplete();
        } catch {tx.onabort();}
      });
      return req;
    }
    const store = {
      index:()=>({getAll:(id:string)=>request(()=>[...rows.values()].filter(r=>r.owner===id))}),
      get:(key:string)=>request(()=>rows.get(key)),
      put(row:WebQueuedOperation) { rows.set(row.key,structuredClone(row)); },
      add(row:WebQueuedOperation) {
        if (rows.has(row.key)) throw Error('duplicate key');
        store.put(row);
      },
      delete:(key:string)=>rows.delete(key),
    };
    return tx;
  }
  vi.stubGlobal('indexedDB',{open:()=>{
    const result={result:{transaction,close(){}},onsuccess:()=>{}};
    queueMicrotask(()=>result.onsuccess());
    return result;
  }});
  return {rows,committed:()=>committed};
}
let db: ReturnType<typeof fakeDatabase>;
beforeEach(()=>{
  vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_ORG',org);
  vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_SITE','site');
  vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG',org);
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json(ack)));
  db=fakeDatabase();
});
afterEach(()=>{ vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
async function queued(){
  await addPlanStatus(owner,payload);
  const [op] = await listWorkspaceOperations(owner);
  assert.equal(op.planStatus,'queued');
  assert.deepEqual(await listWebOperations(owner),[]);
  assert.deepEqual(await listWorkspaceOperations('bob:'+org),[]);
  return op;
}

it('uses the exact status event, same-origin bearer and protocol, and resolves a pending publication once',async()=>{
  for (const refresh of ['published','pending']) {
    const op=await queued();
    const send=vi.fn(async (url:string, init:RequestInit)=>{
      assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
      assert.equal(url,'/api/plan-command/status');
      assert.equal(init.method,'POST');
      assert.equal(init.mode,'same-origin');
      assert.equal(init.credentials,'omit');
      assert.equal(init.redirect,'error');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('Authorization'),'Bearer fixture');
      assert.equal(headers.get('X-BuildTrack-Media-Protocol'),'1');
      assert.equal(headers.get('X-BuildTrack-Client'),'web');
      assert.equal(headers.get('Content-Type'),'application/json');
      assert.deepEqual(JSON.parse(String(init.body)),{reserve:'r',operation,event:payload.event});
      return Response.json({...ack,refresh});
    });
    vi.stubGlobal('fetch',send);
    const outcomes = await Promise.all([sendWebPlanStatus(op,access),sendWebPlanStatus(op,access)]);
    assert.deepEqual(outcomes.sort(),['held',refresh].sort());
    assert.equal(await sendWebPlanStatus(op,access),'held');
    assert.equal(send.mock.calls.length,1);
    assert.deepEqual(await listWorkspaceOperations(owner),[]);
  }
});

it('does not send for another owner, changed permissions, absent session or disabled rollout',async()=>{
  const op=await queued();
  for (const flag of ['', '*', ' '+org, org+'1']) {
    vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_ORG',flag);
    assert.equal(planStatusEnabled(org),false);
    assert.equal(await sendWebPlanStatus(op,access),'unavailable');
  }
  vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_ORG',org);
  for (const altered of [
    {...access,owner:'bob:'+org}, {...access,current:()=>false},
    {...access,getSession:async()=>null},
    {...access,getSession:async()=>({access_token:'x',user:{id:'alice',is_anonymous:true}})},
    {...access,getSession:async()=>({access_token:'x',user:{id:'bob'}})},
  ]) assert.equal(await sendWebPlanStatus(op,altered),'unavailable');
  assert.equal(await sendWebPlanStatus(op,{...access,canEdit:false}),'refused');
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
  assert.equal((await listWorkspaceOperations(owner))[0].planStatus,'denied');
});

it('retains ambiguous results across restart, retry, stale tabs and duplicate edits',async()=>{
  for (const reply of [
    async()=>{ throw Error('private data'); },
    async()=>new Response('not json'), async()=>new Response('',{status:503}),
    async()=>Response.json({...ack,refresh:'unknown'}), async()=>Response.json({...ack,fallback:true}),
    async()=>Response.json({...ack,result:{status:'ok',reserve_id:'other'}}),
    async()=>Response.json({...ack,result:{status:'ok',reserve_id:'r'}}),
    async()=>Response.json({...ack,result:{status:'ok',reserve_id:'r',version:0}}),
    async()=>Response.json({...ack,result:{status:'ok',reserve_id:'r',version:-1}}),
  ]) {
    db=fakeDatabase();
    const op=await queued();
    const send=vi.fn(reply);
    vi.stubGlobal('fetch',send);
    assert.equal(await sendWebPlanStatus(op,access),'held');
    const [persisted]=await listWorkspaceOperations(owner);
    assert.equal(persisted.planStatus,'uncertain');
    assert.deepEqual(persisted.payload,payload);
    assert.equal(canDiscardReserveChange(persisted),false);
    assert.equal(await transitionPlanStatus(persisted,'discard'),false);
    assert.equal(await sendWebPlanStatus(op,access),'held');
    assert.equal(await sendWebPlanStatus(persisted,access),'unavailable');
    await assert.rejects(addPlanStatus(owner,{...payload,id:'other'}));
    assert.equal(send.mock.calls.length,1);
    assert.doesNotMatch(JSON.stringify(persisted),/private data|fixture/);
  }
});

it('holds denied writes for explicit discard and ignores a stale receipt for the next operation',async()=>{
  for (const status of [401,403]) {
    const op=await queued();
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status})));
    assert.equal(await sendWebPlanStatus(op,access),'refused');
    const [row]=await listWorkspaceOperations(owner);
    assert.equal(canDiscardReserveChange(row),true);
    assert.equal(await sendWebPlanStatus(op,access),'held');
    assert.equal(await transitionPlanStatus(row,'discard'),true);
    await addPlanStatus(owner,{...payload,id:'different'});
    assert.equal(await transitionPlanStatus(op,'uncertain'),false);
    db=fakeDatabase();
  }
});

it('preserves older SQL changes instead of translating a possibly committed edit',async()=>{
  const old:WebQueuedOperation={key:'old',owner,kind:'reserve_status',payload,createdAt:1};
  assert.ok(touchesReserveStatus(old));
  assert.ok(touchesReserveStatus({...old,kind:'reserve_edit_full'}));
  assert.equal(touchesReserveStatus({...old,kind:'message_reaction'}),false);
  assert.equal(await sendWebPlanStatus(old,access),'unavailable');
  db.rows.set(old.key,old);
  await assert.rejects(addPlanStatus(owner,payload));
  assert.deepEqual(await listWorkspaceOperations(owner),[old]);
});

const history = [{id:'h',author:'A',action:'Saisie',createdAt:'2026-01-03T08:03:00.000Z'}];
const fields = {
  title:'Fuite',description:'Chambre',building:'A',level:'2',zone:'B',priority:'medium',deadline:null,
  plan_x:0,plan_y:42,kind:'reserve',status:'open',created_at:'2026-01-03',company:'Plomberie',companies:['Plomberie'],history,
};
const fullAccess = {...access,canMovePins:true,canCreate:true,canDelete:true};
const patch = {plan_x:3,plan_y:5,title:'À contrôler',history};
const deletedAt = '2026-01-10T00:00:00.000Z';
const writes = [
  {kind:'create_reserve',path:'create',input:{fields},body:{fields,plan:'sheet'}},
  {kind:'reserve_edit',path:'edit',input:{baseVersion:3,patch},body:{baseVersion:3,patch}},
  {kind:'reserve_delete',path:'delete',input:{baseVersion:3,deletedAt},body:{baseVersion:3,deletedAt}},
] as const;

it('sends each scoped change exactly once through its own route with a durable claim and no local scope in the body',async()=>{
  assert.deepEqual(planCreateFields({...fields,...scope,building_id:null},0),fields);
  for (const {kind,path,input,body} of writes) {
    await queueWebPlanWrite(owner,kind,{...scope,...input});
    const [op] = await listWorkspaceOperations(owner);
    assert.deepEqual(await listWebOperations(owner),[]);
    await assert.rejects(addPlanStatus(owner,payload));
    const submit = vi.fn(async (url:string,options:RequestInit) => {
      assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
      assert.equal(url,'/api/plan-command/'+path);
      assert.deepEqual(JSON.parse(String(options.body)),{reserve:'r',operation,...body});
      assert.equal(new Headers(options.headers).get('authorization'),'Bearer fixture');
      return Response.json({refresh:'pending',result:{...ack.result,plan_number:6}});
    });
    vi.stubGlobal('fetch',submit);
    const responses = await Promise.all([sendWebPlanStatus(op,fullAccess),sendWebPlanStatus(op,fullAccess)]);
    assert.deepEqual(responses.sort(),['held','pending']);
    assert.equal(submit.mock.calls.length,1);
    assert.deepEqual(await listWorkspaceOperations(owner),[]);
  }
});

it('keeps lost and incomplete receipts quarantined across restarts without a SQL fallback',async()=>{
  for (const {kind,input} of writes) {
    db=fakeDatabase();
    await queueWebPlanWrite(owner,kind,{...scope,...input});
    const [op] = await listWorkspaceOperations(owner);
    const submit = vi.fn(async()=>{
      if (kind==='create_reserve') return Response.json(ack); // missing plan number
      if (kind==='reserve_delete') throw Error('timeout after commit');
      return Response.json({...ack,refresh:['published']});
    });
    vi.stubGlobal('fetch',submit);
    assert.equal(await sendWebPlanStatus(op,fullAccess),'held');
    const [held]=await listWorkspaceOperations(owner);
    assert.equal(held.planStatus,'uncertain');
    assert.deepEqual(held.payload,op.payload);
    assert.equal(canDiscardReserveChange(held),false);
    assert.equal(await sendWebPlanStatus(op,fullAccess),'held');
    assert.equal(await sendWebPlanStatus(held,fullAccess),'unavailable');
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch}));
    assert.equal(submit.mock.calls.length,1);
  }
});

it('rechecks the pilot, list source, account and command-specific permissions before every dispatch',async()=>{
  for (const {kind,input} of [...writes,{kind:'reserve_status',input:payload}] as const) {
    await queueWebPlanWrite(owner,kind,{...scope,...input});
    const [op]=await listWorkspaceOperations(owner);
    vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_SITE','other');
    assert.equal(await sendWebPlanStatus(op,fullAccess),'unavailable');
    vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_SITE','site');
    vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG','other');
    assert.equal(await sendWebPlanStatus(op,fullAccess),'unavailable');
    vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG',org);
    assert.equal(await sendWebPlanStatus(op,{...fullAccess,current:()=>false}),'unavailable');
    const permission = kind==='reserve_edit'?'canMovePins':kind==='create_reserve'?'canCreate':
      kind==='reserve_delete'?'canDelete':'canEdit';
    assert.equal(await sendWebPlanStatus(op,{...fullAccess,[permission]:false}),'refused');
    const [denied]=await listWorkspaceOperations(owner);
    assert.equal(denied.planStatus,'denied');
    assert.equal(await transitionPlanStatus(denied,'discard'),true);
  }
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('rejects unsupported forms and invalid versions before adding a draft or dispatching anything',async()=>{
  for (const id of ['linked_task_id','level_id','visite_id','enterprise_signature'])
    assert.throws(()=>planCreateFields({...fields,[id]:'linked'},0));
  assert.throws(()=>planCreateFields(fields,1),/photos/);
  for (const bad of [{plan_y:null},{created_at:'yesterday'},{status:'closed'},{companies:[]},{photos:[]},
    {description:'é'.repeat(33000)}]) {
    await assert.rejects(queueWebPlanWrite(owner,'create_reserve',{...scope,fields:{...fields,...bad}}));
  }
  for (const bad of [{},{companies:[]},{status:'open'},{plan_id:'new'},{plan_y:-1},{priority:'bad'},
    {history},{...patch,history:[...history,...history]},{...patch,history:[{...history[0],actor:'B'}]}])
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch:bad}));
  for (const baseVersion of [0,null,'1',-1,2.1]) {
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion,patch}));
    await assert.rejects(queueWebPlanWrite(owner,'reserve_delete',{...scope,baseVersion,deletedAt}));
  }
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('isolates previous creations, pin and visit writes and keeps a definitive version conflict until discard',async()=>{
  const old:WebQueuedOperation={key:'old',owner,kind:'create_reserve',payload:{id:'r'},createdAt:1};
  for (const row of [old,{...old,kind:'reserve_pin',payload:{rowId:'r'}},
    {...old,kind:'visit_reserves',payload:{reserveIds:['r']}}] as const) {
    assert.equal(touchesPlanReserve(row),true);
    db.rows.set(row.key,row);
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch}));
    assert.deepEqual(await listWorkspaceOperations(owner),[row]);
    db.rows.clear();
  }
  await queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch});
  const [op]=await listWorkspaceOperations(owner);
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...ack,result:{reserve_id:'r',status:'version_conflict'}})));
  assert.equal(await sendWebPlanStatus(op,fullAccess),'refused');
  assert.equal(await sendWebPlanStatus(op,fullAccess),'held');
  const [denied]=await listWorkspaceOperations(owner);
  assert.equal(await transitionPlanStatus(denied,'discard'),true);
  assert.equal(vi.mocked(fetch).mock.calls.length,1);
});

const sourceRef = 'btmedia://'+operation;
const sheet = {organization_id:org,chantier_id:'site',planId:'sheet',id:operation,sourceRef};
const delta = {added:[{id:'a',text:'Note'}],removed:['b']};

it('holds indirect SQL mutations including batches and retains earlier work before admitting new D1 commands',async()=>{
  const old:WebQueuedOperation={key:'old',owner,kind:'plan_revision',payload:{parentId:'sheet'},createdAt:1};
  const batch = (table:string, ...writes:unknown[]):WebQueuedOperation =>
    ({...old,kind:'field_write',payload:{table,writes}});
  const update={action:'update',fields:{name:'Sheet'}};
  for (const row of [old,{...old,payload:{migrateReserves:true}},batch('site_plans',{action:'insert'}),
    batch('site_plans',update),batch('site_plans',{action:'delete'}),
    batch('visites',update,{action:'delete'}),batch('chantiers',{action:'delete'}),
    batch('visites',{action:'update',fields:{reserve_ids:[]}}),
    batch('visites',{action:'insert',fields:{reserve_ids:['r']}}),
    batch('oprs',{action:'insert',fields:{items:[{reserveId:'r'}]}}),
    batch('photos',{action:'update',fields:{reserve_id:null}}),
    batch('photos',{action:'insert',fields:{reserve_id:'r'}}),
    batch('chantiers',update),batch('chantiers',{action:'update',fields:{company_ids:[]}}),
    batch('companies',update),batch('companies',{action:'delete'}),
    batch('oprs',update,{action:'update',fields:{items:[]}})]) {
    assert.equal(holdLegacyPlanWrite(org,row),true);
    assert.equal(holdLegacyPlanWrite('other',row),false);
    assert.equal(holdLegacyPlanWrite('other',{...row,payload:{...row.payload,organization_id:org}}),true);
    db.rows.set(row.key,row);
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch}),/précédente/);
    await assert.rejects(queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta}),/précédente/);
    assert.deepEqual(await listWorkspaceOperations(owner),[row]);
    db.rows.clear();
  }
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('allows unrelated pending work and keeps the D1 lane independent of the legacy replay guard',async()=>{
  const other:WebQueuedOperation={key:'other',owner,kind:'field_write',payload:{},createdAt:1};
  for (const table of ['tasks','visites','chantiers','oprs','companies','photos']) {
    const fields = table==='companies' ? {actual_workers:1} : {description:'New description'};
    const row={...other,payload:{table,writes:[{action:'update',fields}]}};
    assert.equal(holdLegacyPlanWrite(org,row),false);
    db.rows.set(row.key,row);
  }
  await queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta});
  const commands=await listWorkspaceOperations(owner);
  assert.equal(commands.length,2);
  const op=commands.find(r=>r.planStatus)!;
  assert.equal(holdLegacyPlanWrite(org,op),false);
  assert.equal(holdLegacyPlanWrite(org,{...op,planStatus:undefined}),true);
  vi.stubEnv('NEXT_PUBLIC_PLAN_WRITES_V3_ORG',undefined);
  assert.equal(holdLegacyPlanWrite(org,{...op,planStatus:undefined}),true);
  vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG',undefined);
  assert.equal(holdLegacyPlanWrite(org,{...op,planStatus:undefined}),false);
});

it('holds SQL and refuses a command when only one side of the rollout is enabled',async()=>{
  const op=await queued();
  for (const name of ['NEXT_PUBLIC_PLAN_SYNC_V3_ORG','NEXT_PUBLIC_PLAN_WRITES_V3_ORG']) {
    vi.stubEnv(name,undefined);
    assert.equal(webPlanWriteScope(org),true);
    assert.equal(holdLegacyPlanWrite(org,{...op,planStatus:undefined}),true);
    assert.equal(await sendWebPlanStatus(op,access),'unavailable');
    await assert.rejects(queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta}),/lecture seule/);
    vi.stubEnv(name,org);
  }
  assert.equal(webPlanWriteScope('other'),false);
  assert.equal(webPlanWriteScope('*'),false);
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('rechecks the legacy owner inside the send transaction and lets an in-flight response settle',async()=>{
  const op=await queued();
  const old:WebQueuedOperation={key:'old',owner,kind:'plan_revision',payload:{migrateReserves:true},createdAt:2};
  db.rows.set(old.key,old);
  assert.equal(await sendWebPlanStatus(op,access),'held');
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
  assert.equal(db.rows.get(op.key)?.planStatus,'queued');
  db.rows.delete(old.key);
  vi.stubGlobal('fetch',vi.fn(async()=>{
    db.rows.set(old.key,old);
    return Response.json(ack);
  }));
  assert.equal(await sendWebPlanStatus(op,access),'published');
  assert.deepEqual(await listWorkspaceOperations(owner),[old]);
  assert.equal(vi.mocked(fetch).mock.calls.length,1);
});
const element = {id:'item',docId:'sheet',name:'Porte'};
const change = {target:'elements',key:'item',before:null,after:element};
const calibrated = {target:'calibrations',key:'sheet:1',before:null,after:0.5};
const context = {organizationId:org,userId:'alice',owner,plan:{id:'sheet',uri:sourceRef,chantier_id:'site'}};

it('sends annotations and progress independently, keeping normalized price placeholders out of storage and transport',async()=>{
  await queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta});
  await queueWebPlanWrite(owner,'plan_progress',{...sheet,changes:[{...change,after:{...element,price:0}},calibrated]});
  await assert.rejects(assertProgressSettled(context));
  await assert.rejects(queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta}));
  const pending = await listWorkspaceOperations(owner);
  assert.equal(pending.length,2);
  assert.doesNotMatch(JSON.stringify(pending),/price/);
  assert.deepEqual(await listWebOperations(owner),[]);
  for(const op of pending) {
    const progress=op.kind==='plan_progress';
    const submit=vi.fn(async(url:string,options:RequestInit)=>{
      assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
      assert.equal(url,'/api/plan-command/'+(progress?'progress':'annotate'));
      assert.deepEqual(JSON.parse(String(options.body)),{operation,plan:'sheet',
        ...(progress?{sourceRef,changes:[change,calibrated]}:delta)});
      return Response.json({refresh:'published',result:{status:'ok',...(progress?{replayed:false}:{})}});
    });
    vi.stubGlobal('fetch',submit);
    assert.equal(await sendWebPlanStatus(op,fullAccess),'published');
    assert.equal(await sendWebPlanStatus(op,fullAccess),'held');
    assert.equal(submit.mock.calls.length,1);
  }
  await assertProgressSettled(context);
});

it('rejects attachments, scope injection, amounts, excessive payloads and invalid sources before saving any sheet operation',async()=>{
  for(const item of [{note:sourceRef},{note:'data:image/png;base64,abc'},{nested:{ref:'btlocal://tmp'}},
    {photoRefs:['file:///photo']},{organization_id:org},{price:12},{blockers:[{id:'photo'}]}]) {
    await assert.rejects(queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta:{...delta,added:[{id:'x',...item}]}}));
    await assert.rejects(queueWebPlanWrite(owner,'plan_progress',{...sheet,changes:[{...change,after:{...element,...item}}]}));
  }
  for(const invalid of [{...calibrated,target:'billed'},{...calibrated,key:'foreign:1'},
    {...change,before:{price:1},after:{price:0}},{...change,after:{...element,docId:'foreign'}}]) {
    await assert.rejects(queueWebPlanWrite(owner,'plan_progress',{...sheet,changes:[invalid]}));
  }
  await assert.rejects(queueWebPlanWrite(owner,'plan_progress',{...sheet,sourceRef:'https://test.invalid',changes:[change]}));
  await assert.rejects(queueWebPlanWrite(owner,'plan_progress',{...sheet,changes:Array(501).fill(change)}));
  await assert.rejects(queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta:{...delta,added:[{id:'x',text:'é'.repeat(33000)}]}}));
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('only releases a denied sheet explicitly and keeps an ambiguous progress receipt held across reloads',async()=>{
  await queueWebPlanWrite(owner,'plan_annotation',{...sheet,delta});
  const [op]=await listWorkspaceOperations(owner);
  assert.equal(await sendWebPlanStatus(op,{...fullAccess,canCreate:false}),'refused');
  const [denied]=await listWorkspaceOperations(owner);
  assert.equal(canDiscardReserveChange(denied),false);
  assert.equal(canDiscardFieldOperation(denied),true);
  assert.equal(await transitionPlanStatus(denied,'discard'),true);
  await queueWebPlanWrite(owner,'plan_progress',{...sheet,changes:[calibrated]});
  const [work]=await listWorkspaceOperations(owner);
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({refresh:'published',result:{status:'ok'}})));
  assert.equal(await sendWebPlanStatus(work,fullAccess),'held');
  const [held]=await listWorkspaceOperations(owner);
  assert.equal(canDiscardFieldOperation(held),false);
  assert.equal(await sendWebPlanStatus(work,fullAccess),'held');
  await assert.rejects(assertProgressSettled(context));
  assert.equal(vi.mocked(fetch).mock.calls.length,1);
});

it('requires a current verified progress read bound to the exact actor, site, plan and file without financial or media data',async()=>{
  const session=await access.getSession();
  const controller=new AbortController();
  const load=()=>readWebPlanProgress(context,session,()=>true,controller.signal);
  const document={elements:[element],calibrations:{'sheet:1':0.5},billed:{}};
  const reply={org,actor:'alice',site:'site',plan:'sheet',sourceRef,document};
  const transport=vi.fn(async(url:string,init:RequestInit)=>{
    assert.equal(url,'/api/plan-command/read-progress');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.equal(init.credentials,'omit');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture');
    assert.deepEqual(JSON.parse(String(init.body)),{plan:'sheet',sourceRef});
    return Response.json(reply);
  });
  vi.stubGlobal('fetch',transport);
  assert.deepEqual(await load(),document);
  await assert.rejects(readWebPlanProgress(context,null,()=>true,controller.signal));
  await assert.rejects(readWebPlanProgress(context,session,()=>false,controller.signal));
  assert.equal(transport.mock.calls.length,1);
  const invalid=[
    {actor:'bob'},{site:'other'},{org:'other'},{plan:'other'},{sourceRef:'other'},{fallback:true},
    {document:{...document,billed:{'sheet:1':5}}},{document:{...document,history:[]}},
    ...[{price:0},{price:10},{docId:'other'},{note:'https://files.invalid'},{blockers:[{id:'b'}]}]
      .map(extra=>({document:{...document,elements:[{...element,...extra}]}})),
  ];
  for(const change of invalid){
    transport.mockResolvedValueOnce(Response.json({...reply,...change}));
    await assert.rejects(load());
  }
  transport.mockImplementationOnce(async()=>{controller.abort();return Response.json(reply);});
  await assert.rejects(load());
  assert.equal(transport.mock.calls.length,invalid.length+2);
});

const ownComment = {id:'c',authorId:'alice',author:'A',content:' Avant '};
const confirmed = {id:'r',organization_id:org,chantier_id:'site',plan_id:'sheet',version:3,comments:[ownComment]};
const commentAccess = {...fullAccess,role:'conducteur',commentReserve:()=>confirmed};
const add = {action:'add',id:operation,content:'Nouveau'};
const edit = {action:'edit',id:'c',content:'Après',previousContent:' Avant '};
const remove = {action:'delete',id:'c'};
const commentPayload = (comment:unknown)=>({...scope,baseVersion:3,patch:{comment}});
const source = readFileSync('vercel-app/app/web/page.tsx','utf8');
const handlerSource = transpileModule(source.slice(source.indexOf('  async function saveReserveComment('),
  source.indexOf('  async function fillMissingReserveDescriptions(')),{compilerOptions:{target:ScriptTarget.ES2022}}).outputText;
function commentScreen(overrides:Record<string,unknown>={}) {
  const enqueue=vi.fn(),flush=vi.fn();
  const save = runInNewContext(handlerSource+'\nsaveReserveComment',{
    profile:{role:'conducteur',organization_id:org},authUser:{id:'alice'},authUserIdRef:{current:'alice'},
    actionOwner:'test',statusOwner:{current:'test'},webPlanWriteScope,queueWebPlanWrite,canWritePlanComment,
    planCommentMatches,planReserveScope:()=>({organization_id:org,chantier_id:'site',plan:'sheet'}),
    workspaceSnapshotRef:{current:{data:{reserves:[confirmed]}}},outboxOwner:owner,outbox:{enqueue,flush},
    crypto:{randomUUID:()=>operation},canCreate:()=>true,canEdit:()=>true,canUseReserveTunnel:()=>true,
    navigator:{onLine:false},setNotice:vi.fn(),setError:vi.fn(),userLabel:()=> 'A',nowISO:()=> 'client-date',
    ...overrides,
  });
  return {save,enqueue,flush};
}

it('queues each pilot comment alone and posts the exact edit contract without a client author or clock',async()=>{
  for (const comment of [add,edit,remove]) {
    const {save,enqueue}=commentScreen();
    const content = 'content' in comment ? ' '+comment.content+' ' : undefined;
    assert.equal(await save(confirmed,comment.action,content,comment===add?undefined:ownComment),true);
    assert.equal(enqueue.mock.calls.length,0);
    const [op]=await listWorkspaceOperations(owner);
    assert.equal(op.kind,'reserve_edit');
    assert.deepEqual(op.payload,commentPayload(comment));
    assert.deepEqual(await listWebOperations(owner),[]);
    const send=vi.fn(async(url:string,options:RequestInit)=>{
      assert.equal(url,'/api/plan-command/edit');
      assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
      assert.deepEqual(JSON.parse(String(options.body)),{reserve:'r',operation,baseVersion:3,patch:{comment}});
      return Response.json(ack);
    });
    vi.stubGlobal('fetch',send);
    assert.equal(await sendWebPlanStatus(op,commentAccess),'published');
    assert.equal(send.mock.calls.length,1);
    assert.deepEqual(await listWorkspaceOperations(owner),[]);
  }
});

it('rejects mixed patches, client authors, invalid IDs and untrimmed or oversized edits before queueing',async()=>{
  for (const bad of [null,{}, {...add,id:'other'}, {...add,authorId:'alice'}, {...add,createdAt:'x'},
    {...add,content:''}, {...add,content:' x '}, {...add,content:'x'.repeat(501)}, {...add,content:'a\0b'},
    {...edit,previousContent:''}, {...edit,previousContent:'x'.repeat(501)}, {...edit,editedAt:'x'},
    {...remove,content:'x'}, {...remove,action:'other'},
    ...['','has spaces','id\u0001','i\u0081d','a'.repeat(129)].map(id=>({...remove,id}))]) {
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',commentPayload(bad)));
  }
  for(const payload of [{...commentPayload(edit),patch:{comment:edit,history}},
    {...commentPayload(edit),event:{}},{...commentPayload(remove),baseVersion:0},
    {...commentPayload(remove),patch:{title:'other',comment:remove}}])
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',payload));
  await assert.rejects(queueWebPlanWrite(owner,'reserve_status',{...payload,patch:{comment:add}}));
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('allows boundary lengths and preserves the exact previous text, including whitespace',async()=>{
  const text=' '.repeat(500);
  const target={...ownComment,id:'x'.repeat(128),content:text};
  const op=commentPayload({...edit,id:target.id,previousContent:text,content:'é'.repeat(500)});
  assert.equal(planCommentMatches('alice',{...confirmed,comments:[target]},op),true);
  await queueWebPlanWrite(owner,'reserve_edit',op);
  assert.deepEqual((await listWorkspaceOperations(owner))[0].payload,op);
});

it('rejects a matching display name, missing rights, unsupported roles, changed versions and stale comments in the form',async()=>{
  for (const target of [{...ownComment,authorId:undefined},{...ownComment,authorId:'bob'}])
    for(const action of ['edit','delete'])
      assert.equal(await commentScreen().save(confirmed,action,'new',target),false);
  for (const override of [{canEdit:()=>false},{canCreate:()=>false},
    {profile:{role:'sous_traitant',organization_id:org}},{profile:{role:'observateur',organization_id:org}}])
    assert.equal(await commentScreen(override).save(confirmed,'add','new'),false);
  assert.equal(await commentScreen().save({...confirmed,version:2},'add','new'),false);
  assert.equal(await commentScreen().save(confirmed,'edit','new',{...ownComment,content:'Avant'}),false);
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
});

it('rechecks the actor, active reserve, role and both rights before sending a queued comment',async()=>{
  for (const changed of [{role:'sous_traitant'},{role:'observateur'},{role:'super_admin'},{canCreate:false},{canEdit:false},
    {commentReserve:()=>null}, ...[{version:4},{deleted_at:'gone'},{plan_id:'other'},{chantier_id:'other'},
      {comments:[]},{comments:[ownComment,ownComment]},{comments:[{...ownComment,authorId:undefined}]},
      {comments:[{...ownComment,authorId:'bob'}]},{comments:[{...ownComment,content:'Avant'}]}]
      .map(row=>({commentReserve:()=>({...confirmed,...row})}))]) {
    await queueWebPlanWrite(owner,'reserve_edit',commentPayload(edit));
    const [op]=await listWorkspaceOperations(owner);
    assert.equal(await sendWebPlanStatus(op,{...commentAccess,...changed}),'refused');
    const [held]=await listWorkspaceOperations(owner);
    assert.equal(held.planStatus,'denied');
    assert.equal(await transitionPlanStatus(held,'discard'),true);
  }
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('waits for hydrated lists, blocks a switched account and rechecks authorship after obtaining the claim',async()=>{
  await queueWebPlanWrite(owner,'reserve_edit',commentPayload(remove));
  const [op]=await listWorkspaceOperations(owner);
  assert.equal(await sendWebPlanStatus(op,{...commentAccess,commentReserve:()=>undefined}),'unavailable');
  assert.equal(await sendWebPlanStatus(op,{...commentAccess,getSession:async()=>({access_token:'test',user:{id:'bob'}})}),'unavailable');
  assert.equal((await listWorkspaceOperations(owner))[0].planStatus,'queued');
  let checks=0;
  assert.equal(await sendWebPlanStatus(op,{...commentAccess,commentReserve:()=>++checks===1?confirmed:null}),'refused');
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('retains the historical comment queue outside the pilot and never upgrades its existing entries',async()=>{
  const other='outside';
  const {save,enqueue}=commentScreen({profile:{role:'sous_traitant',organization_id:other},canEdit:()=>false,canCreate:()=>false});
  assert.equal(await save({...confirmed,organization_id:other},'add',' Texte '),true);
  assert.deepEqual(JSON.parse(JSON.stringify(enqueue.mock.calls[0])),['reserve_comment',{
    id:operation,reserveId:'r',organization_id:other,
    change:{action:'add',comment:{id:operation,content:'Texte',author:'A',authorId:'alice',createdAt:'client-date'}},
  }]);
  assert.equal(holdLegacyPlanWrite(org,{key:'old',owner,kind:'reserve_comment',payload:scope,createdAt:1}),true);
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
});

const liftSource = transpileModule(source.slice(source.indexOf('  async function queueStaffLift('),
  source.indexOf('  async function enqueueReserveWorkflow(')) +
  source.slice(source.indexOf('  async function rejectReserveVerificationWeb('),source.indexOf('  async function moveReservePinWeb(')),
  {compilerOptions:{target:ScriptTarget.ES2022}}).outputText;
function liftScreen(row:Record<string,unknown>,overrides:Record<string,unknown>={}) {
  const legacy=vi.fn(),error=vi.fn(),status=vi.fn();
  const handlers=runInNewContext(liftSource+'\n({requestReserveLiftWeb,rejectReserveVerificationWeb})',{
    profile:{role:'conducteur',organization_id:org},authUser:{id:'alice'},authUserIdRef:{current:'alice'},
    actionOwner:'test',statusOwner:{current:'test'},webPlanWriteScope,queueWebPlanWrite,canWritePlanComment,
    planCommentMatches,planReserveScope:()=>({organization_id:org,chantier_id:'site',plan:'sheet'}),
    workspaceSnapshotRef:{current:{data:{reserves:[row]}}},outboxOwner:owner,outbox:{changeReserveEdit:legacy},
    crypto:{randomUUID:()=>operation},canCreate:()=>true,canEdit:()=>true,canUseReserveTunnel:()=>true,
    navigator:{onLine:false},setNotice:vi.fn(),setError:error,askTextDialog:async()=> '  Motif  ',
    enqueueReserveWorkflow:legacy,updateReserveStatus:status,...overrides,
  });
  return {legacy,error,status,...handlers};
}

const assignedRow={id:'r',organization_id:org,chantier_id:'site',version:3,status:'waiting',assigned_lift_eligible:true};
const assignedAccess={...access,role:'sous_traitant',companyId:'firm-1',canEdit:false,canEditOwn:true,assignedReserve:()=>assignedRow};
const assignedPayload={id:operation,organization_id:org,chantier_id:'site',companyId:'firm-1',
  reserveId:'r',baseVersion:3,fromStatus:'waiting',reason:'Motif'};

it('queues the approved text-only assignment and posts it once without a plan, company, status target or SQL fallback',async()=>{
  const screen=liftScreen(assignedRow,{
    assignedLiftMatches,profile:{id:'alice',role:'sous_traitant',organization_id:org,company_id:'firm-1'},
    planListLease:{isCurrent:()=>true,signal:{aborted:false}},planWatcher:{current:{}},
    supportOrg:false,visibleLists:{delegates:()=>true},resolveWebPermissions:()=>({canEditOwn:true}),
    canEdit:()=>false,canCreate:()=>false,
  });
  const send=(change={},file:unknown=null)=>screen.requestReserveLiftWeb({...assignedRow,...change},{comment:'  Motif  ',file});
  await assert.rejects(send());
  vi.stubEnv('NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS','assigned-text-v1');
  await assert.rejects(send({},{}));
  for(const delta of [{version:1},{plan_id:'p'},{assigned_lift_eligible:false},{deleted_at:'old'},{archived_at:'old'}])
    await assert.rejects(send(delta));
  for(const delta of [{reason:''},{reason:'x'.repeat(482)},{plan:'p'},{status:'verification'},{photos:[]},{baseVersion:0}])
    await assert.rejects(queueWebPlanWrite(owner,'reserve_assigned_lift',{...assignedPayload,...delta}));
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
  await send();
  const [op]=await listWorkspaceOperations(owner);
  assert.deepEqual(op.payload,assignedPayload);
  assert.equal(touchesReserveStatus(op),true);
  assert.equal(screen.status.mock.calls.length,0);
  assert.equal(screen.legacy.mock.calls.length,0);
  assert.equal(await sendWebPlanStatus(op,{...assignedAccess,assignedReserve:()=>undefined}),'unavailable');
  const post=vi.fn(async (url:string,options:RequestInit)=>{
    assert.equal(url,'/api/plan-command/assigned-lift');
    assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
    assert.deepEqual(JSON.parse(String(options.body)),{operation,reserve:'r',baseVersion:3,fromStatus:'waiting',reason:'Motif'});
    return Response.json({...ack,result:{...ack.result,version:5}});
  });
  vi.stubGlobal('fetch',post);
  assert.equal(await sendWebPlanStatus(op,assignedAccess),'published');
  assert.equal(await sendWebPlanStatus(op,assignedAccess),'held');
  assert.equal(post.mock.calls.length,1);
});

it('holds revoked, reassigned, stale or uncertain assignment-only lift requests without replay',async()=>{
  vi.stubEnv('NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS','assigned-text-v1');
  for (const delta of [{role:'conducteur'},{canEditOwn:false},{companyId:'other'},{assignedReserve:()=>null},
    {assignedReserve:()=>({...assignedRow,version:4})},{assignedReserve:()=>({...assignedRow,assigned_lift_eligible:false})}]){
    await queueWebPlanWrite(owner,'reserve_assigned_lift',assignedPayload);
    const [op]=await listWorkspaceOperations(owner);
    assert.equal(await sendWebPlanStatus(op,{...assignedAccess,...delta}),'refused');
    const [denied]=await listWorkspaceOperations(owner);
    assert.equal(await transitionPlanStatus(denied,'discard'),true);
  }
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
  await queueWebPlanWrite(owner,'reserve_assigned_lift',assignedPayload);
  const [op]=await listWorkspaceOperations(owner);
  // The generic fixture acknowledges version +1, not the required +2.
  assert.equal(await sendWebPlanStatus(op,assignedAccess),'held');
  assert.equal(await sendWebPlanStatus(op,assignedAccess),'held');
  assert.equal(vi.mocked(fetch).mock.calls.length,1);
});

it.each(['request','reject'])('posts one staff lift %s through the existing claimed D1 edit lane',async action=>{
  const fromStatus=action==='request'?'waiting':'verification';
  const row={...confirmed,status:fromStatus};
  const screen=liftScreen(row);
  if(action==='request')await screen.requestReserveLiftWeb(row,{comment:'  Motif  ',file:null});
  else await screen.rejectReserveVerificationWeb(row);
  const [op]=await listWorkspaceOperations(owner);
  const patch={lift:{action,fromStatus,plan:'sheet',reason:'Motif'}};
  assert.deepEqual(op.payload,{...scope,baseVersion:3,patch});
  assert.equal(touchesReserveStatus(op),true);
  assert.equal(screen.legacy.mock.calls.length,0);
  assert.equal(screen.status.mock.calls.length,0);
  const send=vi.fn(async (url:string,options:RequestInit)=>{
    assert.equal(url,'/api/plan-command/edit');
    assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
    assert.deepEqual(JSON.parse(String(options.body)),{reserve:'r',operation,baseVersion:3,patch});
    return Response.json({...ack,result:{...ack.result,version:5}});
  });
  vi.stubGlobal('fetch',send);
  const current={...commentAccess,commentReserve:()=>row};
  assert.equal(await sendWebPlanStatus(op,current),'published');
  assert.equal(await sendWebPlanStatus(op,current),'held');
  assert.equal(send.mock.calls.length,1);
});

it('does not silently drop a photo or split a failed versioned lift into two writes',async()=>{
  const row={...confirmed,status:'open'};
  const screen=liftScreen(row);
  await assert.rejects(screen.requestReserveLiftWeb(row,{comment:'Test',file:{}}));
  await assert.rejects(screen.requestReserveLiftWeb({...row,version:1},{comment:'Test',file:null}));
  await assert.rejects(screen.requestReserveLiftWeb(row,{comment:'x'.repeat(500),file:null}));
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
  assert.equal(screen.legacy.mock.calls.length,0);
  assert.equal(screen.status.mock.calls.length,0);
  const lift={action:'request',fromStatus:'open',plan:'sheet',reason:'Note'};
  for(const patch of [{lift,comment:add},{lift,photos:[]},{lift,history:[]},{lift:{...lift,actor:'alice'}},
    {lift:{...lift,plan:'other'}},{lift:{...lift,fromStatus:'closed'}},{lift:{...lift,action:'approve'}}])
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch}));
  for(const changed of [{role:'sous_traitant'},{canEdit:false},{canCreate:false},
    ...[{version:4},{status:'waiting'},{archived_at:'date'},{history:[{id:operation}]}]
      .map(change=>({commentReserve:()=>({...row,...change})}))]){
    await queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch:{lift}});
    const [op]=await listWorkspaceOperations(owner);
    assert.equal(await sendWebPlanStatus(op,{...commentAccess,commentReserve:()=>row,...changed}),'refused');
    const [held]=await listWorkspaceOperations(owner);
    assert.equal(held.planStatus,'denied');
    assert.equal(await transitionPlanStatus(held,'discard'),true);
  }
  assert.equal(vi.mocked(fetch).mock.calls.length,0);
});

it('keeps queued OPR, photo and lot deletes without a proven link snapshot out of SQL in pilot mode',()=>{
  for (const table of ['oprs','photos','lots']){
    const row:WebQueuedOperation={key:'held',owner,kind:'field_write',createdAt:1,
      payload:{table,writes:[{action:'delete',id:'item',before:{status:'draft'}}]}};
    assert.equal(holdLegacyPlanWrite(org,row),true);
    assert.equal(holdLegacyPlanWrite('other',row),false);
    assert.equal(holdLegacyPlanWrite('other',{...row,payload:{...row.payload,organization_id:org}}),true);
  }
});

it('preserves all selected location and lot identifiers through a claimed web creation without projecting attachments',async()=>{
  const refs={building_id:'block-a',level_id:'second',lot_id:'trade'};
  const row={...fields,...refs,comments:[],visite_id:null,photos:null,closed_at:null,closed_by:null,
    id:scope.reserveId,plan_id:scope.plan,organization_id:org,chantier_id:scope.chantier_id};
  const form=planCreateFields(row,0);
  assert.deepEqual(form,{...fields,...refs});
  await queueWebPlanWrite(owner,'create_reserve',{...scope,fields:form});
  const [op]=await listWorkspaceOperations(owner);
  const post=vi.fn(async(url:string,options:RequestInit)=>{
    assert.equal(url,'/api/plan-command/create');
    assert.equal(db.committed().get(op.key)?.planStatus,'uncertain');
    assert.deepEqual(JSON.parse(String(options.body)),{operation,reserve:scope.reserveId,plan:scope.plan,fields:form});
    return Response.json({result:{status:'ok',reserve_id:scope.reserveId,version:1,plan_number:21},refresh:'published'});
  });
  vi.stubGlobal('fetch',post);
  assert.equal(await sendWebPlanStatus(op,fullAccess),'published');
  assert.equal(await sendWebPlanStatus(op,fullAccess),'held');
  assert.equal(post.mock.calls.length,1);
  for(const change of [{visite_id:'visit'},{photos:[{}]},{comments:[{}]},{photo_uri:'local'},
    {enterprise_signature:'x'},{level_id:'*'},{building_id:null},{lot_id:' lot'},{linked_task_id:'task'}])
    assert.throws(()=>planCreateFields({...row,...change},0));
  for(const invalid of [{...form,lot_id:'*'},{...form,building_id:null},{...form,level_id:1}])
    await assert.rejects(queueWebPlanWrite(owner,'create_reserve',{...scope,fields:invalid}));
  for(const [key,value] of Object.entries(refs))
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:1,patch:{[key]:value}}));
  assert.deepEqual(await listWorkspaceOperations(owner),[]);
});

it('claims a complete plan-bound web relink and rejects partial edits before enqueue',async()=>{
  const form={plan_id:scope.plan,building:'Block',building_id:'b',level:'2',level_id:'floor',lot_id:null};
  const move=planEditFields({building_id:'b',level_id:'floor',lot_id:null,zone:'West'},form);
  const relink={plan:scope.plan,building:'Block',building_id:'b',level:'2',level_id:'floor',lot_id:null};
  assert.deepEqual(move,{relink,zone:'West'});
  assert.throws(()=>planEditFields({building_id:'b'},{...form,level_id:null}));
  for(const patch of [{relink},{relink,level:'Wrong',history},{relink:{...relink,plan:'other'},history},
      {relink:{plan:scope.plan,lot_id:'*'},history},{relink:{...relink,company:'Other'},history}])
    await assert.rejects(queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch}));
  await queueWebPlanWrite(owner,'reserve_edit',{...scope,baseVersion:3,patch:{...move,history}});
  const [op]=await listWorkspaceOperations(owner);
  assert.equal(await sendWebPlanStatus(op,fullAccess),'published');
  const calls=vi.mocked(fetch).mock.calls;
  assert.equal(calls.length,1);
  assert.deepEqual(JSON.parse(String(calls[0][1]?.body)),{operation,reserve:scope.reserveId,baseVersion:3,patch:{...move,history}});
  assert.equal(await sendWebPlanStatus(op,fullAccess),'held');
});
