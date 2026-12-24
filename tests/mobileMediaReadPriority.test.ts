import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMediaUrlCache, resolveMediaRefs, setMediaCacheUserId } from '../lib/media';
import { startPlanRead } from '../lib/planReadPriority';

const disk = vi.hoisted(() => ({
  download: vi.fn(async (_url:string,uri:string) => ({status:200,uri})),
  owner:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));
vi.mock('react-native', () => ({ Platform:{OS:'android'} }));
vi.mock('expo-file-system/legacy', () => ({
  cacheDirectory:'file://private/', getInfoAsync:async()=>({exists:false}),
  makeDirectoryAsync:async()=>{}, deleteAsync:async()=>{}, downloadAsync:disk.download,
}));
vi.mock('../lib/supabaseRest', () => ({
  getSupabaseAuthenticatedSession:async()=>({userId:disk.owner,accessToken:'token'}),
}));
vi.mock('../lib/clientVersion', () => ({ privateMediaClientHeaders:()=>({}) }));
vi.mock('../lib/apiBase', () => ({ canonicalApiBaseUrl:()=> 'https://test.invalid' }));

const photos=[1,2,3].map(n=>'btmedia://11111111-1111-4111-8111-11111111111'+n);
beforeEach(()=>{
  vi.useFakeTimers();
  setMediaCacheUserId(disk.owner);
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
    const {refs}=JSON.parse(String(init.body)) as {refs:string[]};
    return Response.json({assets:refs.map(ref=>({
      ref, assetId:ref.slice(10), url:'https://test.invalid/'+ref.slice(-1), expiresAt:Date.now()+60_000,
    }))});
  }));
});
afterEach(()=>{
  clearMediaUrlCache();
  setMediaCacheUserId(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('Automatic mobile photo copies during plan reads',()=>{
  it('returns visible images immediately and resumes all copies once after the last reader',async()=>{
    const first=startPlanRead(), last=startPlanRead();
    const urls=await resolveMediaRefs(photos);
    expect(urls[photos[0]]).toBe('https://test.invalid/1');
    await vi.advanceTimersByTimeAsync(1500);
    first();
    await vi.advanceTimersByTimeAsync(1000);
    expect(disk.download).not.toHaveBeenCalled();
    last();
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.download.mock.calls.map(([url])=>url).sort()).toEqual(Object.values(urls).sort());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resumes at the existing five second deadline even if the viewer stalls',async()=>{
    const release=startPlanRead();
    await resolveMediaRefs(photos.slice(0,1));
    await vi.advanceTimersByTimeAsync(4999);
    expect(disk.download).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    release();
    expect(disk.download).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not interrupt a transfer and holds later copies until the reader closes',async()=>{
    let finish!:()=>void;
    disk.download.mockImplementationOnce(async(_url,uri)=>{
      await new Promise<void>(resolve=>{finish=resolve;});
      return {status:200,uri};
    });
    await resolveMediaRefs(photos.slice(0,1));
    await vi.advanceTimersByTimeAsync(1500);
    expect(disk.download).toHaveBeenCalledTimes(1);
    const release=startPlanRead();
    await resolveMediaRefs(photos.slice(1));
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.download).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.download).toHaveBeenCalledTimes(3);
  });

  it.each(['account','clear'])('discards paused copies after %s changes',async reason=>{
    const release=startPlanRead();
    await resolveMediaRefs(photos);
    await vi.advanceTimersByTimeAsync(1500);
    if(reason==='account') setMediaCacheUserId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    else clearMediaUrlCache();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.download).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
