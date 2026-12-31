import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  peekPrivateMediaAccess, requestPrivateMedia, resetPrivateMedia, resolvePrivateMediaRefs,
  retryPrivateMedia, subscribePrivateMedia,
} from '../vercel-app/lib/private-media-client';

const getSession = vi.hoisted(() => vi.fn());
vi.mock('../vercel-app/lib/supabase-browser', () => ({ supabaseBrowser: { auth: { getSession } } }));

const sheet = 'btmedia://11111111-1111-4111-8111-111111111111';
const photo = 'btmedia://22222222-2222-4222-8222-222222222222';
const other = 'btmedia://33333333-3333-4333-8333-333333333333';
const session = { data: { session: { access_token: 'fixture' } } };
const requests: { refs: string[]; planHint?: string; webBatch?: boolean }[] = [];
const unsubscribe: (() => void)[] = [];
const tick = () => vi.advanceTimersByTimeAsync(1);
const success = (refs: string[]) => Response.json({
  assets: refs.map(ref => ({ ref, url: 'https://example.invalid/' + ref.slice(-4) })),
});

function observe(priority: 'background' | 'critical', planId?: string) {
  const off = subscribePrivateMedia(() => {}, { ref: sheet, priority, planId });
  unsubscribe.push(off);
  requestPrivateMedia(sheet, { priority, watched: true });
  return off;
}

