import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedRequest } from './server-auth';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const JPEG_PREFIX = 'data:image/jpeg;base64,';
const MAX_FRAME_BYTES = 1_572_864;

// Browser canvas produces a single JPEG. Check the actual frame and pixel
// bounds before reserving any storage, independently of the supplied MIME.
function readFrame(jpeg: string) {
  const invalid = new Error('Image JPEG invalide ou trop volumineuse.');
  if (typeof jpeg !== 'string' || !jpeg.startsWith(JPEG_PREFIX)
    || jpeg.length > JPEG_PREFIX.length + Math.ceil(MAX_FRAME_BYTES / 3) * 4) throw invalid;
  const encoded = jpeg.slice(JPEG_PREFIX.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_FRAME_BYTES || bytes.toString('base64') !== encoded
    || bytes.length < 32 || bytes.readUInt16BE(0) !== 0xffd8
    || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw invalid;

  let width = 0;
  let scan = false;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset++] !== 0xff) throw invalid;
    while (bytes[offset] === 0xff) offset++;
    if (offset + 3 > bytes.length) throw invalid;
    const marker = bytes[offset++];
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length - 2) throw invalid;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (width || length < 11 || bytes[offset + 2] !== 8 || length !== 8 + bytes[offset + 7] * 3) throw invalid;
      const height = bytes.readUInt16BE(offset + 3);
      width = bytes.readUInt16BE(offset + 5);
      if (!width || !height || width * height > 16_777_216 || Math.max(width, height) > 8192) throw invalid;
    }
    if (marker === 0xda) {
      if (!width || length < 8 || length !== 6 + bytes[offset + 2] * 2) throw invalid;
      scan = true;
      offset += length;
      const firstByte = offset;
      while (offset < bytes.length - 2) {
        if (bytes[offset] !== 0xff) offset++;
        else if (bytes[offset + 1] === 0 || (bytes[offset + 1] >= 0xd0 && bytes[offset + 1] <= 0xd7)) offset += 2;
        else break;
      }
      if (offset === firstByte) throw invalid;
    } else {
      offset += length;
    }
  }
  if (!scan || offset !== bytes.length - 2) throw invalid;
  return Uint8Array.from(bytes);
}

// Only the registry chooses the asset id, provider path and access scope. Any
// unfinished upload is reclaimed by the existing unlinked-asset collector.
export async function storeInspectionFrame(
  auth: AuthenticatedRequest, id: string, itemId: string, jpeg: string,
): Promise<string> {
  const { supabase, authority: { organizationId, userId } } = auth;
  if (!organizationId || !UUID.test(organizationId) || !UUID.test(userId)
    || !UUID.test(id) || !UUID.test(itemId)) throw new Error('Identifiant de capture invalide.');
  const bytes = readFrame(jpeg);
  const contentType = 'image/jpeg';
  const filename = `inspection-${id}-${itemId}.jpg`;
  const start = await supabase.rpc('server_begin_media_upload', {
    p_user_id: userId, p_kind: 'photo', p_filename: filename, p_content_type: contentType,
    p_expected_size: bytes.byteLength, p_provider: 'supabase',
  });
  const asset = Array.isArray(start.data) ? start.data[0] : start.data;
  if (start.error || !asset || asset.organization_id !== organizationId || asset.bucket !== 'photos'
    || !UUID.test(asset.asset_id) || asset.media_ref !== `btmedia://${asset.asset_id}`
    || asset.object_key !== `${organizationId}/photo/${asset.asset_id}/${filename}`) {
    throw new Error('Réservation de la photo impossible.');
  }

  const failed = new Error('Enregistrement de la photo impossible.');
  const bucket = supabase.storage.from('photos');
  const written = await bucket.upload(asset.object_key, bytes, { contentType, upsert: false });
  if (written.error || written.data?.path !== asset.object_key) throw failed;
  // Storage info() exposes the verified object fields at the top level.
  // Its nested metadata is supplied by the uploader and must not attest evidence.
  const { data: info, error } = await bucket.info(asset.object_key);
  if (error || !info || info.size !== bytes.byteLength || info.contentType !== contentType) throw failed;
  const done = await supabase.rpc('server_complete_media_upload', {
    p_user_id: userId, p_asset_id: asset.asset_id, p_actual_size: bytes.byteLength, p_etag: info.etag || null,
  });
  if (done.error || done.data !== true) throw failed;
  return asset.media_ref;
}

