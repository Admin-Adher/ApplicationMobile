// Bind only to the scheduled/queue job, never a public route.
import {WorkerEntrypoint} from 'cloudflare:workers';
import pg from 'pg';
import {journalNoticeEnv} from '../plan-journal-notice-runtime-v3.mjs';
import {noticeRpc} from '../plan-notice-authority-runtime-v3.mjs';

export default class NoticeAuthority extends WorkerEntrypoint {
  history(...args){return noticeRpc(pg.Pool,journalNoticeEnv(this.env,'authority'),'history',args);}
  verifyNoticeFence(...args){return noticeRpc(pg.Pool,journalNoticeEnv(this.env,'authority'),'verifyNoticeFence',args);}
  authorize(...args){return noticeRpc(pg.Pool,journalNoticeEnv(this.env,'authority'),'authorize',args);}
  checkout(...args){return noticeRpc(pg.Pool,journalNoticeEnv(this.env,'authority'),'checkout',args);}
  deliverPrivate(...args){return noticeRpc(pg.Pool,journalNoticeEnv(this.env,'authority'),'deliverPrivate',args);}
  fetch(){return new Response(null,{status:404,headers:{'cache-control':'no-store'}});}
}
