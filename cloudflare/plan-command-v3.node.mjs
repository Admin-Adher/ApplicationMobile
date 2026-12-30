import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {createPlanCommandHandler} from './plan-command-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {syncCapacityD1} from './plan-d1-capacity-v3.mjs';
import {fixture,org,site,actor,scope,token,plan,create,edit,status,at} from './plan-d1-fixture.mjs';

const secret='42'.repeat(32);
const digest=x=>createHash('sha256').update(x).digest('hex');
const base='/private/plan-v3/';
const fresh=x=>({...x,operation:randomUUID()});
async function setup(t,beforeImport) {
  const x=await fixture(t,beforeImport);
  const options={...x.opts,commandSecret:secret,readerSecret:'17'.repeat(32),syncSecret:'18'.repeat(32)};
  const handler=createPlanCommandHandler(options);
  const sourceRef=x.list('site_plans')[0][2].uri;
  const inputs={
    create:fresh(create),edit:fresh(edit),status:fresh(status),
    delete:fresh({reserve:create.reserve,baseVersion:3,deletedAt:at}),
    annotate:fresh({plan,added:[{id:'one',text:'Annoté'}],removed:[]}),
    progress:fresh({plan,sourceRef,changes:[{target:'calibrations',key:plan+':1',before:null,after:0.03}]}),
  };
  function send(name,{input=inputs[name],extra={},headers={},method='POST',offset=0,key=secret,
    signedPath=base+name,raw=x=>x,signal}={}) {
    const body=raw(JSON.stringify({...scope,actor,client:'android',protocol:'2',build:'1375',
      credential:digest(token),input,...extra}));
    const time=String(Date.now()+offset),nonce=randomUUID().replaceAll('-','');
    const sig=createHmac('sha256',key).update(['POST',signedPath,time,nonce,digest(body)].join('\n')).digest('hex');
    return handler(new Request('https://private.invalid'+base+name,{method,signal,body,headers:{
      'content-type':'application/json',authorization:'Bearer '+token,'x-bt-time':time,'x-bt-nonce':nonce,
      'x-bt-sig':sig,...headers}}));
  }
  async function ack(name,options={}) {
    const response=await send(name,options);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    const result=await response.json();
    assert.deepEqual(Object.keys(result).sort(),['actor','operation','refresh','result']);
    assert.equal(result.actor,actor);
    assert.equal(result.operation,(options.input??inputs[name]).operation);
    assert.ok(['published','pending'].includes(result.refresh));
    return result;
  }
  async function deny(name,options,code=403) {
    const response=await send(name,options);
    assert.equal(response.status,code,name);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(await response.text(),'');
  }
  return {...x,options,send,deny,ack,inputs};
}

test('six named commands reach real D1 journals, return minimal receipts and refresh both lists',async t=>{
  const {ack,list,open,inputs}=await setup(t);
  const expected={status:'ok',reserve_id:create.reserve};
  const created=await ack('create');
  assert.equal(created.refresh,'published');
  assert.deepEqual(created.result,{...expected,version:1,plan_number:21});
  assert.deepEqual(await ack('create'),created);
  assert.deepEqual((await ack('edit')).result,{...expected,version:2});
  assert.equal((await open()).visible.pins[0].plan_x,40);
  assert.deepEqual((await ack('edit',{input:fresh(inputs.edit)})).result,
    {status:'version_conflict',reserve_id:create.reserve,current_version:2});
  assert.deepEqual((await ack('status',{extra:{client:'web',build:null}})).result,{...expected,version:3});
  assert.equal(list('reserves')[0][2].status,'closed');
  assert.deepEqual((await ack('annotate',{extra:{client:'ios',build:null}})).result,{status:'ok'});
  assert.deepEqual((await ack('annotate')).result,{status:'ok'});
  assert.deepEqual(list('site_plans')[0][2].annotations,inputs.annotate.added);
  assert.deepEqual((await ack('progress')).result,{status:'ok',replayed:false});
  assert.deepEqual((await ack('progress')).result,{status:'ok',replayed:true});
  assert.deepEqual((await ack('delete')).result,{...expected,version:4});
  assert.deepEqual((await open()).visible.pins,[]);
  assert.equal(list('reserves')[0][2].deleted_by,actor);
});

