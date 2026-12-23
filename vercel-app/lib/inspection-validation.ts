import type { InspectionItem, InspectionStart, InspectionZone } from './inspection-types';

export class InspectionError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export function requireInspection(value: unknown, code = 'INVALID', status = 400, label = 'Vérifiez les données de l’inspection.'): asserts value {
  if (!value) throw new InspectionError(status, code, label);
}
export function validId(value: unknown): string {
  requireInspection(typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value));
  return value.toLowerCase();
}
function text(value: unknown, limit: number, required = false): string {
  requireInspection(typeof value === 'string' && value.trim().length <= limit && !value.includes('\0'));
  const result = value.trim();
  requireInspection(!required || result.length > 0);
  return result;
}
function numeric(value: unknown, max: number): number {
  requireInspection(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max);
  return value;
}
function zonePoint(row: any, duration: number) {
  requireInspection(row && typeof row === 'object');
  return { at: numeric(row.at, duration), x: numeric(row.x, 100), y: numeric(row.y, 100) };
}
export function readStart(body: Record<string, any>): InspectionStart {
  requireInspection(['video/mp4', 'video/quicktime', 'video/webm'].includes(body.mime));
  requireInspection(Number.isSafeInteger(body.size) && body.size >= 32 && body.size <= 40 * 1024 ** 2);
  const duration = numeric(body.duration, 90);
  requireInspection(duration > 0 && ['fr', 'es', 'en'].includes(body.language));
  requireInspection(typeof body.allowAI === 'boolean');
  requireInspection(Array.isArray(body.zones) && body.zones.length >= 1 && body.zones.length <= 20);
  const zones: InspectionZone[] = body.zones.map((p: any) => ({ ...zonePoint(p, duration), label: text(p.label || '', 120) }));
  requireInspection(zones.every((p, index) => index ? p.at > zones[index - 1].at : p.at === 0));
  return { id: validId(body.id), planId: text(body.planId, 255, true), revision: text(body.revision, 120), duration,
    size: body.size, mime: body.mime, language: body.language, allowAI: body.allowAI, zones };
}
function identifiers(values: unknown, max: number, length: number) {
  requireInspection(Array.isArray(values) && values.length <= max);
  return values.map(value => text(value, length));
}
export function readItems(raw: unknown, duration: number, commit: boolean, frames: Record<string, string> = {}): InspectionItem[] {
  requireInspection(Array.isArray(raw) && raw.length <= 20 && (!commit || raw.length > 0));
  const seen = new Set<string>();
  return raw.map(row => {
    const point = zonePoint(row, duration);
    const id = validId(row.id);
    requireInspection(!seen.has(id));
    seen.add(id);
    requireInspection(['low', 'medium', 'high', 'critical'].includes(row.priority));
    const deadline = text(row.deadline, 10);
    if (deadline) {
      const dt = new Date(deadline);
      requireInspection(/^\d{4}-\d{2}-\d{2}$/.test(deadline) && Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === deadline);
    }
    const selected = row.selected === true;
    const confirmed = row.confirmed === true;
    if (commit) {
      requireInspection(selected && confirmed, 'CONFIRM', 409, 'Confirmez les réserves sélectionnées.');
      requireInspection(/^btmedia:\/\/[a-f0-9-]{36}$/i.test(frames[id] || '') && row.photoRef === frames[id], 'PHOTO', 409, 'Vérifiez les photos avant la validation.');
    }
    return { ...point, id, selected, confirmed, ...(row.pointVerified === true ? { pointVerified: true } : {}),
      zone: text(row.zone, 120), title: text(row.title, 150, commit),
      trade: text(row.trade, 120), description: text(row.description, 1500, commit), action: text(row.action, 600),
      responsible: text(row.responsible, 120), companyId: text(row.companyId, 255, commit), lotId: text(row.lotId, 255),
      priority: row.priority, deadline, warnings: identifiers(row.warnings, 20, 500),
      duplicateIds: identifiers(row.duplicateIds, 20, 255), ...(commit ? { photoRef: frames[id] } : {}) };
  });
}
export function sameCapture(a: InspectionStart, b: InspectionStart) {
  // Compare whitelisted fields in a fixed order even when JSONB reordered keys.
  return JSON.stringify(readStart(a)) === JSON.stringify(readStart(b));
}
// Storage.info() returns the server's object properties at the root. The nested
// metadata field is optional user input and cannot attest to the stored object.
export function verifyUpload(file: { size?: unknown; contentType?: unknown } | null, start: InspectionStart) {
  requireInspection(file?.size === start.size && typeof file.contentType === 'string' &&
    file.contentType.split(';')[0].trim().toLowerCase() === start.mime,
  'UPLOAD', 409, 'Vidéo incomplète ou de format différent.');
}
export function checkVideoSignature(bytes: Uint8Array, start: InspectionStart) {
  const valid = start.mime === 'video/webm'
    ? [0x1a, 0x45, 0xdf, 0xa3].every((v, i) => bytes[i] === v)
    : String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp';
  requireInspection(bytes.length === start.size && valid, 'VIDEO', 422, 'Impossible de lire la vidéo.');
}
