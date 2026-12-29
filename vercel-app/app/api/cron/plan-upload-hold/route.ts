import inventory from '../../../../lib/eu-inventory.json';
import {uploadGuardPin} from '../../../../lib/r2';
import {inspectUploadGuard} from '../../../../../cloudflare/plan-exclusion-storage-v3.uploads.mjs';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function POST(request:Request):Promise<Response>{
  return inspectUploadGuard(request,process.env,uploadGuardPin,inventory);
}
