import {describe,expect,it,vi} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {evaluateShapes,type Evaluation,type Work} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-evaluation';
import {connectShapes,type ShapeSession} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-session';
import {shapeExamples} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';
import {shapeKinds} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-store';

const empty={models:[],contributed:false};
const identity={userId:'account',projectId:'project',planId:'sheet',page:1};
const local={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
function drawing(){
  const pixels=new Uint32Array(100*100).fill(0xffffffff);
  const sheet={width:100,height:100,pixels};
  const box=(x:number,w:number)=>{
    for(let i=0;i<w;i++)for(let y=0;y<18;y++)if((i+y)%8<3)pixels[(y+20)*100+x+i]=0xff000000;
    return [{x,y:20},{x:x+w,y:20},{x:x+w,y:38},{x,y:38}];
  };
  const level:VolumeLevel={id:'a',label:'Private',width:100,height:100,pins:[],rooms:[],
    wardrobes:[box(8,40)],nightstands:[box(64,18)]};
  const models=shapeExamples(sheet,level).map(({sample})=>({kind:sample.kind,
    values:sample.values.map(n=>Math.min(244,4+16*Math.round((n-4)/16)))}));
  return {sheet,level,models};
}

describe('Authorized shape measurements',()=>{
  it('reuses measurements only on the current source, replacing matches and dropping withdrawn suggestions',async()=>{
    const tasks:Simulated[]=[];
    class Simulated{
      work!:Work;
      onmessage?:(e:{data:Evaluation})=>void;
      stopped=false;
      immutable=false;
      constructor(){tasks.push(this);}
      terminate(){this.stopped=true;}
      postMessage(work:Work){
        this.immutable=!!work.examples&&Object.isFrozen(work.examples)&&
          work.examples.every(x=>Object.isFrozen(x.sample.values)&&Object.isFrozen(x.quad[0]));
        this.work=structuredClone(work);
      }
      answer(){this.onmessage?.({data:evaluateShapes(this.work)});}
    }
    vi.stubGlobal('Worker',Simulated);
    const {sheet,level,models}=drawing(),events:ShapeSession[]=[],sent:object[]=[],levels:VolumeLevel[]=[];
    const controller=new AbortController();
    try{
      const show=await connectShapes(identity,'asset',sheet,[],controller.signal,async body=>{
        sent.push(body);
        const {action}=body as {action:string};
        if(action==='withdraw')return empty;
        return {models:[models[action==='learn'?1:0]],contributed:action==='learn'};
      },(view,memory)=>{events.push(memory);levels.push(view);},local,empty);
      show!(level);
      expect(tasks[0].work.examples).toBeUndefined();
      tasks[0].answer();
      const session=()=>events[events.length-1];
      expect(session().items).toEqual(['wardrobes','nightstands']);
      session().validate(1,true);
      await Promise.resolve();
      expect(tasks[1].immutable).toBe(true);
      expect(JSON.stringify(sent[0])).not.toContain('quad');
      expect(JSON.stringify(sent[0])).not.toContain('wardrobes');
      tasks[1].answer();
      expect(session().known).toEqual([1]);
      session().action('read');
      await Promise.resolve();
      expect(tasks[2].immutable).toBe(true);
      const top=level.wardrobes![0],kitchen={top,sink:level.nightstands![0],seats:[]};
      tasks[2].onmessage!({data:{...evaluateShapes(tasks[2].work),added:[{kind:'islands',quad:top,kitchen}]}});
      expect(levels.at(-1)?.kitchens).toEqual([kitchen]);
      expect(level.kitchens).toBeUndefined();
      expect(session().added).toEqual(['islands']);
      expect(session().known).toEqual([0]);
      expect(session().matches).toBe(1);
      expect(session().items).toEqual(['wardrobes','nightstands']);
      session().action('withdraw');
      expect(session().known).toEqual([]);
      expect(session().added).toEqual([]);
      expect(levels.at(-1)).toBe(level);
      await Promise.resolve();
      expect(session().matches).toBe(0);
      expect(session().state).toBe('ready');
      expect(tasks.length).toBe(3);
      session().action('read');
      await Promise.resolve();
      show!({...level,nightstands:[]});
      expect(tasks[3].stopped).toBe(true);
      expect(tasks[4].work.examples).toBeUndefined();
      const count=events.length;
      tasks[3].answer();
      expect(events.length).toBe(count);
      tasks[4].answer();
      expect(session().items).toEqual(['wardrobes']);
      controller.abort();
      session().validate(0,true);
      expect(sent.length).toBe(4);
      const other=new AbortController();
      const next=await connectShapes({...identity,userId:'another'},'asset',sheet,[],other.signal,
        async()=>empty,()=>{},local,empty);
      next!(level);
      expect(tasks[5].work.examples).toBeUndefined();
      other.abort();
      expect(tasks[5].stopped).toBe(true);
    }finally{
      controller.abort();
      vi.unstubAllGlobals();
    }
  });

  it('accepts two models per supported kind and keeps the original geometry mutable in the fallback',async()=>{
    const {sheet,level}=drawing(),events:ShapeSession[]=[];
    const controller=new AbortController();
    const models=shapeKinds.flatMap(kind=>[52,148].map(value=>({kind,values:Array<number>(24).fill(value)})));
    const show=await connectShapes(identity,'asset',sheet,[],controller.signal,async()=>empty,
      (_,memory)=>events.push(memory),local,{models,contributed:false});
    show!(level);
    expect(events[0].sharedCount).toBe(2*shapeKinds.length);
    expect(Object.isFrozen(level.wardrobes![0][0])).toBe(false);
    events[0].action('read');
    await Promise.resolve();
    expect(events.at(-1)?.sharedCount).toBe(0);
    controller.abort();
  });
});

describe('Explicit architectural qualification',()=>{
  it('sends only an eligible reviewed detail and withdraws suggestions from the inspected sheet',async()=>{
    const {sheet,level}=drawing();
    const clean={...level,wardrobes:undefined,nightstands:undefined,stairs:level.wardrobes};
    const sample=shapeExamples(sheet,clean)[0].sample;
    const variant={kind:'straightStair',values:sample.values};
    const model={...variant,values:sample.values.map(n=>Math.min(244,4+16*Math.round((n-4)/16)))};
    const events:ShapeSession[]=[],sent:object[]=[];
    const controller=new AbortController();
    const show=await connectShapes(identity,'asset',sheet,[],controller.signal,async body=>{
      sent.push(body);
      return (body as {action:string}).action==='learn'?{models:[model],contributed:true}:empty;
    },(_,memory)=>events.push(memory),local,empty);
    show!(clean);
    const current=()=>events[events.length-1];
    const initial=current();
    expect(initial.items).toEqual(['stairs']);
    initial.validate(0,true,'fixedWindow');
    initial.validate(0,true,'beds');
    expect(sent).toHaveLength(0);
    initial.validate(0,true,'straightStair');
    await Promise.resolve();
    expect(sent).toEqual([{owner:identity.userId,projectId:identity.projectId,action:'learn',samples:[variant]}]);
    expect(current().variants).toEqual(['straightStair']);
    expect(current().added).toEqual([]);
    current().action('withdraw');
    await Promise.resolve();
    initial.validate(0,true,'straightStair');
    expect(sent).toHaveLength(2);
    expect(current().known).toEqual([]);
    expect(current().variants).toEqual([]);
    controller.abort();
  });
});
