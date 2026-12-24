import { describe, expect, it, vi } from 'vitest';
import { initialReviews, withInitialReviews } from '../lib/copilot/plan-initial-reviews';
import type { MemoryRequest, PlanScope } from '../lib/copilot/plan-intelligence';

const page:PlanScope = {projectId:'site',planId:'plan',assetId:'current',page:2,lang:'fr'};
const scope = {...page, pinLinks:true, roomExamples:true} as const;
const memory = {version:4,revisions:[],metersPerWidth:18};
const response = {...page,owner:'user',memory};
const request = () => vi.fn<MemoryRequest>(async () => ({version:5,revisions:[]}));
const signal = new AbortController().signal;

describe('Initial plan reviews', () => {
  it('serves exactly the first complete view, never persisting or serializing corrections', async () => {
    const load=request(), seed=initialReviews('user',page,response);
    const read=withInitialReviews('user',seed,load);
    expect(JSON.stringify({seed})).toBe('{}');
    expect(await read(scope,signal)).toEqual(memory);
    expect(load).not.toHaveBeenCalled();
    expect((await read(scope,signal)).version).toBe(5);
    expect((await withInitialReviews('user',seed,load)(scope,signal)).version).toBe(5);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('ignores a missing, invalid, stale or unrelated response', () => {
    const load=request();
    for (const data of [undefined, null, {}, {...response,owner:'other'}, {...response,projectId:'other'},
      {...response,planId:'other'}, {...response,assetId:'previous'}, {...response,page:1},
      {...response,lang:'es'}, {...response,memory:{version:0}}, {...response,memory:{version:-1,revisions:[]}},
      {...response,memory:{version:0,revisions:[null]}}, {...response,memory:{...memory,examples:[null]}}]) {
      expect(withInitialReviews('user',initialReviews('user',page,data),load)).toBe(load);
    }
  });

  it('rechecks all scope fields, requested capabilities and account when consuming', async () => {
    for (const other of [{...scope,assetId:'previous'}, {...scope,planId:'other'}, {...scope,projectId:'other'},
      {...scope,page:1}, {...scope,lang:'en' as const}, {...scope,roomExamples:undefined}, {...scope,pinLinks:undefined}]) {
      const load=request();
      const read=withInitialReviews('user',initialReviews('user',page,response),load);
      expect((await read(other,signal)).version).toBe(5);
      expect((await read(scope,signal)).version).toBe(5);
    }
    const switched=withInitialReviews('other',initialReviews('user',page,response),request());
    expect((await switched(scope,signal)).version).toBe(5);
  });

  it('passes every write through and discards a snapshot on cancellation', async () => {
    const load=request();
    const update=withInitialReviews('user',initialReviews('user',page,response),load);
    const change={version:4,review:{action:'undo',feature:{id:'undo',kind:'label',label:'undo',x:1,y:2}}} as const;
    expect((await update(scope,signal,change)).version).toBe(5);
    expect(load).toHaveBeenCalledWith(scope,signal,change);
    expect((await update(scope,signal)).version).toBe(5);
    const stopped=withInitialReviews('user',initialReviews('user',page,response),load);
    const controller=new AbortController();
    controller.abort();
    await expect(stopped(scope,controller.signal)).rejects.toThrow('NETWORK');
    expect(load).toHaveBeenCalledTimes(2);
    expect((await stopped(scope,signal)).version).toBe(5);
  });
});