type ExpiredInspection = {
  id: string; organization_id: string; owner_id: string; status: string;
  expires_at: string; created_at: string; updated_at: string; video_deleted_at: string | null;
};

// Signed uploads are valid for two hours. Keep discarded rows long enough
// to reclaim a late PUT, even when the immediate removal already succeeded.
export async function purgeInspectionVideos(client: SupabaseClient): Promise<{ removed: number; failed: number }> {
  const now = Date.now();
  const expired = new Date(now).toISOString();
  const stable = new Date(now - 130 * 60_000).toISOString();
  const table = 'video_inspections';
  const stats = { removed: 0, failed: 0 };
  const page = await client.from(table)
    .select('id,organization_id,owner_id,status,expires_at,created_at,updated_at,video_deleted_at')
    .is('video_deleted_at', null).lte('expires_at', expired)
    .lte('created_at', stable).lte('updated_at', stable)
    .order('expires_at').limit(200);
  if (page.error || !page.data) throw new Error('Lecture des inspections expirées impossible.');
  const rows: ExpiredInspection[] = page.data;
  const bucket = client.storage.from('inspection-videos');
  for (let i = 0; i < rows.length; i += 25) {
    const batch = rows.slice(i, i + 25);
    const paths = new Map<string, ExpiredInspection>();
    for (const row of batch) {
      if (!UUID.test(row.id) || !UUID.test(row.organization_id) || !UUID.test(row.owner_id)) continue;
      // Recheck the returned rows before the irreversible Storage call.
      // Missing or malformed timestamps also fail closed.
      if (row.video_deleted_at !== null || !(Date.parse(row.expires_at) <= now)
        || !(Date.parse(row.created_at) <= Date.parse(stable))
        || !(Date.parse(row.updated_at) <= Date.parse(stable))) continue;
      paths.set(`${row.organization_id}/${row.owner_id}/${row.id}/video`, row);
    }
    stats.failed += batch.length;
    if (!paths.size) continue;
    const result = await bucket.remove([...paths.keys()]).catch(() => undefined);
    if (!result || result.error || !Array.isArray(result.data)) continue;
    const deleted = new Set(result.data.map(file => file?.name));
    const unconfirmed = [...paths.keys()].filter(path => !deleted.has(path));
    // A partial response might indicate a previous successful removal, an
    // interrupted upload, or a real failure. Never discard the row on doubt.
    for (let j = 0; j < unconfirmed.length; j += 5) {
      await Promise.all(unconfirmed.slice(j, j + 5).map(async path => {
        const directory = path.slice(0, path.lastIndexOf('/'));
        const listed = await bucket.list(directory, { limit: 1, search: 'video' }).catch(() => undefined);
        if (listed && !listed.error && Array.isArray(listed.data) && listed.data.length === 0) deleted.add(path);
      }));
    }
    for (const committed of [true, false]) {
      const ids = [...paths].filter(([key, row]) =>
        deleted.has(key) && (row.status === 'committed') === committed,
      ).map(([, row]) => row.id);
      if (!ids.length) continue;
      const mutation = committed
        ? client.from(table).update({ video_deleted_at: expired }).eq('status', 'committed')
        : client.from(table).delete().neq('status', 'committed');
      const changed = await mutation.in('id', ids)
        .is('video_deleted_at', null).lte('expires_at', expired)
        .lte('created_at', stable).lte('updated_at', stable)
        .select('id');
      if (!changed.error && changed.data) {
        stats.removed += changed.data.length;
        stats.failed -= changed.data.length;
      }
    }
  }
  return stats;
}
