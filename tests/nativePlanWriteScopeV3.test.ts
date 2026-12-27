import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { useReserves } from '../hooks/queries/useReserves';
import { useChantiers } from '../hooks/queries/useChantiers';
import { useVisites } from '../hooks/queries/useVisites';
import { usePhotos } from '../hooks/queries/usePhotos';
import { useOprs } from '../hooks/queries/useOprs';
import type { Chantier, Opr, Photo, Reserve, SitePlan, Visite } from '../constants/types';

const state = vi.hoisted(() => ({
  user: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    role: 'admin' as string | undefined, name: 'Test' },
  sql: vi.fn(), upload: vi.fn(), cache: vi.fn(), local: vi.fn(), durable: vi.fn(), alert: vi.fn(), online: true,
  rows: {} as Record<string, unknown[]>,
}));
vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }), useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => void) => fn(), useMemo: (fn: () => unknown) => fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, Alert: { alert: state.alert } }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string }) => ({ data: state.rows[queryKey] }),
  useQueryClient: () => ({ getQueryData: (key: string) => state.rows[key], setQueryData: state.cache }),
  useIsRestoring: () => false,
}));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({
  user: state.user, permissions: { canCreate: true, canEdit: true }, isSessionValidationPending: false,
}) }));
vi.mock('@/context/NetworkContext', () => ({ useNetwork: () => ({
  queue: [], queueLoaded: true, isOnline: state.online, enqueueOperation: state.local, enqueueOperationDurable: state.durable,
}) }));
vi.mock('@/lib/queryKeys', () => ({ queryKeys: new Proxy({}, { get: (_, key) => () => key }) }));
vi.mock('@/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: {
  rpc: state.sql, from: state.sql, channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
} }));
vi.mock('@/lib/supabaseRest', () => ({ supabaseRestRpc: state.sql }));
vi.mock('../lib/supabaseRest', () => ({ supabaseRestRpc: state.sql }));
vi.mock('../lib/clientVersion', () => ({}));
vi.mock('@/lib/reserveOutbox', () => ({
  newOperationId: () => crypto.randomUUID(), appendReserveStatusEventOperation: state.sql, applyReservePatchOperation: state.sql,
}));
vi.mock('@/lib/offlineCache', () => ({ writeCache: state.cache, readCache: async () => null }));
vi.mock('@/lib/storage', () => ({ isLocalUri: () => false, uploadLocalPhotosInPayload: state.upload }));
vi.mock('@/lib/utils', () => ({ genId: () => crypto.randomUUID() }));
vi.mock('@/lib/reserveDescription', () => ({ getReserveDescriptionText: (x: string) => x }));
vi.mock('@/lib/reserveUtils', () => ({ toIsoDeadline: (x: string) => x }));
vi.mock('@/lib/reservePhotoIntegrity', () => ({ hasPendingReserveCreateOperation: () => false }));
vi.mock('@/lib/i18n', () => ({ default: { t: (x: string) => x } }));
vi.mock('@/lib/visibleSync', () => ({ createVisibleSync: () => ({ local: () => [] }) }));
vi.mock('@/hooks/useStartupDelay', () => ({ useStartupDelay: () => true }));
vi.mock('@/lib/mappers', () => ({
  fromVisite: (v: Visite) => ({ reserve_ids: v.reserveIds }), fromOpr: (o: Opr) => ({ items: o.items }),
}));
vi.mock('@/lib/nativePlanCommandsV3', () => import('../lib/nativePlanCommandsV3'));
vi.mock('@/lib/useNativePlanWriteScopeV3', () => import('../lib/useNativePlanWriteScopeV3'));
vi.mock('@/lib/nativePlanSyncV3', () => import('../lib/nativePlanSyncV3'));
vi.mock('@/lib/nativePlanSheetsV3', () => import('../lib/nativePlanSheetsV3'));
vi.mock('@/lib/nativePlanFormsV3', () => import('../lib/nativePlanFormsV3'));
vi.mock('@/lib/terrainPatch', () => import('../lib/terrainPatch'));
vi.mock('@/lib/nativeSyncV2', () => ({ nativeSyncV2: false }));
vi.mock('@/lib/plan-annotations/latest-write-queue', () => ({ LatestWriteQueue: class {} }));
vi.mock('@/lib/plan-annotations/site-plan-write-policy', () => ({}));
vi.mock('@/lib/planCoordinates', () => ({}));
vi.mock('@/lib/reservePlanSync', () => ({}));
vi.mock('@/lib/appAlert', () => ({ showAlert: state.alert }));
vi.mock('@/lib/androidWakeReceipt', () => ({}));
vi.mock('@/lib/push/client', () => ({ triggerReserveCreatedPush: state.sql }));
vi.mock('@/lib/cacheKeys', () => ({ RESERVES_CACHE_KEY: 'r', VISITES_CACHE_KEY: 'v' }));

