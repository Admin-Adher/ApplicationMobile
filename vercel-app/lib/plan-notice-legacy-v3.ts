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
