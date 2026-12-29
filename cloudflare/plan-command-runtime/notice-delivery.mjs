// Private service binding for the authority only. No queue, cron or public route.
import {WorkerEntrypoint} from 'cloudflare:workers';
import pg from 'pg';
import {deliveryRpc} from '../plan-notice-delivery-v3.mjs';

export default class NoticeDelivery extends WorkerEntrypoint {
  submit(...args){return deliveryRpc(pg.Pool,this.env,args);}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
