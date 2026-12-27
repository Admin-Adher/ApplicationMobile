import { it,expect,vi } from 'vitest';
vi.mock('../lib/planReadPriority',()=>({pendingPlanRead:()=>undefined}));
import { createListPool, listKind, queueOpaqueList } from '../lib/mobileListReads';

it('applies backpressure to opaque list credentials without classifying a public token or a mutation as a user read',()=>{
  const header='Bearer '+'a'.repeat(64),base='https://app.invalid';
  expect(queueOpaqueList(header,'public')).toBe(true);
  for(const key of [null,'','Basic '+header,header+' another',header+'.abc.def',header.slice(0,22)])
    expect(queueOpaqueList(key,'public')).toBe(false);
  expect(queueOpaqueList(header,header.slice(7))).toBe(false);
  expect(queueOpaqueList(header)).toBe(false);
  expect(listKind(base+'/rest/v1/chantiers','GET',base,true)).toBe('core');
  for(const method of ['PATCH','DELETE','POST','PUT'])
    expect(listKind(base+'/rest/v1/chantiers',method,base,true)).toBeUndefined();
  expect(listKind(base+'/auth/v1/user','GET',base,true)).toBeUndefined();
});

it('limits a cold start burst to one authenticated list and keeps request ownership separate',async()=>{
  const schedule=createListPool(()=>undefined,true);
  let peak=0,busy=0;
  const calls=Array.from({length:20},(_,i)=>'Bearer '+String(i).padStart(64,'a'));
  const jobs=calls.map(credential=>{
    if(!queueOpaqueList(credential,'public'))throw Error('Missing scheduling');
    return schedule('other',undefined,async()=>{
      peak=Math.max(peak,++busy);
      await Promise.resolve();
      busy--;
      return credential;
    });
  });
  expect(await Promise.all(jobs)).toEqual(calls);
  expect(peak).toBe(1);
});
