import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { storeInspectionFrame, purgeInspectionVideos } from '../vercel-app/lib/inspection-media';

// A 2×2 JPEG from Chromium canvas.toDataURL().
const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDABIMDRANCxIQDhAUExIVGywdGxgYGzYnKSAsQDlEQz85Pj1HUGZXR0thTT0+WXlaYWltcnNyRVV9hnxvhWZwcm7/2wBDARMUFBsXGzQdHTRuST5Jbm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm5ubm7/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIYAH//Z';
const size = Buffer.from(jpeg.split(',')[1], 'base64').length;
// Organization ids can be seed UUIDs without the v4 version bits.
const org = '00000000-0000-0000-0000-000000000002';
const user = '80c36435-899b-4aba-8a17-b5c289424b24';
const inspection = '6bd59aed-f280-4956-bd5a-8f4412bbc82b';
const item = 'c387ec2a-0b78-4276-93cc-be6ec8c2c14c';
const asset = '0b64d90e-e39d-4c64-b604-9914bd014bff';
const mediaRef = 'btmedia://' + asset;
const objectKey = org + '/photo/' + asset + '/inspection-' + inspection + '-' + item + '.jpg';

function uploader(opts: {
  orgId?: string; bucket?: string; mime?: string; uploaded?: number; finalized?: boolean;
  info?: Record<string, unknown>; expectedEtag?: string | null;
} = {}) {
  const calls: string[] = [];
  const auth = {
    authority: { organizationId: org, userId: user },
    supabase: {
      rpc: async (method: string, args: Record<string, unknown>) => {
        calls.push(method);
        assert.equal(args.p_user_id, user);
        if (method === 'server_begin_media_upload') {
          assert.equal(args.p_expected_size, size);
          assert.equal(args.p_content_type, 'image/jpeg');
          assert.equal(args.p_provider, 'supabase');
          return { data: [{
            bucket: opts.bucket ?? 'photos', organization_id: opts.orgId ?? org,
            media_ref: mediaRef, object_key: objectKey, asset_id: asset,
          }] };
        }
        assert.equal(method, 'server_complete_media_upload');
        assert.equal(args.p_asset_id, asset);
        assert.equal(args.p_actual_size, size);
        assert.equal(args.p_etag, opts.expectedEtag === undefined ? 'private-etag' : opts.expectedEtag);
        return { data: opts.finalized ?? true };
      },
      storage: {
        from(bucket: string) {
          assert.equal(bucket, 'photos');
          return {
            async upload(path: string, bytes: Uint8Array, options: object) {
              calls.push('upload');
              assert.equal(path, objectKey);
              assert.equal(bytes.length, size);
              assert.deepEqual(options, { contentType: 'image/jpeg', upsert: false });
              return { data: { path } };
            },
            async info(path: string) {
              assert.equal(path, objectKey);
              return { data: opts.info ?? {
                size: opts.uploaded ?? size, contentType: opts.mime ?? 'image/jpeg',
                etag: 'private-etag', metadata: null,
              } };
            },
          };
        },
      },
    },
  } as unknown as Parameters<typeof storeInspectionFrame>[0];
  return { auth, calls };
}

it('does not reserve storage for disguised, malformed, oversized or noncanonical frames', async () => {
  const { auth, calls } = uploader();
  for (const bad of [
    jpeg.replace('image/jpeg', 'image/png'), jpeg.slice(0, -4), jpeg + '\n',
    'data:image/jpeg;base64,' + 'A'.repeat(2_097_156),
    'data:image/jpeg;base64,' + Buffer.from('\xff\xd8' + 'a'.repeat(40) + '\xff\xd9', 'latin1').toString('base64'),
  ]) await assert.rejects(storeInspectionFrame(auth, inspection, item, bad));
  await assert.rejects(storeInspectionFrame(auth, '../other', item, jpeg));
  assert.deepEqual(calls, []);
});

it('accepts only private, same-organization, complete and verified JPEG frames', async () => {
  const { auth, calls } = uploader();
  assert.equal(await storeInspectionFrame(auth, inspection, item, jpeg), mediaRef);
  assert.deepEqual(calls, ['server_begin_media_upload', 'upload', 'server_complete_media_upload']);
  const denied = uploader({ orgId: inspection });
  await assert.rejects(storeInspectionFrame(denied.auth, inspection, item, jpeg));
  assert.deepEqual(denied.calls, ['server_begin_media_upload']);
  const short = uploader({ uploaded: size - 1 });
  await assert.rejects(storeInspectionFrame(short.auth, inspection, item, jpeg));
  assert.deepEqual(short.calls, ['server_begin_media_upload', 'upload']);
  await assert.rejects(storeInspectionFrame(uploader({ finalized: false }).auth, inspection, item, jpeg));
});

it('pins uploads to the private Supabase photos bucket and rejects a different stored MIME', async () => {
  const wrongBucket = uploader({ bucket: 'documents' });
  await assert.rejects(storeInspectionFrame(wrongBucket.auth, inspection, item, jpeg));
  assert.deepEqual(wrongBucket.calls, ['server_begin_media_upload']);
  const wrongMime = uploader({ mime: 'text/html' });
  await assert.rejects(storeInspectionFrame(wrongMime.auth, inspection, item, jpeg));
  assert.deepEqual(wrongMime.calls, ['server_begin_media_upload', 'upload']);
});

