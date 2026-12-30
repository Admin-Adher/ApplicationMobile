// Private live readers. Do not mount the preview readers on this database.
import {WorkerEntrypoint} from 'cloudflare:workers';
import {readerProof} from '../plan-exclusion-routes-v3.protocol.mjs';
import pg from 'pg';
import {createLiveReader} from '../plan-live-reader-v3.mjs';

export default createLiveReader({Pool:pg.Pool});

// Dedicated service binding only. The HTTP handler above has no probe path.
export class RouteReaderProbe extends WorkerEntrypoint {
  proveReaders(request){return {version:this.env.PLAN_ROUTE_VERSION?.id,proof:readerProof(this.env,request)};}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
