type Linked = { reserveId?: string; uri?: string };

// A new visible photo array (refresh, removal, or account change) gets a new
// index. The index never outlives that array or includes another gallery.
const firstUriByList = new WeakMap<readonly Linked[], Map<string, string>>();

export function firstLinkedPhoto(photos: readonly Linked[], reserveId: string): string | null {
  let index = firstUriByList.get(photos);
  if (!index) {
    index = new Map<string, string>();
    for (const photo of photos) {
      if (photo.reserveId != null && photo.uri && !index.has(photo.reserveId)) {
        index.set(photo.reserveId, photo.uri);
      }
    }
    firstUriByList.set(photos, index);
  }
  return index.get(reserveId) ?? null;
}
