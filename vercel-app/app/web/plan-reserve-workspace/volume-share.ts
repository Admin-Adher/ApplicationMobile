import {categories,exportProfile,profileCategories,type Category,type Review} from './volume-learning';

export type Share={state:'pending'|'ready'|'local';shared:Category[];send:(add:number,remove:number)=>void};
type Queue={add:number;remove:number};
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Scope={projectId:string;userId:string};
const byte=(n:unknown):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=255;
export const fromMask=(mask:number)=>categories.filter((_,i)=>mask&(1<<i));
// Select only after reviewIdentity has classified the completed geometry.
// Incomplete or unrecognized transport fields must not clear a preference.
export function initialCheckMask(value:unknown,review:Review|undefined) {
  if(!review||!value||typeof value!=='object'||Array.isArray(value)||
     Object.keys(value).sort().join()!=='collective,detached,unit')return;
  const masks=value as Record<Review['family'],unknown>;
  const mask=masks[review.family];
  if(byte(mask)&&byte(masks.unit)&&byte(masks.collective)&&byte(masks.detached))return mask;
}
export function repeated(id:Review,storage?:Store){
  const kinds=profileCategories(id,exportProfile(id,storage))??[];
  return categories.reduce((mask,k,i)=>kinds.includes(k)?mask|(1<<i):mask,0);
}
export function delta(before:number,after:number,reset=false):Queue{
  return reset?{add:0,remove:255}:{add:after&~before,remove:before&~after};
}
export function combine(first:Queue,next:Queue):Queue{
  return {add:(first.add&~next.remove)|next.add,remove:(first.remove&~next.add)|next.remove};
}

// Only aggregate changes travel. Neither previous local reviews nor manual
// imports are uploaded on opening a sheet. Persist a pending delta so a
// cancelled transfer can resume after the next authorized opening.
export function connectChecks(scope:Scope,review:Review,signal:AbortSignal,
  request:(body:object,signal:AbortSignal)=>Promise<number>,update:(share:Share)=>void,storage?:Store,initial?:number){
  const key='bt.volume.outbox.v1.'+review.scope;
  const empty={add:0,remove:0};
  let shared:Category[]=[],queue=empty,active=false;
  const store=()=>storage??window.localStorage;
  function read(){
    try{
      const data=JSON.parse(store().getItem(key)??'null');
      if(data&&byte(data.add)&&byte(data.remove)&&!(data.add&data.remove))return {add:data.add,remove:data.remove};
    }catch{ /* Unavailable storage does not grant a new preference. */ }
    return empty;
  }
  function save(q:Queue){
    queue=q;
    try{
      if(q.add||q.remove)store().setItem(key,JSON.stringify(q));else store().removeItem(key);
    }catch{ /* Keep the change only until this viewer is closed. */ }
  }
  function notify(state:Share['state']){if(!signal.aborted)update({state,shared,send});}
  async function sync(){
    if(active||signal.aborted)return;
    active=true;
    notify('pending');
    try{
      do{
        const pending=queue;
        const mask=await request({owner:scope.userId,projectId:scope.projectId,family:review.family,...pending},signal);
        if(signal.aborted)return;
        if(!byte(mask))throw Error('PROFILE');
        shared=fromMask(mask);
        if(queue===pending){
          const latest=read();
          if(latest.add===pending.add&&latest.remove===pending.remove)save(empty);
          else queue=latest;
        }
      }while((queue.add||queue.remove)&&!signal.aborted);
      notify('ready');
    }catch{notify('local');}
    finally{active=false;}
  }
  function send(add:number,remove:number){
    if(signal.aborted||!byte(add)||!byte(remove)||(add&remove))return;
    if(add||remove)save(combine(queue,{add,remove}));
    void sync();
  }
  queue=read();
  // An outstanding delta always goes through a fresh authorized exchange.
  // Explicit refresh and every later send also use that normal path.
  if(!queue.add&&!queue.remove&&byte(initial)){
    shared=fromMask(initial);
    notify('ready');
    return;
  }
  void sync();
}
