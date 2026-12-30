import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {collectInitialPlanViews} from './plan-journal-source-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {d1Stamp} from './plan-d1-source-v3.mjs';
import {createJournalPhotoRegistry} from './plan-journal-photo-v3.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');

test('pre-handoff SQL tracks the Supabase loader and has no D1 input',()=>{
  const text=read('./plan-journal-source-v3.mjs');
  const sql=text=>text.slice(text.indexOf('const sheets='),text.indexOf(';',text.indexOf('const visibleSql='))+1);
  assert.equal(sql(text),sql(read('./plan-loader-v3.mjs')));
  assert.doesNotMatch(text,/withSession\(|bt_generations|bt_catalog|bt_review|readProjection\(|\bservice_role\s*;/i);
});

function fixture(media=false){
  const flags={},log=[];
  const org=randomUUID(),epoch=randomUUID(),generation=randomUUID(),site='site',snapshotId=randomUUID();
  const scope={org,site,epoch,generation,revision:'0'};
  const issuer='https://invalid.invalid/auth/v1';
  const approved=['admin','conducteur'].map(role=>({actor:randomUUID(),role,roleVersion:2,companyId:null,
    permissionsOverride:{canEdit:true},approvedUntil:Date.now()+3600000,...(media?{mediaUntil:Date.now()+60000}:{})}));
  const sessions=approved.map(({actor})=>({token:'test.'+Buffer.from(JSON.stringify({iss:issuer,aud:'authenticated',
    sub:actor,role:'authenticated',session_id:randomUUID(),exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test'}));
  const rows=Array.from({length:9},(_,i)=>{
    const plan='p'+i,asset=randomUUID(),etag='sample';
    const binding=createHash('sha256').update(JSON.stringify([2,org,site,plan,asset,etag,1])).digest('hex');
    return {meta:{id:plan,name:'plan',file_type:i?'pdf':'image',revision_number:1},
      selection:{id:plan,uri:'btmedia://'+asset,uploaded_at:'2026-01-01T00:00:00Z',revision_number:1},
      candidate:{asset_id:asset,organization_id:org,provider:'r2',bucket:'documents',object_key:'site/'+asset,
        status:'ready',legacy_url:null,resource_type:'site_plans',resource_id:plan},
      prepared:{etag,version:2,assetId:asset,manifest:{version:2,binding}},
      pins:['z','A'].map(s=>({id:'pin'+i+s,kind:'issue',status:'open',title:'current',
        plan_id:plan,plan_x:0,plan_y:2,plan_number:1}))};
  });
  const control={enabled:true,photos_private:true,documents_private:true};
  const picture=randomUUID(),key='fixture/cover.jpg',photoRef='btmedia://'+picture;
  const inventory={
    assets:[{id:picture,organization_id:org,provider:'r2',bucket:'photos',object_key:key,status:'ready',
      deleted_at:null,legacy_url:null}],
    links:[{resource_type:'reserves',resource_id:'pin0A',organization_id:org,asset_id:picture,slot:'photo_uri'}]
  };
  function listsFor(actor){
    const data={};
    for(const kind of ['reserves','site_plans']){
      const items=rows.map(({meta},i)=>{
        const key=kind==='site_plans'?meta.id:'pin'+i+'A';
        return [key,'123/44/(0,'+(i+1)+')',{id:key,organization_id:org,chantier_id:site,actor,created_at:'2026-01-0'+(i%3+1),
          ...(kind==='reserves'?{plan_id:meta.id,deleted_at:null,archived_at:null,photo_uri:i===0?photoRef:null}:{}),
          description:'test'.repeat(3000)}];
      });
      if(kind==='reserves')items.push(['unplaced','123/44/(0,10)',{id:'unplaced',
        organization_id:org,chantier_id:site,archived_at:'2026-01-01',plan_id:null}]);
      data[kind]={org,owner:actor,items,kind,count:items.length};
    }
    return data;
  }
  const menu=rows.map(r=>r.meta).reverse();
  function response(actor,plan,compare){
    const who=approved.find(a=>a.actor===actor),{selection,candidate,prepared,pins}=rows.find(r=>r.meta.id===plan);
    const review={page:1,asset:candidate.asset_id,examples:compare?[]:[{source_plan:plan,source_asset:candidate.asset_id}],
      memory:{version:who.role==='admin'?3:1,revisions:[]},references:[]};
    return {visible:{actor,org,site:compare?{id:site}:{id:site,name:'Pilot'},plan:selection,
      plans:compare?menu.map(({id,revision_number,file_type})=>({id,revision_number,file_type})):menu,pins:compare?[]:pins},
      service:{authority:{user_id:actor,organization_id:org,membership_status:'active',role:who.role,
        permissions_override:who.permissionsOverride},control,project:site,plan,uri:selection.uri,
        uploaded_at:selection.uploaded_at,revision_number:1,candidates:[candidate],enabled:false,prepared,review}};
  }
  function expected(){
    const all=[];
    for(const a of approved)for(const {meta} of rows)for(const compare of [false,true]){
      const query={actor:a.actor,site,org,plan:meta.id,compare};
      const view=response(a.actor,meta.id,compare);
      view.visible.pins=[...view.visible.pins].reverse().map(({id,title,status,kind,plan_id,plan_number,plan_x,plan_y})=>
        ({id,title,status,kind,plan_id,plan_number,plan_x,plan_y}));
      all.push({query,payload:JSON.stringify(view),
        ...(!compare&&a.mediaUntil&&meta.file_type==='pdf'?{mediaUntil:a.mediaUntil}:{})});
    }
    const result=buildPlanJournalManifest(scope,all);
    if(options.source.syncLists!==true)return result;
    const document=JSON.parse(result.manifest),index=document.at(-1);
    const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
    for(const {actor} of approved)for(const kind of ['reserves','site_plans']){
      const {count,items:source}=listsFor(actor)[kind];
      const items=source.map(([, ,row])=>[row.id,d1Stamp(kind,row),row]).sort((a,b)=>{
        const x=a[2].created_at??'',y=b[2].created_at??'';
        return x===y?(a[0]<b[0]?-1:1):(x<y?1:-1);
      });
      assert.ok(items.every(([,stamp])=>stamp.startsWith('0/')));
      assert.notEqual(items[0][0],source[0][0]);
      index.push([hash(['/private/plan-v3/sync',actor,org,site,kind]),hash({control,data:{owner:actor,kind,org,count,items}})]);
    }
    index.sort(([a],[b])=>a<b?-1:1);
    return {manifest:JSON.stringify(document),head:{...scope,digest:hash(document)}};
  }
  let connections=0,freezes=0;
  const pool={async connect(){
    let rls=false,subject;
    const number=++connections;
    return {release(error){log.push(error?'discard':'release');},async query(q,args){
      if(q.includes('private.plan_v3_authority_locked')){
        assert.match(q,/d1_baseline is null/);assert.match(q,/not pg_is_in_recovery/);
        return {rows:[{locked:!flags.notLocked}]};
      }
      if(q.startsWith('with sheets')){
        assert.equal(rls,false);
        if(q.includes('plan_preparation_sources')){
          const result=structuredClone(rows);
          if(flags.wrongAsset)result[0].prepared.assetId=randomUUID();
          if(flags.partial)result.pop();
          return {rows:result};
        }
        return {rows:[{name:'Pilot',plans:9,pins:18,ai:false}]};
      }
      if(q.includes('private.plan_v3_actor_live')){
        const actor=approved.find(a=>a.actor===args[2]);
        return {rows:[{live:!(flags.revoked&&number===2),role:actor.role,version:flags.version?'1':'2',
          company_id:null,permissions_override:actor.permissionsOverride}]};
      }
      if(q==='SET LOCAL ROLE authenticated'){rls=true;return;}
      if(q==='RESET ROLE'){rls=false;return;}
      if(q.startsWith('select set_config')){subject=args?.[0];return;}
      if(q.includes('row_security_active')){
        assert.equal(rls,true);assert.equal(subject,args[0]);return {rows:[{scoped:!flags.rls}]};
      }
      if(q.includes('public.tenant_media_links')){
        assert.ok(!rls&&number===1);assert.deepEqual(args.slice(0,2),[org,site]);
        assert.ok(args[2].includes('pin0A'));assert.match(q,/r.id=any\(\$3::text\[\]\)/);
        const x=structuredClone(inventory);
        if(flags.deleted)x.assets[0].status='deleted';
        if(flags.missingLink)x.links=[];
        if(flags.foreignAsset)x.assets[0].organization_id=randomUUID();
        return {rows:[x]};
      }
      if(q.includes('public.mobile_sync_visible_v2')){
        assert.ok(rls&&subject&&number===1);assert.deepEqual(args,[subject,org,site]);
        assert.match(q,/order by v.created_at desc,v.id/);
        log.push('sync');
        const lists=listsFor(subject);
        if(flags.covers){
          for(const [i,[,,row]] of lists.reserves.items.entries()){
            Object.assign(row,{version:1,photo_uri:flags.covers[i-1]?.uri??row.photo_uri??null,
              photo_annotations:[],photos:[],deleted_at:null});
          }
          if(flags.annotated)lists.reserves.items[2][2].photo_annotations=[{x:1}];
        }
        if(flags.otherTenant)lists.site_plans.items[0][2].organization_id=randomUUID();
        if(flags.badRevision)lists.reserves.items[0][1]='invalid';
        if(flags.duplicate)lists.reserves.items[1]=lists.reserves.items[0];
        if(flags.delta)lists.reserves.items[0][2]=null;
        if(flags.wrongOwner)lists.site_plans.owner=randomUUID();
        return {rows:[{...lists,exact_reserves:!flags.notExact,exact_site_plans:true}]};
      }
      if(q.includes('public.server_plan_read_v2')||q.includes('public.plan_open_visible')){
        const user=q.includes('public.plan_open_visible');
        assert.equal(rls,user);assert.ok(args[2].length<=8);
        if(user)assert.equal(subject,args[0]);
        log.push(user?'actor':'service');
        const result=args[2].map(plan=>{
          const get=compare=>structuredClone(response(args[0],plan,compare)[user?'visible':'service']);
          const opened=get(false),compared=get(true);
          if(user){
            // Deliberately change jsonb object order independently of wire order.
            compared.plans=compared.plans.map(({id,file_type,revision_number})=>({id,file_type,revision_number}));
            if(flags.partialPins)opened.pins=[];
            if(flags.reordered)compared.plans.reverse();
            if(flags.foreign)compared.org=randomUUID();
          }else{
            for(const view of [opened,compared])view.authority.not_replicated='internal';
            if(flags.public)opened.control.documents_private=false;
            if(flags.privateComparison)compared.review.examples=opened.review.examples;
            if(flags.invalidReview)opened.review.examples[0].source_asset=randomUUID();
          }
          return {id:plan,opened,compared};
        });
        return {rows:flags.skip&&user?result.slice(1):result};
      }
      if(q==='COMMIT'||q==='ROLLBACK'){log.push(q);return {command:q};}
      assert.match(q,/^(BEGIN ISOLATION LEVEL REPEATABLE READ|SET LOCAL )/);
    }};
  }};
  const options={source:{org,site,epoch,generation,snapshotId,approved,issuer},pool,
    auth:{async getUser(token){
      return {data:{user:{id:approved[sessions.findIndex(s=>s.token===token)].actor}}};
    }},async sessionsForSite(){return flags.partialRoster?sessions.slice(1):sessions;},
    async verifyFrozenSource(request){
      assert.deepEqual(request,{...scope,snapshotId,approved,syncLists:options.source.syncLists??false,
        photos:options.source.photos??false,...(options.deferredCovers?{
          deferredDigest:createHash('sha256').update(JSON.stringify(options.deferredCovers.entries)).digest('hex'),
          expiry:options.deferredCovers.expiry}:{})});
      freezes++;return !(flags.thaw&&freezes===2);
    },async verifyAsset(){log.push('asset');return !flags.badStorage;}};
  function photos(){
    const sha=x=>createHash('sha256').update(x).digest('hex');
    const account='d'.repeat(32),bucket='fixture-photos',plans='fixture-plans',bytes=2048,etag='a'.repeat(32);
    const proof=sha(['eu1',org,picture,'r2','photos',sha(key),'ready','','','','',''].join('\n'));
    const rows=[[sha(key),proof,bytes,etag,false]];
    options.source.syncLists=true;options.source.photos=true;
    options.photoRegistry=createJournalPhotoRegistry({rows,scopePin:sha(JSON.stringify(rows)),account,bucket,plans});
    options.readPhotoEvidence=async request=>{
      assert.ok(approved.some(x=>x.actor===request.actor));assert.equal(request.snapshotId,snapshotId);
      assert.deepEqual(request.scope,scope);
      const heads=new Map([[key,{ok:true,account,bucket,key,bytes,etag,format:'image/jpeg',
        modified:'Fri, 01 Jan 2021 00:00:00 GMT'}]]);
      if(flags.badHead)heads.get(key).etag='b'.repeat(32);
      return {heads,expected:{assets:1,links:1,photos:flags.wrongTotal?2:1+(flags.covers?.length??0),supabase:0,unassigned:0}};
    };
  }
  return {options,flags,log,expected,photos,run:()=>collectInitialPlanViews(options)};
}

test('two authorized accounts, nine plans, opened and compared views match all independent fixture bytes',async()=>{
  const f=fixture();
  const result=await f.run();
  assert.deepEqual(result,f.expected());
  assert.equal(JSON.parse(result.manifest).at(-1).length,36);
  assert.equal(f.log.filter(v=>v==='asset').length,9);
  assert.equal(f.log.filter(v=>v==='actor').length,4);
  assert.equal(f.log.filter(v=>v==='service').length,4);
  assert.equal(f.log.filter(v=>v==='COMMIT').length,2);
  assert.equal(f.log.filter(v=>v==='sync').length,0);
  assert.doesNotMatch(JSON.stringify(result),/internal|Pilot|canEdit|btmedia|prepared|test\./);
});

test('explicit mobile coverage uses complete ordered RLS rows under the same actor snapshot',async()=>{
  const f=fixture();f.options.source.syncLists=true;
  const result=await f.run();
  assert.deepEqual(result,f.expected());
  assert.equal(JSON.parse(result.manifest).at(-1).length,40);
  assert.equal(f.log.filter(v=>v==='sync').length,2);
  assert.doesNotMatch(result.manifest,/unplaced|archived_at|description|123\/44/);
  for(const name of ['otherTenant','badRevision','duplicate','delta','wrongOwner','notExact']){
    const x=fixture();x.options.source.syncLists=true;x.flags[name]=true;
    await assert.rejects(x.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/,name);
  }
  const x=fixture();x.options.source.syncLists='yes';
  await assert.rejects(x.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
});

test('missing rights, stale snapshot, incomplete coverage or bad asset never produce a candidate',async()=>{
  for(const name of ['partialRoster','notLocked','revoked','version','rls','partial','skip','wrongAsset','badStorage',
    'partialPins','public','privateComparison','invalidReview','foreign','reordered','thaw']){
    const f=fixture();f.flags[name]=true;
    await assert.rejects(f.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/,name);
  }
  for(const name of ['verifyAsset','verifyFrozenSource','sessionsForSite']){
    const f=fixture();delete f.options[name];await assert.rejects(f.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/,name);
  }
  for(const patch of [{role:'super_admin'},{role:'sous_traitant'},{approvedUntil:Date.now()-1},{mediaUntil:Date.now()-1}]){
    const f=fixture();Object.assign(f.options.source.approved[0],patch);
    await assert.rejects(f.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
  }
});

test('independently approved PDF deadlines apply only to eligible normal PDF views',async()=>{
  const f=fixture(true);f.options.source.syncLists=true;
  const stages=[];
  f.options.pdfIndex={accept(row){
    assert.ok(Object.isFrozen(row)&&Object.isFrozen(row.query));
    stages.push(row);
  }};
  const result=await f.run();
  assert.deepEqual(result,f.expected());
  assert.equal(JSON.parse(result.manifest).at(-1).length,56);
  assert.equal(stages.length,16);
  assert.ok(stages.every(x=>x.query.compare===false&&x.query.plan!=='p0'&&Number.isSafeInteger(x.mediaUntil)));
  const x=fixture(true);
  x.options.source.approved[0].mediaUntil=x.options.source.approved[0].approvedUntil+1000;
  await assert.rejects(x.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
  const y=fixture(true);
  y.options.pdfIndex={accept(){throw Error('private data');}};
  await assert.rejects(y.run(),{message:'PLAN_JOURNAL_SOURCE_UNAVAILABLE'});
});

test('one verified photo group per actor requires full sync, independent counts and matching HEADs',async()=>{
  const f=fixture(true);f.photos();
  const result=await f.run();
  assert.equal(result.photoViews.length,2);
  const entries=new Map(JSON.parse(result.manifest).at(-1));
  assert.equal(entries.size,58);
  for(const view of result.photoViews){
    const payload=JSON.parse(view.payload);
    assert.equal(payload.entries.length,1);
    assert.equal(entries.get(payload.selection),createHash('sha256').update(view.payload).digest('hex'));
    assert.doesNotMatch(view.payload,/cover.jpg|btmedia|pin0A|fixture-photos/);
  }
  for(const key of ['deleted','missingLink','foreignAsset','badHead','wrongTotal']){
    const x=fixture();x.photos();x.flags[key]=true;
    await assert.rejects(x.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/,key);
  }
  const x=fixture();x.photos();x.options.source.syncLists=false;
  await assert.rejects(x.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
});

test('only individually authorized Android covers are absent from the live rows, without changing the original count',async()=>{
  const make=()=>{
    const f=fixture(true);f.photos();
    const {org,site,epoch,snapshotId}=f.options.source;
    const entries=[1,2,3].map(i=>({reserve:'pin'+i+'A',plan:'p'+i,version:1,
      uri:'file:///data/user/0/com.buildtrack.app/files/photos/reserve_170000000000'+i+'_abcde.jpg'}));
    f.flags.covers=structuredClone(entries);
    f.options.deferredCovers={org,site,epoch,snapshotId,entries,expiry:Date.now()+60000};
    return f;
  };
  const f=make(),out=await f.run();
  assert.equal(out.photoViews.length,2);
  assert.ok(!JSON.stringify(out).includes('file:'));
  assert.ok(f.flags.covers.every(c=>c.uri.startsWith('file:')));
  for(const change of [f=>delete f.options.deferredCovers,f=>f.options.deferredCovers.entries.pop(),
    f=>f.options.deferredCovers.entries[0].version++,f=>f.options.deferredCovers.entries[0].plan='p0',
    f=>f.options.deferredCovers.epoch=randomUUID(),f=>f.flags.annotated=true,
    f=>f.options.deferredCovers.expiry=Date.now()-1]){
    const x=make();change(x);await assert.rejects(x.run(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
  }
});
