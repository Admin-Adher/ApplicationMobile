import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planMediaType } from '../lib/copilot/plan-wire';
import { createSurvey, type Survey } from '../vercel-app/lib/copilot-batch';
import { openPlanBundle } from '../vercel-app/lib/copilot-opening';
import type { AuthenticatedRequest } from '../vercel-app/lib/server-auth';

const stub = vi.hoisted(() => ({
  auth: vi.fn(), visible: vi.fn(), service: vi.fn(), sign: vi.fn(), gate: vi.fn(),
}));
vi.mock('../vercel-app/lib/server-auth', async actual => ({
  ...await actual<typeof import('../vercel-app/lib/server-auth')>(),
  verifiedBearer: stub.auth, checkPrivateMediaClient: stub.gate,
  createUserScopedClient: () => ({ rpc: stub.visible }),
}));
vi.mock('../vercel-app/lib/private-media-server', () => ({ signAuthorizedObject: stub.sign }));
vi.mock('../vercel-app/lib/plan-storage-v2', () => ({ planStorageV2Enabled: () => true }));
vi.mock('../vercel-app/lib/prepared-response', () => ({ readPrepared: () => undefined }));
vi.mock('../vercel-app/lib/copilot-model', () => ({ modelConfigured: () => false }));

const request = () => new Request('https://reader.invalid/api/copilot', {
  headers: { authorization: 'Bearer session', 'x-buildtrack-prepared': '1' },
});
const input = (planId: string) => ({ projectId: 'site', lang: 'fr' as const, task: 'plan' as const, planId });
const ids = Array.from({ length: 60 }, (_, i) => 'drawing-' + i);
const plan = (id: string) => ({ id, uri: 'btmedia://asset-' + id, revision_number: 1, uploaded_at: 'date' });
let auth: AuthenticatedRequest;
let sequence = 0;
let org: string;

