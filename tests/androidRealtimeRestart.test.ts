import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createAndroidRealtimeRestart } from '../lib/androidRealtimeRestart';

function fixture() {
  const restart = createAndroidRealtimeRestart();
  const events: string[] = [];
  let state = 'open';
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const socket = {
    disconnect() { events.push('disconnect'); state = 'closing'; return closed; },
    connectionState: () => state,
    connect() { events.push('connect'); state = 'connecting'; },
  };
  async function complete(next = 'closed') {
    state = next;
    finish();
    await closed;
    await Promise.resolve();
  }
  return { restart, socket, complete, events };
}
const live = () => true;

it('does not block HTTP while waiting for the real Android socket close', async () => {
  const { restart, socket, complete, events } = fixture();
  assert.equal(restart.prepare()(socket, live), undefined);
  events.push('http');
  assert.deepEqual(events, ['disconnect', 'http']);
  await complete();
  assert.deepEqual(events, ['disconnect', 'http', 'connect']);
});

it('ignores a stale auth result and shares teardown only with the latest wake', async () => {
  const { restart, socket, complete, events } = fixture();
  const old = restart.prepare();
  const first = restart.prepare();
  old(socket, live);
  assert.deepEqual(events, []);
  first(socket, live);
  restart.cancel();
  restart.prepare()(socket, live);
  assert.deepEqual(events, ['disconnect']);
  await complete();
  assert.deepEqual(events, ['disconnect', 'connect']);
});

it('never revives another account, a background app, or a disposed provider', async () => {
  for (const reason of ['owner', 'background', 'dispose']) {
    const { restart, socket, complete, events } = fixture();
    let active = true;
    restart.prepare()(socket, () => active);
    if (reason === 'owner') active = false;
    if (reason === 'background') restart.cancel();
    if (reason === 'dispose') { restart.dispose(); restart.prepare()(socket, live); }
    await complete();
    assert.deepEqual(events, ['disconnect']);
  }
  const { restart, socket, events } = fixture();
  restart.prepare()(socket, () => false);
  assert.deepEqual(events, []);
});

it('leaves independently opening and connected sockets alone', async () => {
  for (const state of ['connecting', 'open']) {
    const { restart, socket, complete, events } = fixture();
    restart.prepare()(socket, live);
    await complete(state);
    assert.deepEqual(events, ['disconnect']);
  }
});

it('recovers only a closed transport after rejected teardown', async () => {
  for (const state of ['closed', 'open']) {
    const { restart, socket, events } = fixture();
    restart.prepare()({
      ...socket,
      disconnect: () => Promise.reject(new Error('failed')),
      connectionState: () => state,
    }, live);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(events, state === 'closed' ? ['connect'] : []);
  }
});
