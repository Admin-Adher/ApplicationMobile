import {afterEach,expect,it,vi} from 'vitest';
import {sheetLifetime,sheetVisibility} from '../vercel-app/app/web/plan-reserve-workspace/volume-lifetime';

afterEach(()=>vi.useRealTimers());
it('keeps refreshing the same visible sheet beyond two original deadlines',async()=>{
  vi.useFakeTimers();
  const control=new AbortController(),publish=vi.fn(),fail=vi.fn();
  const verify=vi.fn(async()=>publish);
  sheetLifetime(control.signal,verify,fail);
  await vi.advanceTimersByTimeAsync(370000);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(fail).not.toHaveBeenCalled();
  control.abort();
  expect(vi.getTimerCount()).toBe(0);
});
it('does not renew after a denial',async()=>{
  vi.useFakeTimers();
  const fail=vi.fn(),check=vi.fn(async()=>{throw Error('FORBIDDEN');});
  sheetLifetime(new AbortController().signal,check,fail);
  await vi.advanceTimersByTimeAsync(390000);
  expect(check).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledWith(expect.objectContaining({message:'FORBIDDEN'}));
});
it.each([true,false])('discards late replies after cancellation or expiry %s',async cancel=>{
  vi.useFakeTimers();
  const control=new AbortController(),publish=vi.fn(),fail=vi.fn();
  let resolve!:(f:()=>void)=>void;
  sheetLifetime(control.signal,()=>new Promise(r=>{resolve=r;}),fail);
  await vi.advanceTimersByTimeAsync(150000);
  if(cancel)control.abort();
  await vi.advanceTimersByTimeAsync(30000);
  resolve(publish);await Promise.resolve();
  expect(fail).toHaveBeenCalledTimes(cancel?0:1);
  expect(publish).not.toHaveBeenCalled();
});
it('revokes on hide, then reopens once, never after sign out',()=>{
  const pause=vi.fn(),resume=vi.fn();
  const first=sheetVisibility(pause,resume);
  first.show();first.hide();first.hide();
  expect(pause).toHaveBeenCalledOnce();
  expect(resume).not.toHaveBeenCalled();
  first.show();first.show();
  expect(resume).toHaveBeenCalledOnce();
  const other=sheetVisibility(pause,resume);
  other.hide();other.close();other.show();
  expect(resume).toHaveBeenCalledOnce();
});