test('same operation cannot be reused under a different plan command or change payload',async t=>{
  const {ack,inputs,list}=await setup(t);
  await ack('create');
  const op=inputs.create.operation;
  assert.equal((await ack('edit',{input:{...inputs.edit,operation:op}})).result.status,'duplicate_operation_mismatch');
  await ack('annotate');
  const different={...inputs.annotate,added:[{id:'another'}]};
  assert.deepEqual((await ack('annotate',{input:different})).result,{status:'invalid_or_stale'});
  const wrongKind={...inputs.progress,operation:inputs.annotate.operation};
  assert.deepEqual((await ack('progress',{input:wrongKind})).result,{status:'invalid_or_stale'});
  assert.deepEqual(list('site_plans')[0][2].annotations,inputs.annotate.added);
});

test('signed D1 creation and edit preserve one verified history entry each, with atomic replay and conflict checks',async t=>{
  const {inputs,deny,ack,list,sql}=await setup(t);
  const first={id:'h0',author:'Reader',action:'Réserve créée',createdAt:at};
  const later={...first,id:'edit-102',action:'Modifiée depuis le web',oldValue:'Test',newValue:'Changed'};
  const make=h=>({...inputs.create,fields:{...inputs.create.fields,history:[h]}});
  const change=h=>({...inputs.edit,patch:{title:'Changed',history:[h]}});
  const before=sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n;
  await deny('create',{input:make({...first,author:'Another user'})},503);
  await deny('create',{input:make({...first,actor_id:randomUUID()})});
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n,before);
  for(let i=0;i<2;i++) assert.equal((await ack('create',{input:make(first)})).result.version,1);
  assert.deepEqual(list('reserves')[0][2].history,[first]);
  await deny('edit',{input:change({...later,author:'Another user'})},503);
  const repeated=fresh(change({...later,id:'h0'}));
  assert.equal((await ack('edit',{input:repeated})).result.status,'duplicate_operation_mismatch');
  assert.deepEqual(list('reserves')[0][2].history,[first]);
  for(let i=0;i<2;i++) assert.equal((await ack('edit',{input:change(later)})).result.version,2);
  assert.equal((await ack('edit',{input:change({...later,action:'Retouched'})})).result.status,
    'duplicate_operation_mismatch');
  assert.deepEqual(list('reserves')[0][2].history,[first,later]);
  assert.equal(list('reserves')[0][2].title,'Changed');
});

test('disabled modes, key reuse and all endpoints outside the closed six-route map are rejected',async t=>{
  const {options,deny,inputs}=await setup(t);
  for(const pilot of [{dataStore:'postgres'},{dataStore:undefined},{enabled:1},{syncLists:false}])
    assert.throws(()=>createPlanCommandHandler({...options,pilot:{...options.pilot,...pilot}}),/DISABLED/);
  for(const commandSecret of ['',options.syncSecret,options.readerSecret,'AA'.repeat(32)])
    assert.throws(()=>createPlanCommandHandler({...options,commandSecret}),/DISABLED/);
  for(const name of ['publish','rebuild','import','revokeMembership','updateMembership','constructor',
    '__proto__','applyProgress','changeReserveStatus','edit/','CREATE','create?site=other','create#fragment'])
    await deny(name,{input:inputs.create});
});

test('every signed route binds path, credential, actor, client gates, exact fields and UUID operation',async t=>{
  const {deny,inputs,open,sql}=await setup(t);
  const before=sql.prepare("SELECT count(*) n FROM bt_plan_writers").get().n;
  for(const [name,input] of Object.entries(inputs)) {
    await deny(name,{signedPath:base+(name==='status'?'create':'status')});
    await deny(name,{key:'32'.repeat(32)});
    await deny(name,{extra:{credential:digest(token+'other')}});
    await deny(name,{extra:{actor:randomUUID()}});
    await deny(name,{extra:{site:'another'}});
    await deny(name,{extra:{nonce:randomUUID()}});
    await deny(name,{extra:{client:'web'}},426);
    await deny(name,{extra:{build:'0'}},426);
    await deny(name,{extra:{protocol:'0'}});
    for(const override of [{org},{site},{actor},{permissions:{}},{requestHash:digest('x')},
      {operation:'not-an-id'},{operation:[randomUUID()]},{operation:undefined}])
      await deny(name,{input:{...input,...override}});
  }
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_plan_writers").get().n,before);
  assert.deepEqual((await open()).visible.pins,[]);
});

