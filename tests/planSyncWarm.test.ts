import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPlanCache, ensurePlanCached, syncPlansForOffline } from '../lib/planCache';

const mock = vi.hoisted(() => {
  const files = new Map<string,string>();
  return {
    files, user: vi.fn(() => 'owner'),
    single: vi.fn(async (ref:string) => ref+'.pdf'),
    read: vi.fn(async (path:string) => files.get(path)),
    write: vi.fn(async (path:string,value:string) => { files.set(path,value); }),
    info: vi.fn(async (path:string) => ({exists:files.has(path),size:1})),
    sign: vi.fn(async (urls:string[]) => Object.fromEntries(urls.map(url => [url, url+'.pdf']))),
    download: vi.fn(async (url:string,uri:string) => {
      files.set(uri,url);
      return {status:200,uri};
    }),
  };
});
vi.mock('react-native', () => ({ Platform:{OS:'ios'} }));
vi.mock('expo-file-system/legacy', () => ({
  documentDirectory:'file://private/', getInfoAsync:mock.info, readAsStringAsync:mock.read,
  writeAsStringAsync:mock.write, makeDirectoryAsync:async()=>{},
  deleteAsync:async(path:string)=>{ for(const k of mock.files.keys()) if(k.startsWith(path)) mock.files.delete(k); },
  downloadAsync:mock.download,
}));
vi.mock('../lib/supabase', () => ({ supabase:{} }));
vi.mock('../lib/media', () => ({
  currentMediaCacheUserId:mock.user, isManagedMediaRef:()=>true,
  resolveMediaRef:mock.single, resolveMediaRefs:mock.sign,
}));
vi.mock('../lib/planDisplay', () => ({resolvePlanCacheScope:async(user:string)=>user}));

beforeEach(() => {
  mock.files.clear();
  mock.user.mockReturnValue('owner');
  vi.clearAllMocks();
});

describe('Automatic mobile offline sync',()=>{
  it('checks one snapshot and performs no signing or LRU writes on 35 warm plans',async()=>{
    const refs = Array.from({length:35},(_,i)=>'plan-'+i);
    const complete = {total:35,available:35,failed:0};
    expect(await syncPlansForOffline(refs)).toEqual(complete);
    expect(mock.sign).toHaveBeenCalledWith(refs,{cacheDisk:false});
    vi.clearAllMocks();
    expect(await syncPlansForOffline([...refs,refs[0],''])).toEqual(complete);
    expect(mock.read).toHaveBeenCalledTimes(1);
    expect(mock.info).toHaveBeenCalledTimes(36);
    expect(mock.write).not.toHaveBeenCalled();
    expect(mock.sign).not.toHaveBeenCalled();
    expect(mock.download).not.toHaveBeenCalled();
  });

  it('repairs missing files, authorizes only misses in order and retries failed transfers',async()=>{
    const a=await ensurePlanCached('a');
    await ensurePlanCached('b');
    mock.files.delete(a.localUri);
    mock.download.mockRejectedValueOnce(Error('offline'));
    const refs=['c','b','a','c'];
    expect(await syncPlansForOffline(refs,{concurrency:1})).toEqual({total:3,available:2,failed:1});
    expect(mock.sign).toHaveBeenCalledWith(['c','a'],{cacheDisk:false});
    expect(await syncPlansForOffline(refs)).toEqual({total:3,available:3,failed:0});
    expect(mock.sign).toHaveBeenLastCalledWith(['c'],{cacheDisk:false});
  });

  it('does not use a previous owner snapshot to authorize a different account',async()=>{
    await ensurePlanCached('a');
    mock.info.mockImplementationOnce(async()=>{
      mock.user.mockReturnValue('other');
      return {exists:true,size:1};
    });
    expect(await syncPlansForOffline(['a','b'])).toEqual({total:2,available:0,failed:2});
    expect(mock.sign).not.toHaveBeenCalled();
  });

  it('stops after invalidation during signing',async()=>{
    mock.sign.mockImplementationOnce(async()=>{
      await clearPlanCache();
      return {a:'a.pdf'};
    });
    expect(await syncPlansForOffline(['a'])).toEqual({total:1,available:0,failed:1});
    expect(mock.download).not.toHaveBeenCalled();
  });

  it('does not turn a single batch failure into 75 per-file retries, and recovers on the next pass',async()=>{
    const refs = Array.from({length:75},(_,i)=>'plan-'+i);
    mock.sign.mockRejectedValueOnce(Error('timeout'));
    expect(await syncPlansForOffline(refs)).toEqual({total:75,available:0,failed:75});
    expect(mock.sign).toHaveBeenCalledTimes(1);
    expect(mock.single).not.toHaveBeenCalled();
    expect(mock.download).not.toHaveBeenCalled();
    await ensurePlanCached(refs[0]);
    expect(mock.single).toHaveBeenCalledTimes(1);
    expect(await syncPlansForOffline(refs,{concurrency:1})).toEqual({total:75,available:75,failed:0});
    expect(mock.sign).toHaveBeenLastCalledWith(refs.slice(1),{cacheDisk:false});
    expect(mock.single).toHaveBeenCalledTimes(1);
  });

  it('does not retry omitted references as individual requests',async()=>{
    mock.sign.mockResolvedValueOnce({allowed:'allowed.pdf'});
    expect(await syncPlansForOffline(['allowed','absent'])).toEqual({total:2,available:1,failed:1});
    expect(mock.download).toHaveBeenCalledTimes(1);
    expect(mock.single).not.toHaveBeenCalled();
  });

  it('respects the 100-ref media limit and never drops the last page',async()=>{
    const refs = Array.from({length:103},(_,i)=>'plan-'+i);
    expect(await syncPlansForOffline(refs,{concurrency:1})).toEqual({total:103,available:103,failed:0});
    expect(mock.sign).toHaveBeenCalledTimes(2);
    expect(mock.sign).toHaveBeenLastCalledWith(refs.slice(100),{cacheDisk:false});
    expect(mock.single).not.toHaveBeenCalled();
  });
});
