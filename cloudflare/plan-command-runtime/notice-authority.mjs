// Bind only to the scheduled/queue job, never a public route.
import {WorkerEntrypoint} from 'cloudflare:workers';
import pg from 'pg';
import {noticeRpc} from '../plan-notice-authority-runtime-v3.mjs';

export default class NoticeAuthority extends WorkerEntrypoint {
  history(...args){return noticeRpc(pg.Pool,this.env,'history',args);}
  verifyNoticeFence(...args){return noticeRpc(pg.Pool,this.env,'verifyNoticeFence',args);}
  authorize(...args){return noticeRpc(pg.Pool,this.env,'authorize',args);}
  checkout(...args){return noticeRpc(pg.Pool,this.env,'checkout',args);}
  releaseExpo(...args){return noticeRpc(pg.Pool,this.env,'releaseExpo',args);}
  storeExpoTickets(...args){return noticeRpc(pg.Pool,this.env,'storeExpoTickets',args);}
  deliverPrivate(...args){return noticeRpc(pg.Pool,this.env,'deliverPrivate',args);}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
