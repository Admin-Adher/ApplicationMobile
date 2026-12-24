import { describe, it, expect, vi } from 'vitest';
import { beginLocalPlanRead } from '../vercel-app/app/web/copilot/local-plan-read';

function fixture() {
  const abort = new AbortController();
  const show = vi.fn();
  const pdf = new Blob(['local']);
  const digest = vi.fn(async (blob: Blob) => blob.text());
  let finish!: () => void;
  const running = new Promise<void>(resolve => { finish=resolve; });
  const read = vi.fn(async (_:Blob,signal:AbortSignal,frame:(v:string)=>void) => {
    frame('first');
    await running;
    frame('final');
    signal.throwIfAborted();
    return 'analysis';
  });
  const start = (get:()=>Promise<Blob | undefined> = async()=>pdf) =>
    beginLocalPlanRead(get,digest,read,abort.signal);
  return {abort,show,pdf,digest,finish,read,start};
}

describe('Verify the open plan before adopting local work',()=>{
  it('overlaps analysis with permission checks but withholds all frames until verified',async()=>{
    const f=fixture(), local=f.start();
    await Promise.resolve();
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.show).not.toHaveBeenCalled();
    const result = local.use(f.pdf,'local',f.show);
    await vi.waitFor(()=>expect(f.show).toHaveBeenCalledWith('first'));
    f.finish();
    expect(await result).toBe('analysis');
    expect(f.show).toHaveBeenLastCalledWith('final');
    expect(f.digest).toHaveBeenCalledOnce();
    local.close();
  });
  it('rejects a replaced file of identical size, even if the local job finished',async()=>{
    const f=fixture(), local=f.start();
    f.finish();
    await Promise.resolve();
    expect(await local.use(new Blob(['other']),undefined,f.show)).toBeUndefined();
    local.close();
    expect(f.show).not.toHaveBeenCalled();
  });
  it('drops all frames on cancellation or denial',async()=>{
    const f=fixture(), local=f.start();
    await Promise.resolve();
    f.abort.abort();f.finish();
    expect(await local.use(f.pdf,'local',f.show)).toBeUndefined();
    expect(f.read.mock.calls[0][1].aborted).toBe(true);
    expect(f.show).not.toHaveBeenCalled();
  });
  it('does not delay a signed read on an unavailable local copy',async()=>{
    const f=fixture(), local=f.start(()=>new Promise(()=>{}));
    expect(await local.use(f.pdf,'local',f.show)).toBeUndefined();
    local.close();
    expect(f.read).not.toHaveBeenCalled();
  });
  it('ignores a failed or missing digest',async()=>{
    const f=fixture(), local=f.start();
    f.finish();await Promise.resolve();
    f.digest.mockRejectedValueOnce(Error('unavailable'));
    expect(await local.use(f.pdf,undefined,f.show)).toBeUndefined();
    expect(f.show).not.toHaveBeenCalled();
    local.close();
  });
});
