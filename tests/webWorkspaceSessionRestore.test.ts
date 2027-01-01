import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import { provisionWorkspaceProfile, restoreWorkspaceSession } from '../vercel-app/lib/workspace-session-restore';

const session = (id: string) => ({ user: { id }, access_token: 'fixture' } as Session);
const result = (value: Session | null, error: unknown = null) => ({ data: { session: value }, error });
const unavailable = { status: 'unavailable' };
const expired = { status: 'anonymous', reason: 'expired' };
const signedOut = { status: 'anonymous', reason: 'signed_out' };
function pending() {
  let finish!: (value: ReturnType<typeof result>) => void;
  const wait = new Promise<ReturnType<typeof result>>(resolve => { finish = resolve; });
  return { wait, finish };
}

describe('Web session restoration', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('distinguishes an empty account from a null SDK notification during recovery', async () => {
    const publish = vi.fn();
    const watch = restoreWorkspaceSession(async () => result(null), publish);
    watch.event('INITIAL_SESSION', null);
    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledExactlyOnceWith(signedOut);
    watch.retry();
    watch.event('INITIAL_SESSION', session('stale'));
    expect(publish).toHaveBeenCalledOnce();
  });

  it.each([{ status: 0 }, { status: 429 }, { status: 503 }, { name: 'AuthRetryableFetchError' }, new Error('unknown')])(
    'does not grant access or lose the account on ambiguous lookup failures (%j)', async error => {
      const publish = vi.fn();
      const watch = restoreWorkspaceSession(async () => result(session('discard'), error), publish);
      watch.event('INITIAL_SESSION', null);
      await vi.advanceTimersByTimeAsync(0);
      watch.event('INITIAL_SESSION', null);
      expect(publish).toHaveBeenCalledExactlyOnceWith(unavailable);
    });

  it.each([{status:401}, {status:403}, {code:'refresh_token_not_found'}, {code:'session_expired'},
    {code:'refresh_token_already_used'}, {name:'AuthSessionMissingError'}])(
    'keeps explicit session refusals terminal (%j)', async error => {
      const publish = vi.fn();
      const lookup = vi.fn(async () => result(null, error));
      const watch = restoreWorkspaceSession(lookup, publish);
      await vi.advanceTimersByTimeAsync(0);
      watch.retry();
      watch.event('INITIAL_SESSION', session('old'));
      expect(publish).toHaveBeenCalledExactlyOnceWith(expired);
      expect(lookup).toHaveBeenCalledOnce();
    });

  it('bounds a stuck SDK, ignores late results and accepts one retry at a time', async () => {
    const first = pending(), second = pending(), publish = vi.fn();
    const lookup = vi.fn().mockReturnValueOnce(first.wait).mockReturnValueOnce(second.wait);
    const watch = restoreWorkspaceSession(lookup, publish);
    watch.retry();
    await vi.advanceTimersByTimeAsync(8000);
    expect(publish).toHaveBeenCalledExactlyOnceWith(unavailable);
    watch.retry();
    watch.retry();
    watch.event('INITIAL_SESSION', session('old'));
    first.finish(result(session('old')));
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith({ status: 'checking' });
    second.finish(result(session('new')));
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith({ status: 'authenticated', session: session('new'), user: {id:'new'} });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('recovers after a thrown network error without replaying a login', async () => {
    const publish = vi.fn();
    const lookup = vi.fn().mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(result(session('a')));
    const watch = restoreWorkspaceSession(lookup, publish);
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledExactlyOnceWith(unavailable);
    watch.event('TOKEN_REFRESHED', session('a'));
    watch.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenLastCalledWith({status:'authenticated',session:session('a'),user:{id:'a'}});
  });

  it.each(['SIGNED_IN','TOKEN_REFRESHED','SIGNED_OUT'])('prioritizes %s over stale initial events and results', async event => {
    const {wait,finish} = pending(), publish = vi.fn();
    const watch = restoreWorkspaceSession(() => wait, publish);
    await vi.advanceTimersByTimeAsync(0);
    watch.event(event,event === 'SIGNED_OUT' ? null : session('new'));
    watch.event('INITIAL_SESSION',session('stale'));
    finish(result(session('old')));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(publish).toHaveBeenCalledExactlyOnceWith(event === 'SIGNED_OUT' ? signedOut :
      {status:'authenticated',session:session('new'),user:{id:'new'}});
  });

  it.each([true,false])('keeps sign-out intent distinct after recovery (%s)', async intended => {
    const publish = vi.fn();
    const watch = restoreWorkspaceSession(async () => result(session('a')), publish);
    await vi.advanceTimersByTimeAsync(0);
    watch.event('SIGNED_OUT', null, intended);
    watch.retry();
    expect(publish).toHaveBeenLastCalledWith(intended ? signedOut : expired);
  });

  it('cannot restore expired, incomplete or anonymous sessions', async () => {
    const publish = vi.fn();
    for (const invalid of [{...session('a'),expires_at:1},{...session('a'),access_token:''},
      {...session('a'),user:{...session('a').user,is_anonymous:true}},session('')]) {
      restoreWorkspaceSession(async () => result(invalid),publish);
      await vi.advanceTimersByTimeAsync(0);
      expect(publish).toHaveBeenLastCalledWith(expired);
    }
    expect(publish).toHaveBeenCalledTimes(4);
  });

  it('drops pending callbacks and timers on unmount', async () => {
    const {wait,finish} = pending(), publish = vi.fn();
    const watch = restoreWorkspaceSession(() => wait, publish);
    await vi.advanceTimersByTimeAsync(0);
    watch.close();
    watch.event('SIGNED_IN',session('gone'));
    watch.retry();
    finish(result(session('gone')));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('One-time web profile provisioning', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('bounds a stalled request without retrying its write', async () => {
    const create = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
    const request = provisionWorkspaceProfile(new AbortController().signal, create);
    const assertion = expect(request).rejects.toMatchObject({code: 'READ_TIMEOUT'});
    await vi.advanceTimersByTimeAsync(8_000);
    await assertion;
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0][0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops on an account change including before the request starts', async () => {
    const owner = new AbortController();
    const create = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
    const request = provisionWorkspaceProfile(owner.signal, create);
    owner.abort();
    await expect(request).rejects.toMatchObject({name:'AbortError'});
    await expect(provisionWorkspaceProfile(owner.signal, create)).rejects.toMatchObject({name:'AbortError'});
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0][0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects explicit refusals and releases its timer on completed requests', async () => {
    const owner = new AbortController();
    const denied = vi.fn(async () => ({status:403,error:{code:'42501'}}));
    await expect(provisionWorkspaceProfile(owner.signal, denied)).rejects.toMatchObject({status:403,code:'42501'});
    expect(denied).toHaveBeenCalledOnce();
    await expect(provisionWorkspaceProfile(owner.signal, async () => ({error:null}))).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
