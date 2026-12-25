import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginPlanChoice, startPlanRead, pendingPlanRead } from '../lib/planReadPriority';
import { syncPlansForOffline } from '../lib/planCache';

const stubs = vi.hoisted(() => ({
  user: vi.fn(() => 'owner'),
  // A successful batch supplies a URL for each scheduled transfer. An
  // omitted URL is a failed authorization and must not reach downloadAsync.
  resolve: vi.fn(async (refs:string[]) => Object.fromEntries(
    refs.map(ref => [ref,'https://files.invalid/' + ref + '.pdf']),
  )),
  download: vi.fn(async () => { throw Error('unavailable'); }),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system/legacy', () => ({
  documentDirectory:'file://private/', getInfoAsync: async () => ({exists:false}), makeDirectoryAsync:async()=>{},
  deleteAsync:async()=>{}, downloadAsync: stubs.download,
}));
vi.mock('../lib/supabase', () => ({ supabase: {} }));
vi.mock('../lib/media', () => ({
  currentMediaCacheUserId:stubs.user, isManagedMediaRef:()=>true,
  resolveMediaRef:async (ref:string) => ref, resolveMediaRefs:stubs.resolve,
}));
vi.mock('../lib/planDisplay', () => ({resolvePlanCacheScope:async (user:string) => user}));

afterEach(() => {
  vi.useRealTimers();
  stubs.user.mockReturnValue('owner');
  vi.clearAllMocks();
});

describe('Mobile preview and offline plan sync', () => {
  it('does not turn a missing authorization into an individual transfer', async () => {
    stubs.resolve.mockResolvedValueOnce({});
    expect(await syncPlansForOffline(['a'])).toEqual({total:1,available:0,failed:1});
    expect(stubs.download).not.toHaveBeenCalled();
  });

  it('lets overlapping readers finish before the background batch can request links', async () => {
    vi.useFakeTimers();
    const first=startPlanRead(), last=startPlanRead();
    const batch=syncPlansForOffline(['a']);
    first();
    first();
    await vi.advanceTimersByTimeAsync(1000);
    expect(stubs.resolve).not.toHaveBeenCalled();
    last();
    await batch;
    expect(stubs.resolve).toHaveBeenCalledTimes(1);
    expect(stubs.download).toHaveBeenCalledTimes(1);
    expect(pendingPlanRead()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resumes within five seconds and ignores a late completion from the previous group', async () => {
    vi.useFakeTimers();
    const late=startPlanRead();
    const batch=syncPlansForOffline(['a']);
    await vi.advanceTimersByTimeAsync(4999);
    expect(stubs.resolve).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await batch;
    expect(stubs.download).toHaveBeenCalledTimes(1);
    const next=startPlanRead();
    late();
    expect(pendingPlanRead()).toBeDefined();
    next();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not cancel active transfers and skips queued downloads on account change', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    stubs.download.mockImplementationOnce(async () => {
      release=startPlanRead();
      throw Error('unavailable');
    });
    const batch=syncPlansForOffline(['a','b','c'],{concurrency:1});
    await vi.advanceTimersByTimeAsync(20);
    expect(stubs.download).toHaveBeenCalledTimes(1);
    stubs.user.mockReturnValue('different');
    release();
    expect(await batch).toEqual({total:3,available:0,failed:3});
    expect(stubs.download).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never signs a waiting batch for the next account', async () => {
    vi.useFakeTimers();
    const release=startPlanRead();
    const batch=syncPlansForOffline(['a','b']);
    await vi.advanceTimersByTimeAsync(20);
    stubs.user.mockReturnValue('different');
    release();
    expect(await batch).toEqual({total:2,available:0,failed:2});
    expect(stubs.resolve).not.toHaveBeenCalled();
    expect(stubs.download).not.toHaveBeenCalled();
  });
});

it('does not spend the real transfer budget in the comparison picker', async () => {
  vi.useFakeTimers();
  const close=beginPlanChoice();
  const waiting=pendingPlanRead();
  await vi.advanceTimersByTimeAsync(1700);
  const a=startPlanRead();
  await vi.advanceTimersByTimeAsync(4999);
  expect(pendingPlanRead()).toBe(waiting);
  const b=startPlanRead();
  await vi.advanceTimersByTimeAsync(1);
  expect(pendingPlanRead()).toBeUndefined();
  b();a();close();
  expect(vi.getTimerCount()).toBe(0);
});

it('reserves a bounded comparison handoff and leaves the real read in charge', async () => {
  vi.useFakeTimers();
  const cancel = beginPlanChoice();
  cancel();
  expect(pendingPlanRead()).toBeUndefined();
  const close = beginPlanChoice();
  const first = pendingPlanRead();
  expect(first).toBeDefined();
  await vi.advanceTimersByTimeAsync(1400);
  const loaded = startPlanRead();
  await vi.advanceTimersByTimeAsync(550);
  expect(pendingPlanRead()).toBe(first);
  loaded();
  close();
  expect(pendingPlanRead()).toBeUndefined();
  beginPlanChoice();
  await vi.advanceTimersByTimeAsync(1800);
  expect(pendingPlanRead()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
