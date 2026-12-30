// The photo directory is shared by all accounts on one installation. A local
// cover can be the only original, even if the gallery has other remote images.
// A marker only vetoes deletion. Never open a path supplied by a reserve.
const marker = 'buildtrack_keep_reserve_photo_v1_';
// No single account's first sync can prove that every old file in this
// shared directory is disposable. Only new captures use the v2 prefix.
const managed = /^reserve_v2_[0-9]{13}_[a-z0-9]{5}\.(?:jpg|jpeg|png|webp|gif)$/;
type Storage = { setItem(key: string, value: string): Promise<void> };
type Row = { photoUri?: unknown; photos?: readonly { uri?: unknown }[] | null };

export function createReservePhotoRetention() {
  const held = new Set<string>();
  const recorded = new Set<string>();
  let restored = false;

  function observe(row: Row, storage: Storage) {
    function keep(uri: unknown) {
      if (typeof uri !== 'string' || !/^file:\/\//i.test(uri)) return;
      const name = /\/photos\/([^/]+)$/.exec(uri.split(/[?#]/, 1)[0])?.[1];
      // Unknown historical names are already protected, even on a cold start.
      if (!name || !managed.test(name) || recorded.has(name)) return;
      held.add(name);
      recorded.add(name);
      // Persist only the generated basename, never an account, row or URI.
      // A failed write keeps the in-memory hold and retries on a later read.
      void storage.setItem(marker + name, '1').catch(() => { recorded.delete(name); });
    }
    keep(row.photoUri);
    if (Array.isArray(row.photos)) for (const photo of row.photos) keep(photo?.uri);
  }

  function restore(keys: readonly string[]) {
    for (const key of keys) {
      if (!key.startsWith(marker)) continue;
      const name = key.slice(marker.length);
      if (managed.test(name)) {
        held.add(name);
        recorded.add(name);
      }
    }
    restored = true;
  }

  function canPurge(name: string) {
    if (!restored || held.has(name) || !name || name === '.' || name === '..' || /[\\/?#\x00-\x1f]/.test(name)) return false;
    return !/^reserve/i.test(name) || managed.test(name);
  }
  return { observe, restore, canPurge };
}

export const reservePhotoRetention = createReservePhotoRetention();
