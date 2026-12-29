import {check,deny,nonce,uid,exact} from './plan-exclusion-routes-v3.protocol.mjs';

const name=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9-]{0,62}$/.test(s);

// A routing check does not freeze credentials or DDL. It is valid only
// in conjunction with the independent administration and cutover guards.
// Server-only. Authorize the challenge before using a read-only control API
// credential. Never relay the inventory, a credential or a binding value.
export async function inspectRouteInventory(env,scope,version,signal){
  const stop=new AbortController();
  const local=AbortSignal.any([signal,stop.signal,AbortSignal.timeout(1250)]);
  try{await scan(env,scope,version,local);}
  finally{stop.abort();}
}

async function scan(env,scope,version,signal){
  const raw=env.PLAN_ROUTE_INVENTORY,token=env.PLAN_ROUTE_CONTROL_TOKEN;
  check(typeof raw==='string'&&raw.length<=4096&&typeof token==='string'&&/^[a-zA-Z0-9_-]{32,160}$/.test(token));
  const cfg=JSON.parse(raw);
  check(exact(cfg,['account','database','reader','command','fence','private'])&&JSON.stringify(cfg)===raw&&
    nonce(cfg.account)&&uid(cfg.database)&&Array.isArray(cfg.private)&&cfg.private.length<=6);
  const pins=[cfg.reader,cfg.command,cfg.fence,...cfg.private];
  check(pins.every(p=>exact(p,['name','version'])&&name(p.name)&&uid(p.version))&&
    new Set(pins.map(p=>p.name)).size===pins.length&&new Set(pins.map(p=>p.version)).size===pins.length);
  check(version===cfg.reader.version);
  const base='https://api.cloudflare.com/client/v4/accounts/'+cfg.account;
  // No retries or success cache. Check a bounded inventory per challenge.
  const limit=96;
  let calls=0,totalBytes=0;
  async function get(path){
    check(++calls<=limit&&!signal.aborted);
    const res=await fetch(base+path,{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',
      referrerPolicy:'no-referrer',signal,headers:{authorization:'Bearer '+token,accept:'application/json'}});
    if(res.status!==200||res.redirected){await res.body?.cancel();deny();}
    const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
    let raw='';
    try{
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        totalBytes+=value.byteLength;
        check(value.byteLength>0&&totalBytes<=2097152&&!signal.aborted);
        raw+=decoder.decode(value,{stream:true});
      }
    }finally{await reader.cancel();}
    const r=JSON.parse(raw+decoder.decode());
    check(r.success===true&&Array.isArray(r.errors)&&r.errors.length===0);
    return r;
  }
  async function list(path,size=100){
    const {result:r,result_info:i}=await get(path+'?page=1&per_page='+size);
    // Partial inventories, ambiguous pagination and unknown formats block
    // this small-account deployment. Never approve a truncated scan.
    check(Array.isArray(r)&&r.length<=size&&i?.page===1&&i.per_page===size&&i.count===r.length&&i.total_count===r.length&&
      (i.total_pages===undefined||i.total_pages===1||(!r.length&&i.total_pages===0)));
    return r;
  }
  const [workers,scripts,pages,namespaces]=await Promise.all([
    list('/workers/workers'),get('/workers/scripts'),list('/pages/projects',10),get('/workers/dispatch/namespaces')]);
  // Pages Functions and Workers for Platforms have separate binding paths.
  // This implementation cannot prove exclusion there.
  check(!pages.length&&Array.isArray(namespaces.result)&&!namespaces.result.length&&
    Array.isArray(scripts.result)&&scripts.result.length===workers.length&&
    4+2*workers.length+pins.length<=limit&&
    workers.every(w=>name(w.name)&&nonce(w.id)&&scripts.result.some(s=>s.id===w.name))&&
    new Set(workers.map(w=>w.name)).size===workers.length&&new Set(workers.map(w=>w.id)).size===workers.length&&
    pins.every(p=>workers.some(w=>w.name===p.name)));
  // Every Preview can contain its own code and bindings. Scanning just
  // deployed versions, Worker dates or cached manifests is insufficient.
  const tasks=[];
  const scans=workers.map(w=>{
    const route='/workers/workers/'+w.id;
    const pin=pins.find(p=>p.name===w.name);
    const item={w,pin};
    tasks.push(async()=>{item.versions=await list(route+'/versions');});
    tasks.push(async()=>{item.previews=await list(route+'/previews');check(!item.previews.length);});
    if(pin)tasks.push(async()=>{
      item.deployed=await get('/workers/scripts/'+w.name+'/deployments?page=1&per_page=1');
    });
    return item;
  });
  async function run(){
    while(tasks.length){
      check(!signal.aborted);
      await tasks.pop()();
    }
  }
  const drain=()=>Promise.all(Array.from({length:Math.min(tasks.length,8)},run));
  await drain();
  for(const {w,pin,versions,previews,deployed} of scans){
    check(!previews.length&&new Set(versions.map(v=>v.id)).size===versions.length);
    // Inspect even undeployed versions. Reject any old Worker still able
    // to read the new database, including one hidden by a staged rollout.
    for(const v of versions){
      check(uid(v.id));
      if(!Object.hasOwn(v,'bindings')&&!Object.hasOwn(v,'env')){
        // Some empty versions omit both fields. Confirm absence via the
        // version-specific response. A missing list alone cannot certify it.
        check(v.id!==pin?.version);
        tasks.push(async()=>{
          const {result:d}=await get('/workers/scripts/'+w.name+'/versions/'+v.id);
          check(d.id===v.id&&Array.isArray(d.resources?.bindings)&&!d.resources.bindings.length);
        });
        continue;
      }
      check(Array.isArray(v.bindings)&&v.env&&Object.getPrototypeOf(v.env)===Object.prototype&&
        v.bindings.length===Object.keys(v.env).length&&
        v.bindings.every(b=>typeof b?.name==='string'&&typeof b.type==='string'&&
          Object.hasOwn(v.env,b.name)&&v.env[b.name]?.type===b.type)&&
        new Set(v.bindings.map(b=>b.name)).size===v.bindings.length);
      const db=v.bindings.filter(b=>b.type==='d1');
      check(db.every(b=>uid(b.database_id)&&(b.id===undefined||b.id===b.database_id)&&
        v.env[b.name].database_id===b.database_id&&
        (v.env[b.name].id===undefined||v.env[b.name].id===b.database_id)));
      const readers=db.filter(b=>b.database_id===cfg.database);
      if(v.id!==pin?.version){check(!readers.length);continue;}
      check(readers.length===1&&readers[0].name==='PLAN_DB');
      if(pin===cfg.reader||pin===cfg.command){
        const fence=v.bindings.find(b=>b.name==='PLAN_FENCE');
        check(fence?.type==='service'&&fence.service===cfg.fence.name&&
          (!fence.environment||fence.environment==='production')&&!fence.entrypoint);
        if(pin===cfg.reader){
          check(v.bindings.some(b=>b.name==='PLAN_ROUTE_VERSION'&&b.type==='version_metadata'));
          for(const k of ['READER','SYNC','PHOTO','MEDIA'])
            check(v.bindings.some(b=>b.name==='PLAN_'+k+'_SECRET'&&b.type==='secret_text'));
        }
      }
    }
    if(!pin)continue;
    const d=deployed.result?.deployments;
    check(versions.some(v=>v.id===pin.version)&&w.subdomain?.previews_enabled===false&&
      Array.isArray(d)&&d.length===1&&d[0].versions?.length===1&&
      d[0].versions[0].version_id===pin.version&&d[0].versions[0].percentage===100);
    if(pin===cfg.reader||pin===cfg.command){
      const host=pin===cfg.reader?scope.reader:scope.command;
      check(w.subdomain.enabled===true&&w.subdomain.url===host&&new URL(host).hostname.split('.')[0]===pin.name);
    }else check(w.subdomain.enabled===false&&w.references?.domains?.length===0);
  }
  check(calls+tasks.length<=limit);
  await drain();
  check(env.PLAN_ROUTE_CONTROL_TOKEN===token&&env.PLAN_ROUTE_INVENTORY===raw&&!signal.aborted);
}
