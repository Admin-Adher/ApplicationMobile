// No public route, ticket, database login, payload or storage credential.
// The server and SQL dispatcher must independently agree about the mode.
const path='/api/cron/plan-wakeups';
// Only a deployment secret may supply the origin. Pin the reviewed host
// before signing. Test transports cannot change the scheduled entry point.
const originHash='80dd8a25f79a16b03b1bb0a71d9abc60a23b6613a44acf3dd25d3ab7d718d94b';
const closed=()=>{throw Error('PLAN_TIMER_CLOSED');};
const tickLength=30000;
const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function planTimer(event,env,{now=Date.now,delay=wait,send=fetch,pin=originHash}={}){
  try{
    event.noRetry();
    const policy=env.PLAN_WAKEUP_MODE,secret=env.PLAN_WAKEUP_SECRET;
    // Both endpoints can be armed in advance. A scheduled event spans
    // two slots, so derive the effective mode inside wake(), never here.
    const handoff=typeof policy==='string' && /^handoff@[1-9][0-9]{7}$/.test(policy);
    // The shadow installation may still use the original protocol. Pin
    // receipt mode independently on both ends. Never retry as a lower version.
    const protocol=env.PLAN_WAKEUP_RECEIPT;
    if(protocol!=='nonce-v2'&&!(policy==='shadow'&&protocol===undefined))closed();
    const time=event.scheduledTime,received=now();
    if((!handoff&&!['active','shadow'].includes(policy))||typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)||
      !Number.isSafeInteger(time)||time<=0||!Number.isSafeInteger(received)||received<time||received-time>=60000||
      event.cron!=='* * * * *')closed();
    // Cloudflare may schedule at any second, including :55. Always own
    // both slots in the NEXT UTC minute. Adjacent events then never own
    // the same slot even when their phase changes or delivery crosses :00.
    // Warm up in shadow before handoff. A late slot is never replayed.
    const minute=(Math.floor(time/60000)+1)*60000;
    const origin=env.PLAN_WAKEUP_ORIGIN;
    if(typeof origin!=='string'||!/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.vercel\.app$/.test(origin)||
       hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(origin)))!==pin)closed();
    const destination=origin+path;
    const material=Uint8Array.from(secret.match(/../g),part=>parseInt(part,16));
    const key=await crypto.subtle.importKey('raw',material,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
    const wake=async start=>{
      // Avoid the clock boundary. A delayed trigger skips missed slots,
      // never signs a catch-up request and never moves work to another tick.
      const gap=start+1500-now();
      if(gap>0)await delay(gap);
      if(now()<start||now()>=start+tickLength-3000)closed();
      const tick=String(start/tickLength);
      if(env.PLAN_WAKEUP_MODE!==policy||env.PLAN_WAKEUP_RECEIPT!==protocol||
          env.PLAN_WAKEUP_SECRET!==secret||env.PLAN_WAKEUP_ORIGIN!==origin)closed();
      const mode=handoff?(Number(tick)<Number(policy.slice(8))?'shadow':'active'):policy;
      // Bind the agreed transition even while both peers are observing.
      const signedMode=handoff?policy+'/'+mode:mode;
      const nonce=protocol?hex(crypto.getRandomValues(new Uint8Array(16))):null;
      const message=verb=>new TextEncoder().encode((nonce?['v2',verb,path,tick,signedMode,nonce]:['v1',verb,path,tick,mode]).join('\n'));
      const proof=hex(await crypto.subtle.sign('HMAC',key,message('POST')));
      if(now()<start||now()>=start+tickLength-3000)closed();
      const result=await send(destination,{method:'POST',redirect:'manual',cache:'no-store',
        headers:{'x-plan-tick':tick,...(nonce?{'x-plan-nonce':nonce}:{}),'x-plan-proof':proof},signal:AbortSignal.timeout(130000)});
      if(result.body)await result.body.cancel();
      if(result.status!==204||result.redirected)closed();
      if(!nonce)return;
      // A generic HTTP success is not a receipt. The server acknowledges the
      // exact attempt only after the entire batch has completed.
      const ack=result.headers?.get('x-plan-ack');
      if(!ack||!/^[a-f0-9]{64}$/.test(ack)||
        !await crypto.subtle.verify('HMAC',key,Uint8Array.from(ack.match(/../g),v=>parseInt(v,16)),message('ACK')))closed();
    };
    // Both calls belong to this invocation. A slow conversion cannot delay
    // the next tick. A lost response only fails the invocation.
    const outcomes=await Promise.allSettled([wake(minute),wake(minute+tickLength)]);
    if(outcomes.some(result=>result.status!=='fulfilled'))closed();
  }catch{closed();}
}

export default {
  scheduled(event,env){return planTimer(event,env);},
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
};
