import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuthScopedLoadGuard } from '../vercel-app/lib/auth-load-guard';
import { createWorkspaceReadQueue, publishWhenCurrent } from '../vercel-app/lib/progressive-workspace-load';
import { beginPlanStartup, warmRestoredReader } from '../vercel-app/app/web/plan-reserve-workspace/plan-startup';
import { locationKey, readerCodeHint, readView, saveView } from '../vercel-app/app/web/workspace-location';

const target={tab:'plans',projectId:'project',planId:'drawing'};
const projects=[{id:'project'}];
const drawings=[{id:'drawing',chantier_id:'project',revision_number:4}];
const profile={id:'owner',organization_id:'org',role:'conducteur'};
const key=locationKey(profile.id,profile)!;
const delay=<T>(ms:number,value:T)=>new Promise<T>(resolve=>setTimeout(()=>resolve(value),ms));
function session(){
  const guard=createAuthScopedLoadGuard();
  guard.setAuthenticatedUser(profile.id);
  return {guard,lease:guard.begin(profile.id)};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

describe('Profile-scoped web startup on cold navigation',()=>{
  it.each([[100,240],[240,100]])('overlaps disk and both live lists (%i and %i ms) without reissuing either',async(a,b)=>{
    vi.useFakeTimers();
    const {lease}=session();
    const read=vi.fn((table:string)=>table==='site_plans'?delay(a,drawings):delay(b,projects));
    const disk=delay(500,'late');
    const start=beginPlanStartup(target,lease,read)!;
    const commit=vi.fn();
    const fail=vi.fn();
    const done=start.firstSnapshot(disk).then(async cached=>{
      expect(cached).toBeNull();
      const queue=createWorkspaceReadQueue(()=>10,4,false,true);
      const consume=(table:'site_plans'|'chantiers')=>queue.run(table,()=>start.rows(table,fail));
      return publishWhenCurrent(Promise.all([consume('chantiers'),consume('site_plans')]),lease,commit);
    });
    expect(read.mock.calls.map(([table])=>table)).toEqual(['chantiers','site_plans']);
    await vi.advanceTimersByTimeAsync(239);
    expect(commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(commit).toHaveBeenCalledExactlyOnceWith([projects,drawings]);
    await vi.runAllTimersAsync();
    await done;
    expect(read).toHaveBeenCalledTimes(2);
    expect(fail).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('discards a late snapshot after the viewer has live data and the user has switched drawings',async()=>{
    vi.useFakeTimers();
    const {lease}=session();
    const live=[...drawings,{id:'other',chantier_id:'project',revision_number:1}];
    const start=beginPlanStartup(target,lease,table=>delay(120,table==='site_plans'?live:projects))!;
    const prior={selected:'old',sheets:[{...drawings[0],revision_number:1}]};
    let state:typeof prior={selected:'',sheets:[]};
    const fail=vi.fn();
    const pending=start.firstSnapshot(delay(490,prior)).then(async cached=>{
      if(cached)state=cached;
      const rows=await start.rows('site_plans',fail);
      if(rows===live)state={selected:target.planId,sheets:live};
    });
    await vi.advanceTimersByTimeAsync(120);
    await pending;
    expect(state.selected).toBe('drawing');
    state.selected='other';
    await vi.runAllTimersAsync();
    expect(state).toEqual({selected:'other',sheets:live});
    expect(fail).not.toHaveBeenCalled();
  });

  it.each([null,'cached'])('keeps an early disk response (%s), and requires current rows even on a hit',async value=>{
    vi.useFakeTimers();
    const {lease}=session();
    const read=vi.fn((table:string)=>table==='site_plans'?delay(200,drawings):delay(300,projects));
    const start=beginPlanStartup(target,lease,read)!;
    expect(await start.firstSnapshot(Promise.resolve(value))).toBe(value);
    const ready=vi.fn();
    const fail=vi.fn();
    const pending=Promise.all([start.rows('chantiers',fail),start.rows('site_plans',fail)]).then(ready);
    await vi.advanceTimersByTimeAsync(299);
    expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(ready).toHaveBeenCalledExactlyOnceWith([projects,drawings]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(fail).not.toHaveBeenCalled();
  });

  it.each(['logout','switch','refresh','deadline'])('drops both lists and disk after %s',async cause=>{
    vi.useFakeTimers();
    const {guard,lease}=session();
    const start=beginPlanStartup(target,lease,(table)=>table==='site_plans'?delay(140,drawings):delay(20,projects))!;
    const disk=start.firstSnapshot(delay(110,'former workspace'));
    await vi.advanceTimersByTimeAsync(60);
    if(cause==='deadline')lease.cancel();
    else if(cause==='refresh')guard.begin(profile.id);
    else guard.setAuthenticatedUser(cause==='logout'?null:'someone-else');
    const error=vi.fn();
    const next=Promise.all([start.rows('chantiers',error),start.rows('site_plans',error)]);
    await vi.runAllTimersAsync();
    expect(lease.signal.aborted).toBe(true);
    expect(await disk).toBeNull();
    expect(await next).toEqual([[],[]]);
    expect(error).toHaveBeenCalledTimes(cause==='deadline'?2:0);
  });

  it.each(['denied','rejected','deleted','replaced','other-project','empty'])('does not trust an unavailable target (%s)',async mode=>{
    vi.useFakeTimers();
    const {lease}=session();
    const read=vi.fn(async(table:string,fail:()=>void)=>{
      if(table==='chantiers')return projects;
      if(mode==='denied')fail();
      if(mode==='rejected')throw new Error('denied');
      if(mode==='deleted')return [{...drawings[0],file_deleted_at:'today'}];
      if(mode==='replaced')return [{...drawings[0],is_latest_revision:false}];
      if(mode==='other-project')return [{...drawings[0],chantier_id:'different'}];
      return mode==='empty'?[]:drawings;
    });
    const start=beginPlanStartup(target,lease,read)!;
    const disk=start.firstSnapshot(delay(250,'unchanged fallback'));
    await vi.advanceTimersByTimeAsync(250);
    expect(await disk).toBe('unchanged fallback');
    const fail=vi.fn();
    const rows=await start.rows('site_plans',fail);
    if(mode==='denied'||mode==='rejected'){
      expect(rows).toEqual([]);
      expect(fail).toHaveBeenCalledExactlyOnceWith('site_plans');
    }else expect(fail).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does nothing on the homepage, an explicit link, no selection, or an expired lease',()=>{
    const {lease}=session();
    const read=vi.fn(async()=>[]);
    for(const saved of [null,{...target,tab:'dashboard'},{...target,tab:'plans',planId:null}]){
      expect(beginPlanStartup(saved,lease,read)).toBeUndefined();
      expect(readerCodeHint(key,saved)).toBeNull();
    }
    lease.cancel();
    expect(beginPlanStartup(target,lease,read)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('Static modules for a remembered reader',()=>{
  function browser(){
    const values=new Map<string,string>();
    vi.stubGlobal('window',{Worker:class{},localStorage:{
      getItem:(id:string)=>values.get(id)??null,setItem:(id:string,value:string)=>values.set(id,value),
    }});
    vi.stubGlobal('document',{hidden:false});
    vi.stubGlobal('navigator',{onLine:true});
    return values;
  }
  it.each(['plan','split','volume'] as const)('warms only the code needed for %s, never restores a stale revision',async mode=>{
    browser();
    const sheet=drawings[0];
    const pdf=vi.fn(async()=>{throw new Error('chunk unavailable');});
    const model=vi.fn(async()=>undefined);
    saveView(key,sheet,{mode,detail:true,library:true});
    expect(readerCodeHint(null,target)).toBeNull();
    expect(readerCodeHint('another-owner',target)).toBeNull();
    expect(readerCodeHint(key,{...target,planId:'another-plan'})).toBeNull();
    warmRestoredReader(readerCodeHint(key,target),pdf,model);
    expect(pdf).toHaveBeenCalledExactlyOnceWith();
    expect(model).toHaveBeenCalledTimes(mode==='plan'?0:1);
    expect(readView(key,{...sheet,revision_number:5})).toBeNull();
    saveView(key,sheet,{mode,detail:false,library:true});
    expect(readerCodeHint(key,target)).toBeNull();
  });
  it('skips missing or corrupt preferences, hidden pages, offline and metered networks',()=>{
    const values=browser();
    const load=vi.fn(async()=>undefined);
    for(const raw of ['','not json',JSON.stringify({id:'drawing',detail:true,mode:'unknown',revision:'[]'})]){
      values.set(key+':view',raw);
      warmRestoredReader(readerCodeHint(key,target),load,load);
    }
    for(const connection of [{saveData:true},{effectiveType:'2g'},{effectiveType:'slow-2g'}]){
      vi.stubGlobal('navigator',{onLine:true,connection});
      warmRestoredReader('split',load,load);
    }
    vi.stubGlobal('navigator',{onLine:false});
    warmRestoredReader('split',load,load);
    vi.stubGlobal('navigator',{onLine:true});
    vi.stubGlobal('document',{hidden:true});
    warmRestoredReader('split',load,load);
    expect(load).not.toHaveBeenCalled();
  });
});
