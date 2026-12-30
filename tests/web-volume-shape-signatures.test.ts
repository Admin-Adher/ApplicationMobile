import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {shapeSignature,shapeMatcher} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';
import {evaluateShapes,workFor,type Work} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-evaluation';
import {connectShapes,type ShapeSession} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-session';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {ShapeSample} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-store';
import {shapeKinds} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-store';
import {kinds} from '../vercel-app/lib/volume-community';

const auth=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/lib/supabase-browser',()=>({supabaseBrowser:{auth:{getSession:auth}}}));
const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/plan-reserve-workspace/useVolumeSource.ts')).href;
const reader=()=>import(/* @vite-ignore */ url);
afterEach(()=>{vi.unstubAllGlobals();auth.mockReset();});

const quad=[{x:10,y:15},{x:50,y:15},{x:50,y:35},{x:10,y:35}];
function drawing(){
  const pixels=new Uint32Array(10000).fill(0xffffffff);
  for(let y=15;y<35;y++)for(let x=10;x<50;x++){
    if(x<14||y<17||y>=33||x>=48||(y>22&&y<27&&x<40))pixels[100*y+x]=0xff000000;
  }
  return {pixels,width:100,height:100};
}
const level:VolumeLevel={id:'secret-plan',label:'secret-label',texture:'secret-image',pins:[],
  width:100,height:100,beds:[quad],rooms:[{id:'secret-id',kind:'room',label:'secret-room',x:10,y:15,polygon:quad}]};

describe('Shape recognition, independently of drawing position',()=>{
  it('has matching numeric vocabularies across the wire, with no free text or pixels',()=>{
    expect(shapeKinds).toEqual(kinds);
    const sheet=drawing(),values=shapeSignature(sheet,quad)!;
    expect(values).toHaveLength(24);
    expect(values.every(n=>n%8===0&&n>=0&&n<=248)).toBe(true);
    expect(shapeSignature(sheet,[quad[1],quad[2],quad[3],quad[0]])).toEqual(values);
    expect(shapeSignature(sheet,[...quad].reverse())).toEqual(values);
    const moved={...sheet,pixels:sheet.pixels.slice().fill(0xffffffff)};
    moved.pixels.set(sheet.pixels.subarray(0,6000),2030);
    expect(shapeSignature(moved,quad.map(p=>({x:p.x+30,y:p.y+20})))).toEqual(values);
  });
  it('abstains on empty, outside, transparent, degenerate or uniform drawings',()=>{
    const sheet=drawing();
    for(const q of [[],[...quad,quad[0]],quad.map(p=>({...p,x:10})),quad.map(p=>({...p,x:102}))])
      expect(shapeSignature(sheet,q)).toBeUndefined();
    for(const c of [0xffffffff,0x00000000,0xff000000]){
      sheet.pixels.fill(c);expect(shapeSignature(sheet,quad)).toBeUndefined();
    }
  });
  it('requires agreement with the geometric class, scale limits and separation from rivals',()=>{
    const values=shapeSignature(drawing(),quad)!;
    const bed:ShapeSample={kind:'beds',values:values.map(n=>4+16*Math.floor(n/16))};
    const classifier=shapeMatcher([bed]);
    expect(classifier.matches('beds',values)).toBe(true);
    expect(classifier.matches('beds',[values[0]+40,...values.slice(1)])).toBe(false);
    expect(classifier.matches('sofas',values)).toBe(false);
    expect(shapeMatcher([bed,{...bed,kind:'sofas'}]).matches('beds',values)).toBe(false);
    expect(shapeMatcher([]).matches('beds',values)).toBe(false);
  });
  it('sends only local raster and geometry to a worker and never promotes late results',async()=>{
    type Result=ReturnType<typeof evaluateShapes>;
    const tasks:Simulated[]=[];
    class Simulated{
      work!:Work;
      onmessage?:(e:{data:Result})=>void;
      terminate=vi.fn();
      constructor(){tasks.push(this);}
      postMessage(work:Work){this.work=structuredClone(work);}
      answer(){this.onmessage?.({data:evaluateShapes(this.work)});}
    }
    vi.stubGlobal('Worker',Simulated);
    const controller=new AbortController(),events:ShapeSession[]=[];
    const send=vi.fn(async()=>({models:[],contributed:false}));
    const read=await connectShapes({userId:'account',projectId:'project',page:1,planId:'id'},'asset',
      drawing(),level.rooms,controller.signal,send,(_,memory)=>events.push(memory));
    read!(level);
    await vi.waitFor(()=>expect(tasks.length).toBe(1));
    expect(JSON.stringify(tasks[0].work)).not.toContain('secret');
    expect(send.mock.calls).toHaveLength(1);
    read!({...level});
    expect(tasks[0].terminate).toHaveBeenCalledOnce();
    tasks[0].answer();expect(events).toHaveLength(0);
    tasks[1].answer();expect(events[0].items).toEqual(['beds']);
    expect(tasks[1].terminate).toHaveBeenCalledOnce();
    read!({...level});
    controller.abort();tasks[2].answer();
    expect(tasks[2].terminate).toHaveBeenCalledOnce();
    expect(events).toHaveLength(1);
    expect(workFor(drawing(),{...level,quality:{report:{issues:[],checked:1,repaired:0,remaining:1}}},[],[]).locked).toBe(true);
  });
});

describe('Authorized model exchange',()=>{
  const session=(id:string)=>({data:{session:{user:{id},access_token:'test-session'}}});
  const body={owner:'u',projectId:'site',action:'read'};
  it('uses the active session only and never retries a write behind the user’s back',async()=>{
    const {exchangeShapes}=await reader();
    const send=vi.fn().mockResolvedValueOnce(Response.json({models:[],contributed:false}))
      .mockResolvedValueOnce(new Response(null,{status:504}));
    vi.stubGlobal('fetch',send);auth.mockResolvedValue(session('u'));
    const signal=new AbortController().signal;
    expect(await exchangeShapes('u',body,signal)).toEqual({models:[],contributed:false});
    expect(send).toHaveBeenCalledWith('/api/volume-shapes',expect.objectContaining({cache:'no-store',redirect:'error',
      headers:expect.objectContaining({Authorization:'Bearer test-session','X-BuildTrack-Media-Protocol':'1'}),body:JSON.stringify(body)}));
    await expect(exchangeShapes('u',{...body,action:'withdraw'},signal)).rejects.toThrow('MODEL');
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('rejects stale grants before a request and after a delayed response',async()=>{
    const {exchangeShapes}=await reader();
    const send=vi.fn(async()=>Response.json({models:[],contributed:false}));
    vi.stubGlobal('fetch',send);auth.mockResolvedValue(session('other'));
    const signal=new AbortController().signal;
    await expect(exchangeShapes('u',body,signal)).rejects.toThrow('SESSION');
    expect(send).not.toHaveBeenCalled();
    auth.mockResolvedValueOnce(session('u'));
    await expect(exchangeShapes('u',body,signal)).rejects.toThrow('SESSION');
    expect(send).toHaveBeenCalledOnce();
  });
});
