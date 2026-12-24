import { withInitialReviews } from '../lib/copilot/plan-initial-reviews';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callCopilot, previewPlanPage, planMemoryRequest, type PlanReader } from '../lib/copilot/mobileService';
import type { Input } from '../lib/copilot/contracts';
import { mobileCopy } from '../components/copilot/mobileCopy';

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
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Mobile copilot transport', () => {
  const catalog: Input = { ...input, task: 'catalog' };

  it('distinguishes a local catalogue deadline from a cancelled request and stops pending work', async () => {
    vi.useFakeTimers();
    const post = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', post);
    const controller = new AbortController();
    const result = expect(callCopilot('owner', catalog, controller)).rejects.toThrow('TIMEOUT');
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
    expect(controller.signal.aborted).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [200, 'INVALID_RESPONSE', 1], [401, 'SESSION', 2], [403, 'FORBIDDEN', 1],
    [408, 'TIMEOUT', 1], [413, 'TOO_LARGE', 1], [429, 'RATE', 1],
    [502, 'UNAVAILABLE', 1], [504, 'TIMEOUT', 1],
  ] as const)('handles HTTP %i with HTML without exposing the response or retrying non-auth errors', async (status, code, calls) => {
    const post = vi.fn(async () => new Response('<html>proxy failure</html>', { status }));
    vi.stubGlobal('fetch', post);
    await expect(callCopilot('owner', catalog, new AbortController())).rejects.toThrow(new Error(code));
    expect(post).toHaveBeenCalledTimes(calls);
  });

  it('validates the catalogue and preserves quota, model and network errors', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ plans: [] }))
      .mockResolvedValueOnce(Response.json({ code: 'LIMIT' }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ code: 'MODEL' }, { status: 502 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch')));
    for (const code of ['INVALID_RESPONSE', 'LIMIT', 'MODEL', 'NETWORK']) {
      await expect(callCopilot('owner', catalog, new AbortController())).rejects.toThrow(new Error(code));
    }
  });

  it('keeps transport messages distinct in each language', () => {
    for (const language of ['fr', 'en', 'es'] as const) {
      const { errors } = mobileCopy(language);
      const messages = ['TIMEOUT', 'READER', 'NETWORK', 'INVALID_RESPONSE', 'UNAVAILABLE'].map(code => errors[code]);
      expect(messages.every(Boolean)).toBe(true);
      expect(new Set(messages).size).toBe(messages.length);
    }
  });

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

