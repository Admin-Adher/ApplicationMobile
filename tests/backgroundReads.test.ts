import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createReadQueue, oneProbe, refreshInBackground } from '../lib/backgroundReads';
import { startPlanRead } from '../lib/planReadPriority';

function gate() {
  let open!:()=>void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}
const live = () => true;

describe('Reads during a mobile plan transfer', () => {
  it('lets current requests finish and limits subsequent independent refreshes to two',async()=>{
    const schedule = createReadQueue();
    const first = gate(), second = gate();
    const launched:number[] = [];
    let active=0, peak=0;
    const jobs=Array.from({length:12},(_,i)=>schedule(async()=>{
      launched.push(i);
      peak=Math.max(peak,++active);
      if (i<2) await first.wait;
      else await second.wait;
      active--;
    },live));
    expect(launched).toEqual([0,1]);
    const release=startPlanRead();
    try {
      first.open();
      await vi.waitFor(()=>expect(active).toBe(0));
      expect(launched).toEqual([0,1]);
    } finally { release(); }
    second.open();
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(launched).toHaveLength(12);
  });

  it('does not chain a later group, run a retired task or starve a follower after rejection',async()=>{
    const wait = gate();
    const schedule = createReadQueue(()=>wait.wait);
    let valid=true;
    const retired=vi.fn(async()=>{});
    const p=schedule(retired,()=>valid);
    valid=false;
    const rejected=expect(schedule(async()=>{throw Error('interrupted');},live)).rejects.toThrow('interrupted');
    const next=vi.fn(async()=>{});
    const more=schedule(next,live);
    wait.open();
    await Promise.all([p,rejected,more]);
    expect(retired).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('shares a single probe per observation and retries after a failure',async()=>{
    const check=vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(Error('down')).mockResolvedValue(true);
    const probe=oneProbe(check);
    expect(await Promise.all([probe(),probe(),probe()])).toEqual([false,false,false]);
    expect(check).toHaveBeenCalledTimes(1);
    await expect(probe()).rejects.toThrow('down');
    expect(await probe()).toBe(true);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('joins overlapping refreshes, does not reuse finished results and drops an old account',async()=>{
    const client=new QueryClient({defaultOptions:{queries:{gcTime:Infinity,retry:false}}});
    const queryKey=['plans'];
    const read=vi.fn(async()=>1);
    function subscribe(){
      return new QueryObserver(client,{queryKey,queryFn:read,initialData:0,staleTime:Infinity}).subscribe(()=>{});
    }
    const leave=subscribe();
    const release=startPlanRead();
    const first=refreshInBackground(client,{},live);
    const second=refreshInBackground(client,{},live);
    expect(read).not.toHaveBeenCalled();
    release();
    await Promise.all([first,second]);
    expect(read).toHaveBeenCalledTimes(1);
    await refreshInBackground(client,{},live);
    expect(read).toHaveBeenCalledTimes(2);
    const finish=startPlanRead();
    const last=refreshInBackground(client,{},live);
    leave(); client.clear();
    const leaveNew=subscribe();
    finish();
    await last;
    expect(read).toHaveBeenCalledTimes(2);
    leaveNew();client.clear();
  });
});
