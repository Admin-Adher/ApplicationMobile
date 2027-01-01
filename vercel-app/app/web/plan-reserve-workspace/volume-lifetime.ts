// Each renewal must finish within the original deadline. A second read
// receives its own lifetime only after it has verified the same document.
export function sheetLifetime(
  signal:AbortSignal,refresh:(signal:AbortSignal)=>Promise<()=>void>,fail:(reason:unknown)=>void,
  started=Date.now(),
){
  let hard:ReturnType<typeof setTimeout>,early:ReturnType<typeof setTimeout>;
  let active=true;
  const clear=()=>{active=false;clearTimeout(hard);clearTimeout(early);};
  const stop=(reason:unknown)=>{if(active){clear();fail(reason);}};
  const schedule=(since:number)=>{
    const limit=since+180_000;
    const remaining=limit-Date.now();
    if(remaining<=0){stop(Error('TIMEOUT'));return;}
    hard=setTimeout(()=>stop(Error('TIMEOUT')),remaining);
    early=setTimeout(async()=>{
      const next=Date.now();
      if(!active||next>=limit){stop(Error('TIMEOUT'));return;}
      try{
        const publish=await refresh(signal);
        if(!active)return;
        if(Date.now()>=limit){stop(Error('TIMEOUT'));return;}
        clearTimeout(hard);
        publish();
        if(active)schedule(next);
      }catch(error){stop(error);}
    },Math.max(0,remaining-35_000));
  };
  if(!signal.aborted){
    signal.addEventListener('abort',clear,{once:true});
    schedule(started);
  }
}

// Never retain a visible or provisional model while the tab is hidden.
// A real refusal is terminal, even if a visibility event follows it.
export function sheetVisibility(pause:()=>void,resume:()=>void){
  let paused=false,closed=false;
  return {
    hide(){if(!closed&&!paused){paused=true;pause();}},
    show(){if(!closed&&paused){closed=true;resume();}},
    close(){closed=true;},
  };
}
