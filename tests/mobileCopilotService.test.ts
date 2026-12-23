import { afterEach, describe, expect, it, vi } from 'vitest';
import { callCopilot } from '../lib/copilot/mobileService';
import type { Input } from '../lib/copilot/contracts';

const stubs = vi.hoisted(() => ({
  session: vi.fn(async ({ forceRefresh }: { forceRefresh: boolean }) => ({
    userId: 'owner', accessToken: forceRefresh ? 'new' : 'old',
  })),
  compress: vi.fn(async (uri: string) => ({ uri, base64: '/9j/' + uri.slice(-1) })),
}));
vi.mock('react-native', () => ({ Image: { getSize: async () => ({ width: 2400, height: 1200 }) } }));
vi.mock('expo-image-manipulator', () => ({ manipulateAsync: stubs.compress, SaveFormat: { JPEG: 'jpeg' } }));
vi.mock('../lib/supabaseRest', () => ({ getSupabaseAuthenticatedSession: stubs.session }));
vi.mock('../lib/clientVersion', () => ({ privateMediaClientHeaders: () => ({ 'X-BuildTrack-Media-Protocol': '1' }) }));
vi.mock('../lib/apiBase', () => ({ canonicalApiBaseUrl: () => 'https://test.invalid' }));
vi.mock('../lib/media', () => ({ resolveMediaRefOrThrow: async (uri: string) => uri, isManagedMediaRef: () => false }));

const input: Input = { task: 'photo', projectId: 'project', lang: 'fr' };
const local = 'file:///local-camera-image-1';
const reply = () => Response.json({ text: 'ok', sources: [], mode: 'model' });
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Mobile copilot transport', () => {
  it('refuses another session and arbitrary remote photo URLs before any network call', async () => {
    const post = vi.fn();
    vi.stubGlobal('fetch', post);
    await expect(callCopilot('other', input, new AbortController(), [local])).rejects.toThrow('SESSION');
    await expect(callCopilot('owner', input, new AbortController(), ['https://test.invalid/a'])).rejects.toThrow('INPUT');
    expect(post).not.toHaveBeenCalled();
    expect(stubs.compress).not.toHaveBeenCalled();
  });

  it('refreshes only once, sending a compressed JPEG and private client headers, never the device URI', async () => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => reply())
      .mockResolvedValueOnce(Response.json({ code: 'SESSION' }, { status: 401 }));
    vi.stubGlobal('fetch', post);
    await callCopilot('owner', input, new AbortController(), [local]);
    expect(post).toHaveBeenCalledTimes(2);
    expect(stubs.compress).toHaveBeenCalledTimes(1);
    const [url, options] = post.mock.calls[1];
    expect(url).toBe('https://test.invalid/api/copilot');
    expect(options.headers).toMatchObject({ Authorization: 'Bearer new', 'X-BuildTrack-Media-Protocol': '1' });
    expect(JSON.parse(String(options.body))).toEqual({ ...input, images: ['data:image/jpeg;base64,/9j/1'] });
    expect(post.mock.calls[0][1].body).toBe(options.body);
  });

  it('retries document extraction on an expired session before sending the prepared request', async () => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => reply());
    vi.stubGlobal('fetch', post);
    const request = { ...input, task: 'plan' as const, planId: 'plan', page: 1 };
    const prepare = vi.fn(async (data: Input) => ({ ...data, assetId: 'asset' }))
      .mockRejectedValueOnce(new Error('SESSION'));
    await callCopilot('owner', request, new AbortController(), [], prepare);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(post.mock.calls[0][1].body))).toEqual({ ...request, assetId: 'asset' });
  });

  it('rejects duplicate picture content, oversized payloads and cancelled requests before sending', async () => {
    const post = vi.fn();
    vi.stubGlobal('fetch', post);
    await expect(callCopilot('owner', { ...input, task: 'verify' }, new AbortController(),
      [local, 'file:///another-copy-1'])).rejects.toThrow('INPUT');
    const large = { uri: local, base64: '/9j/' + 'a'.repeat(1_400_000) };
    for (let i = 0; i < 3; i++) stubs.compress.mockResolvedValueOnce(large);
    await expect(callCopilot('owner', input, new AbortController(), [local])).rejects.toThrow('TOO_LARGE');
    const stop = new AbortController();
    stop.abort();
    await expect(callCopilot('owner', input, stop, [local])).rejects.toThrow('NETWORK');
    expect(post).not.toHaveBeenCalled();
  });
});
