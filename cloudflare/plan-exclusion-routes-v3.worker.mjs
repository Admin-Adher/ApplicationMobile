// Separate private deployments for GUARD_LEGACY_ROUTES and GUARD_LIVE_READERS_ONLY.
// Only the latter needs the private RouteReaderProbe.
import {WorkerEntrypoint} from 'cloudflare:workers';
import {createRouteDriver} from './plan-exclusion-routes-v3.mjs';

export default class RouteHold extends WorkerEntrypoint {
  takeOwnership(q){return createRouteDriver(this.env).takeOwnership(q);}
  inspectOwnership(q){return createRouteDriver(this.env).inspectOwnership(q);}
  execute(q){return createRouteDriver(this.env).execute(q);}
  resolve(q){return createRouteDriver(this.env).resolve(q);}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
