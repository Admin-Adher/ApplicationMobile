import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beginPlanChoice, startPlanRead } from '../lib/planReadPriority';
import { observeDelegatedPlanLists } from '../lib/nativePlanRefreshV3';
import { queryKeys } from '../lib/queryKeys';

const reserve = queryKeys.reserves(), plan = queryKeys.sitePlans();
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const cleanup: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
  vi.useRealTimers();
});
function deferred() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  cleanup.push(release);
  return { wait, release };
}
function fixture() {
  const calls: string[] = [];
  let active = true;
  const client = new QueryClient({defaultOptions:{queries:{retry:false, gcTime:Infinity}}});
  const watch = observeDelegatedPlanLists(client, () => active);
  cleanup.push(() => { watch.close(); client.clear(); });
  function mount(queryKey: readonly string[], read?: () => Promise<void>, enabled = true) {
    const observer = new QueryObserver(client, {
      queryKey, initialData: 'fixture', enabled, staleTime: Infinity,
      queryFn: async () => {
        calls.push(queryKey.join('/'));
        await read?.();
        return 'revision';
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    cleanup.push(unsubscribe);
    return unsubscribe;
  }
  return { client, calls, mount, watch, replaceOwner: () => {active = false;} };
}

it('only polls mounted exact global collections and leaves the first 60 seconds to startup', async () => {
  const f = fixture();
  f.mount(reserve); f.mount(plan);
  f.mount(queryKeys.reserves('site')); f.mount(queryKeys.sitePlans('site'));
  f.mount(['sitePlans','all','detail']); f.mount(queryKeys.chantiers());
  f.watch.update(true);
  await tick(59_999);
  assert.deepEqual(f.calls, []);
  await tick(1);
  assert.deepEqual(f.calls, ['reserves/all','sitePlans/all']);
  f.watch.close();
  f.watch.update(true);
  await tick(180_000);
  assert.equal(f.calls.length, 2);
});

it('does not refresh an unobserved, disabled or paused collection', async () => {
  const f = fixture();
  f.mount(reserve)(); f.mount(plan, undefined, false);
  f.watch.update(true);
  await tick(60_000);
  assert.deepEqual(f.calls, []);
  f.mount(plan);
  f.client.getQueryCache().find({queryKey:plan, exact:true})!.setState({fetchStatus:'paused'});
  await tick(60_000);
  assert.deepEqual(f.calls, []);
});

it('coalesces foreground and online edges, respecting a recent recovery fetch and offline data', async () => {
  const f = fixture();
  f.mount(reserve); f.mount(plan);
  f.watch.update(false);
  await tick(180_000);
  assert.deepEqual(f.calls, []);
  assert.equal(f.client.getQueryData(plan), 'fixture');
  f.watch.update(true);
  await tick(1_000);
  f.watch.update(true);
  await f.client.refetchQueries({queryKey:reserve, exact:true});
  await tick(3_999);
  assert.deepEqual(f.calls, ['reserves/all']);
  await tick(1);
  assert.deepEqual(f.calls, ['reserves/all','sitePlans/all']);
  f.watch.update(false);
  await tick(180_000);
  assert.equal(f.calls.length, 2);
  assert.equal(f.client.getQueryData(plan), 'revision');
});

it('lets the picker hand off priority to the reader, and retires a stale owner while waiting', async () => {
  for (const reason of ['released','offline','owner','closed','unmounted']) {
    const f = fixture();
    const stop = f.mount(plan);
    f.watch.update(true);
    await tick(59_900);
    const choice = beginPlanChoice();
    await tick(100);
    const release = startPlanRead();
    choice();
    await tick(1_000);
    assert.deepEqual(f.calls, []);
    if (reason==='offline') f.watch.update(false);
    if (reason==='owner') f.replaceOwner();
    if (reason==='closed') f.watch.close();
    if (reason==='unmounted') stop();
    release();
    await tick(0);
    assert.deepEqual(f.calls, reason==='released' ? ['sitePlans/all'] : [], reason);
    f.watch.close();
  }
});

it('serializes the pair and never cancels a user read or starts another interval behind it', async () => {
  const f = fixture();
  const task = deferred();
  f.mount(reserve, () => task.wait);
  f.mount(plan);
  f.watch.update(true);
  await tick(180_000);
  assert.deepEqual(f.calls, ['reserves/all']);
  const release = startPlanRead();
  task.release();
  await tick(100);
  assert.deepEqual(f.calls, ['reserves/all']);
  release();
  await tick(0);
  assert.deepEqual(f.calls, ['reserves/all','sitePlans/all']);
  await tick(59_999);
  assert.equal(f.calls.length, 2);
});

it('leaves a manual transfer intact and does not treat an interrupted query as a successful refresh', async () => {
  const f = fixture();
  const task = deferred();
  f.mount(plan, () => task.wait);
  f.watch.update(true);
  await tick(59_999);
  const manual = f.client.refetchQueries({queryKey:plan,exact:true});
  await tick(1);
  f.watch.close();
  task.release();
  await manual;
  assert.deepEqual(f.calls, ['sitePlans/all']);
  assert.equal(f.client.getQueryData(plan), 'revision');
});

it('checks the live session between requests without cancelling work owned by another observer', async () => {
  const f = fixture();
  const task = deferred();
  f.mount(reserve, () => task.wait); f.mount(plan);
  f.watch.update(true);
  await tick(60_000);
  f.replaceOwner();
  task.release();
  await tick(120_000);
  assert.deepEqual(f.calls, ['reserves/all']);
});

it('keeps the previous snapshot on failure without spinning, invalidating unrelated data or falling back', async () => {
  const f = fixture();
  f.mount(reserve, async () => { throw Error('fixture unavailable'); }); f.mount(plan);
  f.watch.update(true);
  await tick(119_999);
  assert.deepEqual(f.calls, ['reserves/all','sitePlans/all']);
  assert.equal(f.client.getQueryData(reserve), 'fixture');
  assert.equal(f.client.getQueryData(plan), 'revision');
  await tick(1);
  assert.deepEqual(f.calls, ['reserves/all','sitePlans/all','reserves/all','sitePlans/all']);
});
