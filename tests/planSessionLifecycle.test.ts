import AsyncStorage from '@react-native-async-storage/async-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBootstrapOwnership } from '../lib/startupProfileRead';
import {
  forceRefreshSession, invalidateOfflineSessionWork, isSupabaseSessionValid,
} from '../lib/offlineCache';
import {
  clearSupabaseRestTokenCache, getSupabaseAuthenticatedSession, supabaseRestRpc,
} from '../lib/supabaseRest';

const sdk = vi.hoisted(() => ({
  get: vi.fn(), expired: vi.fn(), recovered: vi.fn(), unlock: vi.fn(), clear: vi.fn(),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn() },
}));
vi.mock('../lib/supabase', () => ({
  supabase: { auth: { getSession: sdk.get } },
  isSupabaseConfigured: true, SUPABASE_KEY: 'public', SUPABASE_URL: 'https://test.invalid',
  resetAuthLock: sdk.unlock, clearSupabaseStoredAuthCache: sdk.clear,
}));
vi.mock('../lib/sessionExpiry', () => ({
  notifySessionRecovered: sdk.recovered, notifySessionExpired: sdk.expired,
}));

const session = (owner = 'first', token = 'token-1') => ({
  user: { id: owner }, access_token: token, refresh_token: 'refresh-' + token,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
});
const snapshot = session();
const second = session('second', 'token-2');
const fetcher = vi.fn<typeof fetch>();
const read = vi.mocked(AsyncStorage.getItem);
const write = vi.mocked(AsyncStorage.setItem);
function gate<T>() {
  let release!: (value: T) => void;
  const wait = new Promise<T>(resolve => { release = resolve; });
  return { wait, release };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetcher);
  clearSupabaseRestTokenCache();
  invalidateOfflineSessionWork();
  read.mockResolvedValue(JSON.stringify(snapshot));
  write.mockResolvedValue();
  sdk.get.mockResolvedValue({ data: { session: null } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('private plan reads during startup and account changes', () => {
  it('keeps the identical persisted bearer when INITIAL_SESSION wins the scheduling race', async () => {
    const storage = gate<string>();
    read.mockReturnValueOnce(storage.wait);
    const open = getSupabaseAuthenticatedSession();
    const list = getSupabaseAuthenticatedSession();
    clearSupabaseRestTokenCache('INITIAL_SESSION', snapshot);
    storage.release(JSON.stringify(snapshot));
    expect(list).toBe(open);
    await expect(open).resolves.toMatchObject({ accessToken: 'token-1', userId: 'first' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(sdk.get).not.toHaveBeenCalled();
  });

  it('accepts a token refresh announced by the SDK returning this exact result once', async () => {
    read.mockResolvedValue(null);
    sdk.get.mockImplementationOnce(async () => {
      clearSupabaseRestTokenCache('TOKEN_REFRESHED', snapshot);
      return { data: { session: snapshot } };
    });
    await expect(getSupabaseAuthenticatedSession()).resolves.toMatchObject({ accessToken: 'token-1' });
    expect(sdk.get).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['SIGNED_IN', snapshot], ['SIGNED_OUT', null], ['USER_UPDATED', snapshot],
    ['TOKEN_REFRESHED', second], ['TOKEN_REFRESHED', session('first', 'other')],
    ['INITIAL_SESSION', session('different', 'token-1')],
    ['INITIAL_SESSION', { ...snapshot, expires_at: snapshot.expires_at + 1 }],
    ['INITIAL_SESSION', { ...snapshot, access_token: 'public' }],
  ] as const)('rejects stale reads on %s and never substitutes another identity', async (event, announced) => {
    const open = getSupabaseAuthenticatedSession();
    clearSupabaseRestTokenCache(event, announced);
    await expect(open).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a matching event followed by logout even for the same owner', async () => {
    const open = getSupabaseAuthenticatedSession();
    clearSupabaseRestTokenCache('INITIAL_SESSION', snapshot);
    clearSupabaseRestTokenCache('SIGNED_OUT', null);
    await expect(open).resolves.toBeNull();
  });

  it('does not refresh an expired token returned after sign-out', async () => {
    read.mockResolvedValueOnce(JSON.stringify({ ...snapshot, expires_at: 1 }));
    const open = getSupabaseAuthenticatedSession();
    clearSupabaseRestTokenCache();
    await expect(open).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(sdk.get).not.toHaveBeenCalled();
  });

  it('does not send an in-flight RPC across an account change', async () => {
    const request = supabaseRestRpc('read_plan_progress');
    clearSupabaseRestTokenCache('SIGNED_IN', second);
    await expect(request).resolves.toMatchObject({ error: { code: 'REST_ABORTED' } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not replay a late 401 with another login', async () => {
    fetcher.mockImplementationOnce(async () => {
      clearSupabaseRestTokenCache('SIGNED_IN', second);
      read.mockResolvedValue(JSON.stringify(second));
      return Response.json({ message: 'denied' }, { status: 401 });
    });
    await expect(supabaseRestRpc('read_plan_progress')).resolves.toMatchObject({ meta: { status: 401 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(getSupabaseAuthenticatedSession()).resolves.toMatchObject({ userId: 'second' });
  });
});

describe('fallback session refresh and validation', () => {
  it.each([200, 400, 401])('ignores a superseded %i after the SDK rotated the persisted credentials', async status => {
    fetcher.mockImplementationOnce(async () => {
      read.mockResolvedValue(JSON.stringify(session('first', 'sdk-rotated')));
      return Response.json(session('first', 'raw'), { status });
    });
    await expect(forceRefreshSession()).resolves.toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(sdk.expired).not.toHaveBeenCalled();
    expect(sdk.recovered).not.toHaveBeenCalled();
    expect(sdk.unlock).not.toHaveBeenCalled();
  });

  it('keeps a current rejection terminal', async () => {
    fetcher.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    await expect(forceRefreshSession()).resolves.toBeNull();
    expect(sdk.expired).toHaveBeenCalledWith('refresh_rejected_401');
    expect(write).not.toHaveBeenCalled();
  });

  it('does not persist a reply identifying another user', async () => {
    fetcher.mockResolvedValueOnce(Response.json(second));
    await expect(forceRefreshSession()).resolves.toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(sdk.recovered).not.toHaveBeenCalled();
  });

  it('lets a new account refresh independently while the old request drains', async () => {
    const started = gate<boolean>(), old = gate<Response>(), fresh = gate<Response>();
    fetcher.mockImplementationOnce(() => { started.release(true); return old.wait; })
      .mockImplementationOnce(() => fresh.wait);
    const previous = forceRefreshSession();
    await started.wait;
    invalidateOfflineSessionWork();
    read.mockResolvedValue(JSON.stringify(second));
    const next = forceRefreshSession();
    old.release(Response.json(session('first', 'late')));
    await expect(previous).resolves.toBeNull();
    expect(forceRefreshSession()).toBe(next);
    fresh.release(Response.json(session('second', 'new')));
    await expect(next).resolves.toBe('new');
    expect(write).toHaveBeenCalledTimes(1);
    expect(sdk.recovered).toHaveBeenCalledTimes(1);
  });

  it('drops validation on logout including an unresolved storage read', async () => {
    const previous = isSupabaseSessionValid();
    invalidateOfflineSessionWork();
    read.mockResolvedValue(null);
    await expect(previous).resolves.toBe(false);
    await expect(isSupabaseSessionValid()).resolves.toBe(false);
  });

  it('does not carry a positive validation cache into a new login', async () => {
    await expect(isSupabaseSessionValid()).resolves.toBe(true);
    invalidateOfflineSessionWork();
    read.mockResolvedValue(null);
    await expect(isSupabaseSessionValid()).resolves.toBe(false);
  });
});

describe('startup ownership', () => {
  it('keeps the same-account fast restore and drops a late cache read after profile resolution', () => {
    const bootstrap = createBootstrapOwnership();
    expect(bootstrap.canRestore('first')).toBe(true);
    expect(bootstrap.current(snapshot)).toBe(true);
    expect(bootstrap.canRestore('second')).toBe(false);
    bootstrap.observeInitial(snapshot);
    expect(bootstrap.current(snapshot)).toBe(true);
    bootstrap.invalidate();
    expect(bootstrap.canRestore('first')).toBe(false);
    expect(bootstrap.current(snapshot)).toBe(false);
  });

  it('does not let a delayed profile failure sign out a later login', () => {
    for (const replacement of [null, second, session('first', 'replaced')]) {
      const bootstrap = createBootstrapOwnership();
      expect(bootstrap.current(snapshot)).toBe(true);
      bootstrap.observeInitial(replacement);
      expect(bootstrap.current(snapshot)).toBe(false);
    }
  });
});