const org = state.user.organizationId;
const other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const plan: SitePlan = { id: 'p', name: 'Plan', uri: 'plans/p.pdf', fileType: 'pdf', chantierId: 'c', uploadedAt: '2026-01-03' };
const saved: Reserve = {
  id: 'r', title: 'Porte', description: 'Joint', priority: 'medium', deadline: '—', status: 'open',
  createdAt: '2026-01-03', building: 'A', zone: 'est', level: '1', planX: 35, planY: 72,
  planId: plan.id, chantierId: 'c', history: [], comments: [], companies: ['Entreprise'], version: 3, planNumber: 7,
};
const visit = { id: 'v', reserveIds: [] } as unknown as Visite;
const photo = { id: 'photo', reserveId: saved.id } as Photo;
const opr = { id: 'o', items: [{ id: 'item', status: 'ok' }] } as Opr;
beforeEach(() => {
  state.user.organizationId = org;
  state.user.role = 'admin';
  state.online = true;
  state.rows = { reserves: [saved], sitePlans: [plan], visites: [visit], photos: [photo], oprs: [opr] };
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_SITE', plan.chantierId);
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', org);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', org);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it.each([
  [org, undefined, 'admin'], [undefined, org, 'admin'], [org, other, 'admin'], [other, org, 'admin'],
  [org, org, undefined], [org, org, 'super_admin'],
])('suspends SQL without dispatching a command for read=%s write=%s role=%s', async (read, write, role) => {
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', read);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', write);
  state.user.role = role;
  for (const online of [true, false]) {
    state.online = online;
    const r = useReserves();
    await r.addReserve({ ...saved, id: 'new', planId: undefined, chantierId: 'other' });
    await r.updateReserve({ ...saved, description: 'Edit' });
    await r.updateReserveStatus(saved.id, 'closed');
    await r.deleteReserve(saved.id);
    await r.permanentlyDeleteReserve(saved.id);
    await r.restoreReserve(saved.id);
    await r.addComment(saved.id, 'comment');
    await r.batchUpdateReserves([saved.id], { priority: 'high' });
    const c = useChantiers();
    await c.addChantier({ id: 'new' } as Chantier, [plan]);
    await c.updateChantier({ id: 'c', name: 'New', companyIds: [] } as unknown as Chantier);
    await c.addSitePlan(plan);
    await c.updateSitePlan({ ...plan, uri: 'plans/new.pdf' });
    await c.deleteSitePlan(plan.id);
    await c.deleteChantier(plan.chantierId!);
    await c.addSitePlanVersion(plan.id, plan);
    assert.equal(await c.migrateReservesToPlan(plan.id, 'new'), 0);
    const v = useVisites();
    assert.equal((await v.attachReservesToVisite(visit.id, [saved.id])).success, false);
    assert.equal((await v.unlinkReservesFromVisite(visit.id, [saved.id])).success, false);
    await v.linkReserveToVisite(saved.id, visit.id);
    await v.deleteVisite(visit.id);
    await v.updateVisite({ ...visit, reserveIds: [saved.id] }, visit);
    const p = usePhotos();
    await p.addPhoto(photo);
    await p.deletePhoto(photo.id);
    await useOprs().updateOpr({ ...opr, items: [{ ...opr.items[0], reserveId: saved.id }] }, opr);
  }
  for (const fn of [state.sql, state.upload, state.cache, state.local, state.durable]) assert.equal(fn.mock.calls.length, 0);
  assert.ok(state.alert.mock.calls.length > 0);
});

it('retains the D1 path for the exact organization and SQL elsewhere', async () => {
  state.online = false;
  await useReserves().updateReserveStatus(saved.id, 'closed');
  assert.equal(state.durable.mock.calls[0][0].planCommand.kind, 'status');
  assert.equal(state.local.mock.calls.length, 0);
  state.user.organizationId = other;
  await useReserves().updateReserveStatus(saved.id, 'closed');
  await useChantiers().addSitePlan(plan);
  assert.equal(state.durable.mock.calls.length, 1);
  assert.equal(state.local.mock.calls[0][0].rpc.fn, 'append_reserve_status_event');
  assert.equal(state.local.mock.calls[1][0].table, 'site_plans');
});