test('duplicate JSON keys, malformed bodies, compressed data and field-level overrides cannot enter D1',async t=>{
  const {deny,inputs}=await setup(t);
  for(const options of [
    {method:'PUT'},{offset:-21000},{offset:25000},{signal:AbortSignal.abort()},
    {raw:x=>x+' '},{raw:()=>'{missing'},{raw:x=>'\ufeff'+x},
    {raw:x=>x.replace('{','{"actor":"duplicate",')},
    {headers:{'content-type':'text/plain'}},{headers:{'content-encoding':'gzip'}},
    {headers:{'content-length':'70001'}},{headers:{'content-length':'10'}},
    {headers:{authorization:'Bearer '+token+'x'}},
  ]) await deny('create',options);
  const forged={
    create:{fields:{...create.fields,organization_id:org}},
    edit:{patch:{deleted_by:actor}},delete:{deletedAt:'not a date'},
    status:{event:{...status.event,actor_id:randomUUID()}},
    progress:{changes:[{...inputs.progress.changes[0],org}]},
    annotate:{added:[{id:''}]},
  };
  for(const [name,changes] of Object.entries(forged))
    await deny(name,{input:{...inputs[name],...changes}});
  await deny('annotate',{input:{...inputs.annotate,added:[{id:'one',another:[{site}]}]}});
  await deny('edit',{input:{...inputs.edit,baseVersion:0}});
  await deny('delete',{input:{...inputs.delete,baseVersion:0}});
});

test('limits count compact UTF-8 bytes separately from the private envelope; combined additions stay publishable',async t=>{
  const {deny,ack,inputs,list,open}=await setup(t);
  const note=text=>fresh({plan,added:[{id:'first',text}],removed:[]});
  const free=65536-Buffer.byteLength(JSON.stringify(note('')));
  const exact='é'.repeat(Math.floor(free/2))+'x'.repeat(free%2);
  assert.equal(Buffer.byteLength(JSON.stringify(note(exact))),65536);
  await deny('annotate',{input:note(exact+'!')});
  assert.deepEqual((await ack('annotate',{input:note(exact)})).result,{status:'ok'});
  const extra=fresh({plan,added:[{id:'second',text:'a'.repeat(40000)}],removed:[]});
  const refusal=await ack('annotate',{input:extra});
  assert.deepEqual(refusal.result,{status:'invalid_or_stale'});
  assert.equal(refusal.refresh,'published');
  assert.deepEqual(list('site_plans')[0][2].annotations,note(exact).added);
  const fields={...inputs.create.fields,description:'a'.repeat(60000)};
  await ack('create',{input:{...inputs.create,fields}});
  const long=fresh({reserve:create.reserve,baseVersion:1,patch:{description:'é'.repeat(33000)}});
  await deny('edit',{input:long});
  await deny('progress',{input:{...inputs.progress,changes:[{...inputs.progress.changes[0],after:'x'.repeat(1000000)}]}});
  assert.equal((await open()).visible.pins.length,1);
});

test('authorization revocation, expired proof and asset failure never expose partial receipts or permit a second write',async t=>{
  const {flags,deny,ack,open}=await setup(t);
  flags.role.permissions.canCreate=false;
  await deny('create',{},503);
  await deny('annotate',{},503);
  flags.role.permissions.canCreate=true;
  flags.live=false;
  await deny('progress',{},503);
  flags.live=true;flags.fenced=false;
  await deny('create',{},503);
  flags.fenced=true;flags.assets=false;
  const accepted=await ack('create');
  assert.equal(accepted.refresh,'pending');
  assert.equal(accepted.result.status,'ok');
  assert.equal(await open(),null);
  await deny('create',{});
});

