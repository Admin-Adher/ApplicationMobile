// No public routes. Do not bind the namespace or operator entry point to
// readers, commands, legacy writers or to the independently managed adapters.
import {DurableObject,WorkerEntrypoint,RpcTarget} from 'cloudflare:workers';
import {createDomainGuard} from '../plan-exclusion-guard-v3.mjs';
import {guardSession} from '../plan-fence-session-v3.mjs';

// The ID never depends on caller input, site settings, release or baseline.
// One dedicated deployment AND namespace per independently governed domain.
const name='plan-exclusion-v3';
const unavailable=()=>new Response(null,{status:404,headers:{'cache-control':'no-store'}});

export class ExclusionGate extends DurableObject {
  #gate;
  async invoke(method,input){
    try{
      if(String(this.ctx.id)!==String(this.env.EXCLUSION_GATE.idFromName(name))||
         !['enrollResource','initialize','forward','reconcile','close','drain','inspectExclusion','quarantine'].includes(method))
        throw Error();
      this.#gate??=createDomainGuard(this.ctx.storage,this.env);
      return await this.#gate[method](input);
    }catch{throw Error('PLAN_EXCLUSION_CLOSED');}
  }
  openInspection(){
    // The session stays on this object. Every call re-reads both the gate
    // and all live producer journals, even on an already-open RPC session.
    return guardSession(RpcTarget,q=>this.invoke('inspectExclusion',q));
  }
  fetch(){return unavailable();}
}

async function invoke(env,method,input){
  try{
    const ns=env.EXCLUSION_GATE;
    return await ns.get(ns.idFromName(name)).invoke(method,input);
  }catch{throw Error('PLAN_EXCLUSION_CLOSED');}
}

export default class Guard extends WorkerEntrypoint {
  async openInspection(){
    try{
      const ns=this.env.EXCLUSION_GATE;
      return await ns.get(ns.idFromName(name)).openInspection();
    }catch{throw Error('PLAN_EXCLUSION_CLOSED');}
  }
  inspectExclusion(input){return invoke(this.env,'inspectExclusion',input);}
  fetch(){return unavailable();}
}

// A service binding to one old route must not authorize schema changes,
// scheduler access or writing to any other adapter.
function writer(resource){
  return class extends WorkerEntrypoint {
    async forward(input){
      if(input?.resource!==resource)throw Error('PLAN_EXCLUSION_CLOSED');
      return invoke(this.env,'forward',input);
    }
    fetch(){return unavailable();}
  };
}

export class D1Ddl extends writer('d1-ddl'){}
export class PostgresDdl extends writer('postgres-ddl'){}
export class Cutover extends writer('cutover'){}
export class MembershipWriters extends writer('membership-writers'){}
export class ReviewWriters extends writer('review-writers'){}
export class LegacyRoutes extends writer('legacy-routes'){}
export class LegacyJobs extends writer('legacy-jobs'){}
export class LiveReadersOnly extends writer('live-readers-only'){}
export class R2Writers extends writer('r2-writers'){}
export class KvWriters extends writer('kv-writers'){}
export class SignedUploads extends writer('signed-uploads'){}
export class MediaJobs extends writer('media-jobs'){}

export class ExclusionOperator extends WorkerEntrypoint {
  enrollResource(input){return invoke(this.env,'enrollResource',input);}
  initialize(input){return invoke(this.env,'initialize',input);}
  reconcile(input){return invoke(this.env,'reconcile',input);}
  close(input){return invoke(this.env,'close',input);}
  drain(input){return invoke(this.env,'drain',input);}
  quarantine(input){return invoke(this.env,'quarantine',input);}
  fetch(){return unavailable();}
}