describe('selected plan resolution', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getSession.mockReset().mockResolvedValue(session);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      return success(body.refs);
    }));
  });
  afterEach(() => {
    unsubscribe.splice(0).forEach(off => off());
    resetPrivateMedia();
    requests.length = 0;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('promotes only the selected thumbnail, preserving one background batch and a single lookup per file', async () => {
    requestPrivateMedia(photo);
    observe('background');
    requestPrivateMedia(other);
    observe('critical', 'P-1');
    observe('critical', 'P-1');
    await tick();
    expect(requests).toEqual(expect.arrayContaining([
      { refs: [sheet], planHint: 'P-1' }, { refs: [photo, other], webBatch: true },
    ]));
    expect(requests).toHaveLength(2);
    expect(peekPrivateMediaAccess(sheet).status).toBe('ready');
  });

  it('keeps the active plan ahead of unrelated critical work and predicts it again on explicit retry', async () => {
    const report = resolvePrivateMediaRefs([photo, other]);
    observe('critical', 'P-1');
    await tick();
    expect((await report).size).toBe(2);
    retryPrivateMedia(sheet, { priority: 'critical' });
    await tick();
    expect(requests).toEqual([
      { refs: [sheet], planHint: 'P-1' }, { refs: [photo, other], webBatch: true }, { refs: [sheet], planHint: 'P-1' },
    ]);
  });

  it('uses the ordinary lookup for conflicting plans or a background-only request', async () => {
    observe('background', 'P-1');
    await tick();
    observe('critical', 'P-1');
    observe('critical', 'P-2');
    retryPrivateMedia(sheet, { priority: 'critical' });
    await tick();
    expect(requests).toEqual([{ refs: [sheet], webBatch: true }, { refs: [sheet], webBatch: true }]);
  });

  it('opens the current drawing while an earlier critical report is still waiting, with no duplicate grant', async () => {
    let finish!: (response:Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const report = resolvePrivateMediaRefs([photo, other]);
    await tick();
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)))
      .toEqual({refs:[photo,other],webBatch:true});
    observe('critical','P-1');
    observe('critical','P-1');
    await tick();
    expect(peekPrivateMediaAccess(sheet).status).toBe('ready');
    expect(peekPrivateMediaAccess(photo).status).toBe('resolving');
    expect(requests).toEqual([{refs:[sheet],planHint:'P-1'}]);
    expect(vi.mocked(fetch).mock.calls[1][1]).toMatchObject({cache:'no-store',redirect:'error',priority:'high'});
    finish(success([photo,other]));
    await tick();
    expect((await report).size).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('cancels the selected drawing independently from another critical viewer and ignores late replies',async()=>{
    const blocked=vi.fn((_url:string,_init:RequestInit)=>new Promise<Response>(()=>{}));
    vi.stubGlobal('fetch',blocked);
    const closePhoto=subscribePrivateMedia(()=>{}, {ref:photo,priority:'critical'});
    unsubscribe.push(closePhoto);
    requestPrivateMedia(photo,{priority:'critical',watched:true});
    await tick();
    const close=observe('critical','P-1');
    await tick();
    expect(blocked).toHaveBeenCalledTimes(2);
    const [photoCall,planCall]=blocked.mock.calls;
    close();
    await tick();
    expect(planCall[1].signal?.aborted).toBe(true);
    expect(photoCall[1].signal?.aborted).toBe(false);
    expect(peekPrivateMediaAccess(sheet).status).toBe('idle');
    closePhoto();
    await tick();
    expect(photoCall[1].signal?.aborted).toBe(true);
  });

  it('drops the prediction when the viewer closes during session lookup but keeps a shared read alive', async () => {
    let resume!: (value: typeof session) => void;
    getSession.mockReturnValueOnce(new Promise(resolve => { resume = resolve; }));
    const close = observe('critical', 'P-1');
    await tick();
    const report = resolvePrivateMediaRefs([sheet], { priority: 'background' });
    close();
    resume(session);
    await tick();
    expect((await report).get(sheet)).toBe('https://example.invalid/1111');
    expect(requests).toEqual([{ refs: [sheet], webBatch: true }]);
  });

  it('joins a background batch already sent instead of duplicating its transfer', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    vi.mocked(fetch).mockReturnValueOnce(pending);
    observe('background');
    requestPrivateMedia(photo);
    await tick();
    observe('critical', 'P-1');
    await tick();
    expect(peekPrivateMediaAccess(sheet).status).toBe('resolving');
    finish(success([sheet, photo]));
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(peekPrivateMediaAccess(sheet).status).toBe('ready');
  });

  it('does not publish an old account response after a reset', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const hide = observe('background');
    const close = observe('critical', 'P-1');
    await tick();
    hide();
    close();
    resetPrivateMedia();
    finish(success([sheet]));
    await tick();
    expect(peekPrivateMediaAccess(sheet)).toMatchObject({ status: 'idle', url: '' });
  });

  it('cancels a dismissed picker without retrying its private thumbnails', async () => {
    const blocked=vi.fn((_url:string,options:RequestInit)=>new Promise<Response>(()=>{}));
    vi.stubGlobal('fetch',blocked);
    const close=observe('background');
    const closeOther=subscribePrivateMedia(()=>{}, {ref:other,priority:'background'});
    requestPrivateMedia(other,{priority:'background',watched:true});
    await tick();
    const signal=blocked.mock.calls[0][1].signal!;
    close();
    await tick();
    expect(signal.aborted).toBe(false);
    closeOther();
    await tick();
    expect(signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(25000);
    expect(blocked).toHaveBeenCalledOnce();
    expect(peekPrivateMediaAccess(sheet).status).toBe('idle');
    expect(peekPrivateMediaAccess(other).status).toBe('idle');
  });
  it('preserves a joined report when the picker closes and a later click joins',async()=>{
    let finish!:(response:Response)=>void;
    const pending=new Promise<Response>(resolve=>{finish=resolve;});
    vi.mocked(fetch).mockReturnValueOnce(pending);
    const close=observe('background');
    await tick();
    const request=resolvePrivateMediaRefs([sheet]);
    close();
    await tick();
    observe('critical','P-1');
    await tick();
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(false);
    finish(success([sheet]));
    await tick();
    expect((await request).get(sheet)).toContain('example.invalid');
    expect(fetch).toHaveBeenCalledOnce();
  });
});
