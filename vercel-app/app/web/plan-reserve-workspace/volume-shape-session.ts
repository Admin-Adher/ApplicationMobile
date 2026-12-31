import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanFeature } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { readShapes,saveShapes,shapeKey,shapeKinds,type ShapeKind,type ShapeSample } from './volume-shape-store';
import { variantsFor } from '../../../lib/volume-shape-kinds';
import { paintShape } from './volume-shape-signatures';
import { evaluateShapes,workFor,type Evaluation } from './volume-shape-evaluation';

export type ShapeSession={
  state:'pending'|'ready'|'local'|'saving';
  items:ShapeKind[];
  paint:(index:number,canvas:HTMLCanvasElement)=>void;
  localCount:number;sharedCount:number;matches:number;known?:number[];added:ShapeKind[];
  enabled:boolean;contributed:boolean;
  message?:'saved'|'shared'|'withdrawn'|'cleared'|'failed';
  variants?:(ShapeKind|undefined)[];
  validate:(index:number,share:boolean,variant?:ShapeKind)=>void;
  action:(mode:'clear'|'withdraw'|'read'|'toggle')=>void;
};
type Sheet={userId:string;projectId:string;planId:string;version?:string;page:number};
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Remote={models:ShapeSample[];contributed:boolean};
type Request=(body:object,signal:AbortSignal)=>Promise<unknown>;
type Observer=(level:VolumeLevel,memory:ShapeSession)=>void;

function decode(value:unknown):Remote{
  const result=value as Remote;
  if(!result||Object.keys(result).sort().join()!=='contributed,models'||typeof result.contributed!=='boolean'||
    !Array.isArray(result.models)||result.models.length>2*shapeKinds.length)throw Error('MODEL');
  const counts=new Map<ShapeKind,number>();
  for(const s of result.models){
    if(!s||Object.keys(s).sort().join()!=='kind,values'||!shapeKinds.includes(s.kind)||
       !Array.isArray(s.values)||s.values.length!==24)throw Error('MODEL');
    for(const n of s.values)if(!Number.isInteger(n)||n<4||n>244||n%16!==4)throw Error('MODEL');
    const count=(counts.get(s.kind)??0)+1;
    if(count>2)throw Error('MODEL');
    counts.set(s.kind,count);
  }
  return result;
}

// Do not freeze any object owned by the renderer in the synchronous
// fallback. Cache only the numeric measurements and their preview boxes.
function snapshot(examples:Evaluation['examples']){
  const copy=examples.map(({quad,sample:{kind,values}})=>{
    const sample={kind,values:[...values]};
    const corners=quad.map(({x,y})=>Object.freeze({x,y}));
    Object.freeze(corners);
    Object.freeze(sample.values);
    Object.freeze(sample);
    return Object.freeze({sample,quad:corners});
  });
  Object.freeze(copy);
  return copy;
}