beforeEach(() => {
  vi.stubEnv('PLAN_READER_V3_MODE', '');
  const owner = 'reader-' + ++sequence;
  org = 'company';
  const client = { rpc: stub.service };
  auth = { token: 'session', supabase: client, authority: {
    userId: owner, organizationId: org, membershipStatus: 'active', role: 'conducteur',
  } } as unknown as AuthenticatedRequest;
  stub.auth.mockResolvedValue({ token: 'session', authUser: { id: owner }, client });
  stub.gate.mockReturnValue({ allowed: true });
  stub.visible.mockImplementation((_name, { p_plan: id }) => ({ data: {
    org, actor: owner, site: { id: 'site' }, plan: plan(id), plans: [plan(id)], pins: [],
  } }));
  stub.service.mockImplementation((_name, { p_plan: id }) => ({ data: {
    authority: { user_id: owner, organization_id: org, membership_status: 'active', role: 'conducteur' },
    ...plan(id), project: 'site', plan: id, candidates: [{ resource_type: 'site_plans', resource_id: id,
      organization_id: org, asset_id: 'asset-' + id, object_key: 'key-' + id, status: 'ready' }],
  } }));
  stub.sign.mockResolvedValue('https://reader.invalid/file');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('Request-scoped inventory', () => {
  it('checks every drawing while preserving the 45 individual openings per minute', async () => {
    const survey = createSurvey(auth, 'site', ids);
    for (const id of ids) {
      expect((await openPlanBundle(request(), input(id), 1, survey))?.data.assetId).toBe('asset-' + id);
    }
    expect(stub.auth).not.toHaveBeenCalled();
    for (const fn of [stub.service, stub.visible, stub.gate, stub.sign]) expect(fn).toHaveBeenCalledTimes(ids.length);
    const req = request();
    req.headers.set('x-buildtrack-survey', '1');
    for (let i = 0; i < 45; i++) await openPlanBundle(req, input('single'), 1);
    await expect(openPlanBundle(req, input('single'), 1)).rejects.toThrow('RATE');
    expect(stub.auth).toHaveBeenCalledTimes(46);
  });

  it('declines forged, copied, cross-site, cross-session and replayed openings before any extra read', async () => {
    const subset = ['a', 'a', 'b'];
    const survey = createSurvey(auth, 'site', subset);
    subset.push('c');
    expect(JSON.stringify(survey)).toBe('{}');
    await expect(openPlanBundle(request(), input('a'), 1, {} as Survey)).rejects.toThrow('FORBIDDEN');
    await expect(openPlanBundle(request(), input('a'), 1, { ...survey })).rejects.toThrow('FORBIDDEN');
    await expect(openPlanBundle(request(), { ...input('a'), projectId: 'other' }, 1, survey)).rejects.toThrow('FORBIDDEN');
    await expect(openPlanBundle(request(), input('c'), 1, survey)).rejects.toThrow('FORBIDDEN');
    await expect(openPlanBundle(request(), input('a'), 2, survey)).rejects.toThrow('FORBIDDEN');
    const other = request();
    other.headers.set('authorization', 'Bearer another');
    await expect(openPlanBundle(other, input('a'), 1, survey)).rejects.toThrow('SESSION');
    const pending = openPlanBundle(request(), input('a'), 1, survey);
    await expect(openPlanBundle(request(), input('a'), 1, survey)).rejects.toThrow('FORBIDDEN');
    await pending;
    expect(stub.service).toHaveBeenCalledOnce();
    expect(stub.visible).toHaveBeenCalledOnce();
    expect(stub.sign).toHaveBeenCalledOnce();
  });

  it('keeps every lookup tied to the initial organization and the current media gate', async () => {
    const survey = createSurvey(auth, 'site', ['a', 'b']);
    org = 'different';
    auth.authority.organizationId = org;
    await expect(openPlanBundle(request(), input('a'), 1, survey)).rejects.toThrow('FORBIDDEN');
    org = 'company';
    stub.gate.mockReturnValueOnce({ allowed: false, status: 403 });
    await expect(openPlanBundle(request(), input('b'), 1, survey)).rejects.toThrow('FORBIDDEN');
    expect(stub.sign).not.toHaveBeenCalled();
  });

  it('refuses inactive membership, cancelled work and use by other file readers', async () => {
    const survey = createSurvey(auth, 'site', ['a']);
    auth.authority.membershipStatus = 'disabled';
    const disabled = createSurvey(auth, 'site', ['a']);
    await expect(openPlanBundle(request(), input('a'), 1, disabled)).rejects.toThrow('FORBIDDEN');
    const cancelled = new Request(request(), { signal: AbortSignal.abort() });
    await expect(openPlanBundle(cancelled, input('a'), 1, survey)).rejects.toThrow('NETWORK');
    for (const header of ['x-buildtrack-compare', 'x-buildtrack-plan-catalog']) {
      const req = request();
      req.headers.set(header, '1');
      await expect(openPlanBundle(req, input('a'), 1, survey)).rejects.toThrow('FORBIDDEN');
    }
    expect(stub.service).not.toHaveBeenCalled();
    expect(stub.visible).not.toHaveBeenCalled();
  });

  it('rechecks access during V2 recovery without creating a new individual opening', async () => {
    const survey = createSurvey(auth, 'site', ['a']);
    const req = request();
    req.headers.set('accept', planMediaType);
    stub.service.mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce({ data: null });
    await expect(openPlanBundle(req, input('a'), 1, survey)).rejects.toThrow('FORBIDDEN');
    expect(stub.service.mock.calls.map(([name]) => name)).toEqual(['server_plan_read_v2', 'server_open_prepared_plan']);
    expect(stub.visible).toHaveBeenCalledTimes(2);
    expect(stub.auth).not.toHaveBeenCalled();
    expect(stub.sign).not.toHaveBeenCalled();
  });

  it('limits large inventories per user across sites and expires the handle with the route', async () => {
    vi.useFakeTimers();
    const survey = createSurvey(auth, 'site', ids);
    createSurvey(auth, 'two', ids);
    createSurvey(auth, 'three', ids);
    expect(() => createSurvey(auth, 'four', ids)).toThrow('RATE');
    vi.advanceTimersByTime(120_000);
    await expect(openPlanBundle(request(), input(ids[0]), 1, survey)).rejects.toThrow('FORBIDDEN');
    expect(() => createSurvey(auth, 'site', ids)).not.toThrow();
    expect(stub.service).not.toHaveBeenCalled();
  });
});
