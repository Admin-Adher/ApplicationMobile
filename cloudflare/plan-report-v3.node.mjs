import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomBytes,randomUUID} from 'node:crypto';
import worker from './plan-sync-reader-v3.mjs';

const org=randomUUID(),actor=randomUUID(),site='fixture',key=randomBytes(32).toString('hex');
const origin='https://sync.example.workers.dev',app='https://app.example.invalid';
const source=name=>readFileSync(new URL('../vercel-app/lib/'+name+'.ts',import.meta.url),'utf8');
// Keep the real client policy, request signing, Worker, SQL and response
// validation. Only identity, HTTP transport, R2 and file rendering are fakes.
async function interfaceForTest() {
  const dir=mkdtempSync(join(tmpdir(),'plan-report-'));
  try {
    const gate=source('server-auth').split('export function checkPrivateMediaClient(')[1].split('export function createUserScopedClient')[0];
    writeFileSync(join(dir,'server-auth.ts'),'export function checkPrivateMediaClient('+gate);
    writeFileSync(join(dir,'plan-reader-v3.ts'),source('plan-reader-v3'));
    writeFileSync(join(dir,'plan-report-v3.ts'),source('plan-report-v3').replace(/from '(\.\/[a-zA-Z0-9-]+)'/g,"from '$1.ts'"));
    return await import(pathToFileURL(join(dir,'plan-report-v3.ts')).href);
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const {planReport,protectedReport}=await interfaceForTest();
const good={enabled:true,photos_private:true,documents_private:true,details:{minimum_media_protocol:1}};
function setup(t,{role='conducteur',permissions={},control=good,first={},second={}}={}) {
  const db=new DatabaseSync(':memory:');
  const sql=(q,...args)=>db.prepare(q).run(...args);
  t.after(()=>db.close());
  for(const name of ['projection','sync'])db.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  const deadline=Date.now()+60000,gen=randomUUID();
  sql("insert into bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins) values (?,?,?,'Fixture',1,1,1)",gen,org,site);
  sql(`insert into bt_catalog(gen,plan,meta,selection,candidate,prepared,pins)
    values (?,'p','{"id":"p","name":"Drawing <A>","revision_code":"B","other":"excluded"}','{"id":"p"}','{"resource_id":"p"}','{"version":2}','[{"id":"r0","plan_id":"p"}]')`,gen);
  sql('insert into bt_grants values (?,?,?,?,?,?)',gen,actor,role,JSON.stringify(permissions),JSON.stringify(control),deadline);
  sql("insert into bt_review values (?,?,'p','{}')",gen,actor);
  const items=Array.from({length:942},(_,i)=>['r'+i,'2/1/(0,1)',{id:'r'+i,organization_id:org,chantier_id:site,
    title:'Synthétique '+i,status:i%2?'closed':'open',priority:'medium',version:i+1,
    archived_at:i===940?'2025-01-03':null,deleted_at:i===941?'2025-01-05':null,
    enterprise_signature:'excluded',comments:['excluded'],...(i===0?{plan_id:'p',plan_number:19,
      photos:[{uri:'btmedia://fake',kind:'resolution',extra:'excluded'}]}:{})}]);
  Object.assign(items[0][2],first);
  Object.assign(items[1][2],second);
  const pages=Math.ceil(items.length/100);
  for(let i=0;i<pages;i++)sql('insert into bt_sync_pages values (?,?,?,?,?,?,?)',
    gen,actor,'reserves',i,JSON.stringify(items.slice(i*100,i*100+100)),pages,items.length);
  sql("insert into bt_sync_pages values (?,?,'site_plans',0,'[]',1,0)",gen,actor);
  sql("update bt_generations set state='active',valid_until=? where gen=?",deadline,gen);
  const env={PLAN_SYNC_SECRET:key,PLAN_DB:{withSession(mode){
    assert.equal(mode,'first-primary');
    return {prepare:q=>({bind:(...args)=>({all:()=>({success:true,results:db.prepare(q).all(...args)})})})};
  }}};
  const settings={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_REPORT_V3_MODE:'active',
    PLAN_REPORT_V3_NATIVE_MODE:'active',
    PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,BUILDTRACK_PLAN_SYNC_ORIGIN:origin,BUILDTRACK_PLAN_SYNC_SECRET:key};
  for(const [k,v] of Object.entries(settings)){
    const before=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});
  }
  const snapshots=[];
  const reads=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,origin+'/private/plan-v3/reserve-report');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.doesNotMatch(JSON.stringify(init),/test-session|example\.invalid|btmedia|Synthétique/);
    const result=await worker.fetch(new Request(url,init),env);
    if(result.ok)snapshots.push((await result.clone().json()).data);
    return result;
  });
  const principal={userId:actor,organizationId:org,email:'test@example.invalid',membershipStatus:'active',
    role,companyId:null,permissionsOverride:permissions,roleVersion:4,isPlatformAdmin:false};
  const render=t.mock.fn(async()=>new TextEncoder().encode('test-binary'));
  const reauthenticate=t.mock.fn(async()=>({...principal}));
  const photo=t.mock.fn(async()=>new Response(new Uint8Array([255,216,255]),{headers:{
    'content-type':'image/jpeg','x-bt-photo-until':String(deadline-1000)}}));
  const service={render,photo,reauthenticate,thumbnail:t.mock.fn(async bytes=>bytes)};
  const call=(fields={},auth={},headers={})=>planReport(new Request(app+'/api/generate-pdf',{
    method:'POST',headers:{authorization:'Bearer test-session','content-type':'application/json',
      origin:app,'sec-fetch-site':'same-origin','x-buildtrack-client':'web','x-buildtrack-media-protocol':'1',...headers}}),
    {...principal,...auth},{reportV3:true,type:'global_reserves',site,language:'fr',selection:[['r0',1]],...fields},service);
  const native=(fields={},headers={},auth={})=>planReport(new Request(app+'/api/generate-pdf',{
    method:'POST',headers:{authorization:'Bearer test-session','content-type':'application/json',
      'x-buildtrack-client':'android','x-buildtrack-client-version':'1.2.4','x-buildtrack-build':'1350',
      'x-buildtrack-media-protocol':'1',...headers}}),{...principal,...auth},
    {reportV3:true,owner:actor,org,role,site,type:'individual_reserve',language:'en',selection:[['r0',1]],...fields},service);
  return {call,native,items,reads,snapshots,deadline,gen,service,principal,env,block:()=>sql("update bt_generations set state='blocked' where gen=?",gen)};
}