// One connection per authorized reading. Geometry and the inspector use
// closures so a thumbnail, a room or a revision cannot enter a wire sample.
export async function connectShapes(scope:Sheet,asset:string,sheet:SheetPixels,rooms:PlanFeature[],
  signal:AbortSignal,request:Request,update:Observer,storage?:Store,initial?:unknown){
  const key=await shapeKey(scope.userId,scope.projectId,scope.planId,asset,scope.version??'',scope.page);
  if(!key||signal.aborted)return;
  const id=key;
  const identity={owner:scope.userId,projectId:scope.projectId};
  let remote:Remote={models:[],contributed:false};
  let state:ShapeSession['state']='pending',message:ShapeSession['message'];
  let local=readShapes(id,storage),busy=false,enabled=true;
  let source:VolumeLevel|undefined;
  let examples:Evaluation['examples']|undefined;
  let known:number[]=[],added:ShapeKind[]=[],candidate:VolumeLevel|undefined;
  let variants:Evaluation['variants']=[];
  let epoch=0;
  function resetMatches(){
    known=[];added=[];variants=[];candidate=undefined;
  }
  function refresh(){
    if(!source||signal.aborted)return;
    const token=++epoch;
    const before=source;
    function action(mode:Parameters<ShapeSession['action']>[0]){
      if(token!==epoch||signal.aborted)return;
      if(mode==='toggle'){enabled=!enabled;refresh();return;}
      if(busy)return;
      if(mode==='clear'){
        local=saveShapes(id,'clear',[],storage);
        message=local?'cleared':'failed';
        apply();return;
      }
      void sync(mode);
    }
    function validate(index:number,share:boolean,variant?:ShapeKind){
      if(token!==epoch||busy||signal.aborted||!Number.isSafeInteger(index)||!examples?.[index])return;
      const {kind:family,values}=examples[index].sample;
      if(variant!==undefined&&!variantsFor(family).includes(variant))return;
      const kind=variant??family;
      if(share){
        if(state==='ready')void sync('learn',{kind,values:[...values]});
        return;
      }
      const previous=readShapes(id,storage)?.rows.find(r=>r.page===id.page&&r.revision===id.revision);
      local=saveShapes(id,kind,[{kind,values},...previous?.samples??[]],storage);
      message=local?'saved':'failed';
      refresh();
    }
    const paint=(index:number,canvas:HTMLCanvasElement)=>{
      if(!signal.aborted&&token===epoch&&examples?.[index]){
        const {sample,quad}=examples[index];
        // Show nearby arcs and returns only in the on-device preview.
        paintShape(sheet,quad,canvas,variantsFor(sample.kind).length?2.45:1.35);
      }
    };
    update(enabled&&candidate?candidate:before,{
      state,message,contributed:remote.contributed,items:examples?.map(x=>x.sample.kind)??[],paint,action,validate,
      localCount:local?.rows.reduce((n,r)=>n+r.samples.length,0)??0,sharedCount:remote.models.length,
      matches:known.length,known:[...known],variants:[...variants],added,enabled,
    });
  }
  let worker:Worker|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  function stop(){
    clearTimeout(timer);
    worker?.terminate();worker=undefined;
  }
  signal.addEventListener('abort',()=>{
    stop();epoch++;resetMatches();
    examples=undefined;source=undefined;local=undefined;
    remote={models:[],contributed:false};
  },{once:true});
  function apply(){
    stop();
    if(!source||signal.aborted)return;
    const before=source;
    resetMatches();
    if(busy){refresh();return;}
    const history=local?.rows.filter(r=>r.page!==id.page&&r.revision!==id.revision).flatMap(r=>r.samples)??[];
    // The audited source stays immutable within one authorized reading.
    // On withdrawal with no local training, even the raster copy can go.
    if(examples&&!history.length&&!remote.models.length){refresh();return;}
    const work=workFor(sheet,source,rooms,[...history,...remote.models]);
    if(examples)work.examples=examples;
    function finish(output:Evaluation){
      stop();
      if(signal.aborted||source!==before)return;
      examples??=snapshot(output.examples);
      known=output.known;variants=output.variants;
      added=output.added.map(a=>a.kind);
      if(added.length){
        candidate={...before};
        for(const item of output.added){
          if(item.kind==='islands')candidate.kitchens=[...candidate.kitchens??[],item.kitchen];
          else candidate[item.kind]=[...candidate[item.kind]??[],item.quad];
        }
      }
      refresh();
    }
    function fallback(){
      stop();
      if(signal.aborted||source!==before)return;
      try{finish(evaluateShapes(work));}
      catch{message='failed';refresh();}
    }
    if(typeof Worker==='undefined'){fallback();return;}
    try{
      const task=new Worker(new URL('./volume-shape-worker.ts',import.meta.url),{type:'module'});
      worker=task;
      task.onmessage=(e:MessageEvent<Evaluation>)=>{if(worker===task)finish(e.data);};
      task.onerror=e=>{e.preventDefault();if(worker===task)fallback();};
      timer=setTimeout(()=>{if(worker===task)fallback();},15000);
      task.postMessage(work);
    }catch{fallback();}
  }
  async function sync(action:'read'|'learn'|'withdraw',sample?:ShapeSample){
    if(busy||signal.aborted)return;
    stop();resetMatches();busy=true;message=undefined;
    state=action==='read'?'pending':'saving';refresh();
    try{
      const data=await request({...identity,action,...(sample?{samples:[sample]}:{})},signal);
      if(signal.aborted)return;
      const next=decode(data);
      if((action==='withdraw'&&next.contributed)||(action==='learn'&&!next.contributed))throw Error('MODEL');
      remote=next;state='ready';
      message=action==='withdraw'?'withdrawn':action==='learn'?'shared':undefined;
    }catch{
      // Do not hold on to a withdrawn or unverified remote classification.
      remote={models:[],contributed:false};state='local';message='failed';
    }finally{
      busy=false;
      if(!signal.aborted){local=readShapes(id,storage);apply();}
    }
  }
  // An authorised opening may already include the aggregate for this
  // reader. Only skip the initial read, never a later refresh or write.
  if(initial!==undefined){
    try{remote=decode(initial);state='ready';}
    catch{ /* Fall back to the independent read below. */ }
  }
  if(state==='pending')void sync('read');
  return (level:VolumeLevel)=>{
    if(signal.aborted||level===source)return;
    source=level;
    examples=undefined;epoch++;
    apply();
  };
}
