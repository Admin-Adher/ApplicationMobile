import { learnedName, prepareExample } from './plan-learning';
import { type PlanFeature, type LocatedFeature, withLocalAreas, locateWithPins, comparisonFeatures, suggestZones, mergeFeatures, type PlanAnalysis, type PlanMemory, type PlanScope, type PlanTools, type MemoryRequest, type PlanReview } from './plan-intelligence';
import type { PlanPin } from './contracts';

// Next and Expo use separate installations. Accept the active renderer
// rather than requiring a second copy of React above the app directory.
type Renderer={
  useState<T>(initial:T):[T,(next:T|((prev:T)=>T))=>void];
  useEffect(setup:()=>()=>void,deps:readonly unknown[]):void;
  useRef<T>(value:T):{current:T};
  useMemo<T>(create:()=>T,deps:readonly unknown[]):T;
  useCallback<T extends (...args:never[])=>unknown>(callback:T,deps:readonly unknown[]):T;
};

type State={key:string;request:MemoryRequest;memory?:PlanMemory;busy:boolean;error?:string};
export function usePlanTools(scope:PlanScope|undefined, analysis:PlanAnalysis|undefined, pins:PlanPin[], request:MemoryRequest,
  {useState,useRef,useMemo,useEffect,useCallback}:Renderer,mode?:'comparison'):PlanTools{
  const key=scope?JSON.stringify(scope):'';
  const [state,set]=useState<State>({key:'',request,busy:false});
  const active=useRef<AbortController|null>(null);
  const current=key && key===state.key && state.request===request ? state : undefined;
  const run=useCallback(async(change?:{version:number;review:PlanReview})=>{
    if(!key||active.current)return false;
    const control=new AbortController();
    active.current=control;
    set(s=>({key,request,busy:true,memory:change&&s.key===key&&s.request===request?s.memory:undefined}));
    try{
      const memory=await request({...JSON.parse(key),pinLinks:true,roomExamples:true},control.signal,change);
      if(control.signal.aborted)return false;
      set({key,request,busy:false,memory});
      return true;
    } catch(e) {
      if(!control.signal.aborted)set({key,request,busy:false,error:e instanceof Error?e.message:'NETWORK'});
      return false;
    } finally {if(control===active.current)active.current=null;}
  },[key,request]);
  const reload=useCallback(()=>{void run();},[run]);
  useEffect(()=>{
    reload();
    return ()=>{active.current?.abort();active.current=null;};
  },[reload]);
  const memory=current?.memory;
  const exampleName=(feature:PlanFeature)=>{
    const sample=analysis&&prepareExample(analysis,feature);
    return sample&&scope?learnedName(sample,scope.lang):undefined;
  };
  const save=useCallback((review:PlanReview)=>{
    if(!memory)return Promise.resolve(false);
    const {teach,...feature}=review.feature;
    const example=teach && analysis && (review.action==='correct'||review.action==='add')
      ?prepareExample(analysis,feature):undefined;
    return run({version:memory.version,review:{...review,feature,...(example?{example}:{})}});
  },[memory,run,analysis]);
  // Keep the authorized review request identical. Only skip local work that
  // is never displayed when this page is the second side of a comparison.
  const activePins=mode==='comparison'?undefined:pins;
  // B's images may mount immediately, but the diff needs the reviewed
  // geometry. Avoid building a second, discarded copy before that read.
  // Keep the original axis hints on an error and retry with fresh reviews.
  const pendingComparison=mode==='comparison' && !memory && !current?.error;
  const {features,pinRooms}=useMemo(()=>{
    if(pendingComparison)return {features:[],pinRooms:[]};
    const saved=memory??{version:0,revisions:[]};
    if(!analysis)return {features:mergeFeatures([],saved.revisions).map(f=>({...f,pins:[]})),pinRooms:[]};
    if(!activePins)return {features:comparisonFeatures(analysis,saved),pinRooms:[]};
    return locateWithPins(analysis,saved,activePins.filter(p=>(p.page??1)===scope?.page));
  },[analysis,memory,activePins,scope?.page,pendingComparison]);
  const suggestions=useMemo(()=>activePins&&analysis&&memory&&scope?suggestZones(analysis,memory,features,
    activePins.filter(p=>(p.page??1)===scope.page),scope.lang):[],[analysis,memory,features,activePins,scope]);
  const reviewRows=useMemo(()=>withLocalAreas(pinRooms,suggestions),[pinRooms,suggestions]);
  const bindPin=async(pin:PlanPin,room?:LocatedFeature)=>{
    const {id,number,x,y}=pin;
    const row=pinRooms.find(r=>r.pin.id===id&&r.pin.number===number&&r.pin.x===x&&r.pin.y===y);
    if(!id||!row||(room?!row.candidates.some(f=>f.id===room.id):!row.manual))return false;
    return save({action:room?'link':'unlink',pin:{id,number,x,y},
      feature:{id:room?.id??'unlink',label:'pin',kind:'label',x,y}});
  };
  return {features,suggestions,exampleName,pinRooms:memory?reviewRows:[],bindPin,save,reload,ready:!!memory,busy:!!current?.busy,error:current?.error,
    canUndo:!!memory?.revisions.length,calibrated:!!memory?.metersPerWidth};
}
