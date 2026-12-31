import {afterEach,describe,expect,it,vi} from 'vitest';
import {community,kinds,parseCommunity,type CommunityRequest,type Sample} from '../vercel-app/lib/volume-community';
import type {StoreCall} from '../vercel-app/lib/volume-profile';

const shape=(n=80,kind:Sample['kind']='beds'):Sample=>({kind,values:Array(24).fill(n)});
const read=(owner='reader',projectId='site'):CommunityRequest=>({owner,projectId,action:'read'});
const submit=(owner:string,projectId:string,...batch:Sample[]):CommunityRequest=>({
  owner,projectId,action:'contribute',samples:batch.length?batch:[shape()],
});
const learn=(owner:string,projectId:string,sample:Sample):CommunityRequest=>({owner,projectId,action:'learn',samples:[sample]});
const withdraw=(owner:string,projectId:string):CommunityRequest=>({owner,projectId,action:'withdraw'});
const status=(n:number)=>new Response(null,{status:n});
const stored=(body:string,tag='"v1"',length=String(body.length))=>
  new Response(body,{headers:{etag:tag,'content-length':length}});
function store(){
  let value:string|undefined,revision=0,conflicts=0;
  const tag=()=>'"r'+revision+'"';
  const call:StoreCall=async({method,headers,body})=>{
    if(method==='GET')return value===undefined?status(404):stored(value,tag());
    if(value===undefined?headers?.['If-None-Match']!=='*':headers?.['If-Match']!==tag()){
      conflicts++;return status(412);
    }
    expect(headers?.['Cache-Control']).toBe('private, no-store');
    expect(headers?.['Content-Type']).toBe('application/octet-stream');
    expect(body).toBeTruthy();
    value=body;revision++;
    return status(200);
  };
  return {call,run:(request:CommunityRequest,org='org')=>community(request,org,call),
    revision:()=>revision,conflicts:()=>conflicts,body:()=>value!};
}
afterEach(()=>{vi.restoreAllMocks();});

describe('Strict numeric contribution schema',()=>{
  const valid=submit('editor','site',shape(0),shape(248));
  it('accepts both endpoints and exactly two examples of each known kind',()=>{
    const batch=kinds.flatMap(k=>[shape(0,k),shape(248,k)]);
    expect(batch).toHaveLength(2*kinds.length);
    const full=submit('a','s',...batch);
    for(const request of [full,valid,learn('a','s',shape()),read(),withdraw('a','s')])expect(parseCommunity(request)).toEqual(request);
    expect(parseCommunity({...valid,action:'learn'})).toBeUndefined();
    expect(parseCommunity({...valid,action:'learn',samples:[shape(),shape()]})).toBeUndefined();
    expect(parseCommunity({...full,samples:[...batch,shape()]})).toBeUndefined();
    expect(parseCommunity(submit('a','s',shape(),shape(),shape()))).toBeUndefined();
    expect(parseCommunity(submit('a','s',shape(),shape()))?.samples).toHaveLength(1);
  });
  it('refuses arbitrary metadata, malformed actions, identities, sparse arrays and unquantized bins',async()=>{
    const base=shape(),bad:unknown[]=[undefined,[],null,{},'string',{...valid,action:'delete'},
      {...valid,org:'other'},{...valid,planId:'extra'},{...valid,samples:[]},{...valid,samples:[null]},
      {...valid,samples:[{...base,kind:'private'}]},{...valid,samples:[{...base,name:'extra'}]},
      {...read(),samples:[]},{...withdraw('a','s'),samples:[base]},{...read(),action:'contribute'},
      {...valid,owner:' a'},{...valid,owner:'one\nuser'},{...valid,projectId:'\ud800'},
      {...valid,owner:''},{...valid,projectId:'a'.repeat(256)}];
    for(const values of [[],new Array(24),Array(25).fill(8),Array(23).fill(8),Array(24).fill('8'),
      ...[true,null,NaN,Infinity,-8,4,8.5,255,256].map(n=>[...Array(23).fill(8),n])]){
      bad.push({...valid,samples:[{...base,values}]});
    }
    for(const value of bad)expect(parseCommunity(value)).toBeUndefined();
    const call=vi.fn<StoreCall>();
    await expect(community({...valid,samples:[]},'org',call)).rejects.toThrow('INPUT');
    await expect(community(valid,'',call)).rejects.toThrow('INPUT');
    expect(call).not.toHaveBeenCalled();
  });
});