test('the locked capacity callback checks total rows, per-plan pins, cold bytes and page fragmentation',async t=>{
  const {opts,sql}=await setup(t);
  const writer=createPlanCoordinator({db:opts.db,source:{d1Baseline:opts.pilot.baseline,legacyWritersFenced:async()=>true,
    describeSite:async()=>{throw Error('unused');}}});
  const row={id:'a',organization_id:org,chantier_id:site,plan_id:plan,created_at:at};
  const rows=(n,width=0)=>Array.from({length:n},(_,i)=>({...row,id:'x'+i,body:'a'.repeat(width)}));
  await writer.mutateSite(scope,async c=>{
    const check=syncCapacityD1(opts.db,c,opts.pilot.baseline);
    assert.equal(await check('reserves',row,async()=>rows(499)),true);
    assert.equal(await check('reserves',row,async()=>rows(500)),false);
    assert.equal(await check('site_plans',row,async()=>[row,...rows(2000)]),false);
    assert.equal(await check('site_plans',row,async()=>[row,...rows(60,75000)]),false);
    assert.equal(await check('site_plans',row,async()=>[row,...rows(65,51000)]),false);
    assert.equal(await check('site_plans',row,async()=>[row,...rows(55,51000)]),true);
    await assert.rejects(syncCapacityD1(opts.db,{...c,nonce:'0'.repeat(32)},opts.pilot.baseline)
      ('site_plans',row,async()=>[row]),/FENCE/);
    return {committed:true,nonce:c.nonce,value:true};
  });
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE status='uncertain'").get().n,0);
});

test('progress read brackets the document with a live account and exact active generation',async t=>{
  const {send,deny,ack,inputs,flags,sql}=await setup(t);
  const input={plan,sourceRef:inputs.progress.sourceRef};
  const get=async()=>{
    const r=await send('read-progress',{input});
    assert.equal(r.status,200);
    return r.json();
  };
  assert.deepEqual(await get(),{...scope,actor,...input,document:{elements:[],calibrations:{},billed:{}}});
  await ack('progress');
  const before=sql.prepare('select count(*) n from bt_plan_writers').get();
  assert.equal((await get()).document.calibrations[plan+':1'],0.03);
  await deny('read-progress',{input:{...input,actor}});
  for(const change of [{target:'billed',key:plan+':1',before:null,after:1},
    {target:'elements',key:'id',before:{price:50},after:{price:10}},
    {target:'elements',key:'id',before:null,after:{blockers:[{}]}}])
    await deny('progress',{input:{...inputs.progress,changes:[change]}});
  await deny('read-progress',{input:{...input,sourceRef:'other'}},503);
  flags.role.role_version++;
  await deny('read-progress',{input},503);
  flags.role.role_version--;
  flags.live=false;
  await deny('read-progress',{input},503);
  flags.live=true;
  sql.exec("update bt_generations set state='blocked' where state='active'");
  await deny('read-progress',{input});
  assert.deepEqual(sql.prepare('select count(*) n from bt_plan_writers').get(),before);
});

test('signed D1 comment delivery on all clients is versioned, atomic, replayable and never edits the pin',async t=>{
  const {ack,list,open}=await setup(t);
  await ack('create');
  const row=()=>list('reserves')[0][2],before=list('reserves')[0][1],pins=(await open()).visible.pins;
  const id=randomUUID(),content='À contrôler';
  const make=(baseVersion,comment,operation=randomUUID())=>({reserve:create.reserve,operation,baseVersion,patch:{comment}});
  const send=async(input,client='android')=>(await ack('edit',{input,extra:client==='android'?{}:{client,build:null}})).result;
  const add=make(1,{action:'add',id,content},id);
  const created=await send(add,'web');
  assert.deepEqual(created,{status:'ok',reserve_id:create.reserve,version:2});
  assert.notEqual(before,list('reserves')[0][1]);
  const createdAt=row().comments[0].createdAt;
  assert.equal(new Date(createdAt).toISOString(),createdAt);
  assert.deepEqual(row().comments,[{id,author:'Reader',authorId:actor,content,createdAt}]);
  assert.deepEqual(row().history,[{id,author:'Reader',actorId:actor,action:'Commentaire ajouté',createdAt}]);
  assert.ok(!Object.hasOwn(row(),'comment'));
  assert.deepEqual(await send(add),created);
  assert.equal((await send(make(1,{action:'add',id,content:'Different'},id))).status,'duplicate_operation_mismatch');
  const edit={action:'edit',id,content:'Contrôlé',previousContent:content};
  assert.equal((await send(make(1,edit))).status,'version_conflict');
  assert.equal((await send(make(2,{...edit,previousContent:'Stale'}))).status,'conflict');
  assert.equal((await send(make(2,edit),'ios')).version,3);
  assert.equal(row().comments[0].content,'Contrôlé');
  assert.ok(row().comments[0].editedAt);
  const del=make(3,{action:'delete',id});
  assert.equal((await send(del)).version,4);
  assert.deepEqual(await send(add),created);
  assert.deepEqual(row().comments,[]);
  assert.equal(row().version,4);
  assert.equal(row().history.length,1);
  assert.deepEqual((await open()).visible.pins,pins);
});

