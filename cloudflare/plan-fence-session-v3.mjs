// One private RPC session per command. Reuse capabilities only. Each
// observation still touches its enforcing system and both primary stores.
import {verifyPlanFence} from './plan-fence-v3.mjs';

const guards=['PLAN_CONTROL_GUARD','PLAN_INGRESS_GUARD','PLAN_STORAGE_GUARD'];
const closed=()=>{throw Error('PLAN_FENCE_CLOSED');};
const check=ok=>{if(!ok)closed();};
const mode='rpc-session-v1';
function disposeAll(stubs){
  for(const stub of stubs){
    try{stub?.[Symbol.dispose]?.();}catch{/* The execution context also owns its stubs. */}
  }
}

// Called only by an enforcing controller's private openInspection method.
// The local callback must be its regular live inspector, never another
// service binding or a declaration supplied by the caller.
export function guardSession(Target,inspect){
  check(typeof inspect==='function');
  return new class extends Target {
    #open=true;
    async inspectExclusion(query){
      check(this.#open);
      const evidence=await inspect(query);
      check(this.#open);
      return evidence;
    }
    [Symbol.dispose](){this.#open=false;}
  }();
}

export async function openFenceSession(env,Pool,Target){
  check(env.PLAN_FENCE_SESSION===mode);
  const bindings=guards.map(key=>env[key]);
  check(new Set(bindings).size===guards.length&&bindings.every(b=>typeof b?.openInspection==='function'));
  const stubs=[];
  try{
    for(const binding of bindings){
      const stub=await binding.openInspection();
      stubs.push(stub);
      check(typeof stub?.inspectExclusion==='function'&&typeof stub[Symbol.dispose]==='function');
    }
    check(new Set(stubs).size===guards.length);
    const config={PLAN_DB:env.PLAN_DB,PLAN_JOURNAL_FENCE:env.PLAN_JOURNAL_FENCE,PLAN_FENCE_PG:env.PLAN_FENCE_PG,PLAN_FENCE_SCOPE:env.PLAN_FENCE_SCOPE,
      PLAN_FENCE_MODE:env.PLAN_FENCE_MODE,PLAN_FENCE_SECRET:env.PLAN_FENCE_SECRET,PLAN_FENCE_ORIGIN:env.PLAN_FENCE_ORIGIN};
    guards.forEach((name,i)=>{config[name]=stubs[i];});
    return new class extends Target {
      #open=true;
      #busy=false;
      async verifyFence(claim){
        check(this.#open&&!this.#busy);
        this.#busy=true;
        try{
          const proof=await verifyPlanFence(config,claim,Pool);
          check(this.#open);
          return proof;
        }catch{
          this[Symbol.dispose]();
          closed();
        }finally{this.#busy=false;}
      }
      [Symbol.dispose](){
        if(this.#open){this.#open=false;disposeAll(stubs);}
      }
    }();
  }catch{disposeAll(stubs);closed();}
}

// Do not open any connection for idle ticks or unauthenticated requests.
// Keep a rejected opening promise rejected for the entire invocation.
export async function withFenceSession(env,work){
  if(env.PLAN_FENCE_SESSION===undefined)return work(env);
  check(env.PLAN_FENCE_SESSION===mode&&typeof env.PLAN_FENCE?.openSession==='function');
  let opening,session,done=false;
  const fence={async verifyFence(claim){
    check(!done);
    opening??=Promise.resolve().then(()=>env.PLAN_FENCE.openSession());
    try{
      session=await opening;
      check(!done&&typeof session?.verifyFence==='function'&&typeof session[Symbol.dispose]==='function');
      return await session.verifyFence(claim);
    }catch{done=true;closed();}
  }};
  try{return await work({...env,PLAN_FENCE:fence});}
  finally{done=true;disposeAll([session]);}
}
