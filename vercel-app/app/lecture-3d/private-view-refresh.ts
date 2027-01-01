import type {ModelPair} from '../../lib/private-volume-reader';

type Index=0|1;
export type PrivateView={pair:ModelPair;index:Index;updated:boolean};

// Keep the initial order, camera presets and selected building even if a
// publisher wrote the two permitted models in the opposite order.
function ordered(previous:ModelPair,next:ModelPair):ModelPair{
  const [a,b]=previous.levels,[x,y]=next.levels;
  if(a.id===x.id&&b.id===y.id)return next;
  if(a.id===y.id&&b.id===x.id)return {...next,levels:[y,x]};
  throw Error('INVALID');
}

export function watchPrivateView({pair,verify}:{pair:ModelPair;verify:()=>Promise<ModelPair|void>},
  signal:AbortSignal,show:(view:PrivateView)=>void,failed:(error:unknown)=>void,
  page:Pick<Document,'hidden'|'addEventListener'|'removeEventListener'>=document){
  let index:Index=0,requested:Index|undefined;
  let checking=false,queued=false,updated=false,closed=false;
  // Only one request may advance the version at a time. A switch or a
  // return to the tab during an older check requires a fresh check before
  // displaying anything, even when the earlier request brought new data.
  async function refresh(next?:Index){
    if(closed||signal.aborted)return;
    if(next!==undefined)requested=next;
    if(checking){queued=true;return;}
    checking=true;
    try{
      let changed=false;
      do{
        queued=false;
        const fresh=await verify();
        if(closed||signal.aborted)return;
        if(fresh){pair=ordered(pair,fresh);changed=true;}
      }while(queued);
      if(changed||requested!==undefined){
        index=requested??index;
        requested=undefined;
        updated=updated||changed;
        show({pair,index,updated});
      }
    }catch(error){
      if(!closed&&!signal.aborted){stop();failed(error);}
    }finally{checking=false;}
  }
  const visible=()=>{if(!page.hidden)void refresh();};
  const timer=setInterval(()=>{if(!checking)visible();},30_000);
  function stop(){
    closed=true;
    clearInterval(timer);
    page.removeEventListener('visibilitychange',visible);
    signal.removeEventListener('abort',stop);
  }
  if(signal.aborted)stop();
  else{
    signal.addEventListener('abort',stop,{once:true});
    page.addEventListener('visibilitychange',visible);
    show({pair,index,updated});
  }
  return (next:Index)=>{void refresh(next);};
}

export function publishedAt(edition:string,lang:'fr'|'en'|'es'){
  // Legacy editions contain a calendar date only. Do not invent a time.
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(edition))return edition;
  const time=new Date(edition);
  if(!Number.isFinite(time.valueOf()))return edition;
  return time.toLocaleString(lang,{day:'numeric',month:'short',year:'numeric',
    hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
}
