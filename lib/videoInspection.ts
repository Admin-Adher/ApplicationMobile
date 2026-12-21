import type { InspectionLanguage, InspectionStart, InspectionZone } from '../vercel-app/lib/inspection-types';

export type { InspectionLanguage, InspectionStart, InspectionSummary, InspectionZone } from '../vercel-app/lib/inspection-types';

export const MAX_SECONDS = 90;
export const MAX_BYTES = 40 * 1024 * 1024;
export const MAX_ZONES = 20;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type LocalRecording = {
  start: InspectionStart;
  owner: string;
  capturedAt: number;
  queued: boolean;
};

export function ownerKey(userId?: string, organizationId?: string) {
  return userId && organizationId && uuid.test(userId) && uuid.test(organizationId)
    ? userId + '/' + organizationId : '';
}

export function validId(id: unknown): id is string {
  return typeof id === 'string' && uuid.test(id);
}

export function recordingPath(root: string | null, owner: string, id?: string) {
  const [user, organization] = owner.split('/');
  if (!root || !root.startsWith('file://') || !owner || owner !== ownerKey(user, organization)
    || (id !== undefined && !validId(id))) throw new Error('Invalid recording scope');
  return root + 'inspection-video/v1/' + owner + '/' + (id ? id + '/' : '');
}

function point(n: number) {
  return Number.isFinite(n) && n >= 0 && n <= 100;
}

export function pin(x: number, y: number, at: number, label = ''): InspectionZone {
  if (!point(x) || !point(y) || !Number.isFinite(at) || at < 0 || at >= MAX_SECONDS) {
    throw new Error('Invalid inspection point');
  }
  return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)), at: Math.floor(at), label: label.trim().slice(0, 60) };
}

export function zonesForClip(zones: InspectionZone[], duration: number) {
  return zones.filter((z, i) => z.at < duration && (!i || z.at > zones[i - 1].at));
}

export function validRecording(value: LocalRecording, owner: string, id: string, bytes: number) {
  const s = value?.start;
  return !!s && value.owner === owner && validId(id) && s.id === id
    && typeof s.planId === 'string' && !!s.planId && typeof s.revision === 'string'
    && Number.isFinite(value.capturedAt) && typeof value.queued === 'boolean'
    && typeof s.allowAI === 'boolean' && (value.queued || !s.allowAI)
    && ['en', 'fr', 'es'].includes(s.language)
    && ['video/mp4', 'video/quicktime'].includes(s.mime)
    && Number.isInteger(s.duration) && s.duration >= 1 && s.duration <= MAX_SECONDS
    && Number.isInteger(bytes) && bytes >= 32 && bytes <= MAX_BYTES && s.size === bytes
    && Array.isArray(s.zones) && s.zones.length <= MAX_ZONES && s.zones[0]?.at === 0
    && s.zones.every((z, i) => z && point(z.x) && point(z.y) && typeof z.label === 'string'
      && Number.isInteger(z.at) && z.at < s.duration && (!i || z.at > s.zones[i - 1].at));
}

export function allowedUploadUrl(url: unknown, base: string | undefined, owner: string, id: string): url is string {
  const origin = base?.replace(/\/+$/, '');
  if (!origin || !/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin) || typeof url !== 'string') return false;
  const [user, organization] = owner.split('/');
  if (!owner || owner !== ownerKey(user, organization) || !validId(id)) return false;
  const path = [organization, user, id, 'video'].join('/');
  return url.split('?')[0] === origin + '/storage/v1/object/upload/sign/inspection-videos/' + path
    && !/[\\\s#]/.test(url) && /[?&]token=[^&]+/.test(url);
}

type UploadResult = { id: string; status: string; uploadUrl?: string };
type UploadTransport = {
  start: (start: InspectionStart) => Promise<UploadResult>;
  put: (url: string, mime: string) => Promise<number>;
  complete: (id: string) => Promise<UploadResult>;
  base?: string;
  current: () => boolean;
};

// Retry with the same id and the same immutable object. Restarts after a lost
// acknowledgement must never submit a second inspection or replace evidence.
export async function uploadRecording(recording: LocalRecording, transport: UploadTransport) {
  const { start } = recording;
  if (!recording.queued || !transport.current()) throw new Error('Upload unavailable');
  const ticket = await transport.start(start);
  if (!transport.current() || ticket.id !== start.id) throw new Error('Inspection scope changed');
  if (ticket.uploadUrl !== undefined) {
    if (!allowedUploadUrl(ticket.uploadUrl, transport.base, recording.owner, start.id)) throw new Error('Invalid upload URL');
    const status = await transport.put(ticket.uploadUrl, start.mime);
    // A previous PUT may already have succeeded. Only the server can confirm that.
    if (!(status >= 200 && status < 300) && status !== 409 && status !== 400) throw new Error('Upload failed');
  }
  if (!transport.current()) throw new Error('Inspection scope changed');
  const receipt = await transport.complete(start.id);
  if (!transport.current() || receipt.id !== start.id
    || !['ready', 'analyzing', 'review', 'committed', 'failed'].includes(receipt.status)) {
    throw new Error('Unconfirmed recording');
  }
  return receipt;
}

export function reviewUrl(origin: string, id: string, language: InspectionLanguage) {
  if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin) || !validId(id)) throw new Error('Invalid origin');
  return origin + '/inspection?id=' + id + '&native=1&lang=' + language;
}

type ReviewMessage =
  | { type: 'inspection.close'; id: string; committed: boolean }
  | { type: 'inspection.request'; requestId: string; body: Record<string, unknown> };

export function parseReviewMessage(url: string, expected: string, raw: string, id: string): ReviewMessage | null {
  if (url !== expected || !validId(id) || typeof raw !== 'string' || raw.length > 2_200_000) return null;
  try {
    const message = JSON.parse(raw);
    if (message?.type === 'inspection.close') {
      return message.id === id && typeof message.committed === 'boolean' ? message : null;
    }
    const body = message?.body;
    if (message?.type !== 'inspection.request' || typeof message.requestId !== 'string'
      || !/^[\w.:-]{1,128}$/.test(message.requestId) || body?.id !== id
      || !['get', 'analyze', 'save', 'frame', 'commit'].includes(body.action)
      || (body.action === 'analyze' && body.allowAI !== true)) return null;
    return message;
  } catch {
    return null;
  }
}