describe('Append-only shape vocabulary',()=>{
  const legacy=['basins','baths','toilets','bidets','beds','sofas','wardrobes','nightstands','consoles',
    'insetCounters','bathSurrounds','headboardBackings','stairs','tables','armchairs','chairs','loungers'] as const;
  const added=['islands','cooktops','singleSinks','doubleSinks','counterSeats','lowTables','sideTables',
    'coffeeTables','benches','bayCabinets','serviceSinks','serviceCabinets','wallFaces','glazingFaces',
    'doorFrames','partitionFaces',
  'serviceCounters','caseworkLinings','rugs','decks','walkways',
  'tapDetails','basinBacks','postDetails','railDetails','thresholdDetails',
  'jambDetails','trackDetails','swingDetails','openingDetails','passageDetails',
  'hallDetails','sideEntries','suiteEntries','sliderEntries','coverEdges',
  'slabEdges',
  'hingedDoor','doubleLeafDoor','slidingDoor','pocketDoor','foldingDoor',
  'fixedWindow','hingedWindow','slidingWindow','frenchDoor','slidingBay',
  'facadeWall','interiorWall','partyWall','solidPartition','glassPartition','lowPartition',
  'straightStair','quarterStair','halfStair','angledLandingStair'
  ] as const;
  it('reads canonical v1 rows without rewriting them and retains them after a contribution and withdrawal',async()=>{
    expect(kinds).toEqual([...legacy,...added]);
    const now=Date.now();
    const entry={account:'a'.repeat(64),site:'b'.repeat(64),times:legacy.map(()=>now),
      samples:legacy.map((kind,i)=>shape(i?144:16,kind))};
    const original=JSON.stringify({version:1,entries:[entry]});
    let body=original,writes=0;
    const call:StoreCall=async args=>{
      if(args.method==='GET')return stored(body);
      expect(args.headers?.['If-Match']).toBe('"v1"');
      writes++;body=args.body!;return status(200);
    };
    const run=(request:CommunityRequest)=>community(request,'org',call);
    const prior=await run(read());
    expect(prior.models).toEqual([shape(20,'basins')]);
    expect(writes).toBe(0);
    await run(learn('editor','site',shape(224,'islands')));
    expect((await run(read())).models).toEqual([...prior.models,shape(228,'islands')]);
    expect(JSON.parse(body).entries[0]).toEqual(entry);
    expect(await run(withdraw('editor','site'))).toEqual(prior);
    expect(body).toBe(original);
  });
  it.each(added)('shares and revokes %s across organisations using only numeric prototypes',async kind=>{
    const db=store(),reader=()=>db.run(read('second','site-b'),'org-b');
    const vote=learn('first','site-a',shape(80,kind));
    expect(parseCommunity({...vote,samples:[{...shape(80,kind),x:1}]})).toBeUndefined();
    const saved=await db.run(vote,'org-a');
    expect(saved).toEqual({models:[shape(84,kind)],contributed:true});
    expect(await reader()).toEqual({...saved,contributed:false});
    await db.run(withdraw('second','site-b'),'org-b');
    expect(await reader()).toEqual({...saved,contributed:false});
    await db.run(withdraw('first','site-a'),'org-a');
    expect(await reader()).toEqual({models:[],contributed:false});
  });
  it('keeps coarse and specific confirmations while suppressing ambiguous sibling styles',async()=>{
    const db=store();
    await db.run(learn('a','s',shape(80,'glazingFaces')));
    const first=await db.run(learn('a','s',shape(80,'fixedWindow')));
    expect(first.models).toEqual([shape(84,'glazingFaces'),shape(84,'fixedWindow')]);
    await db.run(learn('b','t',shape(80,'slidingWindow')));
    expect((await db.run(read())).models).toEqual([shape(84,'glazingFaces')]);
    expect((await db.run(withdraw('b','t'))).models).toEqual(first.models);
    expect((await db.run(withdraw('a','s'))).models).toEqual([]);
  });
  it('preserves a full row when a third style replaces only one peer',async()=>{
    const db=store(),batch=kinds.flatMap(k=>[shape(24,k),shape(224,k)]);
    await db.run(submit('editor','site',...batch));
    await db.run(learn('editor','site',shape(160,'angledLandingStair')));
    const row=JSON.parse(db.body()).entries[0];
    expect(row.samples).toEqual([...batch.slice(0,-2),shape(160,'angledLandingStair'),shape(224,'angledLandingStair')]);
    expect(row.times).toHaveLength(2*kinds.length);
    expect((await db.run(read('editor','site'))).contributed).toBe(true);
  });
});

