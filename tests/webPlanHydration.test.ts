import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceReadQueue, workspaceTablesForTab } from '../vercel-app/lib/progressive-workspace-load';
import { foregroundRead } from '../vercel-app/lib/plan-read-priority';

vi.mock('../vercel-app/lib/supabase-browser', () => ({
  supabaseBrowser: { auth: { getSession: async () => ({data:{session:{access_token:'test'}}}) } },
}));

const first = 'btmedia://11111111-1111-4111-8111-111111111111';
const next = 'btmedia://22222222-2222-4222-8222-222222222222';
const tick = () => new Promise(resolve => setTimeout(resolve,0));
const response = (ref:string) => new Response(JSON.stringify({assets:[{ref,url:'https://test.invalid/'+ref.slice(-4)}]}));
function stallFirst() {
  let resume!: (value:Response) => void;
  let signal!:AbortSignal;
  const calls:string[]=[];
  vi.stubGlobal('fetch', async (_url:string, init:RequestInit) => {
    const {refs:[ref]}=JSON.parse(String(init.body));
    calls.push(ref);
    if (calls.length===1) {
      signal=init.signal!;
      return new Promise<Response>(resolve=>{resume=resolve;});
    }
    return response(ref);
  });
  return {calls, aborted:()=>signal.aborted, finish:()=>resume(response(first))};
}
type Media = typeof import('../vercel-app/lib/private-media-client');
function view(media:Media, ref:string) {
  const close=media.subscribePrivateMedia(()=>{}, {ref,priority:'critical'});
  media.requestPrivateMedia(ref,{priority:'critical',watched:true});
  return close;
}
afterEach(()=>{
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Plans startup',()=>{
  it('lets the selected drawing go first and ignores a replaced default even if fetch ignores abort',async()=>{
    const media=await import('../vercel-app/lib/private-media-client');
    const net=stallFirst();
    const leave=view(media,first);
    await tick();
    leave();
    const exit=view(media,next);
    await tick();
    expect(net.aborted()).toBe(true);
    expect(net.calls).toEqual([first,next]);
    expect(media.peekPrivateMediaAccess(next).status).toBe('ready');
    net.finish();
    await tick();
    expect(media.peekPrivateMediaAccess(first).status).toBe('idle');
    exit();
    media.resetPrivateMedia();
  });

  it('does not drop a remounted viewer, a second watcher or a report using the same file',async()=>{
    const media=await import('../vercel-app/lib/private-media-client');
    const net=stallFirst();
    const leave=view(media,first);
    await tick();
    leave();
    const close=view(media,first);
    await tick();
    expect(net.aborted()).toBe(false);
    const second=view(media,first);
    close();
    await tick();
    expect(net.aborted()).toBe(false);
    const report=media.resolvePrivateMediaRefs([first],{priority:'background'});
    second();
    await tick();
    expect(net.aborted()).toBe(false);
    net.finish();
    expect((await report).get(first)).toBe('https://test.invalid/1111');
    expect(net.calls).toEqual([first]);
    media.resetPrivateMedia();
  });

  it('prevents an old session from settling a re-request of the same ref',async()=>{
    const media=await import('../vercel-app/lib/private-media-client');
    const net=stallFirst();
    const leave=view(media,first);
    await tick();
    leave();
    media.resetPrivateMedia();
    const exit=view(media,first);
    await tick();
    expect(net.aborted()).toBe(true);
    expect(net.calls).toEqual([first,first]);
    net.finish();
    await tick();
    expect(media.peekPrivateMediaAccess(first).status).toBe('ready');
    exit();
    media.resetPrivateMedia();
  });

  it('keeps secondary reads out of the entire cold reserve read and lets a new tab interrupt the handoff',async()=>{
    vi.useFakeTimers();
    let tab='plans';
    const queue=createWorkspaceReadQueue(name=>workspaceTablesForTab(tab).includes(name)?10:0);
    const calls:string[]=[];
    const tables=[...workspaceTablesForTab(tab),'photos','documents','messages'];
    const jobs=tables.map(name=>queue.run(name,async()=>{
      calls.push(name);
      await new Promise(done=>setTimeout(done,name==='reserves'?500:50));
    }));
    await vi.advanceTimersByTimeAsync(800);
    expect(calls).toEqual(tables.slice(0,5));
    let end!:()=>void;
    const plan=foregroundRead(()=>new Promise<void>(resolve=>{end=resolve;}));
    await vi.advanceTimersByTimeAsync(800);
    expect(calls).toEqual(tables.slice(0,5));
    tab='documents';
    queue.pump();
    expect(calls.at(-1)).toBe('documents');
    end();
    await plan;
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(calls.sort()).toEqual(tables.sort());
    expect(vi.getTimerCount()).toBe(0);
  });
});
