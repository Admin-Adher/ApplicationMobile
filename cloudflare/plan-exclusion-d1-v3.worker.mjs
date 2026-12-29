import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers';
import {createD1Admin} from './plan-exclusion-d1-v3.mjs';

const name='plan-catalog-ddl-v3';
const closed=()=>{throw Error('PLAN_D1_ADMIN_CLOSED');};
const unavailable=()=>new Response(null,{status:404,headers:{'cache-control':'no-store'}});

export class D1Custody extends DurableObject {
  async invoke(method,q){
    try{
      if(String(this.ctx.id)!==String(this.env.D1_CUSTODY.idFromName(name))||
         !['takeOwnership','inspectOwnership','execute','resolve'].includes(method))closed();
      return await createD1Admin(this.ctx.storage,this.env)[method](q);
    }catch{closed();}
  }
  fetch(){return unavailable();}
}
async function invoke(env,method,q){
  try{
    const ns=env.D1_CUSTODY;
    return await ns.get(ns.idFromName(name)).invoke(method,q);
  }catch{closed();}
}
export default class D1Admin extends WorkerEntrypoint {
  takeOwnership(q){return invoke(this.env,'takeOwnership',q);}
  inspectOwnership(q){return invoke(this.env,'inspectOwnership',q);}
  execute(q){return invoke(this.env,'execute',q);}
  resolve(q){return invoke(this.env,'resolve',q);}
  fetch(){return unavailable();}
}
