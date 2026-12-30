import {it,expect,vi} from 'vitest';
import {createListPool,listKind} from '../lib/mobileListReads';

it('limits only mobile collection GETs',()=>{
  const base='https://unit.invalid', path=base+'/rest/v1/';
  for (const method of ['POST','PATCH','DELETE','HEAD']) expect(listKind(path+'reserves',method,base)).toBeUndefined();
  for (const url of [path+'rpc/plan_open_visible',path+'reserves?id=eq.42',base+'/auth/v1/user',
    base+'/storage/v1/object',base+'/api/copilot/file','https://other.invalid/rest/v1/plans']) {
    expect(listKind(url,'GET',base)).toBeUndefined();
  }
  expect(listKind(path+'site_plans?select=*','GET',base)).toBe('core');
  expect(listKind(path+'photos?limit=1','GET',base)).toBe('other');
});

it('bounds concurrent work, gives essential lists priority and drops aborted waiters', async()=>{
  const schedule=createListPool();
  const calls:string[]=[];
  let release!:()=>void;
  const gate=new Promise<void>(r=>{release=r;});
  let active=0,peak=0;
  function read(tag:string) {
    return schedule(tag==='urgent'?'core':'other',undefined,async()=>{
      calls.push(tag); active++; peak=Math.max(peak,active); await gate; active--;return tag;
    });
  }
  const abort=new AbortController(), skipped=vi.fn(async()=>1);
  const items=[read('one'),read('two'),read('three'),read('urgent')];
  const waiting=schedule('other',abort.signal,skipped);
  abort.abort();
  await expect(waiting).rejects.toMatchObject({name:'AbortError'});
  expect(calls).toEqual(['one','two']);
  release();
  expect(await Promise.all(items)).toEqual(['one','two','three','urgent']);
  expect(calls).toEqual(['one','two','urgent','three']);
  expect(peak).toBe(2);
  expect(skipped).not.toHaveBeenCalled();
});

it('releases the slot on throw and does not starve older secondary reads',async()=>{
  const schedule=createListPool();
  const order:number[]=[];
  const jobs=Array.from({length:7},(_,i)=>schedule(i===6?'other':'core',undefined,async()=>{
    order.push(i);
    if(i===1)throw Error('offline');
  }));
  const result=await Promise.allSettled(jobs);
  expect(result[1].status).toBe('rejected');
  expect(order.indexOf(6)).toBe(3);
});

it('keeps one sync read active and immediately restores the second slot on close',async()=>{
  let end!:()=>void, finish!:()=>void;
  let reader:Promise<void>|undefined=new Promise<void>(r=>{end=r;});
  const hold=new Promise<void>(r=>{finish=r;});
  const run=createListPool(()=>reader);
  const order:string[]=[];
  const one=run('other',undefined,async()=>{order.push('one');await hold;});
  const two=run('core',undefined,async()=>{order.push('two');});
  await Promise.resolve();
  expect(order).toEqual(['one']);
  reader=undefined;
  end();
  await two;
  expect(order).toEqual(['one','two']);
  finish();
  await one;
});
