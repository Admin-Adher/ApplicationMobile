import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { completedQueueRefresh, wakeRefreshOwner } from '../lib/foregroundSync';

it('shares only the active read of the wake that actually went online', async () => {
  const gate = wakeRefreshOwner();
  const user = {};
  let reads = 0;
  const start = () => { reads++; return Promise.resolve(true); };
  gate.track(user, start());
  gate.consume(user, start);
  await Promise.resolve();
  assert.equal(reads, 1);
  gate.consume(user, start);
  assert.equal(reads, 2);
  gate.track(user, start());
  await Promise.resolve();
  gate.consume(user, start);
  assert.equal(reads, 4);
});

it('does not drop recovery on failure, another login, or a new connection', async () => {
  for (const rejected of [false, true]) {
    const fail = rejected ? Promise.reject(Error('offline')) : Promise.resolve(false);
    const gate = wakeRefreshOwner();
    const user = {};
    let recoveries = 0;
    const recover = () => { recoveries++; };
    gate.track(user, fail);
    gate.consume(user, recover);
    await Promise.resolve();
    assert.equal(recoveries, 1);
    gate.track(user, Promise.resolve(true));
    gate.consume({}, recover);
    gate.track(user, Promise.resolve(true));
    gate.reset();
    gate.consume(user, recover);
    assert.equal(recoveries, 3);
  }
});

it('does not let the tail of a prior wake release the new read', async () => {
  const gate = wakeRefreshOwner();
  const user = {};
  let end!: () => void;
  const pending = new Promise<boolean>(resolve => { end = () => resolve(true); });
  gate.track(user, Promise.resolve(true));
  gate.track(user, pending);
  await Promise.resolve();
  let extra = 0;
  gate.consume(user, () => { extra++; });
  end();
  await pending;
  assert.equal(extra, 0);
});

it('reuses the just-finished queue refresh only for an uninterrupted clean drain', () => {
  const ok = { refreshed: true, current: true, sameUser: true, drained: true, conflicts: 0, failures: 0 };
  assert.equal(completedQueueRefresh(ok), true);
  for (const reason of [
    { refreshed: false }, { current: false }, { sameUser: false },
    { drained: false }, { conflicts: 1 }, { failures: 1 },
  ]) assert.equal(completedQueueRefresh({ ...ok, ...reason }), false);
});
