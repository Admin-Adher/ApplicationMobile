// Navigation hints only. These IDs must never be used as URLs or media grants.
type Owner = {
  id: string;
  organization_id?: string | null;
  role: string;
  membership_status?: string | null;
  company_id?: string | null;
};
type Project = { id: string; deleted_at?: unknown };
type Sheet = {
  id: string;
  chantier_id?: string;
  chantierId?: string;
  revision_number?: number | string;
  uploaded_at?: string;
  deleted_at?: unknown;
  file_deleted_at?: unknown;
  replaced_by_plan_id?: unknown;
  is_latest_revision?: boolean;
};

export type WorkspaceLocation = { tab: string; projectId: string; planId: string | null };
type ReaderView = { mode: 'plan' | 'split' | 'volume'; detail: boolean; library: boolean; panel?: boolean };

export function locationKey(userId: string | undefined, profile: Owner | null) {
  if (!userId || !profile?.organization_id || profile.id !== userId ||
      (profile.membership_status && profile.membership_status !== 'active') ||
      ['super_admin', 'magasinier'].includes(profile.role)) return null;
  return 'bt-web-location-v1:' + JSON.stringify([userId, profile.organization_id, profile.role, profile.company_id ?? null]);
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

function read(key: string) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw && raw.length < 1024 ? JSON.parse(raw) : null;
  } catch { return null; }
}

function write(key: string, value: unknown) {
  try {
    const raw = JSON.stringify(value);
    if (window.localStorage.getItem(key) !== raw) window.localStorage.setItem(key, raw);
  } catch { /* Site storage is optional. */ }
}

export function forgetLocation(key: string | null) {
  if (!key) return;
  for (const suffix of ['', ':view', ':pdf', ':camera', ':input']) {
    try { window.localStorage.removeItem(key + suffix); } catch { /* Storage unavailable. */ }
  }
}

export function readLocation(key: string | null): WorkspaceLocation | null {
  const hint = key && read(key);
  if (!hint || !identifier(hint.tab) || !identifier(hint.projectId) ||
      !(hint.planId === null || identifier(hint.planId))) return null;
  return { tab: hint.tab, projectId: hint.projectId, planId: hint.planId };
}

export function saveLocation(key: string, {tab, projectId, planId}: WorkspaceLocation) {
  if (identifier(tab) && identifier(projectId) && (planId === null || identifier(planId))) {
    write(key, {tab, projectId, planId});
  }
}

export function currentSheet(sheet: Sheet | null | undefined) {
  return !!sheet && !sheet.deleted_at && !sheet.file_deleted_at && !sheet.replaced_by_plan_id &&
    sheet.is_latest_revision !== false;
}

// Only resolve after *both* live, scoped reads have succeeded, in either order.
export function resolveLocation(hint: WorkspaceLocation, projects: Project[], sheets: Sheet[]) {
  const visible = new Set(projects.filter(project => !project.deleted_at).map(project => project.id));
  const projectId = hint.projectId === 'all' || visible.has(hint.projectId)
    ? hint.projectId : visible.values().next().value ?? 'all';
  const available = sheets.filter(sheet => {
    const project = sheet.chantier_id ?? sheet.chantierId;
    return project && visible.has(project) && (projectId === 'all' || projectId === project) && currentSheet(sheet);
  });
  const selected = projectId === hint.projectId && available.find(sheet => sheet.id === hint.planId);
  return { projectId, planId: selected ? selected.id : available[0]?.id ?? null };
}

function revision(sheet: Sheet) {
  return JSON.stringify([sheet.revision_number ?? null, sheet.uploaded_at ?? null]);
}

// A hint for loading public JavaScript only. The actual view still needs
// the current sheet and an exact revision match in readView below.
export function readerCodeHint(key: string | null, location: WorkspaceLocation | null): ReaderView['mode'] | null {
  if (!key || location?.tab !== 'plans' || !location.planId) return null;
  const view = read(key + ':view');
  if (view?.id !== location.planId || view.detail !== true || typeof view.revision !== 'string') return null;
  return view.mode === 'plan' || view.mode === 'split' || view.mode === 'volume' ? view.mode : null;
}

export function readView(key: string | null, sheet: Sheet | null): ReaderView | null {
  if (!key || !sheet || !currentSheet(sheet)) return null;
  const view = read(key + ':view');
  if (!view || view.id !== sheet.id || view.revision !== revision(sheet) ||
      !['plan', 'split', 'volume'].includes(view.mode) ||
      typeof view.detail !== 'boolean' || typeof view.library !== 'boolean') return null;
  return {mode: view.mode, detail: view.detail, library: view.library,
    panel: typeof view.panel === 'boolean' ? view.panel : undefined};
}

export function saveView(key: string, sheet: Sheet, {mode, detail, library, panel}: ReaderView) {
  if (!identifier(sheet.id) || !currentSheet(sheet)) return;
  write(key + ':view', {id: sheet.id, revision: revision(sheet), mode, detail, library, panel});
}
