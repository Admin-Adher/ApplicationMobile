import inventory from '../../../lib/eu-inventory.json';
import { AwsClient } from 'aws4fetch';
import { verifyHeadBatch } from '@/lib/plan-head-batch-v3.mjs';
import { readPackedPlanKV } from '@/lib/plan-worker-v2';
import { preparedPart } from '../../../../lib/copilot/prepared-plan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return verifyHeadBatch(request, process.env, { inventory, AwsClient, send: fetch, readPackedPlanKV, preparedPart });
}

export function OPTIONS() {
  return new Response(null, { status: 405, headers: { 'cache-control': 'private, no-store' } });
}
