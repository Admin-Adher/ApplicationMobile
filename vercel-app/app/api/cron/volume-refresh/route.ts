import {refreshVolumes} from '../../../../lib/volume-refresh';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;

export async function POST(request:Request){
  return refreshVolumes(request);
}
