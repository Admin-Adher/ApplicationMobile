export type PlanSelection = {
  scope: string;
  ids: ReadonlySet<string>;
};

// The data layer can return a fresh array on every refresh. Keep only the IDs
// explicitly included when selection began, and always read current row data.
export function planExportIds(
  rows: readonly { id: string }[], scope: string, selection: PlanSelection | null,
): Set<string> {
  const snapshot = selection?.scope === scope ? selection.ids : null;
  const ids = new Set<string>();
  for (const row of rows) {
    const id = String(row.id);
    if (snapshot === null || snapshot.has(id)) ids.add(id);
  }
  return ids;
}

export function acceptsReportStatus(statuses: ReadonlySet<string> | null, status?: string | null) {
  return statuses === null || statuses.has(status ?? 'open');
}
