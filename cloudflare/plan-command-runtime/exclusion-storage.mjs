// Private RPC only. Never expose the namespace, HTTP ingress or write
// credentials. One fixed custody object across all deployments and callers.
import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers';
import {AwsClient} from 'aws4fetch';
import pg from 'pg';
import {createStorageDriver} from '../plan-exclusion-storage-v3.mjs';
import {readSealedPart} from '../plan-exclusion-storage-v3.parts.mjs';

const name='plan-storage-custody-v3';
const closed=()=>{throw Error('PLAN_STORAGE_CLOSED');};
const unavailable=()=>new Response(null,{status:404,headers:{'cache-control':'no-store'}});

export class StorageCustody extends DurableObject {
  #driver;
  get(key,type){
    if(String(this.ctx.id)!==String(this.env.STORAGE_CUSTODY.idFromName(name)))closed();
    return readSealedPart(this.ctx.storage,this.env,key,type);
  }
  async invoke(method,q,round){
    try{
      if(String(this.ctx.id)!==String(this.env.STORAGE_CUSTODY.idFromName(name))||
         !['takeOwnership','inspectOwnership','execute','resolve'].includes(method))closed();
      this.#driver??=createStorageDriver(this.ctx.storage,this.env,pg.Pool,AwsClient);
      return await this.#driver[method](q,round);
    }catch{closed();}
  }
  fetch(){return unavailable();}
}

export class SealedParts extends WorkerEntrypoint {
  async get(key,type){
    try{
      const ns=this.env.STORAGE_CUSTODY;
      return await ns.get(ns.idFromName(name)).get(key,type);
    }catch{closed();}
  }
  fetch(){return unavailable();}
}

async function invoke(env,resource,method,q,round){
  try{
    if(q?.resource!==resource)closed();
    const ns=env.STORAGE_CUSTODY;
    return await ns.get(ns.idFromName(name)).invoke(method,q,round);
  }catch{closed();}
}

const entry=resource=>class extends WorkerEntrypoint {
  takeOwnership(q){return invoke(this.env,resource,'takeOwnership',q);}
  inspectOwnership(q,round){return invoke(this.env,resource,'inspectOwnership',q,round);}
  execute(q){return invoke(this.env,resource,'execute',q);}
  resolve(q){return invoke(this.env,resource,'resolve',q);}
  fetch(){return unavailable();}
};

export const R2Writers=entry('r2-writers');
export const KvWriters=entry('kv-writers');
export const SignedUploads=entry('signed-uploads');
export const MediaJobs=entry('media-jobs');
export default {fetch:unavailable};
