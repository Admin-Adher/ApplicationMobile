import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {memoryD1} from '../scripts/plan-v3-postgres/sqlite.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {sheetRequest,reserveReferenceError,seedSheetsD1,commitSheetD1,readSheetsD1,readSheetProgressD1} from './plan-d1-sheet-v3.mjs';
import {seedReserveD1} from './plan-journal-v3.mjs';

const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555';
const asset='33333333-2222-4333-8444-555555555555',site='school',plan='drawing',uri='btmedia://'+asset;
const scope={org,site},editor={...scope,actor,sessionId:org,actorName:'Example',companyId:'firm',role:'conducteur',
  permissions:{canCreate:true,canEdit:true,canExport:true,canDelete:true}};
const own={...editor,actor:asset,role:'chef_equipe',permissions:{canEditOwn:true}};
const restricted={...editor,permissions:{...editor.permissions,canExport:false}};
const operation=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const change=(key,before,after,target='elements')=>({target,key,before,after});
const work={id:'a',docId:plan,name:'Duct',page:1,kind:'line',points:[{x:0,y:20},{x:900,y:34}],
  status:'todo',note:'',lotId:'["firm",null]',price:10};
const draw={id:'a',tool:'line',points:[{x:5,y:2},{x:7,y:9}]};
const annotation={plan,added:[draw],removed:[]};
const initial=[change('a',null,work),change(plan+':1',null,0.2,'calibrations'),change(plan+':1',null,12,'billed')];
function fixture() {
  const orgFields={organization_id:org};
  const data={
    site:{...orgFields,id:site,company_ids:['firm','other'],deleted_at:null},
    plans:[{...orgFields,id:plan,chantier_id:site,uri,file_type:'pdf',annotations:[],name:'Drawing',
      deleted_at:null,file_deleted_at:null,replaced_by_plan_id:null,is_latest_revision:true}],
    assets:[{...orgFields,id:asset,object_key:'site/p',provider:'r2',bucket:'documents',status:'ready',deleted_at:null}],
    links:[{...orgFields,asset_id:asset,resource_type:'site_plans',resource_id:plan,slot:'uri'}],
    companies:[{...orgFields,id:'firm'},{...orgFields,id:'other'}],
    lots:[{...orgFields,id:'lot',company_id:'firm',chantier_id:site}],
    operations:[],progress:[],
  };
  return {...data,expected:{plans:1,assets:1,links:1,companies:2,lots:1,operations:0,progress:0}};
}
function setup(t) {
  const {db,sqlite}=memoryD1();
  t.after(()=>sqlite.close());
  for(const name of ['journal','d1-sheet','d1-sheet'])
    sqlite.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  const prepare=db.prepare;
  db.prepare=sql=>({bind(...args){
    const statement=prepare(sql).bind(...args);
    return {...statement,all:()=>({success:true,results:sqlite.prepare(sql).all(...args)})};
  }});
  const writer=createPlanCoordinator({db,source:{
    legacyWritersFenced:async()=>true,describeSite:async()=>({siteName:'Fixture',ai:false,expectedPlans:1,
      expectedPins:0,validUntil:Date.now()+60000}),
  }});
  const mutate=fn=>writer.mutateSite(scope,fn);
  const init=(data=fixture())=>mutate(c=>seedSheetsD1(db,c,data));
  const read=options=>writer.withExclusive(scope,c=>readSheetsD1(db,c,options));
  const visible=s=>writer.withExclusive(scope,c=>readSheetProgressD1(db,c,plan,uri,s));
  const send=(kind,x,s=editor)=>mutate(c=>commitSheetD1(db,c,kind,x,s));
  const mark=(x=annotation,s)=>send('annotatePlan',x,s);
  const progress=(number,changes,s=editor,sourceRef=uri)=>
    send('applyProgress',{plan,operation:operation(number),sourceRef,changes},s);
  return {db,sqlite,init,read,mutate,mark,progress,visible};
}