test('native reports use the same D1 account and Android version floor including during photo resolution',async t=>{
  const x=setup(t,{control:{...good,details:{minimum_media_protocol:1,minimum_android_build:1350}}});
  assert.equal((await x.native({},{'x-buildtrack-build':'1349'})).ok,false);
  assert.equal(x.service.render.mock.callCount(),0);
  assert.equal((await x.native()).status,200);
  const h=x.service.photo.mock.calls[0].arguments[0].headers;
  assert.equal(h.get('x-buildtrack-build'),'1350');
  assert.equal(h.get('x-buildtrack-client'),'android');
  assert.equal(h.get('x-buildtrack-client-version'),'1.2.4');
  assert.equal(h.has('origin'),false);
  for(const type of ['global_reserves','csv_reserves']){
    assert.equal((await x.native({type},{'x-buildtrack-client':'ios','x-buildtrack-build':''})).status,200);
  }
  x.service.reauthenticate.mock.mockImplementation(async()=>null);
  assert.equal((await x.native()).ok,false);
});

test('the native envelope cannot stand in for a browser or bypass pilot, role and membership checks',async t=>{
  const x=setup(t);
  for(const headers of [{origin:app},{'sec-fetch-site':'same-origin'},{'sec-fetch-mode':'cors'},
    {'x-buildtrack-client':'web'},{'x-buildtrack-client':'linux'},{'x-buildtrack-build':'1x'},
    {'x-buildtrack-client-version':'0.0.0'},{'x-buildtrack-media-protocol':'0'}])
    assert.equal((await x.native({},headers)).ok,false);
  for(const patch of [{owner:randomUUID()},{org:randomUUID()},{role:'admin'},{recipients:[]},{site:'another'}])
    assert.equal((await x.native(patch)).ok,false);
  assert.equal((await x.native({},{},{membershipStatus:'revoked'})).ok,false);
  assert.equal((await x.call({owner:actor,org,role:'conducteur'})).ok,false);
  assert.equal((await x.call({},{},{'x-buildtrack-client':'android'})).ok,false);
  assert.equal(x.reads.mock.callCount(),0);
  process.env.PLAN_REPORT_V3_NATIVE_MODE='disabled';
  assert.equal((await x.native()).ok,false);
  assert.equal((await x.call()).status,200);
  assert.equal(protectedReport(randomUUID(),{type:'global_reserves',recipients:['person@example.invalid']}),false);
});

