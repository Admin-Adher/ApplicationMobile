// Bundle as a separate private queue Worker with nodejs_compat.
// No HTTP routes or credentials are provided by this entry point.
import pg from 'pg';
import {createPrivateNoticeRuntime} from '../plan-notice-runtime-v3.mjs';
export default createPrivateNoticeRuntime({Pool:pg.Pool});
