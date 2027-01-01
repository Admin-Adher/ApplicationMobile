import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {ModelPair} from '../vercel-app/lib/private-volume-reader';
import {publishedAt,watchPrivateView} from '../vercel-app/app/lecture-3d/private-view-refresh';

function models(edition:string):ModelPair{
  const model=(id:string)=>({id,label:id+' '+edition,width:320,height:240,pins:[],rooms:[]});
  return {version:1,edition,levels:[model('first'),model('second')]};
}

function fixture(){
  const page=Object.assign(new EventTarget(),{hidden:false});
  const visible=(flag:boolean)=>{
    page.hidden=!flag;
    page.dispatchEvent(new Event('visibilitychange'));
  };
  const abort=new AbortController();
  const show=vi.fn(),failed=vi.fn();
  const verify=vi.fn<()=>Promise<ModelPair|undefined>>().mockResolvedValue(undefined);
  const select=watchPrivateView({pair:models('initial'),verify},abort.signal,show,failed,page);
  return {abort,visible,show,verify,select,failed};
}

describe('Private viewer publication refresh',()=>{
  beforeEach(()=>{vi.useFakeTimers();});
  afterEach(()=>{vi.useRealTimers();});

  it('updates both models together and leaves an unchanged scene mounted',async()=>{
    const f=fixture();
    expect(f.show).toHaveBeenCalledExactlyOnceWith({pair:models('initial'),index:0,updated:false});
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.verify).not.toHaveBeenCalled();
    const next=models('new');
    f.verify.mockResolvedValueOnce(next);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.show).toHaveBeenLastCalledWith({pair:next,index:0,updated:true});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.verify).toHaveBeenCalledTimes(2);
    expect(f.show).toHaveBeenCalledTimes(2);
    f.abort.abort();
  });

  it('resumes immediately when visible, preserving the selected building and order',async()=>{
    const f=fixture();
    f.select(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.show).toHaveBeenLastCalledWith({pair:models('initial'),index:1,updated:false});
    f.visible(false);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(f.verify).toHaveBeenCalledOnce();
    const next=models('fresh');
    next.levels.reverse();
    f.verify.mockResolvedValueOnce(next);
    f.visible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.show).toHaveBeenLastCalledWith({pair:models('fresh'),index:1,updated:true});
    expect(f.verify).toHaveBeenCalledTimes(2);
    f.abort.abort();
  });

  it('rechecks after an in-flight poll before switching and never shows a superseded model',async()=>{
    const f=fixture();
    let finish!:(value:ModelPair)=>void;
    f.verify.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
      .mockResolvedValueOnce(models('latest'));
    await vi.advanceTimersByTimeAsync(30_000);
    f.select(1);
    f.visible(false);
    f.visible(true);
    expect(f.verify).toHaveBeenCalledOnce();
    finish(models('stale'));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.verify).toHaveBeenCalledTimes(2);
    expect(f.show).toHaveBeenCalledTimes(2);
    expect(f.show).toHaveBeenLastCalledWith({pair:models('latest'),index:1,updated:true});
    f.abort.abort();
  });

  it('does not drop an update when a queued check finds the same edition',async()=>{
    const f=fixture();
    f.verify.mockResolvedValueOnce(models('ready'));
    f.visible(true);
    f.select(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.verify).toHaveBeenCalledTimes(2);
    expect(f.show).toHaveBeenLastCalledWith({pair:models('ready'),index:1,updated:true});
    f.abort.abort();
  });

  it('stops on revocation during a queued switch without exposing either response',async()=>{
    const f=fixture();
    f.verify.mockResolvedValueOnce(models('late')).mockRejectedValueOnce(Error('DENIED'));
    f.visible(true);
    f.select(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.failed).toHaveBeenCalledExactlyOnceWith(Error('DENIED'));
    f.visible(true);
    f.select(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.verify).toHaveBeenCalledTimes(2);
    expect(f.show).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a late result after lock, even with a pending switch',async()=>{
    const f=fixture();
    f.verify.mockResolvedValueOnce(models('discard'));
    f.visible(true);
    f.select(1);
    f.abort.abort();
    f.visible(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.verify).toHaveBeenCalledOnce();
    expect(f.failed).not.toHaveBeenCalled();
    expect(f.show).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses a different model identity',async()=>{
    const f=fixture();
    const changed=models('bad');
    changed.levels[1].id='unrelated';
    f.verify.mockResolvedValueOnce(changed);
    f.select(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.failed).toHaveBeenCalledExactlyOnceWith(Error('INVALID'));
    expect(f.show).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['fr','en','es'] as const)('shows a local timestamp and preserves date-only editions (%s)',lang=>{
    const date='2026-03-15T13:12:53.004Z';
    expect(publishedAt(date,lang)).toContain('2026');
    expect(publishedAt(date,lang)).toContain(':53');
    expect(publishedAt('15.03.2026',lang)).toBe('15.03.2026');
  });
});
