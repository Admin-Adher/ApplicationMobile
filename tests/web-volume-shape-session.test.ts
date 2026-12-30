import {describe,expect,it,vi} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {connectShapes,type ShapeSession} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-session';
import {shapeExamples} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';
import {community,parseCommunity} from '../vercel-app/lib/volume-community';
import type {StoreCall} from '../vercel-app/lib/volume-profile';

type Send=Parameters<typeof connectShapes>[5];
type Scope=Parameters<typeof connectShapes>[0];
const a={userId:'reader-a',projectId:'project-1',planId:'private-plan-a',page:1};
const b={userId:'reader-b',projectId:'project-2',planId:'private-plan-b',page:2};
const empty={models:[],contributed:false};

function device(){
  const raw=new Map<string,string>();
  return {raw,getItem:(k:string)=>raw.get(k)??null,setItem:(k:string,v:string)=>{raw.set(k,v);},
    removeItem:(k:string)=>{raw.delete(k);}};
}

// Only object storage is simulated. Run the same parser, aggregation,
// quantization and matching used by two separately authorized readers.
function service(){
  const writes:string[]=[];
  const storage:StoreCall=async({method,headers,body})=>{
    const current=writes.at(-1),etag='"v'+writes.length+'"';
    if(method==='GET')return current===undefined?new Response(null,{status:404}):
      new Response(current,{headers:{etag,'content-length':String(current.length)}});
    if(!body)throw Error('Missing fixture data');
    if(current===undefined?headers?.['If-None-Match']!=='*':headers?.['If-Match']!==etag)
      return new Response(null,{status:412});
    writes.push(body);
    return new Response(null,{status:200});
  };
  const send=vi.fn<Send>(async(body,signal)=>{
    signal.throwIfAborted();
    const change=parseCommunity(body);
    if(!change)throw Error('Unexpected shape request');
    return community(change,change.owner===a.userId?'org-a':'org-b',storage);
  });
  return {send,writes};
}

function drawing(dx=0,faint=false){
  const width=320,height=240,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const box=(x:number,y:number,w:number,h:number)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
  const sheet={width,height,pixels};
  const level:VolumeLevel={id:'private-sheet',label:'Private building',width,height,pins:[],
    rooms:[{id:'room',label:'Private room',kind:'room',...point(94,90),polygon:box(16,16,280,191)}],
    footprints:[box(9,9,297,216)],structuralWalls:[{a:point(16,16),b:point(296,16)}]};
  // Two independent black and white cabinet symbols and a blank area.
  for(const [x,y,w,h] of [[43+dx,135,62,24],[165+dx,130,26,26]]){
    for(let i=0;i<w;i++)for(let j=0;j<h;j++){
      if(i<2||j<2||i>=w-2||j>=h-2||(i+j)%9<2)pixels[(y+j)*width+x+i]=0xff000000;
    }
  }
  level.wardrobes=[box(43+dx,135,62,24)];
  level.nightstands=[box(165+dx,130,26,26)];
  level.tables=[box(217,28,21,21)];
  // A pair of rounded rims and a drain. The second reader sees the
  // same symbol elsewhere, with a stroke too light for the first pass.
  for(let i=-26;i<=26;i++)for(let j=-13;j<=13;j++){
    const arc=(r:number)=>Math.hypot(Math.max(0,Math.abs(i)-r),j);
    if(Math.abs(arc(6)-4)<=.8||Math.abs(arc(10)-8)<=1.1||(!i&&!j))
      pixels[(67+j)*width+90+dx+i]=faint?0xff939393:0xff000000;
  }
  level.baths=traceSanitary(sheet,level.footprints!).baths;
  return {sheet,level};
}

