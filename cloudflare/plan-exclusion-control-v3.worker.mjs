// Deploy separately for GUARD_POSTGRES_DDL, GUARD_CUTOVER, GUARD_MEMBERSHIP_WRITERS and
// GUARD_REVIEW_WRITERS. No shared signing material or public entry point.
import {WorkerEntrypoint} from 'cloudflare:workers';
import {createControlDriver} from './plan-exclusion-control-v3.mjs';

export default class PlanControl extends WorkerEntrypoint {
  takeOwnership(q){return createControlDriver(this.env).takeOwnership(q);}
  inspectOwnership(q){return createControlDriver(this.env).inspectOwnership(q);}
  execute(q){return createControlDriver(this.env).execute(q);}
  resolve(q){return createControlDriver(this.env).resolve(q);}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
