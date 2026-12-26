import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { planWakeRefresh } from '../lib/planWakeRefresh';
import { beginPlanChoice, startPlanRead } from '../lib/planReadPriority';
import { beginAndroidWake, messageSubscription, wakeMessages } from '../lib/androidWakeReceipt';

it('observes both listener orders and shares only the unsent reload after resubscription', async () => {
  for (const pickerFirst of [true,false]) {
    const owner = {};
    const receipt = beginAndroidWake(owner);
    const socket = messageSubscription(owner);
    const wake = planWakeRefresh();
    const calls: string[] = [];
    const read = () => {
      assert.equal(wake.pending(), false);
      calls.push('read');
      wakeMessages(owner)?.();
    };
    const subscribe = () => {
      socket.status('SUBSCRIBED');
      if (!wake.pending()) read();
    };
    if (!pickerFirst) wake.request(read);
    const choice = beginPlanChoice();
    if (pickerFirst) wake.request(read);
    await Promise.resolve();
    const release = startPlanRead();
    try {
      choice();
      subscribe();
      wake.request(read);
      assert.equal(receipt.needsMessages(), true);
      assert.deepEqual(calls, []);
    } finally { release(); }
    await Promise.resolve();
    assert.deepEqual(calls, ['read']);
    assert.equal(receipt.needsMessages(), false);
    subscribe();
    assert.deepEqual(calls, ['read','read']);
    socket.close();
    receipt.close();
  }
});

it('leaves normal wake and unrelated reconnects immediate after event dispatch', async () => {
  const wake = planWakeRefresh();
  const calls:string[] = [];
  wake.request(() => calls.push('wake'));
  await Promise.resolve();
  assert.deepEqual(calls,['wake']);
  const release = startPlanRead();
  try {
    if (!wake.pending()) calls.push('reconnect');
    assert.deepEqual(calls,['wake','reconnect']);
  } finally { release(); }
});

it('does not delay an explicit reload and never double dispatches the superseded wake', async () => {
  const wake = planWakeRefresh();
  const release = startPlanRead();
  const calls: string[] = [];
  try {
    wake.request(() => calls.push('wake'));
    await Promise.resolve();
    wake.cancel();
    calls.push('post-write');
    assert.deepEqual(calls, ['post-write']);
  } finally { release(); }
  await Promise.resolve();
  assert.deepEqual(calls, ['post-write']);
});

it('drops stale work on account change, unmount or a local pin edit', async () => {
  const wake = planWakeRefresh();
  const calls:string[] = [];
  const release = startPlanRead();
  try {
    const old = wake.current();
    wake.request(() => calls.push('old'));
    wake.retire();
    await Promise.resolve();
    assert.equal(old(),false);
    assert.equal(wake.pending(), false);
    wake.request(() => calls.push('queued'));
    await Promise.resolve();
    wake.retire();
    wake.request(() => calls.push('new'));
    await Promise.resolve();
    assert.deepEqual(calls,[]);
  } finally { release(); }
  await Promise.resolve();
  assert.deepEqual(calls,['new']);
});