async function open(scope:Scope,send:Send,fixture=drawing(),storage=device(),asset='private-asset-'+scope.planId,initial?:unknown){
  const controller=new AbortController(),events:ShapeSession[]=[];
  let current!:ShapeSession,displayed!:VolumeLevel,done:(()=>void)|undefined;
  const show=await connectShapes(scope,asset,fixture.sheet,fixture.level.rooms,controller.signal,send,(level,memory)=>{
    current=memory;displayed=level;events.push(memory);
    if(memory.state==='ready'||memory.state==='local'){done?.();done=undefined;}
  },storage,initial);
  if(!show)throw Error('No shape session');
  show(fixture.level);
  const settled=async()=>{
    if(current.state==='saving'||current.state==='pending')await new Promise<void>(resolve=>{done=resolve;});
    return current;
  };
  return {controller,events,show,settled,storage,get session(){return current;},get level(){return displayed;}};
}

describe('Shape learning in an authorized sheet session',()=>{
  it('uses the authorised initial aggregate once and keeps learning, withdrawal and explicit refresh live',async()=>{
    const api=service(),first=drawing(),storage=device();
    const {sample}=shapeExamples(first.sheet,first.level).find(x=>x.sample.kind==='baths')!;
    const identity={owner:a.userId,projectId:a.projectId};
    const initial=await api.send({...identity,action:'learn',samples:[sample]},new AbortController().signal);
    api.send.mockClear();
    const reader=await open(a,api.send,first,storage,undefined,initial);
    expect(api.send).not.toHaveBeenCalled();
    expect(reader.events).toHaveLength(1);
    expect(reader.session).toMatchObject({state:'ready',sharedCount:1,matches:1,contributed:true});
    reader.session.validate(reader.session.items.indexOf('wardrobes'),true);
    expect(await reader.settled()).toMatchObject({message:'shared',sharedCount:2,matches:2});
    reader.session.action('withdraw');
    expect(await reader.settled()).toMatchObject({message:'withdrawn',sharedCount:0,contributed:false});
    reader.session.action('read');
    expect(await reader.settled()).toMatchObject({state:'ready',sharedCount:0,matches:0});
    expect(api.send.mock.calls.map(([body])=>body)).toEqual([
      {...identity,action:'learn',samples:[expect.objectContaining({kind:'wardrobes'})]},
      {...identity,action:'withdraw'},{...identity,action:'read'},
    ]);
    expect(storage.raw.size).toBe(0);
  });

  it('accepts an empty aggregate but does not cache it for another opening',async()=>{
    const api=service(),storage=device();
    const first=await open(a,api.send,drawing(),storage,undefined,empty);
    expect(first.session).toMatchObject({state:'ready',sharedCount:0,contributed:false});
    expect(api.send).not.toHaveBeenCalled();
    first.controller.abort();
    first.session.action('read');
    const next=await open(a,api.send,drawing(),storage);
    expect(await next.settled()).toMatchObject({state:'ready',sharedCount:0});
    expect(api.send).toHaveBeenCalledOnce();
    expect(storage.raw.size).toBe(0);
  });

  it('falls back to a normal read for malformed preloads without showing them or suppressing later writes',async()=>{
    const api=service(),model={kind:'baths',values:Array<number>(24).fill(84)};
    for(const bad of [null,{...empty,owner:'unexpected'},{...empty,contributed:1},
      {...empty,models:[{...model,kind:'unknown'}]},{...empty,models:[{...model,x:5}]},
      {...empty,models:[{...model,values:Array(24).fill(80)}]},{...empty,models:[model,model,model]}]){
      api.send.mockClear();
      const reader=await open(b,api.send,drawing(),device(),undefined,bad);
      expect(await reader.settled()).toMatchObject({state:'ready',contributed:false,sharedCount:0});
      expect(reader.events.every(s=>!s.sharedCount&&!s.contributed)).toBe(true);
      expect(api.send).toHaveBeenCalledOnce();
      expect(api.send.mock.calls[0][0]).toEqual({owner:b.userId,projectId:b.projectId,action:'read'});
      reader.controller.abort();
    }
    const reader=await open(b,api.send,drawing(),device(),undefined,{models:[]});
    await reader.settled();
    reader.session.validate(reader.session.items.indexOf('baths'),true);
    expect(await reader.settled()).toMatchObject({state:'ready',message:'shared',sharedCount:1});
  });

  it('sends only the selected example and lets a different account match it immediately, then withdraws',async()=>{
    const api=service(),first=drawing(),second=drawing(40);
    const examples=shapeExamples(first.sheet,first.level);
    const author=await open(a,api.send,first);
    expect(await author.settled()).toMatchObject({state:'ready',items:['baths','wardrobes','nightstands'],
      contributed:false,sharedCount:0,localCount:0,matches:0});
    expect(author.storage.raw.size).toBe(0);
    author.session.validate(author.session.items.indexOf('wardrobes'),false);
    author.session.validate(author.session.items.indexOf('nightstands'),false);
    expect(author.session).toMatchObject({localCount:2,message:'saved',matches:0});
    expect(api.send).toHaveBeenCalledOnce();
    expect(api.writes).toEqual([]);
    const local=[...author.storage.raw];
    const bath=author.session.items.indexOf('baths');
    author.session.validate(bath,true);
    expect(author.session.state).toBe('saving');
    expect(await author.settled()).toMatchObject({state:'ready',message:'shared',contributed:true,
      localCount:2,sharedCount:1,matches:1});
    expect(api.send.mock.calls.map(([body])=>body)).toEqual([
      {owner:a.userId,projectId:a.projectId,action:'read'},
      {owner:a.userId,projectId:a.projectId,action:'learn',samples:[examples[bath].sample]},
    ]);
    expect(JSON.stringify(api.writes)).not.toMatch(/private-|Private |wardrobes|nightstands|reader-a|project-1/);
    expect([...author.storage.raw]).toEqual(local);
    const reader=await open(b,api.send,second);
    expect(await reader.settled()).toMatchObject({state:'ready',localCount:0,sharedCount:1,
      contributed:false,matches:1,added:[]});
    expect(reader.level).toBe(second.level);
    expect(reader.storage.raw.size).toBe(0);
    author.session.action('withdraw');
    expect(await author.settled()).toMatchObject({message:'withdrawn',contributed:false,sharedCount:0,localCount:2});
    reader.session.action('read');
    expect(await reader.settled()).toMatchObject({state:'ready',sharedCount:0,matches:0});
    expect(api.writes).toHaveLength(2);
    expect([...author.storage.raw]).toEqual(local);
  });

  it('measures a missed symbol on the new page, toggles it and reverts when its model is withdrawn',async()=>{
    const api=service(),fixture=drawing(44,true);
    expect(fixture.level.baths).toEqual([]);
    const author=await open(a,api.send);
    await author.settled();
    author.session.validate(author.session.items.indexOf('baths'),true);
    await author.settled();
    const reader=await open(b,api.send,fixture);
    expect(await reader.settled()).toMatchObject({sharedCount:1,matches:0,added:['baths'],enabled:true});
    const recovered=reader.level;
    expect(recovered.baths).toHaveLength(1);
    expect(recovered.baths![0].every(p=>p.x>34)).toBe(true);
    expect(recovered.structuralWalls).toBe(fixture.level.structuralWalls);
    expect(reader.session.items).not.toContain('baths');
    reader.session.action('toggle');
    expect(reader.level).toBe(fixture.level);
    reader.session.action('toggle');
    expect(reader.level).toBe(recovered);
    author.session.action('withdraw');
    await author.settled();
    reader.session.action('read');
    expect(await reader.settled()).toMatchObject({state:'ready',added:[],sharedCount:0});
    expect(reader.level).toBe(fixture.level);
    expect(fixture.level.baths).toEqual([]);
  });

  it('keeps offline approvals on this device and never queues them for upload on reconnection',async()=>{
    const api=service(),offline=vi.fn<Send>().mockRejectedValue(new Error('offline')),storage=device();
    const author=await open(a,offline,drawing(),storage);
    expect(await author.settled()).toMatchObject({state:'local',message:'failed',sharedCount:0});
    const index=author.session.items.indexOf('nightstands');
    author.session.validate(index,true);
    author.session.validate(index,false);
    expect(author.session).toMatchObject({message:'saved',localCount:1,sharedCount:0,matches:0});
    expect(offline).toHaveBeenCalledOnce();
    const copy=await open({...a,planId:'alias'},offline,drawing(10),storage,'private-asset-'+a.planId);
    expect(await copy.settled()).toMatchObject({localCount:1,matches:0});
    const other=await open(b,api.send,drawing(10),storage);
    expect(await other.settled()).toMatchObject({localCount:0,matches:0});
    const next=await open({...a,planId:'next'},api.send,drawing(10),storage);
    expect(await next.settled()).toMatchObject({state:'ready',localCount:1,matches:1,sharedCount:0});
    next.session.action('clear');
    expect(next.session).toMatchObject({message:'cleared',localCount:0,matches:0});
    expect(storage.raw.size).toBe(0);
    expect(api.send.mock.calls.map(([body])=>body)).toEqual([
      {owner:b.userId,projectId:b.projectId,action:'read'},
      {owner:a.userId,projectId:a.projectId,action:'read'},
    ]);
    expect(api.writes).toEqual([]);
  });

  it('discards stale remote models on malformed responses or unconfirmed writes',async()=>{
    const api=service(),author=await open(a,api.send);
    await author.settled();
    author.session.validate(author.session.items.indexOf('wardrobes'),true);
    expect((await author.settled()).matches).toBe(1);
    const model={kind:'wardrobes',values:Array<number>(24).fill(84)};
    for(const bad of [{...empty,owner:'unexpected'}, {...empty,contributed:1},
      {...empty,models:[{...model,kind:'unknown'}]},{...empty,models:[{...model,x:5}]},
      {...empty,models:[{...model,values:Array(24).fill(80)}]}, {...empty,models:[model,model,model]}]){
      api.send.mockResolvedValueOnce(bad);
      author.session.action('read');
      expect(await author.settled()).toMatchObject({state:'local',message:'failed',matches:0,
        sharedCount:0,contributed:false,added:[]});
    }
    author.session.action('read');
    expect((await author.settled()).matches).toBe(1);
    api.send.mockResolvedValueOnce({...empty,contributed:true});
    author.session.action('withdraw');
    expect(await author.settled()).toMatchObject({state:'local',message:'failed',sharedCount:0});
    author.session.action('read');
    await author.settled();
    api.send.mockResolvedValueOnce(empty);
    author.session.validate(0,true);
    expect(await author.settled()).toMatchObject({state:'local',message:'failed',sharedCount:0});
    expect(author.storage.raw.size).toBe(0);
  });

  it('ignores stale callbacks, duplicate clicks while saving and outstanding responses after cancellation',async()=>{
    const api=service(),fixture=drawing(),view=await open(a,api.send,fixture);
    const previous=await view.settled();
    view.show({...fixture.level,nightstands:[]});
    previous.validate(0,true);
    previous.action('withdraw');
    view.session.validate(-1,true);
    view.session.validate(0.5,false);
    expect(api.send).toHaveBeenCalledOnce();
    let finish!:(data:unknown)=>void;
    const pending=new Promise<unknown>(resolve=>{finish=resolve;});
    api.send.mockReturnValueOnce(pending);
    view.session.validate(0,true);
    const busy=view.session;
    expect(busy.state).toBe('saving');
    busy.validate(0,true);
    busy.action('clear');
    const before=view.events.length;
    view.controller.abort();
    finish({...empty,contributed:true});
    await pending;
    await Promise.resolve();
    view.show(fixture.level);
    busy.action('toggle');
    busy.validate(0,false);
    expect(view.events).toHaveLength(before);
    expect(view.storage.raw.size).toBe(0);
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(api.send.mock.calls[1][1].aborted).toBe(true);
  });
});