describe('Mobile plan intelligence', () => {
  const scope = { projectId: 'site', lang: 'fr' as const, planId: 'sheet', page: 2, assetId: 'revision' };
  const change = { version: 3, review: { action: 'confirm' as const,
    feature: { id: 'item', kind: 'room' as const, label: 'Séjour', x: 25, y: 30 } } };

  it('does not cut off a slow plan picker at the ordinary catalogue timeout', async () => {
    vi.useFakeTimers();
    const post = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', post);
    const controller = new AbortController();
    const result = expect(callCopilot('owner', {task:'catalog',catalogFor:'plan',projectId:'s',lang:'fr'},
      controller)).rejects.toThrow('TIMEOUT');
    await vi.advanceTimersByTimeAsync(45000);
    expect(controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(80000);
    await result;
    expect(post).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts review work for the authorized page during extraction, once, without returning a preview early', async () => {
    const steps: string[] = [];
    const onPage=vi.fn(() => { steps.push('reviews'); });
    const holder: PlanReader = {
      prepare:vi.fn(),
      prepareWithSession:async (request, session, _signal, _layer, _catalog, progress) => {
        progress?.onCount?.('unverified', 2);
        await session();
        steps.push('authorized');
        for (const n of [0,1,1.5,10000,NaN]) progress?.onCount?.('bad-page',n);
        progress?.onCount?.('',2);
        progress?.onCount?.('revision',2);
        progress?.onCount?.('revision',2);
        await Promise.resolve();
        steps.push('extracted');
        return {...request,assetId:'revision',pageCount:2,images:['data:image/jpeg;base64,/9j/']};
      },
    };
    const result = await previewPlanPage('owner',scope,new AbortController(),{current:holder},
      undefined,undefined,undefined,onPage);
    expect(steps).toEqual(['authorized','reviews','extracted']);
    expect(onPage).toHaveBeenCalledWith({planId:'sheet',page:2,assetId:'revision'});
    expect(result.assetId).toBe('revision');
  });

  it('binds embedded reviews to the native page and uses them only once across extraction', async () => {
    const post = vi.fn(async () => Response.json({version:5,revisions:[]}));
    vi.stubGlobal('fetch',post);
    const onPage=vi.fn();
    const controller=new AbortController();
    const result = await previewPlanPage('owner',scope,controller,async (request,_headers,_signal,_layer,_catalog,progress)=>{
      progress?.onCount?.('revision',2,{...scope,owner:'owner',memory:{version:4,revisions:[change.review]}});
      return {...request,assetId:'revision',pageCount:2,images:['data:image/jpeg;base64,/9j/']};
    },undefined,undefined,undefined,onPage);
    expect(result.initial).toBeDefined();
    expect(onPage.mock.calls[0][0].initial).toBe(result.initial);
    expect(JSON.stringify(result)).not.toContain('Séjour');
    const read=withInitialReviews('owner',result.initial,planMemoryRequest('owner'));
    const full={...scope,pinLinks:true,roomExamples:true} as const;
    expect((await read(full,controller.signal)).version).toBe(4);
    expect(post).not.toHaveBeenCalled();
    expect((await read(full,controller.signal)).version).toBe(5);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not open a review for cancelled work or a network trial', async () => {
    const onPage=vi.fn();
    const controller=new AbortController();
    await expect(previewPlanPage('owner',scope,controller,async (request,_headers,_signal,_layer,_catalog,progress)=>{
      controller.abort();
      progress?.onCount?.('revision',2);
      return request;
    },undefined,undefined,undefined,onPage)).rejects.toThrow('NETWORK');
    await previewPlanPage('owner',scope,new AbortController(),async (request,_headers,_signal,_layer,_catalog,progress)=>{
      expect(progress?.onCount).toBeUndefined();
      return {...request,assetId:'revision',pageCount:2,images:['data:image/jpeg;base64,/9j/']};
    },undefined,undefined,{assetId:'revision',pageCount:2},onPage);
    expect(onPage).not.toHaveBeenCalled();
  });

  it('starts the public plan reader before the session resolves, including a late-mounted comparison reader', async () => {
    vi.useFakeTimers();
    stubs.session.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 200));
      return { userId: 'owner', accessToken: 'fresh' };
    });
    const steps: string[] = [];
    const ref: { current: PlanReader | null } = {current:null};
    const result = previewPlanPage('owner', scope, new AbortController(), ref);
    ref.current = {
      prepare: vi.fn(),
      prepareWithSession: async (request, session) => {
        steps.push('shell');
        const headers = await session();
        steps.push(headers.Authorization);
        return {...request,assetId:'revision',pageCount:2,images:['data:image/jpeg;base64,/9j/']};
      },
    };
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).toEqual(['shell']);
    await vi.advanceTimersByTimeAsync(200);
    expect((await result).assetId).toBe('revision');
    expect(steps).toEqual(['shell','Bearer fresh']);
    expect(ref.current.prepare).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never retries a wrong local session or sends an unauthorized file request', async () => {
    const post = vi.fn();
    const reader: PlanReader = {
      prepare: vi.fn(),
      prepareWithSession: async (request, session) => {
        post(await session());
        return request;
      },
    };
    await expect(previewPlanPage('other', scope, new AbortController(), {current:reader})).rejects.toThrow('SESSION');
    expect(stubs.session).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(reader.prepare).not.toHaveBeenCalled();
  });

  it('still refreshes once after an authorized file request returns 401', async () => {
    const headers: string[] = [];
    const reader: PlanReader = {
      prepare: vi.fn(),
      prepareWithSession: async (request, session) => {
        headers.push((await session()).Authorization);
        if (headers.length === 1) throw Error('SESSION');
        return {...request,assetId:'revision',pageCount:2,images:['data:image/jpeg;base64,/9j/']};
      },
    };
    const page = await previewPlanPage('owner', scope, new AbortController(), {current:reader});
    expect(page.assetId).toBe('revision');
    expect(headers).toEqual(['Bearer old','Bearer new']);
  });

  it('skips all session and reader work if offline or closed before the handle attaches', async () => {
    const empty = {current:null};
    await expect(previewPlanPage('owner', scope, new AbortController(), empty)).rejects.toThrow('UNAVAILABLE');
    const controller = new AbortController();
    const result = previewPlanPage('owner', scope, controller, empty);
    controller.abort();
    await expect(result).rejects.toThrow('NETWORK');
    expect(stubs.session).not.toHaveBeenCalled();
  });

  it('accepts a slow signed file without leaking its picker into the page or replaying the request', async () => {
    vi.useFakeTimers();
    const picker = {project:'s',enabled:false,canCreate:false,canExport:false,plans:[{id:'sheet',label:'Plan'}],
      reserves:[],companies:[],documents:[],visits:[]};
    const receive = vi.fn();
    const controller = new AbortController();
    const result = previewPlanPage('owner', scope, controller, async (request, _headers, signal, layer, send) => {
      await new Promise(resolve => setTimeout(resolve, 55000));
      expect(signal?.aborted).toBe(false);
      send?.(picker);
      layer?.({planPins:[]});
      return {...request,assetId:'revision',pageCount:2,images:['data:image/jpeg;base64,/9j/']};
    },receive);
    await vi.advanceTimersByTimeAsync(55000);
    const page = await result;
    expect(receive).toHaveBeenCalledWith(picker);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveProperty('catalog');
    expect(page.layer).toEqual({planPins:[]});
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps extracted data with the selected page without sending it on preview', async () => {
    const post = vi.fn();
    vi.stubGlobal('fetch', post);
    const analysis = { width: 400, height: 300, features: [change.review.feature], lines: [] };
    const controller = new AbortController();
    const page = await previewPlanPage('owner', scope, controller, async (request, _headers, signal, layer) => {
      expect(signal).toBe(controller.signal);
      expect(request).not.toHaveProperty('question');
      layer?.({ planPins: [{ number: 7, title: 'Reprise', status: 'open', page: 2, x: 25, y: 30 }] });
      return { ...request, analysis, assetId: scope.assetId, pageCount: 2, images: ['data:image/jpeg;base64,/9j/'] };
    });
    expect(page.analysis).toEqual(analysis);
    expect(page.layer.planPins?.[0].number).toBe(7);
    expect(post).not.toHaveBeenCalled();
  });

  it('sends a versioned review without any image, retries an expired session once and propagates stale versions', async () => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ code: 'CONFLICT' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ code: 'SESSION' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ version: 4, revisions: [change.review] }));
    vi.stubGlobal('fetch', post);
    const request = planMemoryRequest('owner');
    const signal = new AbortController().signal;
    expect((await request(scope, signal, change)).version).toBe(4);
    expect(post.mock.calls[1][0]).toBe('https://test.invalid/api/copilot/plan-memory');
    expect(post.mock.calls[1][1].headers).toMatchObject({ Authorization: 'Bearer new' });
    expect(JSON.parse(String(post.mock.calls[1][1].body))).toEqual({ ...scope, change });
    await expect(request(scope, signal, change)).rejects.toThrow('CONFLICT');
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('does not access another session or persist edits after cancellation', async () => {
    const post = vi.fn();
    vi.stubGlobal('fetch', post);
    const controller = new AbortController();
    await expect(planMemoryRequest('other')(scope, controller.signal)).rejects.toThrow('SESSION');
    controller.abort();
    await expect(planMemoryRequest('owner')(scope, controller.signal, change)).rejects.toThrow('NETWORK');
    expect(post).not.toHaveBeenCalled();
  });
});