describe('Private rows and shared prototypes',()=>{
  it('exposes only the caller’s exact membership and no raw identifiers even inside storage',async()=>{
    const db=store(),owner='opaque-user',project='opaque-site',org='opaque-tenant';
    const empty={models:[],contributed:false};
    expect(await db.run(read())).toEqual(empty);
    expect(await db.run(withdraw(owner,project),org)).toEqual(empty);
    expect(db.revision()).toBe(0);
    const shared={models:[shape(84)],contributed:false};
    expect(await db.run(submit(owner,project),org)).toEqual({...shared,contributed:true});
    for(const token of [org,owner,project])expect(db.body()).not.toContain(token);
    expect(await db.run(read(owner,project),'other')).toEqual(shared);
    expect(await db.run(read('another',project),org)).toEqual(shared);
    expect(await db.run(read(owner,'different'),org)).toEqual(shared);
    await db.run(submit(owner,'c'),'ab');
    expect(await db.run(read(owner,'bc'),'a')).toEqual(shared);
    await db.run(withdraw(owner,'bc'),'a');
    expect((await db.run(read(owner,'c'),'ab')).contributed).toBe(true);
    expect((await db.run(read(owner,project),org)).contributed).toBe(true);
  });
  it('shares one voluntary example immediately on the same and other accounts, projects and organisations',async()=>{
    const db=store();
    const first=learn('a','s',{kind:'beds',values:Array.from({length:24},(_,i)=>i*8)});
    const output=await db.run(first);
    expect(output.contributed).toBe(true);
    expect(output.models).toHaveLength(1);
    const [model]=output.models;
    expect(Object.keys(model).sort()).toEqual(['kind','values']);
    expect(model.kind).toBe('beds');
    expect(model.values).toHaveLength(24);
    for(const [i,n] of model.values.entries()){
      expect(n%16).toBe(4);
      expect(Math.abs(n-i*8)).toBeLessThanOrEqual(4);
    }
    expect(await db.run(read('a','s'))).toEqual(output);
    for(const key of [read('b','s'),read('a','t'),read('b','t')]){
      expect(await db.run(key)).toEqual({...output,contributed:false});
      expect(await db.run(key,'other')).toEqual({...output,contributed:false});
    }
    expect(await db.run(withdraw('a','s'))).toEqual({models:[],contributed:false});
    expect((await db.run(read('b','t'))).models).toEqual([]);
  });
  it('learns distinct styles without erasing other categories and ignores a repeat',async()=>{
    const db=store();
    const add=(n:number,kind:Sample['kind']='beds')=>db.run(learn('a','p',shape(n,kind)));
    await add(16);await add(128);await add(224,'chairs');
    expect(await add(16)).toEqual({models:[shape(20),shape(132),shape(228,'chairs')],contributed:true});
    expect(db.revision()).toBe(3);
    expect((await add(64)).models).toEqual([shape(20),shape(68),shape(228,'chairs')]);
    expect((await db.run(submit('a','p',shape(32)))).models).toEqual([shape(36)]);
  });
  it('prefers independent agreement to one account claiming multiple incompatible labels or styles',async()=>{
    const db=store();
    for(let i=0;i<8;i++)await db.run(submit('a','p'+i,shape(80,'sofas')),'team'+i);
    expect((await db.run(submit('b','p',shape(80)))).models).toEqual([]);
    expect((await db.run(submit('c','p',shape(80)))).models).toEqual([shape(84)]);
    const styles=store();
    await styles.run(submit('a','q',shape(0),shape(64)));
    expect((await styles.run(submit('b','p',shape(160)))).models).toEqual([shape(4),shape(164)]);
  });
  it('returns disjoint output bins, one vote per account and an immediate recomputation on withdrawal',async()=>{
    const db=store();
    for(let i=0;i<8;i++)await db.run(submit('a','p'+i,shape(104),shape(96)));
    await db.run(submit('b','p1',shape(80)));
    expect(await db.run(submit('c','p1',shape(80)))).toEqual({contributed:true,models:[shape(84)]});
    expect(await db.run(read())).toEqual({contributed:false,models:[shape(84)]});
    expect(await db.run(withdraw('b','p1'))).toEqual({contributed:false,models:[shape(84)]});
    expect((await db.run(read('c','p1'))).contributed).toBe(true);
    await db.run(submit('b','p1',shape(80)));
    expect((await db.run(submit('b','p1',shape(240)))).models).toEqual([shape(84),shape(244)]);
    expect((await db.run(read('a','p1'))).contributed).toBe(true);
    await db.run(withdraw('a','p1'));
    expect((await db.run(read('a','p2'))).contributed).toBe(true);
  });
  it('enforces inclusive size and ratio bounds without bridging incompatible neighbours',async()=>{
    async function models(a:Sample,b:Sample,c:Sample){
      const db=store();
      await db.run(submit('a','s',a));await db.run(submit('b','s',b));
      return (await db.run(submit('c','t',c))).models;
    }
    expect(await models(shape(80),shape(80),shape(104))).toEqual([shape(84)]);
    expect(await models(shape(56),shape(80),shape(104))).toEqual([shape(68),shape(100)]);
    for(const index of [0,1,2,23]){
      const far=shape(104);far.values[index]=112;
      expect(await models(shape(80),shape(80),far)).toHaveLength(2);
    }
    const single=shape(80);single.values[4]=248;
    expect(await models(shape(80),shape(80),single)).toEqual([shape(84)]);
    expect(await models(shape(0),shape(0),shape(0))).toEqual([shape(4)]);
    expect(await models(shape(248),shape(248),shape(248))).toEqual([shape(244)]);
  });
  it('does not count copies or let replay extend the 180-day lifetime',async()=>{
    const time=vi.spyOn(Date,'now').mockReturnValue(1000000);
    const db=store(),a=submit('a','s',shape(),shape(192,'chairs'));
    await db.run(a);
    time.mockReturnValue(1000001);
    await db.run(submit('b','s'));
    await db.run(submit('c','t'));
    time.mockReturnValue(1000000+180*86400000-1);
    expect((await db.run({...a,samples:a.samples!.slice().reverse()})).models).toEqual([shape(84),shape(196,'chairs')]);
    expect(db.revision()).toBe(3);
    time.mockReturnValue(1000000+180*86400000);
    expect(await db.run(read('a','s'))).toEqual({models:[shape(84)],contributed:false});
    expect(db.revision()).toBe(3);
    await db.run(submit('d','s'));
    expect(JSON.parse(db.body()).entries).toHaveLength(3);
  });
  it('learning a new category does not extend the lifetime of unrelated examples',async()=>{
    const time=vi.spyOn(Date,'now').mockReturnValue(1000);
    const db=store();
    await db.run(learn('a','s',shape(16)));
    time.mockReturnValue(5000);
    await db.run(learn('a','s',shape(192,'tables')));
    time.mockReturnValue(1000+180*86400000);
    expect(await db.run(read('a','s'))).toEqual({models:[shape(196,'tables')],contributed:true});
  });
});