test('annotations preserve other fields, apply removal before insertion, and retain ordered IDs across retries',async t=>{
  const x=setup(t);
  const inventory=fixture();
  inventory.plans[0].annotations=[{id:'prior'},{id:'a',x:12}];
  await x.init(inventory);
  const delta={plan,added:[draw,{id:'a',x:20},{id:'more'}],removed:['a']};
  assert.deepEqual(await x.mark(delta),{status:'ok'});
  const view=await x.read();
  assert.deepEqual(view.plans,[{...inventory.plans[0],annotations:[{id:'prior'},draw,{id:'more'}]}]);
  assert.equal(view.revision,1);
  await x.mark({plan,added:[],removed:['a']});
  await x.mark(delta);
  assert.deepEqual((await x.read()).plans[0].annotations,[{id:'prior'},{id:'more'}]);
  assert.equal((await x.mark({...delta,operation:operation(1)})).status,'ok');
  assert.equal((await x.mark({...delta,removed:[],operation:operation(1)})).status,'invalid_or_stale');
  assert.equal((await x.read()).plans[0].annotations.length,3);
});

test('rejects new and existing embedded media, foreign plans and insufficient plan rights',async t=>{
  const x=setup(t);
  await x.init();
  for(const source of [uri,'https://files.invalid/unknown','documents/photo.jpg','data:image/png;base64,abc']) {
    assert.equal((await x.mark({...annotation,added:[{id:'x',unknown:[{source}]}]})).status,'invalid_or_stale');
  }
  assert.equal((await x.mark(annotation,own)).status,'forbidden');
  assert.equal((await x.mark({...annotation,plan:'foreign'})).status,'not_found');
  assert.equal((await x.mark(annotation,{...editor,role:'chef_equipe',companyId:'unlisted'})).status,'forbidden');
  assert.deepEqual((await x.read()).plans[0].annotations,[]);
  const y=setup(t),inv=fixture();
  inv.plans[0].annotations=[{id:'old',photo:uri}];
  await y.init(inv);
  assert.equal((await y.mark({plan,added:[],removed:['old']})).status,'invalid_or_stale');
});

test('full import, exact media binding and current sheet are required',async t=>{
  for(const update of [d=>{d.expected.operations=1;},d=>{d.site.id='other';},
    d=>{d.lots[0].chantier_id='other';},d=>{d.links[0].organization_id=actor;}]) {
    const x=setup(t),data=fixture();update(data);
    await assert.rejects(x.init(data),/INVENTORY/);
  }
  for(const update of [d=>{d.plans[0].file_deleted_at='2026';},d=>{d.assets[0].provider='legacy';},
    d=>{d.plans[0].uri='other';},d=>{d.plans[0].is_latest_revision=false;}]) {
    const x=setup(t),data=fixture();update(data);await x.init(data);
    assert.equal((await x.mark()).status,'not_found');
  }
});

test('progress is receipt-bound to actor, source and exact changes; price and billed values stay private',async t=>{
  const x=setup(t);
  await x.init();
  assert.deepEqual(await x.progress(1,initial),{status:'ok',replayed:false});
  assert.deepEqual(await x.progress(1,initial),{status:'ok',replayed:true});
  assert.equal((await x.progress(1,initial,own)).status,'invalid_or_stale');
  assert.equal((await x.progress(1,initial.slice(1))).status,'invalid_or_stale');
  assert.equal((await x.progress(2,initial,editor,'different')).status,'invalid_or_stale');
  const doc=await x.visible(editor);
  assert.deepEqual(doc,{elements:[work],calibrations:{[plan+':1']:0.2},billed:{[plan+':1']:12}});
  const safe=await x.visible(own);
  assert.equal(Object.hasOwn(safe.elements[0],'price'),false);
  assert.deepEqual(safe.billed,{});
  assert.equal((await x.progress(3,[change('a',{price:10},{price:2})],restricted)).status,'forbidden');
  assert.equal((await x.progress(4,[change(plan+':1',12,42,'billed')],restricted)).status,'forbidden');
  assert.equal((await x.progress(1,initial,restricted)).status,'forbidden');
  assert.equal((await x.progress(1,[change('a',null,{...work,price:8})],restricted)).status,'forbidden');
  assert.equal((await x.read({includeProgress:false})).progress,undefined);
  assert.deepEqual(await x.visible(editor),doc);
});

