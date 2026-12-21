// Only null means "all". Clearing the last checked entry is an explicit empty selection.
export type ReportSelection = ReadonlySet<string> | null;

export function toggleReportStatus(current: ReportSelection, status: string): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(status)) next.delete(status);
  else next.add(status);
  return next;
}

type CompanyFields = { company?: string; companies?: string[] };

export function globalReportRows<T extends CompanyFields & { status: string }>(
  rows: T[], company: string | null, statuses: ReportSelection,
): T[] {
  return rows.filter(row => {
    if (statuses !== null && !statuses.has(row.status)) return false;
    return company === null || row.company?.trim() === company ||
      (Array.isArray(row.companies) && row.companies.some(name => typeof name === 'string' && name.trim() === company));
  });
}

export function checkedReportRows<T extends { id: string }>(visible: T[], ids: ReportSelection): T[] {
  return ids === null ? visible : visible.filter(row => ids.has(row.id));
}

// Match the company groups shown in the reserve list, including unassigned rows.
export function reportCompanyKeys(row: CompanyFields): string[] {
  return row.companies?.length ? row.companies : [row.company || '—'];
}

export function reportRowsForCompanies<T extends CompanyFields>(rows: T[], companies: ReportSelection): T[] {
  if (companies === null) return rows;
  return rows.filter(row => reportCompanyKeys(row).some(key => companies.has(key)));
}