describe('Bounded conditional object updates',()=>{
  it('refreshes the winning object on a race and never silently resurrects a withdrawn row',async()=>{
    const db=store();
    await Promise.all([db.run(submit('a','s')),db.run(submit('b','s'))]);
    expect(db.conflicts()).toBe(1);
    expect((await db.run(submit('c','t'))).models).toHaveLength(1);
    let raced=false;
    const call:StoreCall=async args=>{
      if(!raced&&args.method==='PUT'){
        raced=true;
        await db.run(withdraw('a','s'));
      }
      return db.call(args);
    };
    await expect(community(submit('a','s',shape(88)),'org',call)).rejects.toThrow('CONFLICT');
    expect(await db.run(read('a','s'))).toEqual({models:[shape(84)],contributed:false});
  });
  it('combines simultaneous single validations from two devices on one project',async()=>{
    const db=store();
    await Promise.all([db.run(learn('a','s',shape(16))),db.run(learn('a','s',shape(192,'sofas')))]);
    expect(db.conflicts()).toBe(1);
    expect(await db.run(read('a','s'))).toEqual({models:[shape(20),shape(196,'sofas')],contributed:true});
  });
  it('bounds contention, rejects ambiguous writes and never retries a network failure',async()=>{
    for(const code of [409,412,403,500,202]){
      const call=vi.fn<StoreCall>(async({method})=>status(method==='GET'?404:code));
      const retry=code===409||code===412;
      await expect(community(submit('a','s'),'o',call)).rejects.toThrow(retry?'CONFLICT':'STORAGE');
      expect(call).toHaveBeenCalledTimes(retry?6:2);
    }
    const call=vi.fn<StoreCall>().mockResolvedValueOnce(status(404)).mockRejectedValueOnce(Error('lost'));
    await expect(community(submit('a','s'),'o',call)).rejects.toThrow('lost');
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('never overwrites truncated, invalid, oversized, duplicate or unversioned data',async()=>{
    const db=store();await db.run(submit('a','s'));
    const text=db.body(),entry=JSON.parse(text).entries[0];
    const damaged=(patch:object)=>stored(JSON.stringify({version:1,entries:[{...entry,...patch}]}));
    for(const response of [status(500),status(206),stored('{'),stored('null'),stored('{}'),new Response(text),
      stored(text,'W/"weak"'),stored(text,'"ok"','1'),stored(text,'"ok"','2000000'),stored(text,'"ok"','2621441'),
      stored(text.replace('"version":1','"version":2,"version":1')),
      stored(JSON.stringify({version:1,entries:[entry,entry]})),damaged({account:'a'}),damaged({extra:1}),
      damaged({site:'A'.repeat(64)}),damaged({times:[Date.now()+86400000]}),damaged({samples:[shape(1)]})]){
      const call=vi.fn<StoreCall>().mockResolvedValueOnce(response);
      await expect(community(submit('a','s'),'org',call)).rejects.toThrow(/COMMUNITY|STORAGE/);
      expect(call).toHaveBeenCalledTimes(1);
    }
  });
  it('bounds site counts and rotates old entries without enabling repeat evictions',async()=>{
    const time=vi.spyOn(Date,'now').mockReturnValue(1000),db=store();
    for(let i=0;i<16;i++)await db.run(submit('same','site'+i));
    await expect(db.run(submit('same','new'))).rejects.toThrow('LIMIT');
    // Populate the remaining slots using the same validated wire format.
    const body=JSON.parse(db.body());
    for(let i=0;i<240;i++)body.entries.push({...body.entries[0],times:[900],account:i.toString(16).padStart(64,'0')});
    let value=JSON.stringify(body);
    const call:StoreCall=async args=>{
      if(args.method==='GET')return stored(value);
      value=args.body!;return status(200);
    };
    time.mockReturnValue(2000);
    const run=(r:CommunityRequest)=>community(r,'org',call);
    await run(submit('new','one'));
    expect(JSON.parse(value).entries).toHaveLength(256);
    expect((await run(read('same','site0'))).contributed).toBe(false);
    expect((await run(read('same','site1'))).contributed).toBe(true);
    await expect(run(submit('new','two'))).rejects.toThrow('LIMIT');
    await run(submit('new','one',shape(88)));
    expect(JSON.parse(value).entries).toHaveLength(256);
    await run(withdraw('new','one'));
    expect(JSON.parse(value).entries).toHaveLength(255);
  });
});

describe('Different drawings of the same appliance',()=>{
  it('retains the contrasting specimen on refresh in both directions',async()=>{
    for(const [x,y] of [[24,184],[184,24]]){
      const db=store();
      for(const value of [x,y,x+8])await db.run(learn('author','a',shape(value,'cooktops')));
      const models=(await db.run(read('reader','b'),'other')).models;
      expect(models).toHaveLength(2);
      expect(models.map(m=>m.kind)).toEqual(['cooktops','cooktops']);
      expect(models.some(m=>Math.abs(m.values[0]-y)<=8)).toBe(true);
      expect(models.some(m=>Math.abs(m.values[0]-x-8)<=8)).toBe(true);
      expect((await db.run(withdraw('author','a'))).models).toHaveLength(0);
    }
  });
});
