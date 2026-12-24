import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPageCache, pageKey, usableRaster } from '../lib/copilot/plan-page-cache';
import type { Input } from '../lib/copilot/contracts';

const input: Input = {task:'plan',projectId:'site',planId:'file',lang:'fr'};
const key = (part:Partial<Input>={},user='owner',asset='asset',version:unknown='first',page=1) =>
  pageKey(user,{...input,...part},asset,version,page);
const image='data:image/jpeg;base64,/9j/AAAA';
const sample={images:[image],pageCount:2,pages:[{page:1,text:'A'}],
  analysis:{width:10,height:20,lines:[],features:[]}};
afterEach(()=>{ vi.useRealTimers(); });

describe('Short-lived derived page cache',()=>{
  it('does not store legacy URLs, unbound selections or non-plan documents',()=>{
    for (const k of [key({planId:undefined}),key({task:'search'}),key({},''),key({},'x',''),
      key({},'x','a',null),key({},'x','a',false),key({},'x','a','',2)]) expect(k).toBeUndefined();
  });
  it('isolates users, projects, plans, pages, languages and revisions',()=>{
    vi.useFakeTimers();
    const cache=createPageCache();
    cache.put(key(),1,{...sample,...{planPins:[{number:42}],url:'sensitive',catalog:{},question:'private'}});
    expect(cache.get(key())).toEqual(sample);
    for(const k of [key({projectId:'elsewhere'}),key({planId:'different'}),key({lang:'en'}),key({},'someone'),
      key({},'owner','replacement'),key({},'owner','asset','new'),key({},'owner','asset','first',2)]){
      expect(cache.get(k)).toBeUndefined();
    }
    vi.advanceTimersByTime(120_000);
    expect(cache.get(key())).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('bounds retention and clears all timers on access loss',()=>{
    vi.useFakeTimers();
    const cache=createPageCache();
    for(const user of ['one','two','three']) cache.put(key({},user),1,sample);
    expect(cache.get(key({},'one'))).toBeUndefined();
    expect(cache.get(key({},'two'))).toEqual(sample);
    expect(vi.getTimerCount()).toBe(2);
    cache.clear();
    expect(cache.get(key({},'three'))).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('retains the recently compared reference without extending the expiry',()=>{
    vi.useFakeTimers();
    const cache=createPageCache(4);
    for (const id of ['ref','a','b','c']) cache.put(key({planId:id}),1,sample);
    vi.advanceTimersByTime(90_000);
    expect(cache.get(key({planId:'ref'}))).toEqual(sample);
    cache.put(key({planId:'d'}),1,sample);
    expect(cache.get(key({planId:'a'}))).toBeUndefined();
    expect(cache.get(key({planId:'ref'}))).toEqual(sample);
    expect(vi.getTimerCount()).toBe(4);
    vi.advanceTimersByTime(30_000);
    expect(cache.get(key({planId:'ref'}))).toBeUndefined();
    expect(cache.get(key({planId:'d'}))).toEqual(sample);
    cache.clear();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('skips redundant background work without ever authorizing a stale selection',()=>{
    vi.useFakeTimers();
    const cache=createPageCache();
    cache.put(key(),1,sample);
    expect(cache.hasSelection('owner',input,1)).toBe(true);
    expect(cache.hasSelection('other',input,1)).toBe(false);
    expect(cache.hasSelection('owner',{...input,projectId:'other'},1)).toBe(false);
    expect(cache.hasSelection('owner',{...input,planId:'other'},1)).toBe(false);
    expect(cache.hasSelection('owner',{...input,lang:'es'},1)).toBe(false);
    expect(cache.hasSelection('owner',input,2)).toBe(false);
    expect(cache.get(key({},'owner','asset','changed'))).toBeUndefined();
    vi.advanceTimersByTime(120_000);
    expect(cache.hasSelection('owner',input,1)).toBe(false);
  });
  it('never promotes an interim frame, foreign text or an oversized raster',()=>{
    const cache=createPageCache();
    cache.put(key(),1,{...sample,analysis:undefined});
    cache.put(key(),1,{...sample,pages:[{page:2,text:'B'}]});
    expect(cache.get(key())).toBeUndefined();
    expect(usableRaster(image,1,1)).toBe(true);
    for(const value of [null,{},'https://example.invalid/',image+'X'.repeat(1_400_000)])
      expect(usableRaster(value,1,1)).toBe(false);
    for (const [page,count] of [[1,0],[0,2],[3,2],[1,10000],[1.1,2]])
      expect(usableRaster(image,page,count)).toBe(false);
  });
});