import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canReadPlanDuringSync, preparePlanWorker, stableThumbnail,
} from '../vercel-app/app/web/plan-reserve-workspace/plan-switch-priority';
import type { SplitPdfOptions } from '../vercel-app/app/web/plan-reserve-workspace/split-pdf';
import { foregroundRead, pendingForegroundRead } from '../vercel-app/lib/plan-read-priority';
import { workspaceTablesForTab } from '../vercel-app/lib/progressive-workspace-load';
import { readWorkspacePages } from '../vercel-app/lib/workspace-pages';

const plan = { id: 'sheet', chantier_id: 'site', file_type: 'pdf', uri: 'synthetic' };
const context = {
  plan, liveKey: 'owner', ownerKey: 'owner', required: workspaceTablesForTab('plans'),
  loaded: ['chantiers', 'site_plans'], failed: [], projects: [{ id: 'site' }],
};

describe('Opening the web reader before the last issue page', () => {
  it('only defers issue data on a current authorized PDF', () => {
    expect(canReadPlanDuringSync(context)).toBe(true);
    for (const table of ['reserves', 'companies', 'lots']) {
      expect(canReadPlanDuringSync({ ...context, loaded: context.required.filter(t => t !== table) })).toBe(true);
    }
    for (const table of ['chantiers', 'site_plans']) {
      expect(canReadPlanDuringSync({ ...context, loaded: [table] })).toBe(false);
    }
    for (const table of ['profiles', ...context.required]) {
      expect(canReadPlanDuringSync({ ...context, failed: [table] })).toBe(false);
    }
    expect(canReadPlanDuringSync({ ...context, required: [...context.required, 'unknown'] })).toBe(false);
  });

  it('rejects stale scopes, removed projects, obsolete sheets and absent sources', () => {
    for (const patch of [
      { liveKey: null }, { ownerKey: null, liveKey: null }, { ownerKey: 'other' },
      { projects: [] }, { projects: [{ id: 'other' }] }, { projects: [{ id: 'site', deleted_at: 1 }] },
      { plan: null },
    ]) expect(canReadPlanDuringSync({ ...context, ...patch })).toBe(false);
    for (const patch of [
      { deleted_at: 1 }, { file_deleted_at: 1 }, { is_latest_revision: false },
      { replaced_by_plan_id: 'new' }, { file_type: 'image' }, { uri: ' ' }, { id: '' },
    ]) expect(canReadPlanDuringSync({ ...context, plan: { ...plan, ...patch } })).toBe(false);
  });

  it('keeps the normal reader and blocks incomplete actions, pin counts and placement', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../vercel-app/app/web/page.tsx'), 'utf8');
    expect(source).toContain("waitingForTab && activeTab === 'plans' && syncing && locationReady");
    expect(source).toContain('!placementReserveId && canReadPlanDuringSync');
    expect(source).toContain('if (projectsRead && plansRead) setLivePlanKey(');
    expect(source).toContain('waitingForTab && !planDetailsPending');
    expect(source).toContain('reserves={planDetailsPending ? EMPTY_DATA.reserves : projectScoped.reserves}');
    for (const prop of ['progressContext', 'canMovePlanPins', 'editable', 'canExportReports', 'canCreatePlan', 'canDeletePlan']) {
      expect(source).toContain(prop + '={!planDetailsPending && ');
    }
    expect(source).toContain('issuesPending={detailsPending}');
    expect(source).toContain('onAnnotationsChange={planCanCreate ? ');
    expect(source).toContain('!splitRequest && authUserId && selectedPlanMediaSource');
    expect(source).toContain('studio?.launch?.pdf ?? preparedWorker');
    expect(source).toContain('}, [retryVersion, uri, isImage]);');
  });
});

function fakeModule() {
  const boot = vi.fn();
  const destroy = vi.fn();
  class PDFWorker {
    constructor() { boot(); }
    promise = Promise.resolve();
    destroy = destroy;
  }
  const load = vi.fn(() => Promise.resolve({ PDFWorker }) as unknown as SplitPdfOptions['module']);
  return { boot, destroy, load };
}

afterEach(() => { vi.useRealTimers(); });
describe('Overlapping worker startup, grants and issue pagination', () => {
  it('starts one public worker while waiting, keeps background reads off the grant-to-paint handoff', async () => {
    vi.useFakeTimers();
    const { boot, destroy, load } = fakeModule();
    const pending = preparePlanWorker(load);
    pending.start();
    pending.start();
    const grant = foregroundRead(() => new Promise<void>(resolve => setTimeout(resolve, 600)));
    const read = vi.fn(async (_: AbortSignal, from: number, to: number) => ({
      data: Array.from({ length: Math.min(to, 203) - from + 1 }, (_, index) => ({ id: from + index })),
      error: null,
    }));
    const rows = readWorkspacePages('reserves', read);
    await vi.advanceTimersByTimeAsync(50);
    expect(load).toHaveBeenCalledExactlyOnceWith();
    expect(boot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(550);
    await grant;
    expect(read).toHaveBeenCalledTimes(1);
    const paint = foregroundRead(() => new Promise<void>(resolve => setTimeout(resolve, 250)));
    const worker = pending.takeWorker();
    expect(worker).toBeDefined();
    expect(pending.takeWorker()).toBeUndefined();
    pending.close();
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(249);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await paint;
    expect(await rows).toHaveLength(204);
    expect(read).toHaveBeenCalledTimes(2);
    expect(pendingForegroundRead()).toBeUndefined();
    worker?.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('disposes of unused workers and cancels a stale start even before module delivery', async () => {
    vi.useFakeTimers();
    const { boot, destroy, load } = fakeModule();
    const pending = preparePlanWorker(load);
    pending.start();
    pending.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(boot).not.toHaveBeenCalled();
    expect(pendingForegroundRead()).toBeUndefined();
    pending.start();
    await vi.advanceTimersByTimeAsync(0);
    pending.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(pending.takeWorker()).toBeUndefined();
    expect(pendingForegroundRead()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never waits indefinitely for a missing handoff and still allows ordinary worker fallback', async () => {
    vi.useFakeTimers();
    const pending = preparePlanWorker(() => Promise.reject(new Error('module unavailable')));
    pending.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pendingForegroundRead()).toBeUndefined();
    expect(pending.takeWorker()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('defers even cached thumbnails until paint, ignoring scrolled-away and closed rows', async () => {
    vi.useFakeTimers();
    const show = vi.fn(), hidden = vi.fn(), closed = vi.fn();
    const rows = [show, hidden, closed].map(stableThumbnail);
    const paint = foregroundRead(() => new Promise<void>(resolve => setTimeout(resolve, 2_000)));
    rows.forEach(row => row.update(true));
    await vi.advanceTimersByTimeAsync(1_600);
    expect(show).not.toHaveBeenCalled();
    rows[1].update(false);
    rows[2].close();
    await vi.advanceTimersByTimeAsync(400);
    await paint;
    expect(show).toHaveBeenCalledExactlyOnceWith(true);
    expect(hidden).toHaveBeenCalledExactlyOnceWith(false);
    expect(closed).not.toHaveBeenCalled();
  });
});