test('complete synthetic selection from multiple authorized pages, never the caller’s records or hidden fields',async t=>{
  const x=setup(t);
  const selection=x.items.slice(0,940).reverse().map(([id,,row])=>[id,row.version]);
  const response=await x.call({selection,type:'csv_reserves',language:'es'});
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.match(response.headers.get('content-type'),/^text\/csv/);
  assert.equal(response.headers.get('x-bt-report-rows'),'940');
  assert.equal(response.headers.get('x-bt-report-until'),String(x.deadline));
  assert.equal(await response.text(),'test-binary');
  const model=x.service.render.mock.calls[0].arguments[1];
  assert.equal(model.chantierName,'Fixture');
  assert.equal(model.language,'es');
  assert.equal(model.reserves[0].title,'Synthétique 939');
  assert.equal(model.reserves[939].plan_number,19);
  assert.equal(model.reserves[939].plan_name,'Drawing <A>');
  assert.equal(model.reserves[939].plan_revision,'B');
  assert.equal(model.reserves[939].version,1);
  assert.doesNotMatch(JSON.stringify(x.snapshots),/excluded|btmedia|photos|comments|history|signature/);
  assert.doesNotMatch(JSON.stringify(model),/btmedia|excluded|example\.invalid/);
  assert.equal(x.service.photo.mock.callCount(),0);
  assert.deepEqual(x.reads.mock.calls.map(c=>JSON.parse(c.arguments[1].body).generation),[null,x.gen]);
});

test('one sheet resolves the server photo under the same identity and the shortest deadline',async t=>{
  const x=setup(t);
  const result=await x.call({type:'individual_reserve'});
  assert.equal(result.status,200);
  assert.equal(result.headers.get('content-type'),'application/pdf');
  assert.equal(result.headers.get('x-bt-report-until'),String(x.deadline-1000));
  const photo=x.service.photo.mock.calls[0].arguments[0];
  assert.deepEqual(x.service.photo.mock.calls[0].arguments.slice(1),[actor,x.gen]);
  assert.equal(photo.headers.get('authorization'),'Bearer test-session');
  assert.deepEqual(await photo.json(),{site,reserve:'r0',ref:'btmedia://fake'});
  const model=x.service.render.mock.calls[0].arguments[1];
  assert.equal(model.reserve.photos[0].uri,'data:image/jpeg;base64,/9j/');
  assert.doesNotMatch(JSON.stringify(model),/btmedia|excluded/);
  x.service.photo.mock.mockImplementation(async()=>new Response(null,{status:403}));
  assert.equal((await x.call({type:'individual_reserve'})).ok,false);
  assert.equal(x.service.render.mock.callCount(),1);
});

test('legacy payloads, duplicate IDs, wrong site, changed versions, missing, archived and deleted rows are refused',async t=>{
  const x=setup(t);
  assert.equal(protectedReport(org,{type:'global_reserves'}),true);
  assert.equal(protectedReport(randomUUID(),{type:'global_reserves'}),false);
  assert.equal(protectedReport(null,{reportV3:true}),true);
  for(const fields of [{reportV3:false},{site:'another'},{reserve:{title:'forged'}},{recipients:[]},
    {selection:[]},{selection:[['r0',1],['r0',1]]},{selection:[['r940',941]]},{selection:[['r941',942]]},
    {selection:[['r0',2]]},{selection:[['r0',1],['ghost',1]]},{type:'plans'},{type:'individual_reserve',selection:[['r0',1],['r1',2]]}]){
    const res=await x.call(fields);
    assert.equal(res.ok,false);
    assert.equal(await res.text(),'');
  }
  assert.equal(x.service.render.mock.callCount(),0);
});

test('grant, account, private media policy and origin are independent gates',async t=>{
  const x=setup(t);
  for(const auth of [{role:'admin'},{permissionsOverride:{canExport:false}},{permissionsOverride:{canExport:true}},
      {role:'chef_equipe'},{organizationId:randomUUID()},{userId:randomUUID()},{isPlatformAdmin:true},{membershipStatus:'blocked'}])
    assert.equal((await x.call({},auth)).ok,false);
  assert.equal((await x.call({},{},{origin:'https://other.invalid'})).ok,false);
  assert.equal((await x.call({},{},{'x-buildtrack-media-protocol':'0'})).ok,false);
  assert.equal(x.service.render.mock.callCount(),0);
  process.env.PLAN_REPORT_V3_MODE='disabled';
  assert.equal((await x.call()).ok,false);
  assert.equal(protectedReport(org,{type:'global_reserves'}),true);
});

