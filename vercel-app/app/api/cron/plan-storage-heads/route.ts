import inventory from '../../../../lib/eu-inventory.json';
import {AwsClient} from 'aws4fetch';
import {uploadGuardPin} from '../../../../lib/r2';
import {inspectStorageHeads} from '../../../../../cloudflare/plan-exclusion-storage-v3.heads.mjs';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function POST(request:Request):Promise<Response>{
  return inspectStorageHeads(request,process.env,uploadGuardPin,AwsClient,fetch,inventory);
}
