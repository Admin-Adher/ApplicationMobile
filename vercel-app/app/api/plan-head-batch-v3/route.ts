import { AwsClient } from 'aws4fetch';
import { verifyHeadBatch } from '@/lib/plan-head-batch-v3.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return verifyHeadBatch(request, process.env, { AwsClient, send: fetch });
}

export function OPTIONS() {
  return new Response(null, { status: 405, headers: { 'cache-control': 'private, no-store' } });
}
