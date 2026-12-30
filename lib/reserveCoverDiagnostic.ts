import type { Reserve, User } from '../constants/types';

type Owner = Pick<User, 'id' | 'role' | 'organizationId' | 'permissionsOverride'>;
type Visible = Pick<Reserve, 'id' | 'chantierId' | 'version' | 'archivedAt' | 'deletedAt' | 'photoUri'>;
type Raw = { id?: string; organization_id?: string; chantier_id?: string; version?: number;
  deleted_at?: string | null; archived_at?: string | null; photo_uri?: string | null };
type Profile = { id?: string; organization_id?: string; role?: string; permissions_override?: unknown };
type Photo = { id: string; site: string; version?: number; name: string };
export type CoverResult = { matched: number; total: number } | 'unavailable';

const root = /^file:\/\/\/data\/(?:user\/[0-9]+|data)\/com\.buildtrack\.app\/files\/$/;
const generated = /^reserve_(?:v2_)?[0-9]{13}_[a-z0-9]{5}\.(?:jpeg|jpg|webp|png|gif)$/;
function coverName(uri: unknown) {
  if (typeof uri !== 'string' || uri.length > 256) return;
  const [base, name, extra] = uri.split('photos/');
  if (root.test(base) && name && extra === undefined && generated.test(name)) return name;
}

export function coverManager(owner: Owner | null | undefined) {
  return !!owner?.id && !!owner.organizationId && owner.organizationId !== '*' &&
    ['admin', 'conducteur'].includes(owner.role) && owner.permissionsOverride?.canEditChantier !== false &&
    owner.permissionsOverride?.canEdit !== false;
}

// Only the current authenticated server read can populate this ephemeral index.
// Local display cleanup may hide a cover while retaining a different gallery.
export function createCoverDiagnostic() {
  let index: { owner: Owner; id: string; org?: string; role: string; photos: Photo[] } | undefined;
  let revision = 0;
  const listeners = new Set<() => void>();
  function changed() {
    revision++;
    listeners.forEach(fn => fn());
  }
  function forget(owner: Owner) {
    if (index?.owner !== owner) return;
    index = undefined;
    changed();
  }
  function remember(owner: Owner, rows: readonly Raw[]) {
    if (!coverManager(owner)) return forget(owner);
    const photos: Photo[] = [];
    for (const row of rows) {
      if (!row.id || !row.chantier_id || row.organization_id !== owner.organizationId ||
        row.archived_at !== null || row.deleted_at !== null) continue;
      const name = coverName(row.photo_uri);
      if (name) photos.push({ id: row.id, site: row.chantier_id, version: row.version, name });
    }
    index = { owner, id: owner.id, org: owner.organizationId, role: owner.role, photos };
    changed();
  }

  async function check(owner: Owner, visible: readonly Visible[], expected: number, io: {
    current: () => boolean;
    profile: () => Promise<readonly Profile[] | null>;
    documentDirectory: string | null;
    list: (folder: string) => Promise<string[]>;
  }): Promise<CoverResult | null> {
    const source = index;
    const directory = io.documentDirectory;
    if (source?.owner !== owner || !directory || !root.test(directory)) return 'unavailable';
    const current = () => io.current() && revision === expected && coverManager(owner) &&
      source.id === owner.id && source.org === owner.organizationId && source.role === owner.role;
    if (!current()) return null;
    try {
      // Read the authoritative membership, never a compatibility profile or
      // the diagnostic's cached fallback. No file data is sent to this RPC.
      const profiles = await io.profile();
      if (!current()) return null;
      const p = profiles?.[0], rights = p?.permissions_override;
      if (profiles?.length !== 1 || p?.id !== owner.id || p.organization_id !== owner.organizationId ||
          p.role !== owner.role || !rights || typeof rights !== 'object' || Array.isArray(rights) ||
          ['canEditChantier', 'canEdit'].some(k => k in rights && (rights as Record<string, unknown>)[k] !== true))
        return 'unavailable';

      const rows = new Map(visible.map(r => [r.id, r]));
      const names = new Set<string>();
      for (const photo of source.photos) {
        const r = rows.get(photo.id);
        if (r && r.chantierId === photo.site && r.version === photo.version && r.archivedAt == null && r.deletedAt == null &&
            (r.photoUri == null || coverName(r.photoUri) === photo.name)) names.add(photo.name);
      }
      if (!names.size) return { matched: 0, total: 0 };
      // Only the Expo directory is trusted. Never open a file from a row.
      const entries = await io.list(directory + 'photos/');
      if (!current()) return null;
      const found = new Set(entries.filter(name => names.has(name)));
      return { matched: found.size, total: names.size };
    } catch {
      return current() ? 'unavailable' : null;
    }
  }

  return { remember, forget, check, revision: () => revision,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; } };
}

export const coverDiagnostic = createCoverDiagnostic();
