import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createPrivatePdfIndex} from './plan-journal-pdf-index-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';

// Exercise the real Vercel pin serializer without importing storage clients.
const ts=readFileSync(new URL('../vercel-app/lib/plan-pdf-eu.ts',import.meta.url),'utf8')
  .replace(/^import (?!.*node:crypto).*$/gm,'');
const {pdfPin}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(ts)).toString('base64'));
const sha=s=>createHash('sha256').update(s).digest('hex');
const digest=x=>sha(JSON.stringify(x));
const denied={message:'PLAN_PDF_INDEX_CLOSED'};
function setup(count=2,people=2,photos=1){
  const org=randomUUID(),site='ecole',account='f'.repeat(32),bucket='private-plans';
  const scope={org,site,epoch:randomUUID(),generation:randomUUID(),revision:'0'};
  const approved=Array.from({length:people},(_,i)=>({actor:randomUUID(),role:i?'conducteur':'admin',
    permissionsOverride:{canEdit:!i},mediaUntil:Date.now()+150000,approvedUntil:Date.now()+300000}));
  const inventory=[],expected=[],views=[];
  const plans=Array.from({length:count},(_,i)=>({id:'étage-'+i,file_type:'pdf',revision_number:i===0?null:i}));
  for(const [i,meta] of plans.entries()){
    const {id:plan,revision_number}=meta;
    const asset_id=randomUUID(),key='plans/école '+i,ref='btmedia://'+asset_id;
    const etag=sha('dest'+i).slice(0,32),size=8192+i;
    const candidate={provider:'r2',organization_id:org,asset_id,bucket:'documents',status:'ready',
      object_key:key,legacy_url:null,resource_type:'site_plans',resource_id:plan};
    const uploaded_at='2026-01-03T08:03:00.000Z';
    const selection={id:plan,uri:ref,revision_number,uploaded_at};
    const proof=sha(['eu1',org,asset_id,'r2','documents',sha(key),'ready',plan,site,
      String(revision_number??''),uploaded_at,sha(ref)].join('\n'));
    inventory.push([sha(key),proof,size,etag,true]);
    const binding=digest([2,org,site,plan,asset_id,'source',1]);
    const revision=digest([1,binding,uploaded_at,revision_number]);
    const pin=pdfPin(account,bucket,{org,site,id:plan,assetId:asset_id,key,ref,revision});
    expected.push([pin,etag,size].join(':'));
    for(const {actor,role,permissionsOverride,mediaUntil} of approved){
      const query={org,site,actor,plan,compare:false};
      const payload=JSON.stringify({visible:{actor,org,site:{id:site},plan:selection,plans},
        service:{authority:{user_id:actor,organization_id:org,role,permissions_override:permissionsOverride,
          membership_status:'active'},project:site,plan,control:{enabled:true,documents_private:true,photos_private:true},
          candidates:[candidate],uri:ref,uploaded_at,revision_number,
          prepared:{assetId:asset_id,etag:'source',version:2,manifest:{version:2,binding}}}});
      views.push({query,payload,mediaUntil});
    }
  }
  for(let i=0;i<photos;i++)inventory.push([sha('photo'+i),sha('other'),128,'a'.repeat(32),false]);
  inventory.sort((a,b)=>a[0]<b[0]?-1:1);
  const config={scope,approved,inventory,account,bucket,scopePin:digest(inventory)};
  const result=buildPlanJournalManifest(scope,views);
  return {config,views,result,expected:expected.sort().join(',')};
}
function load({config,views}){
  const index=createPrivatePdfIndex(config);
  for(const row of views)index.accept(row);
  return index;
}

test('75 EU PDFs, 855 unrelated images and 9 actors yield only 75 private, sorted Vercel pins',async()=>{
  const rig=setup(75,9,855);
  rig.views.reverse();
  const index=load(rig);
  const handle=index.finish(rig.result);
  assert.equal(JSON.stringify(handle),'{"count":75}');
  assert.equal(JSON.stringify(index),'{}');
  assert.throws(()=>index.finish(rig.result),denied);
  let calls=0;
  await handle.writeTo((name,value)=>{
    calls++;
    return name==='PLAN_PDF_EU_INDEX'&&value===rig.expected&&value.split(',').length===75;
  });
  await assert.rejects(handle.writeTo(()=>{calls++;return true;}),denied);
  assert.equal(calls,1);
});

test('wrong inventory pin, role, size, class, key, fingerprint and partial scope all close',()=>{
  for(const change of [
    c=>c.scopePin=sha('other'),c=>c.inventory.reverse(),c=>c.inventory.push(c.inventory[0]),
    c=>c.approved[0].role='other',c=>c.approved[0].permissionsOverride={},c=>c.approved[0].mediaUntil=1,
    c=>c.inventory.find(r=>r[4])[4]=false,c=>c.inventory.find(r=>!r[4])[4]=true,
    c=>c.inventory.find(r=>r[4])[1]=sha('foreign'),c=>c.inventory.find(r=>r[4])[2]=0,
    c=>c.inventory.find(r=>r[4])[3]='invalid',c=>c.inventory.find(r=>r[4])[0]=sha('other'),
    c=>c.approved.pop(),c=>c.scope.epoch=randomUUID(),c=>c.scope.revision='1',
  ]){
    const rig=setup();
    change(rig.config);
    if(rig.config.scopePin!==sha('other'))rig.config.scopePin=digest(rig.config.inventory);
    assert.throws(()=>load(rig).finish(rig.result),denied);
  }
  for(const mutate of [rows=>rows.pop(),rows=>rows.push(rows[0]),rows=>rows.splice(0,2)]){
    const rig=setup();
    mutate(rig.views);
    assert.throws(()=>load(rig).finish(rig.result),denied);
  }
});

test('actor disagreement, even with a valid alternative file binding, permanently closes collection',()=>{
  const {config,views,result}=setup();
  const index=createPrivatePdfIndex(config);
  index.accept(views[0]);
  const data=JSON.parse(views[1].payload);
  const {prepared}=data.service;
  prepared.etag='other';
  prepared.manifest.binding=digest([2,config.scope.org,config.scope.site,views[1].query.plan,prepared.assetId,'other',1]);
  assert.throws(()=>index.accept({...views[1],payload:JSON.stringify(data)}),denied);
  assert.throws(()=>index.accept(views[1]),denied);
  assert.throws(()=>index.finish(result),denied);
});

test('a different final manifest and any failed or uncertain private handoff cannot be reused',async()=>{
  const rig=setup();
  const partial=buildPlanJournalManifest(rig.config.scope,rig.views.slice(1));
  assert.throws(()=>load(rig).finish(partial),denied);
  for(const fault of [()=>false,()=>{throw Error('private sink details');},undefined]){
    const handle=load(rig).finish(rig.result);
    await assert.rejects(handle.writeTo(fault),denied);
    await assert.rejects(handle.writeTo(()=>true),denied);
  }
});
