import {afterEach,describe,expect,it,vi} from 'vitest';
import {readShapes,saveShapes,shapeKey,shapeKinds,type ShapeKey,type ShapeKind,type ShapeRow,type ShapeSample}
  from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-store';

function local(){
  const raw=new Map<string,string>();
  return {raw,getItem:vi.fn((key:string)=>raw.get(key)??null),
    setItem:vi.fn((key:string,value:string)=>{raw.set(key,value);}),
    removeItem:vi.fn((key:string)=>{raw.delete(key);})};
}
async function key(plan='private-plan',asset='private-asset',page=1,version='render-version'){
  return (await shapeKey('private-owner','private-project',plan,asset,version,page))!;
}
const sample=(kind:ShapeKind='basins',n=0):ShapeSample=>({kind,values:Array<number>(24).fill(n)});
const empty={rows:[],stamp:''};

describe('Local shape signatures',()=>{
  afterEach(()=>vi.unstubAllGlobals());

  it('scopes opaque identities by owner and project, independently of the rendering version',async()=>{
    const s=local(),id=await key(),other=await key('second','second-file');
    expect(Object.values(id)).toHaveLength(3);
    for(const value of Object.values(id))expect(value).toMatch(/^[a-f0-9]{64}$/);
    expect(id).toEqual(await key(undefined,undefined,1,''));
    expect(other.scope).toBe(id.scope);
    expect((await key('copy')).revision).toBe(id.revision);
    expect((await key(undefined,'replacement')).page).toBe(id.page);
    const next=await key(undefined,undefined,2);
    expect(next.page).not.toBe(id.page);
    expect(next.revision).not.toBe(id.revision);
    const saved=saveShapes(id,'all',[sample()],s);
    expect(saved?.rows).toHaveLength(1);
    expect(readShapes(other,s)).toEqual(saved);
    const others=[await shapeKey('new','private-project','private-plan','private-asset','',1),
      await shapeKey('private-owner','new','private-plan','private-asset','',1)];
    for(const k of others){
      expect(k?.scope).not.toBe(id.scope);
      expect(readShapes(k!,s)).toEqual(empty);
    }
    const text=JSON.stringify([...s.raw]);
    expect(text).not.toMatch(/private-|render-version|coordinates|https|polygon|pins|texture/);
  });

  it('rejects invalid key components and works without persistent storage or a digest provider',async()=>{
    for(const value of ['', '   ', 'x'.repeat(2049)]){
      expect(await shapeKey(value,'p','s','a','',1)).toBeUndefined();
      expect(await key(value)).toBeUndefined();
      expect(await key('p',value)).toBeUndefined();
    }
    for(const page of [0,-1,1.2,NaN,Infinity,Number.MAX_SAFE_INTEGER]){
      expect(await key('a','b',page)).toBeUndefined();
    }
    expect(await key('a','b',1,'x'.repeat(2049))).toBeUndefined();
    const id=await key(),s=local();
    for(const bad of [{...id,scope:'raw'},{...id,page:'a'.repeat(63)},{...id,revision:'Z'.repeat(64)}]){
      expect(readShapes(bad,s)).toBeUndefined();
      expect(saveShapes(bad,'clear',[],s)).toBeUndefined();
    }
    expect(s.getItem).not.toHaveBeenCalled();
    expect(s.removeItem).not.toHaveBeenCalled();
    vi.stubGlobal('crypto',undefined);
    expect(await key()).toBeUndefined();
    vi.stubGlobal('window',undefined);
    expect(readShapes(id)).toBeUndefined();
    expect(saveShapes(id,'all',[sample()])).toBeUndefined();
  });

  it('reads from localStorage with no writes, and saves copies independent of later mutations',async()=>{
    const s=local(),id=await key(),input=sample('beds',33);
    vi.stubGlobal('window',{localStorage:s});
    expect(readShapes(id)).toEqual(empty);
    expect(s.setItem).not.toHaveBeenCalled();
    expect(s.removeItem).not.toHaveBeenCalled();
    const one=saveShapes(id,'all',[input])!;
    input.values[0]=111;
    expect(one.rows[0].samples[0].values[0]).toBe(33);
    one.rows[0].samples[0].values[1]=99;
    expect(readShapes(id)?.rows[0].samples).toEqual([sample('beds',33)]);
    expect(s.setItem).toHaveBeenCalledTimes(1);
  });

  it('replaces only the selected class, revokes it with [], and invalidates the stamp even at constant size',async()=>{
    const s=local(),id=await key(),a=sample('beds',10),b=sample('sofas',11),c=sample('sofas',12);
    const first=saveShapes(id,'all',[a,b,b],s)!;
    const second=saveShapes(id,'sofas',[sample('beds',3),c,c],s)!;
    expect(first.rows[0].samples).toEqual([a,b]);
    expect(second.rows[0].samples).toEqual([a,c]);
    expect(second.stamp).not.toBe(first.stamp);
    expect(saveShapes(id,'sofas',[c],s)).toEqual(second);
    expect(saveShapes(id,'sofas',[],s)?.rows[0].samples).toEqual([a]);
    expect(saveShapes(id,'beds',[],s)).toEqual(empty);
    expect(s.raw.size).toBe(0);
    saveShapes(id,'all',[a,c],s);
    expect(saveShapes(id,'all',[b],s)?.rows[0].samples).toEqual([b]);
    expect(saveShapes(id,'all',[],s)).toEqual(empty);
  });

  it('never counts a replay, a new asset or a renamed copy twice and isolates stale revocations',async()=>{
    const s=local(),id=await key(),b=await key('another','another-file');
    const changed=await key('private-plan','another-file'),copy=await key('renamed','another-file');
    const a=sample('baths'),f=sample('beds');
    saveShapes(id,'all',[a],s);
    const both=saveShapes(b,'all',[f],s)!;
    expect(both.rows).toHaveLength(2);
    expect(saveShapes(id,'all',[a,a],s)).toEqual(both);
    expect(s.setItem).toHaveBeenCalledTimes(2);
    const next=saveShapes(changed,'chairs',[sample('chairs')],s)!;
    expect(next.rows).toEqual([{...changed,samples:[sample('chairs')]}]);
    expect(saveShapes(id,'all',[],s)).toEqual(next);
    expect(saveShapes(b,'beds',[],s)).toEqual(next);
    expect(saveShapes(copy,'all',[a],s)?.rows).toEqual([{...copy,samples:[a]}]);
    const differentPage=await key('renamed','another-file',2);
    expect(saveShapes(differentPage,'all',[a],s)?.rows).toHaveLength(2);
    expect(saveShapes(copy,'all',[],s)?.rows).toEqual([{...differentPage,samples:[a]}]);
  });

  it('caps unique samples by round-robin, including a rare class appearing last',async()=>{
    const s=local(),id=await key();
    const examples=shapeKinds.flatMap(k=>Array.from({length:Math.floor(2048/shapeKinds.length)},(_,i)=>sample(k,i)));
    const full=saveShapes(id,'all',examples,s)!;
    const list=full.rows[0].samples;
    expect(list).toHaveLength(shapeKinds.length);
    for(const k of shapeKinds)expect(list.filter(v=>v.kind===k)).toHaveLength(1);
    expect(saveShapes(id,'all',examples,s)).toEqual(full);
    const many=Array.from({length:160},(_,i)=>sample('chairs',i));
    const last=sample('loungers',255);
    const rare=saveShapes(id,'all',[...many,...many,last],s)!.rows[0].samples;
    expect(rare).toContainEqual(last);
    expect(rare).toHaveLength(shapeKinds.length);
    expect(new Set(rare.map(x=>JSON.stringify(x))).size).toBe(shapeKinds.length);
    expect(saveShapes(id,'sofas',[sample('sofas')],s)?.rows[0].samples).toContainEqual(last);
  });

  it('evicts the oldest approval after 24 sheets even at maximum descriptor size',async()=>{
    const s=local(),ids=await Promise.all(Array.from({length:25},(_,i)=>key('p','a',i+1)));
    const examples=Array.from({length:shapeKinds.length},(_,i)=>sample('headboardBackings',255-i));
    for(const id of ids)expect(saveShapes(id,'all',examples,s)).toBeDefined();
    const saved=readShapes(ids[0],s)!;
    expect(saved.rows.map(r=>r.page)).toEqual(ids.slice(1).map(r=>r.page));
    expect(saved.rows.every(r=>r.samples.length===shapeKinds.length)).toBe(true);
    expect(s.raw.size).toBe(1);
  });

  it('refuses malformed, sparse or excessive samples without losing existing approvals',async()=>{
    const s=local(),id=await key(),one=sample();
    const good=saveShapes(id,'all',[one],s);
    const bad:unknown[]=[null,{...one,kind:'wall'},{...one,x:10},{...one,values:Array(24)},
      {...one,values:[1]},{...one,values:Array(25).fill(0)},
      ...[-1,256,1.5,NaN,Infinity,null,'2'].map(n=>({...one,values:Array(24).fill(n)}))];
    for(const value of bad)expect(saveShapes(id,'all',[value as ShapeSample],s)).toBeUndefined();
    expect(saveShapes(id,'beds',[one],s)).toBeUndefined();
    expect(saveShapes(id,'other' as ShapeKind,[],s)).toBeUndefined();
    expect(saveShapes(id,'all',Array(2049).fill(one),s)).toBeUndefined();
    expect(readShapes(id,s)).toEqual(good);
    expect(s.setItem).toHaveBeenCalledTimes(1);
    expect(s.removeItem).not.toHaveBeenCalled();
  });

  it('rejects corrupt, duplicated or cross-scope records, yet permits immediate scoped erasure',async()=>{
    const s=local(),id=await key(),alt=await key('p','b');
    const other=(await shapeKey('other','p','p','b','',1))!;
    const row:ShapeRow={...id,samples:[sample()]};
    saveShapes(id,'all',row.samples,s);
    const [storageKey]=s.raw.keys();
    const preserved=saveShapes(other,'all',[sample('stairs')],s);
    const values=['{','null','', 'x'.repeat(300000),...[{},
      [null],[{...row,scope:other.scope}],[{...row,extra:1}],[{...row,page:'raw'}],
      [{...row,samples:[]}],[{...row,samples:[sample(),sample()]}],[{...row,samples:[{...sample(),location:[3,4]}]}],
      [{...row,samples:Array.from({length:shapeKinds.length+1},(_,i)=>sample('beds',i))}],
      [row,{...row,revision:alt.revision}],[row,{...row,page:alt.page}],Array(25).fill(row)
    ].map(v=>JSON.stringify(v))];
    for(const text of values){
      s.raw.set(storageKey,text);
      expect(readShapes(id,s)).toBeUndefined();
      expect(saveShapes(id,'all',[sample()],s)).toBeUndefined();
      expect(s.raw.get(storageKey)).toBe(text);
      expect(saveShapes(id,'clear',[],s)).toEqual(empty);
      expect(s.raw.has(storageKey)).toBe(false);
      expect(readShapes(other,s)).toEqual(preserved);
    }
  });

  it('handles quota and security errors without reporting a successful update',async()=>{
    const s=local(),id:ShapeKey=await key();
    const denied=()=>{throw Error('disabled');};
    const original=saveShapes(id,'all',[sample()],s);
    expect(saveShapes(id,'all',[sample('beds')],{...s,setItem:denied})).toBeUndefined();
    expect(readShapes(id,{...s,getItem:denied})).toBeUndefined();
    expect(saveShapes(id,'clear',[],{...s,removeItem:denied})).toBeUndefined();
    expect(readShapes(id,s)).toEqual(original);
    expect(saveShapes(id,'clear',[],{...s,getItem:denied})).toEqual(empty);
    expect(s.raw.size).toBe(0);
  });
});
