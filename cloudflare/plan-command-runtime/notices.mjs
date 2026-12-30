// Bundle as a separate private queue Worker with nodejs_compat.
// No HTTP routes or credentials are provided by this entry point.
import pg from 'pg';
import {createPrivateNoticeRuntime} from '../plan-notice-runtime-v3.mjs';
import {journalNoticeEnv} from '../plan-journal-notice-runtime-v3.mjs';
const runtime=createPrivateNoticeRuntime({Pool:pg.Pool});
export default {
  scheduled(input,env){return runtime.scheduled(input,journalNoticeEnv(env,'queue'));},
  queue(input,env){return runtime.queue(input,journalNoticeEnv(env,'queue'));},
};
