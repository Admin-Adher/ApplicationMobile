import {describe,expect,it,vi} from 'vitest';
import {planMemory} from '../vercel-app/lib/copilot-memory';

const scope={projectId:'site',planId:'target',assetId:'target-pdf',page:1,lang:'fr' as const};
const example={category:'bedroom',signature:[1,3,120,52,...Array.from({length:100},(_,i)=>i%12)]};
function source(plan:string,asset:string,sample:unknown=example){
  return {source_plan:plan,source_asset:asset,example:sample};
}

function fixture(rows:unknown[],visible=['p1','p2','p3']){
  const table={
    select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),is:vi.fn().mockReturnThis(),
    in:vi.fn().mockReturnThis(),or:vi.fn().mockResolvedValue({data:visible.map(id=>({id}))}),
  };
  const from=vi.fn(()=>table);
  const context={org:'org',user:{from}};
  const samples=vi.fn().mockResolvedValue({data:rows});
  const memory=vi.fn().mockResolvedValue({data:{version:2,revisions:[],metersPerWidth:18}});
  const rpc=vi.fn((name:string,params:unknown)=>{
    if(name==='plan_room_examples')return samples(params);
    if(name==='plan_review_memory')return memory(params);
    if(name==='plan_room_candidates')return Promise.resolve({data:[]});
    throw Error('unexpected RPC');
  });
  const auth={authority:{userId:'owner'},supabase:{rpc}};
  const read=(enabled=true)=>planMemory(auth as never,context as never,
    enabled?{...scope,roomExamples:true}:scope);
  return {read,table,from,samples,memory};
}

describe('Personal examples on other PDFs',()=>{
  it('only loads examples for an opted-in reader and never trusts extra memory fields',async()=>{
    const f=fixture([source('p1','a')]);
    f.memory.mockResolvedValueOnce({data:{version:2,revisions:[],examples:[['private']],references:[{}]}});
    expect(await f.read(false)).toEqual({version:2,revisions:[]});
    expect(f.samples).not.toHaveBeenCalled();
    expect(f.from).not.toHaveBeenCalled();
  });

  it('uses the authenticated owner and checks every source with caller permissions before grouping by asset',async()=>{
    const f=fixture([source('p1','a'),source('p2','a'),source('p3','b'),source('hidden','c'),
      source('p1',scope.assetId),source(scope.planId,'other')]);
    const response=await f.read();
    expect(f.samples).toHaveBeenCalledWith({p_owner:'owner',p_org:'org',p_site:'site',p_target:'target-pdf'});
    expect(f.from).toHaveBeenCalledWith('site_plans');
    expect(f.table.in).toHaveBeenCalledWith('id',['p1','p2','p3','hidden']);
    expect(f.table.eq).toHaveBeenCalledWith('organization_id','org');
    expect(f.table.eq).toHaveBeenCalledWith('chantier_id','site');
    expect(f.table.eq).toHaveBeenCalledWith('file_type','pdf');
    for (const column of ['deleted_at','file_deleted_at','replaced_by_plan_id'])
      expect(f.table.is).toHaveBeenCalledWith(column,null);
    expect(f.table.or).toHaveBeenCalledWith('is_latest_revision.is.null,is_latest_revision.eq.true');
    expect(response).toEqual({version:2,revisions:[],metersPerWidth:18,examples:[[example,example],[example]]});
    f.table.or.mockResolvedValueOnce({data:[]});
    expect(await f.read()).not.toHaveProperty('examples');
  });

  it('discards invalid signatures, malformed rows and unrecognized categories',async()=>{
    const f=fixture([null,{},source('p1','a',null),source('p1','a',{category:'private note',signature:example.signature}),
      source('p1','a',{...example,signature:[1,2]}),
      source('p1','a',{...example,signature:[...example.signature.slice(0,-1),32]}),
      source('p1','a',{...example,signature:[...example.signature.slice(0,-1),'private note']}),
      source('p1','a',{...example,signature:[2,...example.signature.slice(1)]}),source('p2','b')]);
    expect((await f.read()).examples).toEqual([[example]]);
  });

  it('bounds samples per PDF and total PDFs and ignores oversized results',async()=>{
    const ids=Array.from({length:20},(_,i)=>'p'+i);
    const f=fixture([...Array.from({length:40},()=>source('p0','a0')),
      ...ids.map((id,i)=>source(id,'a'+i))],ids);
    const {examples}=await f.read();
    expect(examples).toHaveLength(16);
    expect(examples?.[0]).toHaveLength(32);
    f.samples.mockResolvedValueOnce({data:Array.from({length:513},()=>source('p1','a'))});
    expect(await f.read()).not.toHaveProperty('examples');
  });

  it('preserves same-sheet feedback when optional storage or RLS fails, and propagates revision conflicts',async()=>{
    const f=fixture([source('p1','a')]);
    const expected={version:2,revisions:[],metersPerWidth:18};
    f.samples.mockRejectedValueOnce(Error('offline'));
    expect(await f.read()).toEqual(expected);
    f.samples.mockResolvedValueOnce({data:[source('p1','a')],error:{code:'unavailable'}});
    expect(await f.read()).toEqual(expected);
    f.table.or.mockRejectedValueOnce(Error('RLS unavailable'));
    expect(await f.read()).toEqual(expected);
    f.table.or.mockResolvedValueOnce({data:[{id:'p1'}],error:{code:'forbidden'}});
    expect(await f.read()).toEqual(expected);
    f.memory.mockResolvedValueOnce({data:{code:'CONFLICT'}});
    await expect(f.read()).rejects.toMatchObject({code:'CONFLICT'});
  });
});
