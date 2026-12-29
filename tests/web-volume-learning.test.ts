import {describe,expect,it} from 'vitest';
import {observe,readReview,reviewIdentity,updateReview} from '../vercel-app/app/web/plan-reserve-workspace/volume-learning';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,d:number)=>[{x,y},{x:x+d,y},{x:x+d,y:y+d},{x,y:y+d}];
const level:VolumeLevel={id:'private',label:'Private building',width:200,height:200,
  rooms:[],pins:[],footprints:[box(10,10,75)]};
async function identity(n:number,page=1,shape=level){
  return (await reviewIdentity('person','project','plan'+n,'asset'+n,'v1',page,shape))!;
}
function local(){
  const raw=new Map<string,string>();
  return {raw,getItem:(k:string)=>raw.get(k)??null,setItem:(k:string,v:string)=>{raw.set(k,v);},removeItem:(k:string)=>{raw.delete(k);}};
}

describe('Local review policy for similar plans',()=>{
  it('scopes profiles to user, project, revision, page and shape family',async()=>{
    const s=local(),id=await identity(1);
    expect(id).toBeDefined();
    expect(updateReview(id,'wall',s)?.watch).toEqual(['wall']);
    const values=[await reviewIdentity('another','project','plan1','asset1','v1',1,level),
      await reviewIdentity('person','next','plan1','asset1','v1',1,level),
      await reviewIdentity('person','project','plan1','asset1','v2',1,level),await identity(1,2),
      await identity(1,1,{...level,footprints:[box(10,10,20),box(40,40,20)]})];
    expect(values.every(v=>v&&readReview(v,s)?.vote===undefined)).toBe(true);
    expect(await reviewIdentity('','project','plan','asset','v',1,level)).toBeUndefined();
    expect(await reviewIdentity('user','project','plan','asset','v',1,{...level,footprints:[]})).toBeUndefined();
    expect(JSON.stringify([...s.raw])).not.toMatch(/person|project|plan1|asset1|Private|https|pins|polygon/);
  });
  it('counts explicit, distinct decisions, replaces votes and forgets them',async()=>{
    const s=local(),a=await identity(1),b=await identity(2),c=await identity(3);
    updateReview(a,'wall',s);updateReview(a,'wall',s);
    expect(readReview(c,s)?.watch).toEqual([]);
    updateReview({...b,revision:a.revision},'wall',s);
    expect(readReview(c,s)?.watch).toEqual([]);
    updateReview(a,'wall',s);updateReview(b,'stairs',s);
    expect(readReview(c,s)?.watch).toEqual([]);
    updateReview(b,'wall',s);
    expect(readReview(c,s)?.watch).toEqual(['wall']);
    expect(updateReview(c,'ok',s)?.watch).toEqual([]);
    expect(updateReview(c,'undo',s)?.watch).toEqual(['wall']);
    expect(updateReview(a,'ok',s)?.watch).toEqual([]);
    expect(readReview(c,s)?.watch).toEqual([]);
    updateReview(b,'reset',s);
    expect(s.raw.size).toBe(0);
  });
  it('changes the actual correction policy only for the reported kind',async()=>{
    const s=local(),a=await identity(1),b=await identity(2),c=await identity(3);
    const input={...level,beds:[box(91,91,5)]};
    const raster={width:200,height:200,pixels:new Uint32Array(40000).fill(0xffffffff)};
    const apply=()=>auditVolume(raster,input,readReview(c,s));
    expect(apply().report.repaired).toBe(1);
    updateReview(a,'furniture',s);updateReview(b,'furniture',s);
    expect(apply().report.remaining).toBe(1);
    expect(apply().level.beds).toBe(input.beds);
    updateReview(b,'stairs',s);
    expect(apply().report.repaired).toBe(1);
  });
  it('carries only extra checks between related drawings in memory and stops feedback loops',async()=>{
    const s=local(),a=await identity(4),b=await identity(5),c=await identity(6);
    const report={checked:3,remaining:1,repaired:1,issues:[
      {kind:'wall' as const,status:'corrected' as const,count:1},
      {kind:'furniture' as const,status:'review' as const,count:1}]};
    observe(readReview(a,s)!,report);
    expect(readReview(a,s)?.automatic).toEqual([]);
    const next=readReview(b,s)!;
    expect(next.automatic).toEqual(['wall']);
    expect(next.vote).toBeUndefined();
    observe(next,{...report,issues:[...report.issues,{kind:'stairs',count:1,status:'review'}]});
    expect(readReview(c,s)?.automatic).toEqual(['wall','stairs']);
    expect(readReview(a,s)?.automatic).toEqual(['stairs']);
    expect(s.raw.size).toBe(0);
    updateReview(c,'reset',s);
    expect(readReview(b,s)?.automatic).toEqual([]);
  });
  it('has a bounded history, rejects invalid input and tolerates disabled storage',async()=>{
    const s=local(),first=await identity(1);
    for(let i=1;i<=38;i++)updateReview(await identity(i),'ok',s);
    expect(readReview(first,s)?.vote).toBeUndefined();
    const [key]=s.raw.keys();
    expect(JSON.parse(s.raw.get(key)!)).toHaveLength(32);
    for(const input of ['{','[null]',JSON.stringify([{...first,vote:'oops'}]),'x'.repeat(9000)]){
      s.setItem(key,input);
      expect(readReview(first,s)?.history).toBe(false);
    }
    const fail=()=>{throw Error('disabled');};
    expect(readReview(first,{...s,getItem:fail})).toBeUndefined();
    expect(updateReview(first,'ok',{...s,setItem:fail})).toBeUndefined();
    expect(updateReview({...first,scope:'unknown'},'ok',s)).toBeUndefined();
  });
});

it('distinguishes a room-only preview from a completed raster audit',async()=>{
  const {sheetGeometry}=await import('../vercel-app/app/web/plan-reserve-workspace/volume-source');
  const sheet={projectId:'p',planId:'p1',revision:'a',label:'L'};
  const model=await sheetGeometry(sheet,{width:200,height:200,features:[
    {kind:'room',label:'R',id:'r',x:20,y:20,polygon:box(10,10,40)}],lines:[]},
    {version:0,revisions:[]},[],'fr');
  expect(model.uncertain).toBe(true);
  expect(model.level.quality?.report).toMatchObject({checked:0,repaired:0,remaining:1});
  expect(model.level.quality?.review).toBeUndefined();
});