test('rejects malformed or forged inputs before the fence and detaches the validated request',()=>{
  const edit={plan,operation:operation(6),sourceRef:uri,changes:structuredClone(initial)};
  const validated=sheetRequest('applyProgress',edit);
  edit.changes[0].after.name='after';
  assert.deepEqual(validated.changes,initial);
  const bad=[{...annotation,actor},{...annotation,added:[{id:''}]},{...annotation,removed:['bad\n']},
    {...annotation,added:[{id:'a',n:NaN}]},{...annotation,added:[JSON.parse('{"id":"a","__proto__":{}}')]}];
  for(const input of bad) assert.throws(()=>sheetRequest('annotatePlan',input),/INPUT/);
  assert.throws(()=>sheetRequest('applyProgress',{...edit,changes:[]}),/INPUT/);
});

test('a progress snapshot cannot import a misplaced operation, leaked history, duplicate or wrong-plan element',async t=>{
  for(const bad of [
    d=>{d.operations[0].source_ref='not-our-source';},
    d=>{d.progress[0].document.history=[{price:2}];},
    d=>{d.progress.push(d.progress[0]);d.expected.progress++;},
    d=>{d.progress[0].document.elements[0].docId='other';},
  ]) {
    const x=setup(t),data=fixture();
    data.operations=[{id:operation(10),user_id:actor,plan_id:plan,source_ref:uri,changes:initial}];
    data.expected.operations=1;
    data.progress=[{organization_id:org,plan_id:plan,source_ref:uri,
      document:{elements:[{...work}],calibrations:{},billed:{}}}];
    data.expected.progress=1;
    bad(data);
    await assert.rejects(x.init(data),/INVENTORY/);
  }
});

test('deletion on a redacted document checks both company and delete rights',async t=>{
  const x=setup(t);
  await x.init();
  await x.progress(1,initial);
  const {elements:[element]}=await x.visible(own);
  const remove=[change('a',element,null)];
  const allowed={...own,permissions:{canEditOwn:true,canDelete:true}};
  assert.equal((await x.progress(2,remove,{...allowed,companyId:'other'})).status,'forbidden');
  assert.equal((await x.progress(3,remove,allowed)).status,'ok');
  assert.deepEqual((await x.visible(editor)).elements,[]);
});

test('an imported progress operation remains idempotent and a stale second change undoes the whole batch',async t=>{
  const x=setup(t),data=fixture();
  data.operations=[{id:operation(10),user_id:actor,plan_id:plan,source_ref:uri,changes:initial}];
  data.expected.operations=1;
  data.progress=[{organization_id:org,plan_id:plan,source_ref:uri,document:{elements:[work],calibrations:{},billed:{}}}];
  data.expected.progress=1;
  await x.init(data);
  assert.equal((await x.progress(10,initial)).replayed,true);
  const note=change('a',{note:''},{note:'Changed'});
  assert.equal((await x.progress(11,[note,change('a',{status:'checked'},{status:'todo'})])).status,'invalid_or_stale');
  assert.deepEqual((await x.visible(editor)).elements,[work]);
  assert.equal((await x.progress(12,[note],own)).status,'ok');
  assert.equal((await x.visible(editor)).elements[0].note,'Changed');
});

