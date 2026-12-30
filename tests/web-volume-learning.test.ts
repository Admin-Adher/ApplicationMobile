import {describe,expect,it} from 'vitest';
import {categories,exportProfile,importProfile,observe,profileCategories,readReview,reviewIdentity,updateReview}
  from '../vercel-app/app/web/plan-reserve-workspace/volume-learning';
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

describe('Manual transfer of extra checks',()=>{
  it('exports only matching explicit reports on distinct sheets and never exports hints or counts',async()=>{
    const s=local(),a=await identity(101),b=await identity(102),c=await identity(103);
    const again=(await reviewIdentity('person','project','plan101','asset101','v2',1,level))!;
    updateReview(a,'sanitary',s);
    updateReview(again,'sanitary',s);
    updateReview(b,'ok',s);
    observe(readReview(c,s)!,{checked:4,repaired:0,remaining:2,issues:[
      {kind:'sanitary',status:'review',count:1},{kind:'wall',status:'review',count:1}]});
    expect(readReview(b,s)?.automatic).toEqual(['wall']);
    expect(exportProfile(b,s)).toBeUndefined();
    updateReview(b,'sanitary',s);
    expect(exportProfile(b,s)).toBe('BT1-U-B');
    updateReview(c,'sanitary',s);
    expect(exportProfile(c,s)).toBe('BT1-U-B');
    updateReview(b,'undo',s);
    updateReview(c,'ok',s);
    expect(exportProfile(c,s)).toBeUndefined();
    updateReview(c,'reset',s);
  });
  it('crosses browsers and projects explicitly, adds checks without votes and forgets imports separately',async()=>{
    const from=local(),to=local(),a=await identity(111),b=await identity(112);
    const receiver=(await reviewIdentity('other','site','leaf','otherAsset','v1',1,level))!;
    updateReview(a,'furniture',from);updateReview(b,'furniture',from);
    const code=exportProfile(a,from)!;
    expect(importProfile(receiver,code,to)).toMatchObject({vote:undefined,history:true,watch:['furniture'],automatic:[]});
    expect([...to.raw.values()]).toEqual(['BT1-U-F']);
    const input={...level,beds:[box(91,91,5)]};
    const raster={width:200,height:200,pixels:new Uint32Array(40000).fill(0xffffffff)};
    const apply=()=>auditVolume(raster,input,readReview(receiver,to));
    expect(apply().report.remaining).toBe(1);
    updateReview(receiver,'ok',to);
    expect(importProfile(receiver,'BT1-U-B',to)).toMatchObject({vote:'ok',watch:['furniture','sanitary']});
    expect(importProfile(receiver,code,to)?.imported).toEqual(['furniture','sanitary']);
    expect(exportProfile(receiver,to)).toBeUndefined();
    expect(readReview(a,to)?.watch).toEqual([]);
    expect(updateReview(receiver,'forgetImport',to)).toMatchObject({vote:'ok',watch:[],imported:[]});
    expect(apply().report.repaired).toBe(1);
    importProfile(receiver,code,to);
    expect(updateReview(receiver,'reset',to)?.history).toBe(false);
    expect(to.raw.size).toBe(0);
    expect(exportProfile(a,from)).toBe(code);
  });
  it('does not blend imported checks with explicit votes during export or automatic learning',async()=>{
    const s=local(),a=await identity(121),b=await identity(122);
    updateReview(a,'door',s);updateReview(b,'door',s);
    const review=importProfile(a,'BT1-U-WB',s)!;
    expect(review.watch).toEqual(['wall','door','sanitary']);
    observe(review,{checked:1,repaired:0,remaining:1,issues:[{kind:'wall',status:'review',count:1}]});
    expect(exportProfile(b,s)).toBe('BT1-U-D');
    expect(updateReview(b,'forgetImport',s)?.automatic).toEqual([]);
    updateReview(b,'reset',s);
  });
  it('rejects incompatible, noncanonical, oversized or malformed codes without changing storage',async()=>{
    const s=local(),a=await identity(131);
    const detached=await identity(132,1,{...level,footprints:[box(10,10,20),box(40,40,20)]});
    const collective=await identity(133,1,{...level,rooms:Array(5).fill({})});
    expect(profileCategories(a,'BT1-U-WDGLOSFB')).toEqual(categories);
    expect(profileCategories(collective,'BT1-C-W')).toEqual(['wall']);
    expect(profileCategories(detached,'BT1-D-W')).toEqual(['wall']);
    for (const bad of ['','BT1-U-','BT2-U-W','BT1-D-W','BT1-C-W','BT1-U-WW','BT1-U-DW',
      'BT1-U-W ','BT1-U-W\n','BT1-U-0','BT1-U-w','BT1-U-WDGLOSFB!','x'.repeat(10000),JSON.stringify(a)]) {
      expect(importProfile(a,bad,s)).toBeUndefined();
    }
    expect(importProfile(detached,'BT1-U-W',s)).toBeUndefined();
    expect(importProfile(collective,'BT1-D-W',s)).toBeUndefined();
    expect(importProfile({...a,scope:''},'BT1-U-W',s)).toBeUndefined();
    expect(s.raw.size).toBe(0);
    const fail=()=>{throw Error('disabled');};
    expect(importProfile(a,'BT1-U-W',{...s,setItem:fail})).toBeUndefined();
    expect(exportProfile(a,{...s,getItem:fail})).toBeUndefined();
    importProfile(a,'BT1-U-W',s);
    const [key]=s.raw.keys();
    s.setItem(key,'BT1-D-B');
    expect(readReview(a,s)?.imported).toEqual([]);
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

import {connectChecks,delta,repeated,fromMask,combine,type Share} from '../vercel-app/app/web/plan-reserve-workspace/volume-share';
describe('Shared check settings',()=>{
  const scope={userId:'owner',projectId:'example'};
  it('shares only confirmed repeat categories, never manual imports, sheet ids or individual votes',async()=>{
    const a=await identity(1),b=await identity(2),s=local(),second=local();
    const first=updateReview(a,'door',s)!;
    importProfile(first,'BT1-U-B',s);
    expect(repeated(first,s)).toBe(0);
    const next=updateReview(b,'door',s)!;
    const edits=delta(0,repeated(next,s));
    expect(fromMask(edits.add)).toEqual(['door']);
    expect(combine(edits,delta(edits.add,0))).toEqual({add:0,remove:edits.add});
    let mask=0;const messages:object[]=[];
    const send=async(body:object)=>{
      messages.push(body);
      const {add,remove}=body as {add:number;remove:number};
      mask=(mask|add)&~remove;return mask;
    };
    let view:Share|undefined;
    connectChecks(scope,next,new AbortController().signal,send,c=>{view=c;},s);
    await Promise.resolve();
    expect(mask).toBe(0);
    view!.send(edits.add,edits.remove);
    await Promise.resolve();
    const receiver=readReview(b,second)!;
    connectChecks(scope,receiver,new AbortController().signal,send,c=>{view=c;},second);
    await Promise.resolve();
    expect(view!.shared).toEqual(['door']);
    expect([...second.raw.values()]).toEqual([]);
    expect(messages.every(m=>Object.keys(m).sort().join()==='add,family,owner,projectId,remove')).toBe(true);
    expect(JSON.stringify(messages)).not.toContain(first.page);
    const reset=delta(0,0,true);
    view!.send(reset.add,reset.remove);
    await Promise.resolve();
    expect(mask).toBe(0);
  });
  it('holds a failed delta for a subsequent authorized read and ignores late replies',async()=>{
    const a=readReview(await identity(8),local())!,s=local(),control=new AbortController();
    let share!:Share;
    connectChecks(scope,a,control.signal,async()=>{throw Error('offline');},v=>{share=v;},s);
    await Promise.resolve();share.send(4,0);await Promise.resolve();
    expect(share.state).toBe('local');
    expect(s.raw.size).toBe(1);
    control.abort();share.send(2,0);
    const seen:object[]=[];
    connectChecks(scope,a,new AbortController().signal,async body=>{seen.push(body);return 4;},v=>{share=v;},s);
    await Promise.resolve();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({add:4,remove:0});
    expect(s.raw.size).toBe(0);
    expect(share.state).toBe('ready');
  });
});