test('both current permissions are required for comments, no combined edits or client authors',async t=>{
  const {ack,deny,flags,sql,list}=await setup(t);
  await ack('create');
  const operation=randomUUID(),comment={id:operation,action:'add',content:'Note'};
  const input={operation,reserve:create.reserve,baseVersion:1,patch:{comment}};
  const writers=()=>sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n;
  const before=writers();
  for(const key of ['canCreate','canEdit']) {
    flags.role.permissions[key]=false;
    await deny('edit',{input},503);
    flags.role.permissions[key]=true;
  }
  for(const patch of [{comment,title:'changed'},{comment:{...comment,authorId:actor}},
    {comment:{...comment,id:randomUUID()}},{comments:[]},{comment:{action:'delete',id:operation,content:'x'}}])
    await deny('edit',{input:{...input,patch}});
  assert.equal(writers(),before);
  assert.deepEqual(list('reserves')[0][2].comments,[]);
});

test('signed staff lift request and refusal each seal one status, reason, comment and receipt',async t=>{
  const {ack,list,sql,open}=await setup(t);
  await ack('create');
  const row=()=>list('reserves')[0][2];
  const byKey=(kind,ref)=>sql.prepare('SELECT revision,body FROM bt_journal_log WHERE kind=? AND ref=?').get(kind,ref);
  for(const [action,fromStatus,target,reason,label,client] of [
    ['request','open','verification','Contrôle à faire','Demande de levée','android'],
    ['reject','verification','in_progress','Joint à reprendre','Levée refusée','ios'],
  ]) {
    const lift={action,plan,fromStatus,reason},prior=row();
    const input=fresh({reserve:create.reserve,baseVersion:prior.version,patch:{lift}});
    const extra=client==='ios'?{client,build:null}:{};
    const ack1=await ack('edit',{input,extra});
    assert.equal(ack1.refresh,'published');
    assert.deepEqual(ack1.result,{status:'ok',reserve_id:create.reserve,version:prior.version+2});
    const {operation}=input;
    const event=byKey('events',operation),receipt=byKey('receipts',operation);
    const e=JSON.parse(event.body),r=JSON.parse(receipt.body);
    assert.deepEqual(r.receipt,ack1.result);
    assert.equal(receipt.revision,event.revision);
    assert.equal(sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='reserves' AND revision=?")
      .get(event.revision).n,1);
    assert.deepEqual([e.operation_id,e.actor_id,e.actor_name,e.from_status,e.to_status,e.reason,e.request_hash],
      [operation,actor,'Reader',fromStatus,target,reason,r.requestHash]);
    assert.deepEqual(row(),{...prior,version:prior.version+2,status:target,
      comments:[...prior.comments,{id:operation,author:'Reader',authorId:actor,content:label+' — '+reason,createdAt:e.created_at}],
      history:[...prior.history,e.history_entry]});
    assert.equal(row().history.at(-1).actorId,actor);
    assert.equal((await open()).visible.pins[0].status,target);
    const committed=row();
    assert.deepEqual(await ack('edit',{input,extra}),ack1);
    assert.equal((await ack('edit',{input:{...input,patch:{lift:{...lift,reason:'Changed'}}}})).result.status,
      'duplicate_operation_mismatch');
    const stale=fresh(input),refused=await ack('edit',{input:stale});
    assert.deepEqual(refused.result,{status:'version_conflict',reserve_id:create.reserve,current_version:committed.version});
    assert.deepEqual(await ack('edit',{input:stale}),refused);
    assert.equal(byKey('events',stale.operation),undefined);
    assert.deepEqual(row(),committed);
  }
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='events'").get().n,2);
});