test('own-company edits, approval, deletion and real lot scope are independently enforced',async t=>{
  const x=setup(t);
  await x.init();
  await x.progress(1,initial);
  const update=status=>[change('a',{status:'todo'},{status})];
  assert.equal((await x.progress(2,update('checked'),own)).status,'forbidden');
  assert.equal((await x.progress(3,update('installed'),{...own,companyId:'other'})).status,'forbidden');
  assert.equal((await x.progress(4,[change('a',work,null)],own)).status,'forbidden');
  assert.equal((await x.progress(5,[change('a',{lotId:work.lotId},{lotId:'["other","lot"]'})])).status,'forbidden');
  assert.equal((await x.progress(6,update('checked'))).status,'ok');
  assert.equal((await x.progress(7,[change('a',{note:''},{note:'Changed'})],own)).status,'forbidden');
  assert.equal((await x.progress(8,[change('a',{...work,status:'checked'},null)])).status,'ok');
  assert.equal((await x.visible(editor)).elements.length,0);
});

test('duct percentages, ordered spans, geometry, MEP lots and immutable blockers follow the progress contract',async t=>{
  const x=setup(t);
  await x.init();
  const mep={discipline:'hvac',network:'Ventilation',subnetwork:'',zone:'North',quantityMode:'drawing',
    plannedQuantity:null,unit:'m',weight:1};
  const workChange=extra=>[change('a',null,{...work,...extra})];
  for(const v of [{mep},{points:[{x:0,y:0}]},{price:-1},{dimensions:{widthM:0}},{status:'unknown'},
    {ductRanges:[[0,0.3]]},{status:'progress',ductRanges:[[0,0.3],[0.2,0.4]]},
    {ductWidth:151},{progressPercent:101},{status:'installed',executedRanges:[[0,1]]}])
    assert.equal((await x.progress(1,workChange(v))).status,'invalid_or_stale');
  assert.equal((await x.progress(2,workChange({mep,lotId:'["firm","lot"]',blockers:[{id:'new'}]}))).status,'forbidden');
  assert.equal((await x.progress(3,workChange({duct:true,ductRanges:[]}))).status,'ok');
  assert.equal((await x.progress(4,[change('a',{status:'todo',ductRanges:[]},
    {status:'progress',ductRanges:[[0,0.2],[0.7,1]]})],own)).status,'ok');
  const b={...work,id:'b',mep,lotId:'["firm","lot"]',status:'installed',executedRanges:[[0,1]]};
  assert.equal((await x.progress(5,[change('b',null,b)])).status,'ok');
});

test('large multi-page UTF-8 data round trips and rejects tampering or replacement',async t=>{
  const x=setup(t);
  await x.init();
  const added=Array.from({length:170},(_,i)=>({id:String(i),text:'É🔧'.repeat(65)}));
  await x.mark({plan,added,removed:[]});
  assert.deepEqual((await x.read()).plans[0].annotations,added);
  assert.ok(x.sqlite.prepare('select count(*) n from bt_sheet_parts where part>0').get().n>0);
  for(const sql of ["DELETE FROM bt_sheet_parts","DELETE FROM bt_sheet_commits",
    "UPDATE bt_sheet_commits SET sealed=0","UPDATE bt_sheet_parts SET digest=''","INSERT OR REPLACE INTO bt_sheet_parts SELECT * FROM bt_sheet_parts"])
    assert.throws(()=>x.sqlite.exec(sql),/sheet/);
});

test('the mobile page limit includes accumulated annotations, tuple wrapper and future revision growth',async t=>{
  const x=setup(t),data=fixture(),rev='0/1234567890/(1234567890,12345)';
  await x.init(data);
  const added=[{id:'large',text:''}];
  const empty=JSON.stringify([[plan,rev,{...data.plans[0],annotations:added}]]);
  added[0].text='a'.repeat(96*1024-Buffer.byteLength(empty));
  assert.equal((await x.mark({plan,added,removed:[]})).status,'ok');
  const extra={plan,added:[{id:'tiny'}],removed:[],operation:operation(34)};
  assert.equal((await x.mark(extra)).status,'invalid_or_stale');
  assert.deepEqual((await x.read()).plans[0].annotations,added);
  assert.equal((await x.mark({...extra,removed:['large']})).status,'ok');
  assert.deepEqual((await x.read()).plans[0].annotations,extra.added);
});

