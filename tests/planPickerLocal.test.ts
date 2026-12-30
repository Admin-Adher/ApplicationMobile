import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensurePlanCached, getPlanUriForDisplay, peekPickerPlan } from '../lib/planCache';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const ref = 'btmedia://33333333-3333-4333-8333-333333333333';
const m = vi.hoisted(() => {
  const files = new Map<string,string>();
  return {
    files, user: vi.fn<() => string | null>(),
    session: vi.fn(), sign: vi.fn(async () => 'https://test.invalid/page.pdf'),
    read: vi.fn(async (path: string) => files.get(path)),
    write: vi.fn(async (path: string, value: string) => { files.set(path,value); }),
    info: vi.fn(async (path: string) => ({exists: files.has(path), size: 1, isDirectory: false})),
    download: vi.fn(async (url: string, uri: string) => {
      files.set(uri,url);
      return { status: 200, uri };
    }),
  };
});
vi.mock('react-native', () => ({ Platform: { OS:'android' } }));
vi.mock('expo-file-system/legacy', () => ({
  documentDirectory:'file:///private/', getInfoAsync:m.info, readAsStringAsync:m.read,
  writeAsStringAsync:m.write, makeDirectoryAsync:async()=>{}, deleteAsync:async()=>{}, downloadAsync:m.download,
}));
vi.mock('../lib/supabase', () => ({ supabase: { auth: { getSession: m.session } } }));
vi.mock('../lib/media', () => ({
  currentMediaCacheUserId:m.user, isManagedMediaRef:()=>true, resolveMediaRef:m.sign, resolveMediaRefs:m.sign,
}));

beforeEach(() => {
  m.files.clear();
  m.user.mockReturnValue(owner);
  vi.clearAllMocks();
});

function noSideEffects() {
  expect(m.session).not.toHaveBeenCalled();
  expect(m.sign).not.toHaveBeenCalled();
  expect(m.download).not.toHaveBeenCalled();
  expect(m.write).not.toHaveBeenCalled();
}

describe('Native plan picker thumbnails', () => {
  it('scans 75 cold rows without authorization calls and still resolves the selected PDF', async () => {
    for (let i=0;i<75;i++) expect(await peekPickerPlan('https://test.invalid/'+i+'.pdf',owner)).toBeNull();
    expect(await peekPickerPlan(ref,owner)).toBeNull();
    noSideEffects();
    expect(await getPlanUriForDisplay(ref)).toEqual({uri:'https://test.invalid/page.pdf',fromCache:false});
    expect(m.sign).toHaveBeenCalledTimes(1);
  });

  it('renders only the private local file without LRU writes or a missing-file retry', async () => {
    const { localUri } = await ensurePlanCached(ref);
    vi.clearAllMocks();
    expect(await peekPickerPlan(ref,owner)).toBe(localUri);
    m.files.delete(localUri);
    expect(await peekPickerPlan(ref,owner)).toBeNull();
    noSideEffects();
  });

  it('refuses absent, different and switched owners even if a private file exists', async () => {
    await ensurePlanCached(ref);
    vi.clearAllMocks();
    expect(await peekPickerPlan(ref,other)).toBeNull();
    m.user.mockReturnValue(null);
    expect(await peekPickerPlan(ref,owner)).toBeNull();
    expect(m.info).not.toHaveBeenCalled();
    m.user.mockReturnValue(owner);
    m.info.mockImplementationOnce(async () => {
      m.user.mockReturnValue(other);
      return {exists:true,size:1,isDirectory:false};
    });
    expect(await peekPickerPlan(ref,owner)).toBeNull();
    noSideEffects();
  });

  it('rejects traversals and a changed manifest reference before opening any candidate', async () => {
    await ensurePlanCached(ref);
    const path = [...m.files.keys()].find(p => p.endsWith('.manifest.json'))!;
    const original = JSON.parse(m.files.get(path)!);
    const key = Object.keys(original.entries)[0];
    vi.clearAllMocks();
    for (const change of [{filename:'../other.pdf'}, {filename:'https://test.invalid/other.pdf'}, {url:'changed'}]) {
      const entries = { [key]: {...original.entries[key],...change} };
      m.files.set(path, JSON.stringify({version:2, entries}));
      expect(await peekPickerPlan(ref,owner)).toBeNull();
    }
    expect(m.info.mock.calls.every(([p]) => p===path)).toBe(true);
    noSideEffects();
  });

  it('keeps the normal plan URI out of the native hidden viewer', () => {
    const source=readFileSync(resolve(import.meta.dirname,'../components/plans/PlanNavigation.tsx'),'utf8');
    expect(source).toContain('peekPickerPlan(plan.uri!, owner)');
    expect(source).toContain("const source = Platform.OS === 'web' ? plan.uri : local");
    expect(source).toContain('planUri={source}');
    expect(source).not.toContain('planUri={plan.uri');
    expect(source).toContain('onPress={() => choose(plan, wholeSite)}');
  });
});
