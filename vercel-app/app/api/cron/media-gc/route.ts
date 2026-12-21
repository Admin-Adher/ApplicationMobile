import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/server-auth';
import { deleteR2Object } from '@/lib/r2';
import { purgeInspectionVideos } from '@/lib/inspection-media';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  }
  const supabase = createServiceClient();
  if (!supabase) return NextResponse.json({ error: 'Configuration serveur manquante' }, { status: 503 });

  // A transient video storage error must not prevent the original collector.
  const videos = purgeInspectionVideos(supabase).catch(() => ({ removed: 0, failed: 1 }));
  const { data, error } = await supabase.rpc('server_claim_media_gc_candidates', { p_limit: 100 });
  if (error) return NextResponse.json({ error: error.message, inspectionVideos: await videos }, { status: 500 });

  const stats = { claimed: (data ?? []).length, deleted: 0, failed: 0 };
  for (const asset of data ?? []) {
    let deleted = false;
    if (asset.provider === 'r2') {
      deleted = (await deleteR2Object(asset.object_key)).ok;
    } else {
      const result = await supabase.storage.from(asset.bucket).remove([asset.object_key]);
      deleted = !result.error;
    }
    if (!deleted) {
      stats.failed += 1;
      continue;
    }
    const { data: marked, error: markError } = await supabase.rpc('server_mark_media_deleted', {
      p_asset_id: asset.asset_id,
    });
    if (markError || marked !== true) stats.failed += 1;
    else stats.deleted += 1;
  }
  const inspectionVideos = await videos;
  return NextResponse.json({ ok: stats.failed === 0 && inspectionVideos.failed === 0, stats, inspectionVideos }, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
