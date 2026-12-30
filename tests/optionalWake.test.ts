import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { it } from 'vitest';
import { offerWakeSubscriptions, wakeSubscriptionRecovery } from '../lib/wakeSubscriptions';

const providers = [
  ['Incidents', 'realtime-incidents-v2-'],
  ['Reglementaire', 'realtime-regulatory-docs-v2-'],
  ['Pointage', 'realtime-time-entries-v2-'],
] as const;

for (const [name, prefix] of providers) {
  it(name + ' keeps the wake read independent of the V2 channel check', () => {
    const source = readFileSync(new URL('../context/' + name + 'Context.tsx', import.meta.url), 'utf8');
    assert.ok(source.includes("const REALTIME_PREFIX = '" + prefix + "'"));
    assert.ok(source.includes('.channel(REALTIME_PREFIX + user.id)'));
    assert.ok(source.includes('queueLoaded, foregroundReloadSeq]'));
    assert.ok(source.includes('nativeSyncV2 ? reconnectSeq : foregroundReloadSeq'));
    assert.match(source, /setForegroundReloadSeq\(seq => seq \+ 1\);\s*if \(nativeSyncV2\) recovery.resume\(sleptMs <= 30_000 \? wakeOwner.current : undefined\);/);
    assert.ok(source.includes('subscriptionOwner, subscriptionSeq, recovery]'));
    assert.match(source, /recovery.cancel\(\);\s*supabase.removeChannel\(sub\)/);
  });
}

it('only recreates the optional channel that dropped during a confirmed wake', async () => {
  const owner = {id: 'member'};
  const channels = providers.map(([, prefix]) => ({topic: 'realtime:' + prefix + owner.id, state: 'joined'}));
  const retries: string[] = [];
  const recover = providers.map(([name, prefix]) => wakeSubscriptionRecovery(() => retries.push(name), [prefix]));
  recover[0].resume(owner);
  const confirm = offerWakeSubscriptions(owner, {getChannels: () => channels});
  recover[1].resume(owner);
  recover[2].resume(owner);
  channels[1].state = 'errored';
  confirm(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(retries, ['Reglementaire']);
});

it('retires old checks on owner change and rejoins immediately for a long sleep', async () => {
  const owner = {id: 'member'};
  let retries = 0;
  const recovery = wakeSubscriptionRecovery(() => { retries++; }, [providers[0][1]]);
  const confirm = offerWakeSubscriptions(owner, {getChannels: () => []});
  recovery.resume(owner);
  recovery.cancel();
  confirm(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(retries, 0);
  recovery.resume();
  assert.equal(retries, 1);
});
