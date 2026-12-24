import { copilotRequest } from '@/lib/copilot-http';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(request:Request) {
  return copilotRequest(request,false,true);
}
