import { type LocatedFeature, withLocalAreas, locateWithPins, suggestZones, mergeFeatures, type PlanAnalysis, type PlanMemory, type PlanScope, type PlanTools, type MemoryRequest, type PlanReview } from './plan-intelligence';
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

type State={key:string;memory?:PlanMemory;busy:boolean;error?:string};
export function usePlanTools(scope:PlanScope|undefined, analysis:PlanAnalysis|undefined, pins:PlanPin[], request:MemoryRequest,
  {useState,useRef,useMemo,useEffect,useCallback}:Renderer):PlanTools{
  const key=scope?JSON.stringify(scope):'';
  const [state,set]=useState<State>({key:'',busy:false});
  const active=useRef<AbortController|null>(null);
  const current=key && key===state.key ? state : undefined;
  const run=useCallback(async(change?:{version:number;review:PlanReview})=>{
    if(!key||active.current)return false;
    const control=new AbortController();
    active.current=control;
    set(s=>({key,busy:true,memory:change&&s.key===key?s.memory:undefined}));
    try{
      const memory=await request({...JSON.parse(key),pinLinks:true},control.signal,change);
      if(control.signal.aborted)return false;
      set({key,busy:false,memory});
      return true;
    } catch(e) {
      if(!control.signal.aborted)set({key,busy:false,error:e instanceof Error?e.message:'NETWORK'});
      return false;
    } finally {if(control===active.current)active.current=null;}
  },[key,request]);
  const reload=useCallback(()=>{void run();},[run]);
  useEffect(()=>{
    reload();
    return ()=>{active.current?.abort();active.current=null;};
  },[reload]);
  const memory=current?.memory;
  const save=useCallback((review:PlanReview)=>memory?run({version:memory.version,review}):Promise.resolve(false),[memory,run]);
  const {features,pinRooms}=useMemo(()=>analysis?locateWithPins(analysis,memory??{version:0,revisions:[]},
    pins.filter(p=>(p.page??1)===scope?.page)):{features:mergeFeatures([],memory?.revisions??[]).map(f=>({...f,pins:[]})),pinRooms:[]},
    [analysis,memory,pins,scope?.page]);
  const suggestions=useMemo(()=>analysis&&memory&&scope?suggestZones(analysis,memory,features,
    pins.filter(p=>(p.page??1)===scope.page),scope.lang):[],[analysis,memory,features,pins,scope]);
  const reviewRows=useMemo(()=>withLocalAreas(pinRooms,suggestions),[pinRooms,suggestions]);
  const bindPin=async(pin:PlanPin,room?:LocatedFeature)=>{
    const {id,number,x,y}=pin;
    const row=pinRooms.find(r=>r.pin.id===id&&r.pin.number===number&&r.pin.x===x&&r.pin.y===y);
    if(!id||!row||(room?!row.candidates.some(f=>f.id===room.id):!row.manual))return false;
    return save({action:room?'link':'unlink',pin:{id,number,x,y},
      feature:{id:room?.id??'unlink',label:'pin',kind:'label',x,y}});
  };
  return {features,suggestions,pinRooms:memory?reviewRows:[],bindPin,save,reload,ready:!!memory,busy:!!current?.busy,error:current?.error,
    canUndo:!!memory?.revisions.length,calibrated:!!memory?.metersPerWidth};
}