test('lost, expired and reused writer claims cannot commit or return a projection',async t=>{
  const x=setup(t);
  await x.init();
  let claim;
  await x.mutate(async c=>{
    claim=c;
    await assert.rejects(commitSheetD1(x.db,c,'annotatePlan',annotation,{...editor,site:'different'}),/FORBIDDEN/);
    await assert.rejects(commitSheetD1(x.db,c,'annotatePlan',annotation,{...editor,expires:1}),/FENCE/);
    await assert.rejects(commitSheetD1(x.db,c,'annotatePlan',{...annotation,actor},editor),/INPUT/);
    await assert.rejects(commitSheetD1(x.db,c,'arbitrary',annotation,editor),/INPUT/);
    return commitSheetD1(x.db,c,'annotatePlan',annotation,editor);
  });
  await assert.rejects(readSheetsD1(x.db,claim),/FENCE/);
  await assert.rejects(commitSheetD1(x.db,claim,'annotatePlan',annotation,editor),/FENCE/);
  await assert.rejects(x.init(),/ALREADY_SEEDED/);
});

test('a missing operation page aborts every statement and quarantines the site',async t=>{
  const x=setup(t);
  await x.init();
  x.sqlite.exec("CREATE TRIGGER skip_page BEFORE INSERT ON bt_sheet_parts WHEN NEW.kind='operation' BEGIN SELECT RAISE(IGNORE); END;");
  await assert.rejects(x.mark(),/incomplete sheet commit/);
  assert.equal(x.sqlite.prepare('SELECT max(revision) n FROM bt_sheet_commits').get().n,0);
  assert.equal(x.sqlite.prepare("SELECT status FROM bt_plan_writers ORDER BY rowid DESC LIMIT 1").get().status,'uncertain');
  await assert.rejects(x.mark(),/BUSY/);
});

test('sheet and reserve bootstrap cannot share a nonce, nor can two sheet updates win the same CAS',async t=>{
  const x=setup(t);
  await x.mutate(async c=>{
    const seed=await seedSheetsD1(x.db,c,fixture());
    await assert.rejects(seedReserveD1(x.db,c,{plans:[{id:plan,lastNumber:0}],reserves:[],assignments:[],
      events:[],receipts:[],expected:{plans:1,reserves:0,assignments:0,events:0,receipts:0}}),/nonce spent/);
    return seed;
  });
  const batch=x.db.batch;
  await assert.rejects(x.mutate(async c=>{
    x.db.batch=async statements=>{
      x.db.batch=batch;
      await commitSheetD1(x.db,c,'annotatePlan',annotation,editor);
      return batch(statements);
    };
    return commitSheetD1(x.db,c,'annotatePlan',{...annotation,added:[{id:'another'}]},editor);
  }),/sheet fence/);
  assert.equal(x.sqlite.prepare('SELECT max(revision) n FROM bt_sheet_commits').get().n,1);
});

test('location inventories require independent counts, unique keys and a complete tree',async t=>{
  for(const change of [d=>{delete d.expected.levels;},d=>{d.expected.buildings=2;},
    d=>{d.site.buildings[0].levels[0].id='*';},d=>{d.site.buildings[0].levels.push({id:'l',name:'Other'});d.expected.levels=2;},
    d=>{d.site.buildings.push(d.site.buildings[0]);d.expected.buildings=2;d.expected.levels=2;},
    d=>{d.site.buildings[0].organization_id=actor;},d=>{d.site.buildings[0].levels[0].chantier_id='other';},
    d=>{d.site.buildings[0].levels[0].building_id='other';},
    d=>{d.site.buildings=null;},d=>{d.lots[0].organization_id=actor;}]){
    const x=setup(t),data=fixture();
    data.site.buildings=[{id:'b',name:'A',levels:[{id:'l',name:'2'}]}];
    Object.assign(data.expected,{buildings:1,levels:1});
    change(data);
    await assert.rejects(x.init(data),/INVENTORY/);
    assert.equal(x.sqlite.prepare('select count(*) n from bt_sheet_parts').get().n,0);
  }
});

