// Bundle this file for the private command Worker with nodejs_compat.
// No credential, customer scope, public route or cron is defined here.
import pg from 'pg';
import {AwsClient} from 'aws4fetch';
import {preparedPart} from '../../lib/copilot/prepared-plan.ts';
import {createPlanCommandWorker} from '../plan-command-worker-v3.mjs';
import {createPublicationDirectory} from '../plan-publication-directory-v3.mjs';

export default createPlanCommandWorker({Pool:pg.Pool,preparedPart,createPublicationDirectory,AwsClient});
