import test from 'node:test';
import assert from 'node:assert/strict';
import {mobilePages,readMobileSnapshots} from './plan-sync-export-v3.mjs';

const actor='10000000-0000-4000-8000-000000000022',org='20000000-0000-4000-8000-000000000033';
const site='sample',scope={actor,org,site};
const row=(id,data={})=>[id,'123/45/(0,1)',{id,organization_id:org,chantier_id:site,...data}];
const list=(kind,items=[])=>({owner:actor,kind,org,count:items.length,items});
const pair=(items=[],sheets=[])=>({reserves:list('reserves',items),site_plans:list('site_plans',sheets)});
const pages=x=>mobilePages(x,{...scope,control:{enabled:true}});

test('both empty-known RPCs and both independent inventories are checked in one scoped statement',async()=>{
  const data=pair([row('r')],[row('p')]);
  const result={...data,exact_reserves:true,exact_site_plans:true};
  let calls=0;
  const query=async (q,args)=>{
    ++calls;
    assert.deepEqual(args,[actor,org,site]);
    assert.match(q,/current_user='authenticated' and auth.uid\(\)=\$1::uuid/);
    assert.match(q,/public.auth_user_org\(\)=\$2::text::uuid/);
    for(const kind of ['reserves','site_plans']) {
      assert.ok(q.includes("public.mobile_sync_visible_v2('"+kind+"',$1::uuid,$2::text,'{}'::jsonb)"));
      assert.ok(q.includes("from public."+kind+" "));
      assert.ok(q.includes("=(s."+kind+"->'items')"));
    }
    for(const part of ['limit 2001','order by v.created_at desc,v.id','pg_column_size','<=262144',
      'v.site is not distinct from $3::text','tableoid::text','xmin::text','ctid::text']) {
      assert.equal(q.split(part).length,3);
    }
    return {rows:[result]};
  };
  assert.deepEqual(await readMobileSnapshots({query},scope),data);
  await assert.rejects(readMobileSnapshots({query},{...scope,site:'*'}),/SYNC_SCOPE/);
  assert.equal(calls,1);
  for(const rows of [[],[result,result],[{...result,exact_reserves:false}],[{...result,exact_site_plans:null}]]) {
    await assert.rejects(readMobileSnapshots({query:async()=>({rows})},scope),/SYNC_INVENTORY/);
  }
});

test('UTF-8 pages preserve all triples, original order, empty lists and per-collection totals',()=>{
  const items=Array.from({length:941},(_,i)=>row('Réserve-'+i,{title:'é'.repeat(150),plan_id:i>80?null:'p'}));
  const sheets=Array.from({length:80},(_,i)=>row('p'+i,{file_deleted_at:i<5?'archived':null}));
  const output=pages(pair(items,sheets));
  for(const [kind,expected] of [['reserves',items],['site_plans',sheets]]) {
    const parts=output.filter(x=>x.kind===kind);
    if(kind==='reserves')assert.ok(parts.length>1);
    parts.forEach((part,i)=>{
      assert.equal(part.page,i);
      assert.equal(part.pageCount,parts.length);
      assert.equal(part.rowCount,expected.length);
      assert.ok(Buffer.byteLength(part.rows)<=98304);
    });
    assert.deepEqual(parts.flatMap(part=>JSON.parse(part.rows)),expected);
  }
  assert.deepEqual(pages(pair()),['reserves','site_plans'].map(kind=>({kind,page:0,rows:'[]',pageCount:1,rowCount:0})));
});

test('one byte over the UTF-8 limit, too many pages, oversized known maps and snapshots are refused',()=>{
  const fixed=Buffer.byteLength(JSON.stringify([row('k',{title:''})]));
  const size=98304-fixed;
  const title='é'.repeat(Math.floor(size/2))+'x'.repeat(size%2);
  assert.equal(Buffer.byteLength(pages(pair([row('k',{title})]))[0].rows),98304);
  assert.throws(()=>pages(pair([row('k',{title:title+'x'})])),/SYNC_SIZE/);
  for(const entries of [
    Array.from({length:65},(_,i)=>row(String(i),{title:'é'.repeat(26000)})),
    Array.from({length:1001},(_,i)=>row(String(i).padStart(255,'x'))),
    Array.from({length:50},(_,i)=>row(String(i),{title:'a'.repeat(85000)})),
    Array.from({length:50},(_,i)=>row(String(i),{title:'é'.repeat(42500)})),
    Array.from({length:800},(_,i)=>row(String(i).padStart(200,'"'))),
  ]) assert.throws(()=>pages(pair(entries)),/SYNC_SIZE/);
});

test('a fallback, partial answer, stale owner, non-scoped row or malformed tuple token aborts the pair',()=>{
  const ok=pair([row('r')]);
  for(const change of [{owner:org},{org:null},{org:actor},{count:0},{fallback:true},{items:null},
    {kind:'site_plans'},{count:2001,items:Array(2001).fill(row('r'))}]) {
    assert.throws(()=>pages({...ok,reserves:{...ok.reserves,...change}}),/SYNC_/);
  }
  for(const bad of [{reserves:ok.reserves},{...ok,site_plans:{fallback:true}},null,
    pair([row('r'),row('r')]),pair([], [row('p',{chantier_id:'other'})]),
    pair([row('r',{organization_id:actor})]),pair([row('r',{id:'other'})]),pair([row('')]),
    pair([['r','123/45/(0,1)',null]]),pair([['r','1']]),pair([null])]) {
    assert.throws(()=>pages(bad),/SYNC_/);
  }
  for(const rev of [null,1,'','abc','123/45/(0)','123/45/(0,1)more','123/45/(0,1)\n','123/45/(-1,1)']) {
    assert.throws(()=>pages(pair([['r',rev,row('r')[2]]])),/SYNC_ROW/);
  }
});
