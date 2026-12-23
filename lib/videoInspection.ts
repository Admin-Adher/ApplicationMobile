import type { InspectionLanguage, InspectionStart, InspectionZone } from '../vercel-app/lib/inspection-types';
import { planPercent } from './planCoordinates';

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
  return { x: planPercent(x), y: planPercent(y), at: Math.floor(at), label: label.trim().slice(0, 60) };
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
  | { type: 'inspection.challenge'; requestId: string }
  | { type: 'inspection.close'; id: string; committed: boolean }
  | { type: 'inspection.request'; requestId: string; body: Record<string, unknown> };

// AndroidX WebMessageListener reports only the sender's origin. Never treat an
// origin as an authenticated page. Challenge the exact top document first and
// accept its proof only on this WebView. Legacy full-URL events stay strict.
export function parseReviewMessage(url: string, expected: string, raw: string, id: string, androidProof?: string): ReviewMessage | null {
  if (!validId(id) || typeof raw !== 'string' || raw.length > 2_200_000) return null;
  const origin = expected.match(/^https:\/\/[a-z\d.-]+(?::\d+)?(?=\/inspection\?)/i)?.[0];
  const originOnly = url !== expected;
  if (originOnly && (!androidProof || !origin || (url !== origin && url !== origin + '/'))) return null;
  try {
    const message = JSON.parse(raw);
    const requestId = message?.requestId;
    const validRequest = typeof requestId === 'string' && /^[\w.:-]{1,128}$/.test(requestId);
    const challenge = originOnly && message?.proof !== androidProof;
    if (challenge && (!validRequest || message?.proof !== undefined)) return null;
    if (message?.type === 'inspection.close') {
      if (message.id !== id || typeof message.committed !== 'boolean') return null;
      return challenge ? { type: 'inspection.challenge', requestId } : message;
    }
    const body = message?.body;
    if (message?.type !== 'inspection.request' || !validRequest || body?.id !== id
      || !['get', 'analyze', 'save', 'frame', 'commit'].includes(body.action)
      || (body.action === 'analyze' && body.allowAI !== true)) return null;
    if (challenge) return body.action === 'get' ? { type: 'inspection.challenge', requestId } : null;
    return message;
  } catch {
    return null;
  }
}

// Neither the proof nor private media URLs may be sent to a different
// document when a request completes during a navigation.
export function reviewResponseScript(target: string, value: Record<string, unknown>) {
  const detail = JSON.stringify(value).replace(/[<\u2028\u2029]/g, c =>
    '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return 'if(window.top===window&&location.href===' + JSON.stringify(target)
    + '){window.dispatchEvent(new CustomEvent("inspection.response",{detail:' + detail + '}));}true;';
}
