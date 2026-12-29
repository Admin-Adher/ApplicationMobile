// Server-only cutover gate. Read the site from the authenticated database
// row, never from an event payload. An incomplete fence stops delivery.
export function legacyReserveNoticeAllowed(row: {organization_id?: unknown; chantier_id?: unknown; archived_at?: unknown; deleted_at?: unknown}) {
  if (row?.archived_at != null || row?.deleted_at != null) return false;
  // No legacy reserve dispatch for the journal pilot, even when a deployment
  // drops its old flag or leaves the previous guarded producer configured.
  // Keep the existing behavior for other sites and non-journal installations.
  const journal = process.env.PLAN_JOURNAL_READ_MODE !== undefined ||
    process.env.PLAN_JOURNAL_READ_PG !== undefined || process.env.PLAN_JOURNAL_READ_MINIMUM !== undefined ||
    process.env.PLAN_JOURNAL_MODE !== undefined;
  const previous = process.env.PLAN_NOTICE_V3_LEGACY;
  const mode = journal && (previous === undefined || previous === 'guarded') ? 'fenced' : previous;
  if (mode === undefined) return true;
  const org = process.env.PLAN_READER_V3_ORG;
  const site = process.env.PLAN_READER_V3_SITE;
  const validOrg = (x: unknown): x is string =>
    typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
  const validSite = (x: unknown): x is string =>
    typeof x === 'string' && x.length > 0 && x.length <= 255 && x.trim() === x && x !== '*' &&
    !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(x);
  if ((mode !== 'fenced' && mode !== 'guarded') || !validOrg(org) || !validSite(site)) throw Error('NOTICE_CONFIGURATION');
  if (!validOrg(row?.organization_id)) return false;
  return row.organization_id !== org || (validSite(row.chantier_id) && (mode === 'guarded' || row.chantier_id !== site));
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

// Only the selected pilot adopts the two-phase protocol. Keep the existing
// reminder gate for unrelated sites and installations without a pilot.
// No automatic replay, including when a provider or the acknowledgement RPC
// times out. Lost replies must remain visible to the cutover operator.
export async function runLegacyDispatch<T>(
  db: any,
  row: { organization_id: string; chantier_id: string; id: string; version: number },
  kind: 'reserve-created' | 'reserve-status-changed' | 'reserve-overdue',
  channel: 'email' | 'push',
  email: string | undefined,
  submit: () => Promise<T>,
  confirmed: (outcome: T) => boolean,
  day = new Date().toISOString().slice(0, 10),
): Promise<T | undefined> {
  if (!legacyReserveNoticeAllowed(row) || day !== new Date().toISOString().slice(0, 10)) return;
  if (process.env.PLAN_NOTICE_V3_LEGACY !== 'guarded' ||
      row.organization_id !== process.env.PLAN_READER_V3_ORG || row.chantier_id !== process.env.PLAN_READER_V3_SITE) {
    if (kind === 'reserve-overdue' && !await claimLegacyReminder(db, row, day, channel, email)) return;
    return submit();
  }
  if (!db || !Number.isSafeInteger(row.version) || row.version < 1 ||
      (channel === 'email' ? !email?.trim() : email !== undefined)) throw Error('NOTICE_ADMISSION');
  const { data: ticket, error } = await db.rpc('server_begin_legacy_notice', {
    p_org: row.organization_id, p_site: row.chantier_id, p_reserve: row.id, p_version: row.version,
    p_day: day, p_channel: channel, p_email: email?.trim().toLowerCase() ?? null, p_kind: kind,
  });
  if (error) throw Error('NOTICE_ADMISSION');
  if (ticket === null) return;
  if (typeof ticket !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ticket)
      || day !== new Date().toISOString().slice(0, 10)) throw Error('NOTICE_ADMISSION');
  const result = await submit();
  if (confirmed(result)) {
    const ack = await db.rpc('server_ack_legacy_notice', { p_ticket: ticket });
    if (ack.error || ack.data !== true) throw Error('NOTICE_CONFIRMATION');
  }
  return result;
}