test('the exact plan, actor, company and active write claim bind a reference check',async t=>{
  const x=setup(t),data=fixture();
  data.site.buildings=[{id:'b',name:'A',levels:[{id:'l',name:'2'}]},{id:'other',name:'B',levels:[]}];
  Object.assign(data.expected,{buildings:2,levels:1});
  Object.assign(data.plans[0],{building_id:'b',level_id:'l',building:'A',level:'2'});
  data.companies[0].name='Trades';
  await x.init(data);
  const fields={building_id:'b',building:'A',level_id:'l',level:'2',lot_id:'lot',company:'Trades',companies:['Trades']};
  const m={kind:'create',...scope,plan,actor,sessionId:editor.sessionId,fields};
  let expired;
  await x.mutate(async c=>{
    expired=c;
    const check=(patch={},change={})=>reserveReferenceError(x.db,c,{...m,fields:{...fields,...patch}},{...editor,...change});
    assert.equal(await check(),null);
    assert.equal(await check({building_id:'other',building:'B',level_id:undefined}),'invalid_payload');
    assert.equal(await check({},{role:'chef_equipe',companyId:'other'}),'forbidden');
    assert.equal(await check({},{role:'chef_equipe',companyId:'firm'}),null);
    assert.equal(await check({},{role:'chef_equipe',companyId:null}),'forbidden');
    const edit={kind:'edit',...scope,actor,sessionId:editor.sessionId,reserve:'pin',baseVersion:1,
      patch:{relink:{plan,lot_id:null}}};
    const original={...fields,id:'pin',organization_id:org,chantier_id:site,plan_id:plan,version:1};
    const crew={...editor,role:'chef_equipe'};
    const replace=(old={},who={})=>reserveReferenceError(x.db,c,edit,{...crew,...who},{...original,...old});
    assert.equal(await replace(),null);
    assert.equal(await replace({},{companyId:'other'}),'forbidden');
    assert.equal(await replace({companies:['Other'],company:'Other'}),'forbidden');
    assert.equal(await replace({lot_id:'missing'}),'forbidden');
    await assert.rejects(replace({organization_id:actor}),/SCOPE/);
    await assert.rejects(replace({},{permissions:{canEdit:false}}),/FORBIDDEN/);
    for(const bad of [{permissions:{canCreate:false}},{role:'sous_traitant'},{actor:asset},{sessionId:asset}])
      await assert.rejects(check({},bad),/FORBIDDEN/);
    return commitSheetD1(x.db,c,'annotatePlan',annotation,editor);
  });
  await assert.rejects(reserveReferenceError(x.db,expired,m,editor),/FENCE/);
});

test('site inventory accepts single-encoded building text with independent counts and rejects malformed hierarchies',async()=>{
  const {reserveLocations}=await import('./plan-d1-sheet-v3.mjs');
  const data=[{id:'a',name:'A',levels:[{id:'r',name:'Level 1'}]}];
  const text=JSON.stringify(data);
  const parse=(buildings,levels=1)=>reserveLocations({site:{id:'s',buildings},expected:{buildings:1,levels}});
  assert.deepEqual(parse(text),data);
  for(const item of ['null','[',JSON.stringify(text),'{}','[]',' '.repeat(1048577)])assert.throws(()=>parse(item),/INVENTORY/);
  assert.throws(()=>parse(text,2),/INVENTORY/);
});
