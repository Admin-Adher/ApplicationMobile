// Server-only cutover gate. Read the site from the authenticated database
// row, never from an event payload. An incomplete fence stops delivery.
export function legacyReserveNoticeAllowed(row: {organization_id?: unknown; chantier_id?: unknown; archived_at?: unknown; deleted_at?: unknown}) {
  if (row?.archived_at != null || row?.deleted_at != null) return false;
  const mode = process.env.PLAN_NOTICE_V3_LEGACY;
  if (mode === undefined) return true;
  const org = process.env.PLAN_READER_V3_ORG;
  const site = process.env.PLAN_READER_V3_SITE;
  const validOrg = (x: unknown): x is string =>
    typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
  const validSite = (x: unknown): x is string =>
    typeof x === 'string' && x.length > 0 && x.length <= 255 && x.trim() === x && x !== '*' &&
    !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(x);
  if (mode !== 'fenced' || !validOrg(org) || !validSite(site)) throw Error('NOTICE_CONFIGURATION');
  if (!validOrg(row?.organization_id)) return false;
  return row.organization_id !== org || (validSite(row.chantier_id) && row.chantier_id !== site);
}

// Web dates are ISO and mobile dates may use day/month/year. The same
// UTC calendar day must reach the database and both daily jobs.
export function parseReminderDeadline(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const local = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!iso && !local) return null;
  const [year, month, day] = (iso ? iso.slice(1) : local!.slice(1).reverse()).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day ? date : null;
}

// This one-use authorization covers only the daily reminder being sent.
// A failed or ambiguous RPC response never falls back to unguarded delivery.
export async function claimLegacyReminder(
  db: any,
  row: { organization_id: string; chantier_id: string; id: string; version: number },
  day: string,
  channel: 'email' | 'push',
  email?: string,
) {
  if (!legacyReserveNoticeAllowed(row) || day !== new Date().toISOString().slice(0, 10)) return false;
  if (!db || !Number.isSafeInteger(row.version) || row.version < 1 ||
      (channel === 'email' ? !email?.trim() : email !== undefined)) throw Error('NOTICE_CLAIM');
  const { data, error } = await db.rpc('server_claim_legacy_reminder', {
    p_org: row.organization_id, p_site: row.chantier_id, p_reserve: row.id, p_version: row.version,
    p_day: day, p_channel: channel, p_email: email?.trim().toLowerCase() ?? null,
  });
  if (error || typeof data !== 'boolean') throw Error('NOTICE_CLAIM');
  return data && day === new Date().toISOString().slice(0, 10);
}