test('both staff permissions required before locking, mixed, unbound and forged lift fields rejected',async t=>{
  const {ack,deny,flags,sql,list}=await setup(t);
  await ack('create');
  const lift={action:'request',plan,fromStatus:'open',reason:'Ok'};
  const input=fresh({reserve:create.reserve,baseVersion:1,patch:{lift}});
  const writers=()=>sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n;
  const before=writers(),prior=list('reserves');
  for(const key of ['canCreate','canEdit']) {
    flags.role.permissions[key]=false;
    await deny('edit',{input},503);
    flags.role.permissions[key]=true;
  }
  for(const patch of [{lift,title:'change'},{lift,comment:{}},{lift,photos:[]},{lift,history:[]},
    ...[{actor_id:actor},{created_at:at},{to_status:'closed'},{reason:' x '},{reason:'x'.repeat(500)},
      {reason:''},{reason:'bad\0text'},{plan:null},{fromStatus:'closed'},{action:'reject'},{action:'approve'}]
      .map(fields=>({lift:{...lift,...fields}}))]) await deny('edit',{input:{...input,patch}});
  assert.equal(writers(),before);
  for(const fields of [{plan:'wrong'},{fromStatus:'waiting'},{action:'reject',fromStatus:'verification'}]){
    const result=await ack('edit',{input:fresh({...input,patch:{lift:{...lift,...fields}}})});
    assert.equal(result.result.status,'conflict');
  }
  assert.deepEqual(list('reserves'),prior);
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='events'").get().n,0);
});

function scopedReferences({inventory}){
  const sheets=inventory.sheets;
  sheets.site.buildings=[
    {id:'block-a',name:'A',levels:[{id:'one',name:'1'}]},
    {id:'block-b',name:'B',levels:[{id:'two',name:'2'}]},
  ];
  sheets.site.company_ids=['co'];
  sheets.companies=[{id:'co',organization_id:org,name:'Trades'},{id:'other',organization_id:org,name:'Other'}];
  sheets.lots=[
    {id:'trade',organization_id:org,chantier_id:site,company_id:'co'},
    {id:'general',organization_id:org,chantier_id:null,company_id:null},
    {id:'expired',organization_id:org,chantier_id:site,company_id:null,deleted_at:at},
    {id:'outside',organization_id:org,chantier_id:site,company_id:'other'},
  ];
  Object.assign(sheets.expected,{lots:4,companies:2,buildings:2,levels:2});
}
const linkedFields={building:'A',building_id:'block-a',level:'1',level_id:'one',lot_id:'trade',
  company:'Trades',companies:['Trades']};

test('a linked creation validates the sealed hierarchy and lot before allocating a version and number',async t=>{
  const {ack,deny,list,inputs,flags,sql}=await setup(t,scopedReferences);
  const fields={...inputs.create.fields,...linkedFields};
  const input={...inputs.create,fields};
  const count=kind=>sql.prepare('SELECT count(*) n FROM bt_journal_log WHERE kind=?').get(kind).n;
  const before=sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n;
  flags.role.permissions.canCreate=false;
  await deny('create',{input},503);
  flags.role.permissions.canCreate=true;
  for(const bad of [{building_id:''},{lot_id:'*'},{level_id:' forbidden'},{lot_id:null},
    {level_id:3},{visite_id:'visit'},{building_id:null},{version:1},{photos:[]},{level:' '}])
    await deny('create',{input:{...input,fields:{...fields,...bad}}});
  await deny('create',{input:{...input,baseVersion:1}});
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n,before);
  for(const patch of [{building_id:'missing'},{building:'B'},{level_id:'two',level:'2'},
    {level:'Stale label'},{lot_id:'missing'},{lot_id:'expired'},{company:'Other',companies:['Other']},
    {lot_id:'outside',company:'Other',companies:['Other']}]){
    const stale=fresh({...input,fields:{...fields,...patch}});
    const refusal=await ack('create',{input:stale});
    assert.equal(refusal.result.status,patch.lot_id==='outside'?'forbidden':'invalid_payload');
    assert.deepEqual(await ack('create',{input:stale}),refusal);
    assert.equal((await ack('create',{input:{...stale,fields}})).result.status,'duplicate_operation_mismatch');
  }
  assert.equal(count('assignments'),0);
  assert.equal(count('reserves'),0);
  const ok=await ack('create',{input});
  assert.deepEqual(ok.result,{status:'ok',reserve_id:input.reserve,version:1,plan_number:21});
  assert.deepEqual(await ack('create',{input,extra:{client:'web',build:null}}),ok);
  for(const patch of [{building_id:'block-b'},{level_id:'two'},{lot_id:'general'}])
    assert.equal((await ack('create',{input:{...input,fields:{...fields,...patch}}})).result.status,
      'duplicate_operation_mismatch');
  assert.equal((await ack('create',{input:fresh(input)})).result.status,'conflict');
  for(const patch of [{level_id:'two'},{building_id:'block-b'},{lot_id:'general'}])
    await deny('edit',{input:{...inputs.edit,patch}});
  for(const patch of [{building:'B'},{level:'2'}])assert.equal(
    (await ack('edit',{input:fresh({...inputs.edit,patch})})).result.status,'conflict');
  assert.equal((await ack('edit')).result.version,2);
  assert.equal((await ack('edit',{input:fresh(inputs.edit)})).result.status,'version_conflict');
  assert.deepEqual(await ack('create',{input}),ok);
  const updated=list('reserves')[0][2];
  for(const [key,value] of Object.entries(linkedFields))assert.deepEqual(updated[key],value);
  assert.equal(updated.version,2);
  assert.equal(count('assignments'),1);
  assert.equal(count('reserves'),2);
});

