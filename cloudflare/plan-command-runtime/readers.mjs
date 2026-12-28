// Private live readers. Do not mount the preview readers on this database.
import pg from 'pg';
import {createLiveReader} from '../plan-live-reader-v3.mjs';

export default createLiveReader({Pool:pg.Pool});