it('uses only Storage object fields for the JPEG size, MIME and ETag', async () => {
  const metadata = { size, mimetype: 'image/jpeg', eTag: 'user-supplied' };
  for (const info of [
    { metadata },
    { size: size - 1, contentType: 'image/jpeg', metadata },
    { size, contentType: 'text/html', metadata },
  ]) {
    const { auth, calls } = uploader({ info });
    await assert.rejects(storeInspectionFrame(auth, inspection, item, jpeg));
    assert.deepEqual(calls, ['server_begin_media_upload', 'upload']);
  }
  const valid = uploader({
    info: { size, contentType: 'image/jpeg', metadata: { ...metadata, size: 1, mimetype: 'text/plain' } },
    expectedEtag: null,
  });
  assert.equal(await storeInspectionFrame(valid.auth, inspection, item, jpeg), mediaRef);
  assert.deepEqual(valid.calls, ['server_begin_media_upload', 'upload', 'server_complete_media_upload']);
});

function collector(removeError = false, writeError = false, listThrows = false) {
  const applied: string[] = [];
  const removed: string[] = [];
  const old = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  const rows = [inspection, item, asset, org].map((id, i) => ({
    id, owner_id: user, organization_id: org, status: i === 0 ? 'committed' : 'review',
    expires_at: old, created_at: old, updated_at: old, video_deleted_at: null as string | null,
  }));
  const prefix = org + '/' + user + '/';
  const client = {
    from(table: string) {
      assert.equal(table, 'video_inspections');
      const filters = new Set<string>();
      let op = 'read';
      let ids: string[] = [];
      return {
        update(fields: Record<string, unknown>) {
          assert.deepEqual(Object.keys(fields), ['video_deleted_at']);
          op = 'stamp';
          return this;
        },
        delete() { op = 'discard'; return this; },
        eq(key: string, value: string) { assert.deepEqual([op, key, value], ['stamp', 'status', 'committed']); return this; },
        neq(key: string, value: string) { assert.deepEqual([op, key, value], ['discard', 'status', 'committed']); return this; },
        is(key: string, value: null) { assert.equal(value, null); filters.add(key); return this; },
        lte(key: string, date: string) {
          if (key !== 'expires_at') assert.ok(Date.parse(date) <= Date.now() - 130 * 60_000);
          filters.add(key);
          return this;
        },
        in(key: string, targets: string[]) { assert.equal(key, 'id'); ids = targets; return this; },
        order() { return this; },
        limit() {
          assert.equal(filters.size, 4);
          return { data: rows };
        },
        select() {
          if (op === 'read') return this;
          assert.equal(filters.size, 4);
          if (writeError) return { error: 'db' };
          applied.push(...ids.map(id => op + ':' + id));
          return { data: ids.map(id => ({ id })) };
        },
      };
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'inspection-videos');
        return {
          async remove(keys: string[]) {
            removed.push(...keys);
            return removeError ? { error: 'storage' } : { data: [{ name: keys[0] }] };
          },
          async list(dir: string) {
            if (listThrows && dir === prefix + asset) throw new Error('network');
            if (dir === prefix + asset) return { error: 'network' };
            return { data: dir === prefix + item ? [] : [{ name: 'video' }] };
          },
        };
      },
    },
  } as unknown as Parameters<typeof purgeInspectionVideos>[0];
  return { client, applied, removed, rows, prefix };
}

it('preserves committed evidence, retries missing acknowledgements and never removes unverified rows', async () => {
  const { client, applied, removed, rows, prefix } = collector();
  assert.deepEqual(await purgeInspectionVideos(client), { removed: 2, failed: 2 });
  assert.deepEqual(removed, rows.map(row => prefix + row.id + '/video'));
  assert.deepEqual(applied, ['stamp:' + inspection, 'discard:' + item]);
  for (const scenario of [collector(true), collector(false, true)]) {
    assert.deepEqual(await purgeInspectionVideos(scenario.client), { removed: 0, failed: 4 });
    assert.deepEqual(scenario.applied, []);
  }
});

it('skips live videos, malformed dates, recent uploads and previously purged videos before deleting files', async () => {
  const f=collector();
  const now=new Date().toISOString();
  f.rows[0].expires_at=new Date(Date.now()+60_000).toISOString();
  f.rows[1].expires_at='invalid';
  f.rows[2].updated_at=now;
  f.rows[3].video_deleted_at=now;
  assert.deepEqual(await purgeInspectionVideos(f.client),{removed:0,failed:4});
  assert.deepEqual(f.removed,[]);
  assert.deepEqual(f.applied,[]);
});

it('isolates unavailable storage checks and never purges a path outside the inspection scope', async () => {
  const f=collector(false,false,true);
  f.rows[3].owner_id='../other';
  assert.deepEqual(await purgeInspectionVideos(f.client),{removed:2,failed:2});
  assert.deepEqual(f.removed,f.rows.slice(0,3).map(row=>f.prefix+row.id+'/video'));
  assert.deepEqual(f.applied,['stamp:'+inspection,'discard:'+item]);
});