test('changed generation or permission during rendering prevents all downloads',async t=>{
  const x=setup(t,{role:'chef_equipe',permissions:{canExport:true}});
  assert.equal((await x.call()).status,200);
  x.service.reauthenticate.mock.mockImplementation(async()=>({...x.principal,roleVersion:5}));
  assert.equal((await x.call()).ok,false);
  x.service.reauthenticate.mock.mockImplementation(async()=>x.principal);
  x.service.render.mock.mockImplementation(async()=>{x.block();return new Uint8Array([42]);});
  const result=await x.call();
  assert.equal(result.ok,false);
  assert.equal(await result.text(),'');
  assert.equal(x.service.render.mock.callCount(),3);
});

for(const control of [{...good,photos_private:false},{...good,details:{minimum_media_protocol:2}}]){
  test('incomplete or incompatible control denies every format '+JSON.stringify(control),async t=>{
    const x=setup(t,{control});
    assert.equal((await x.call()).ok,false);
    assert.equal(x.service.render.mock.callCount(),0);
  });
}

// Exercise the real shared PDF templates, pagination and CSV renderer on
// bare Node. No Puppeteer, network, printer, delivery or real data.
async function templates(){
  const dir=mkdtempSync(join(tmpdir(),'plan-report-render-'));
  try{
    const shared=['reserveCsv','reportLabels','reportReserveScope','planPinColor','pdfCompanyColors','pdfPagination'];
    for(const name of [...shared,'reportBuilder','reserveLabels','plan-numbers','reserveDescription','visit-signature']){
      const code=shared.includes(name)?readFileSync(new URL('../lib/'+name+'.ts',import.meta.url),'utf8'):source(name);
      writeFileSync(join(dir,name+'.ts'),code.replace(/from '(?:\.\/|\.\.\/\.\.\/lib\/)([a-zA-Z0-9-]+)'/g,"from './$1.ts'"));
    }
    const load=name=>import(pathToFileURL(join(dir,name+'.ts')).href);
    return {...await load('reportBuilder'),...await load('reserveCsv'),...await load('pdfPagination')};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const {buildCsvReport,buildGlobalReservesHtml,buildIndividualReserveHtml,withPdfPagination}=await templates();

const proof={
  history:Array.from({length:11},(_,i)=>({createdAt:'2026-03-01',author:'A',action:'event-'+i+'!',
    id:'excluded',newValue:'<after>',actorId:'excluded'})),
  photo_uri:'btmedia://0',
  photos:Array.from({length:7},(_,i)=>({uri:'btmedia://'+i,kind:i===6?'resolution':'defect',gpsLat:'excluded',
    annotations:[{tool:'text',x:10,y:15,color:'url(https://excluded)',label:'<note>',id:'excluded'}]})),
  plan_name:'spoofed',company:'A',companies:['a','B'],zone:'Area <3>',description:'=1+1;"line"\nend',
};
test('web and native sheets keep every event and authorized image in printable strips with safe marks',async t=>{
  const x=setup(t,{first:proof});
  for(const send of [()=>x.call({type:'individual_reserve'}),()=>x.native(),()=>x.native({},{'x-buildtrack-client':'ios'})]){
    assert.equal((await send()).status,200);
    const model=x.service.render.mock.calls.at(-1).arguments[1];
    const html=withPdfPagination(buildIndividualReserveHtml({...model,planTextOnly:true},true));
    assert.equal(html.match(/<img /g).length,7);
    assert.equal(html.match(/class="photo-item"/g).length,3);
    assert.equal(html.match(/event-\d+!/g).length,11);
    assert.equal(html.match(/&lt;note&gt;/g).length,7);
    assert.match(html,/Drawing &lt;A&gt; · p · Rev\. B · #19/);
    assert.match(html,/— → &lt;after&gt;/);
    assert.match(html,/buildtrack-pdf-pagination/);
    assert.doesNotMatch(html,/excluded|spoofed|btmedia|gpsLat|<note>|<after>/);
    assert.equal(model.reserve.photos[6].kind,'resolution');
    assert.doesNotMatch(JSON.stringify(x.snapshots),/excluded|spoofed/);
    assert.deepEqual(x.snapshots.at(-1).rows,[]);
    const legacy=buildIndividualReserveHtml(model);
    assert.equal(legacy.match(/<img /g).length,3);
    assert.equal(legacy.match(/event-\d+!/g).length,5);
  }
  assert.equal(x.service.photo.mock.callCount(),21);
  assert.equal(x.service.thumbnail.mock.callCount(),21);
});
test('a distinct cover is included, a missing last image or a decode error aborts the whole sheet',async t=>{
  const x=setup(t,{first:{...proof,photo_uri:'btmedia://cover'}});
  assert.equal((await x.native()).status,200);
  assert.equal(x.service.render.mock.calls[0].arguments[1].reserve.photos.length,8);
  const photo=x.service.photo.mock.calls[0].arguments[0];
  assert.equal((await photo.json()).ref,'btmedia://cover');
  x.service.photo.mock.mockImplementationOnce(async()=>new Response(null,{status:403}),15);
  assert.equal((await x.native()).ok,false);
  x.service.thumbnail.mock.mockImplementation(async()=>{throw Error('decode');});
  assert.equal((await x.native()).ok,false);
  assert.equal(x.service.render.mock.callCount(),1);
});

for(const first of [
  {history:[...proof.history,{action:{},author:'A',createdAt:'today'}]},
  {photos:[...proof.photos,{uri:'btmedia://last',annotations:[{x:101,y:2}]}]},
  {photos:[...proof.photos,{uri:'btmedia://last',kind:'draft'}]},
  {photos:Array.from({length:25},(_,i)=>({uri:'btmedia://'+i}))},
  {plan_id:null,plan_number:19},
]){
  test('malformed or over-budget sheet fails before media and rendering',async t=>{
    const x=setup(t,{first});
    const result=await x.native();
    assert.equal(result.ok,false);
    assert.equal(await result.text(),'');
    assert.equal(x.service.photo.mock.callCount(),0);
    assert.equal(x.service.render.mock.callCount(),0);
  });
}

test('global and CSV distinguish repeated pins on different plans, all companies and full descriptions',async t=>{
  const x=setup(t,{first:proof,second:{plan_id:'old',plan_number:19,plan_name:'spoofed',zone:'B'}});
  for(const language of ['fr','en','es']){
    const selection=[['r0',1],['r1',2]];
    assert.equal((await x.call({language,selection})).status,200);
    const model=x.service.render.mock.calls.at(-1).arguments[1];
    const html=buildGlobalReservesHtml({...model,completeText:true});
    assert.match(html,/Drawing &lt;A&gt; · p · Rev\. B/);
    assert.match(html,/Area &lt;3&gt;/);
    assert.match(html,/>old</);
    assert.doesNotMatch(html,/spoofed|excluded|<img|btmedia/);
    assert.equal((await x.native({type:'csv_reserves',language,selection})).status,200);
    const {reserves}=x.service.render.mock.calls.at(-1).arguments[1];
    const csv=buildCsvReport(reserves,s=>s,language,language);
    assert.match(csv,/^"ID";/);
    assert.match(csv,/"A, B"/);
    assert.ok(csv.includes('"p";"Drawing <A>";"B";"19";"1";"\'=1+1;""line""\nend"'));
    assert.ok(csv.includes('"old";"";"";"19";"2";'));
    assert.doesNotMatch(csv,/spoofed|excluded|btmedia/);
    assert.equal(buildCsvReport(reserves,s=>s,language).split('\r\n')[0].split(';').length,12);
  }
  assert.doesNotMatch(JSON.stringify(x.snapshots),/excluded|btmedia|photos|comments|history|signature/);
  assert.equal(x.service.photo.mock.callCount(),0);
});

test('partial photo or media rollout cannot restore the legacy renderer',()=>{
  const keys=['NEXT_PUBLIC_PLAN_MEDIA_V3_ORG','NEXT_PUBLIC_PLAN_PHOTO_V3_ORG'];
  for(const key of keys){
    const value=process.env[key];
    try{
      process.env[key]=org;
      assert.equal(protectedReport(org,{type:'individual_reserve'}),true);
      assert.equal(protectedReport(randomUUID(),{type:'individual_reserve'}),false);
    }finally{
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  }
});

test('photo controller checks actor and exact D1 publication before R2, preserving the public API',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-report-photo-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const identity=await import('./plan-d1-fixture.mjs');
  const media=await import('./plan-photo-fixture.mjs');
  const {default:photos}=await import('./plan-photo-v3.mjs');
  const {opts,sql}=await media.photoFixture(t);
  const generation=sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const settings={PLAN_READER_V3_ORG:identity.org,PLAN_READER_V3_SITE:identity.site,
    PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_PHOTO_V3_MODE:'active',
    BUILDTRACK_PLAN_PHOTO_ORIGIN:'https://photos.fixture.workers.dev',BUILDTRACK_PLAN_PHOTO_SECRET:key};
  for(const [k,v] of Object.entries(settings)){
    const before=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});
  }
  writeFileSync(join(dir,'server-auth.ts'),'export const verifiedBearer=async()=>({authUser:{id:'+JSON.stringify(identity.actor)+'}});');
  writeFileSync(join(dir,'r2.ts'),'export let getPinnedR2Photo;export function set(fn){getPinnedR2Photo=fn;}');
  writeFileSync(join(dir,'rateLimit.ts'),source('rateLimit'));
  writeFileSync(join(dir,'plan-reader-v3.ts'),source('plan-reader-v3'));
  writeFileSync(join(dir,'plan-photo-v3.ts'),source('plan-photo-v3').replace(/from '(\.\/[a-zA-Z0-9-]+)'/g,"from '$1.ts'"));
  const {resolveReportPhoto,resolveReservePhoto}=await import(pathToFileURL(join(dir,'plan-photo-v3.ts')).href);
  const r2=await import(pathToFileURL(join(dir,'r2.ts')).href);
  const get=t.mock.fn(async()=>new Response(media.image,{headers:{
    'content-length':String(media.image.length),'content-type':'image/jpeg',
    'etag':'"one"','last-modified':media.head.lastModified}}));
  r2.set(get);
  const send=t.mock.method(globalThis,'fetch',(url,init)=>photos.fetch(new Request(url,init),{
    PLAN_DB:opts.db,PLAN_PHOTO_SECRET:key,
  }));
  const request=()=>new Request(app+'/api/plan-photo-v3',{
    method:'POST',headers:{authorization:'Bearer test-session','content-type':'application/json',
      origin:app,'sec-fetch-site':'same-origin','x-buildtrack-client':'web','x-buildtrack-media-protocol':'1'},
    body:JSON.stringify({site:identity.site,reserve:'one',ref:media.url})});
  assert.equal((await resolveReportPhoto(request(),randomUUID(),generation)).status,403);
  assert.equal(send.mock.callCount(),0);
  assert.equal((await resolveReportPhoto(request(),identity.actor,randomUUID())).status,403);
  assert.equal(send.mock.callCount(),1);
  assert.equal(get.mock.callCount(),0);
  assert.equal((await resolveReportPhoto(request(),identity.actor,generation)).status,200);
  assert.equal((await resolveReservePhoto(request())).status,200);
  assert.equal(get.mock.callCount(),2);
  get.mock.mockImplementation(async()=>{
    sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
    return new Response(media.image,{headers:{'content-length':String(media.image.length),
      'content-type':'image/jpeg','etag':'"one"','last-modified':media.head.lastModified}});
  });
  assert.equal((await resolveReportPhoto(request(),identity.actor,generation)).status,403);
});

test('each D1 photo has its own numbered marks and complete escaped captions across strips',async t=>{
  const label='Inspecter le seuil complet <image> — ligne finale 123456';
  const marks=['dot','text','rect','arrow','measure','pen'].map((tool,i)=>({
    tool,coordSpace:'image',label:i===1?label:'Repère '+(i+1),x:i*15,y:60,color:'#ffff00',gpsLat:'excluded',
    ...(tool==='pen'?{points:[{x:10,y:15},{x:25,y:25}],strokeWidth:5}:{}),
  }));
  const first={photo_uri:'btmedia://a',photo_annotations:marks,
    photos:[{uri:'btmedia://a'},{uri:'btmedia://b'},{uri:'btmedia://c'},
      {uri:'btmedia://d',kind:'resolution',annotations:[{tool:'text',x:10,y:50,label:'juste ici'}]}]};
  const x=setup(t,{first});
  for(const [language,needle,approx] of [['fr','Flèche','Position approximative'],
    ['en','Arrow','Approximate position'],['es','Flecha','Posición aproximada']]){
    assert.equal((await x.call({language,type:'individual_reserve'})).status,200);
    const model=x.service.render.mock.calls.at(-1).arguments[1];
    const html=withPdfPagination(buildIndividualReserveHtml({...model,planTextOnly:true},true));
    const attrs=name=>[...html.matchAll(new RegExp('data-bt-'+name+'="([^"]+)"','g'))].map(m=>m[1]);
    assert.deepEqual(attrs('photo'),['1','2','3','4']);
    assert.deepEqual(attrs('mark'),['1-1','1-2','1-3','1-4','1-5','1-6','4-1']);
    assert.deepEqual(attrs('label'),attrs('mark'));
    assert.equal(html.split(approx).length,2);
    assert.ok(html.includes(needle));
    assert.match(html,/Inspecter le seuil complet &lt;image&gt; — ligne finale 123456/);
    assert.match(html,/points="10,15 25,25".+vector-effect="non-scaling-stroke".+stroke-width="2"/);
    assert.match(html,/M-3 -3 H3 V3 H-3 Z/);
    assert.match(html,/M-3 3 L3 -3/);
    assert.match(html,/M-4 0 H4 M-2 -2/);
    assert.doesNotMatch(html,/excluded|gpsLat|btmedia|<image>|onerror=/);
  }
});
test('report sheets preserve both legacy gallery mark formats with the web viewer precedence',async t=>{
  const mark=label=>({tool:'text',x:10,y:15,label,coordSpace:'image',gpsLat:'excluded'});
  const x=setup(t,{first:{photos:[
    {uri:'btmedia://a',photo_annotations:[mark('First <1>')]},
    {uri:'btmedia://b',annotations:null,photoAnnotations:[mark('Second <2>')]},
    {uri:'btmedia://c',annotations:[mark('Current')],photo_annotations:[mark('stale')]},
  ]}});
  for(const send of [()=>x.call({type:'individual_reserve'}),()=>x.native(),()=>x.native({},{'x-buildtrack-client':'ios'})]){
    assert.equal((await send()).status,200);
    const model=x.service.render.mock.calls.at(-1).arguments[1];
    const html=buildIndividualReserveHtml({...model,planTextOnly:true},true);
    assert.deepEqual(model.reserve.photos.map(p=>p.annotations.map(a=>a.label)),[['First <1>'],['Second <2>'],['Current']]);
    assert.match(html,/First &lt;1&gt;/);
    assert.match(html,/Second &lt;2&gt;/);
    assert.doesNotMatch(JSON.stringify(x.snapshots),/gpsLat|excluded|stale|photoAnnotations/);
  }
  for(const type of ['global_reserves','csv_reserves']){
    assert.equal((await x.call({type})).status,200);
    assert.doesNotMatch(JSON.stringify(x.snapshots.at(-2)),/First|Second|Current|btmedia|photos/);
  }
});

for(const [kind,first] of [
  ['orphaned cover marks',{photo_uri:null,photo_annotations:[{x:1,y:2}]}],
  ['invalid gallery coordinates',{photos:[{uri:'btmedia://a',photoAnnotations:[{x:101,y:2}]}]}],
  ['invalid gallery list',{photos:[{uri:'btmedia://a',photo_annotations:{}}]}],
]){
  test('individual sheet declines '+kind+' before reading any image',async t=>{
    const x=setup(t,{first});
    assert.equal((await x.native()).ok,false);
    assert.equal((await x.call({type:'individual_reserve'})).ok,false);
    assert.equal(x.service.photo.mock.callCount(),0);
    assert.equal(x.service.render.mock.callCount(),0);
    assert.equal((await x.call()).status,200);
  });
}

test('a malformed last annotation cannot silently disappear from an authorized sheet',async t=>{
  const x=setup(t,{first:{photos:[...proof.photos,{uri:'btmedia://last',annotations:[
    {tool:'text',x:0,y:100,label:'  '},
  ]}]}});
  const result=await x.native();
  assert.equal(result.ok,false);
  assert.equal(x.service.render.mock.callCount(),0);
  assert.equal(x.service.photo.mock.callCount(),0);
});

test('the private print check refuses missing, swapped, undecodable or invisible evidence and incomplete labels',async t=>{
  const {checkPdfEvidence}=await import('../vercel-app/lib/report-evidence-v3.ts');
  const expected=[{src:'data:image/jpeg;base64,/9j/',marks:1},{src:'data:image/jpeg;base64,/9g=',marks:0}];
  const mark={getAttribute:()=> '1-1'};
  const render=async(change=()=>{})=>{
    const images=expected.map(({src,marks},i)=>({
      src,dataset:{btPhoto:String(i+1)},naturalHeight:30,naturalWidth:20,complete:true,
      getBoundingClientRect:()=>({width:20,height:30}),decode:async()=>{},
      parentElement:{querySelectorAll:()=>marks?[mark]:[]},
    }));
    const doc={images,querySelectorAll:()=>[mark]};
    change(doc);
    globalThis.document=doc;
    return checkPdfEvidence({expected,timeout:20});
  };
  const oldDoc=globalThis.document,oldWindow=globalThis.window;
  t.after(()=>{
    if(oldDoc===undefined)delete globalThis.document;else globalThis.document=oldDoc;
    if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;
  });
  globalThis.window={setTimeout,clearTimeout};
  assert.equal(await render(),true);
  for(const change of [
    doc=>doc.images.pop(),doc=>doc.images.reverse(),
    doc=>{doc.images[0].src='https://invalid.invalid';},
    doc=>{doc.images[0].parentElement.querySelectorAll=()=>[];},
    doc=>{doc.images[0].decode=async()=>{throw Error('decode');};},
    doc=>{doc.images[0].decode=()=>new Promise(()=>{});},
    doc=>{doc.images[1].getBoundingClientRect=()=>({width:0,height:30});},
    doc=>{doc.querySelectorAll=()=>[];},
    doc=>{doc.querySelectorAll=()=>[{getAttribute:()=> '2-1'}];},
  ])assert.equal(await render(change),false);
  globalThis.document={images:[],querySelectorAll:()=>[]};
  assert.equal(await checkPdfEvidence({expected:[],timeout:20}),true);
});

test('site-wide export preserves the ID of an issue without a plan, including its text-only sheet',async t=>{
  const second={plan_id:null,plan_number:null,plan_name:'stale',plan_revision:'bad',
    photo_uri:null,photos:[],photo_annotations:[],history:[]};
  const x=setup(t,{second}),selection=[['r1',2]];
  assert.equal((await x.call({selection})).status,200);
  const model=x.service.render.mock.calls.at(-1).arguments[1];
  assert.equal(model.reserves[0].id,'r1');
  assert.equal(model.reserves[0].plan_number,null);
  assert.equal(model.reserves[0].plan_id,null);
  const html=buildGlobalReservesHtml({...model,completeText:true});
  assert.match(html,/>r1</);
  assert.doesNotMatch(html,/stale|Drawing &lt;A&gt;/);
  assert.equal((await x.native({type:'csv_reserves',selection})).status,200);
  const {reserves}=x.service.render.mock.calls.at(-1).arguments[1];
  const csv=buildCsvReport(reserves,s=>s,'en','en');
  assert.match(csv,/"r1";"Synthétique 1"/);
  assert.match(csv,/;"";"";"";"";"2";/);
  for(const send of [()=>x.call({selection,type:'individual_reserve'}),()=>x.native({selection}),
    ()=>x.native({selection},{'x-buildtrack-client':'ios'})]){
    assert.equal((await send()).status,200);
    const sheet=x.service.render.mock.calls.at(-1).arguments[1];
    assert.equal(sheet.reserve.id,'r1');
    assert.deepEqual(sheet.reserve.photos,[]);
    const page=buildIndividualReserveHtml({...sheet,planTextOnly:true},true);
    assert.match(page,/>r1</);
    assert.doesNotMatch(page,/stale|Drawing &lt;A&gt;|<img /);
  }
  assert.equal(x.service.photo.mock.callCount(),0);
  assert.equal((await x.call({selection:[['r1',3]]})).ok,false);
});

for(const [kind,evidence] of [
  ['cover',{photo_uri:'btmedia://excluded'}],
  ['gallery',{photos:[{uri:'btmedia://excluded'}]}],
  ['annotation',{photo_annotations:[{x:1,y:2}]}],
]){
  test('no plan cannot release '+kind+' metadata, but remains in the authorized list',async t=>{
    const second={plan_id:null,plan_number:null,...evidence};
    const x=setup(t,{second}),selection=[['r1',2]];
    assert.equal((await x.call({selection,type:'individual_reserve'})).ok,false);
    assert.equal((await x.native({selection})).ok,false);
    assert.deepEqual(x.snapshots,[]);
    assert.equal(x.service.render.mock.callCount(),0);
    assert.equal(x.service.photo.mock.callCount(),0);
    for(const type of ['global_reserves','csv_reserves']){
      assert.equal((await x.call({selection,type})).status,200);
      assert.equal(x.service.render.mock.calls.at(-1).arguments[1].reserves[0].id,'r1');
    }
    assert.doesNotMatch(JSON.stringify(x.snapshots),/excluded|photo_annotations|photo_uri|photos/);
  });
}
