import type { Reserve, ReservePhoto } from '../constants/types';
import type { NativePlanCommand } from './nativePlanFormsV3';

export type EvidenceAction = 'editPhotos' | 'liftRequest' | { action: 'rejectLift' | 'requestLift'; reason: string };

export function storedPhotos(r: Reserve): ReservePhoto[] {
  return r.photos ?? (r.photoUri
    ? [{ id: 'legacy', uri: r.photoUri, kind: 'defect', takenAt: r.createdAt, takenBy: '' }] : []);
}

// The regular offline helper may return the camera URI after a failed copy.
// A temporary URI must never be reported as a durable attachment.
export async function persistEvidencePhoto(
  uri: string, persist: (source: string) => Promise<string>,
  fs: { documentDirectory: string | null; getInfoAsync: (path: string) =>
    Promise<{ exists: boolean; isDirectory?: boolean; size?: number }> },
) {
  const root = fs.documentDirectory;
  if (!root || !/^(?:file|content|ph):\/\//i.test(uri)) throw Error('PHOTO_SOURCE');
  const saved = await persist(uri);
  const prefix = root + 'photos/';
  if (!saved.startsWith(prefix) || !/^[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|gif|webp)$/i.test(saved.slice(prefix.length))) {
    throw Error('PHOTO_COPY');
  }
  const info = await fs.getInfoAsync(saved);
  if (!info.exists || info.isDirectory || !info.size || info.size < 1) throw Error('PHOTO_MISSING');
  return saved;
}

// Keep this view separate from the published reserve and from the PDF/export
// gallery. A draft can outlive a session, an organization or a pilot rollout.
export function evidenceDrafts(
  queue: readonly { terminal?: boolean; terminalStatus?: string; planCommand?: NativePlanCommand }[],
  user: { id: string; organizationId?: string | null } | null | undefined,
  reserve: Reserve | undefined,
) {
  const visible: { operation: string; action: 'editPhotos' | 'liftRequest' | 'rejectLift'; title: string; photos: number; comment: string }[] = [];
  if (!user?.id || !user.organizationId || !reserve?.id || !reserve.chantierId) return visible;
  for (const entry of queue) {
    const cmd = entry.planCommand;
    if (!entry.terminal || entry.terminalStatus !== 'plan_local_draft' || cmd?.kind !== 'draft' ||
        (cmd.action !== 'editPhotos' && cmd.action !== 'liftRequest' && cmd.action !== 'rejectLift') || cmd.owner !== user.id ||
        cmd.org !== user.organizationId || cmd.site !== reserve.chantierId || cmd.reserve !== reserve.id) continue;
    const draft = cmd.input as (Partial<Reserve> & { reason?: unknown }) | null;
    if (!draft || draft.id !== reserve.id || draft.chantierId !== reserve.chantierId ||
        draft.planId !== reserve.planId || typeof draft.title !== 'string') continue;
    const comments = Array.isArray(draft.comments) ? draft.comments : [];
    const last = comments[comments.length - 1];
    const isNew = !reserve.comments?.some(comment => comment.id === last?.id);
    visible.push({
      operation: cmd.operation, action: cmd.action, title: draft.title,
      photos: Array.isArray(draft.photos) ? draft.photos.length : 0,
      comment: cmd.action !== 'editPhotos' && typeof draft.reason === 'string' ? draft.reason :
        cmd.action === 'liftRequest' && isNew && last?.authorId === user.id &&
        typeof last.content === 'string' ? last.content : '',
    });
  }
  return visible;
}