test('missing reference catalogues never turn a selected link into plain text',async t=>{
  const {ack,inputs,list}=await setup(t);
  for(const link of [{lot_id:'unknown'},{building_id:'unknown',building:'A'}]){
    const input=fresh({...inputs.create,fields:{...inputs.create.fields,...link}});
    assert.equal((await ack('create',{input})).result.status,'invalid_payload');
  }
  assert.deepEqual(list('reserves'),[]);
  assert.equal((await ack('create')).result.plan_number,21);
});

test('versioned relink is bound to the stored plan, current role, sealed hierarchy and original number',async t=>{
  const {ack,deny,list,inputs,flags,sql}=await setup(t,scopedReferences);
  await ack('create',{input:{...inputs.create,fields:{...inputs.create.fields,...linkedFields}}});
  const prior=list('reserves');
  const relink={plan,building_id:'block-b',level_id:'two',building:'B',level:'2',lot_id:'general'};
  const history=[{id:'m1',author:'Reader',createdAt:at,action:'Déplacement'}];
  const edit=x=>fresh({...inputs.edit,patch:{relink:x,history,zone:'West'}});
  const input=edit(relink);
  flags.role.permissions.canEdit=false;
  await deny('edit',{input},503);
  flags.role.permissions.canEdit=true;
  for(const fields of [{plan:undefined},{lot_id:'*'},{building_id:null},{level:undefined},
      {level_id:''},{actor},{companies:['Other']},{visite_id:'secret'}])
    await deny('edit',{input:edit({...relink,...fields})});
  for(const patch of [{relink},{relink,history,level:'3'},{relink,history,company:'Other'}])
    await deny('edit',{input:{...input,patch}});
  for(const [delta,status] of [[{plan:'wrong'},'conflict'],[{building:'A'},'invalid_payload'],
    [{level_id:'one'},'invalid_payload'],[{lot_id:'outside'},'forbidden'],[{lot_id:'expired'},'invalid_payload']]){
    const bad=edit({...relink,...delta});
    const result=await ack('edit',{input:bad});
    assert.equal(result.result.status,status);
    assert.deepEqual(await ack('edit',{input:bad}),result);
  }
  assert.deepEqual(list('reserves'),prior);
  const ok=await ack('edit',{input});
  assert.deepEqual(ok.result,{status:'ok',reserve_id:input.reserve,version:2});
  assert.deepEqual(await ack('edit',{input,extra:{client:'ios',build:null}}),ok);
  assert.equal((await ack('edit',{input:{...input,patch:{...input.patch,relink:{plan,lot_id:null}}}})).result.status,
    'duplicate_operation_mismatch');
  assert.equal((await ack('edit',{input:fresh(input)})).result.status,'version_conflict');
  const row=list('reserves')[0][2];
  const {plan:_,...changed}=relink;
  assert.deepEqual(row,{...prior[0][2],...changed,zone:'West',version:2,history});
  const clear=edit({plan,lot_id:null});
  clear.baseVersion=2;
  clear.patch.history=[{...history[0],id:'m2'}];
  assert.equal((await ack('edit',{input:clear})).result.version,3);
  assert.equal(list('reserves')[0][2].lot_id,null);
  assert.equal(list('reserves')[0][2].building_id,'block-b');
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='assignments'").get().n,1);
});
