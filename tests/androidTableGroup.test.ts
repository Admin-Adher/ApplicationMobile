import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { subscribeTableGroup } from '../lib/androidTableGroup';

function fixture(group = true) {
  type Ch = { name: string; changes: (() => void)[]; notify?: (s: string) => void };
  const joined: Ch[] = [];
  const events: string[] = [];
  const close = subscribeTableGroup<Ch>({
    open: name => ({ name, changes: [] }),
    join: (c, notify) => { c.notify = notify; joined.push(c); },
    close: c => { events.push('close ' + c.name); c.notify?.('CLOSED'); },
  },group ? 'group' : undefined,['a','b','c'].map(topic => ({
    topic,
    attach: (c, current) => { c.changes.push(() => { if (current()) events.push(topic); }); },
    status: s => events.push(topic + s),
    recover: () => events.push('refresh ' + topic),
  })));
  return { joined, events, close };
}

it('registers once while retaining each change callback and subscription status', () => {
  const {joined,events,close} = fixture();
  assert.equal(joined.length,1);
  joined[0].notify?.('SUBSCRIBED');
  joined[0].changes[1]();
  close();
  joined[0].changes[0]();
  joined[0].notify?.('SUBSCRIBED');
  close();
  assert.deepEqual(events,['aSUBSCRIBED','bSUBSCRIBED','cSUBSCRIBED','b','close group']);
});

it('falls back once and reconciles each stream after a rejected binding', async () => {
  const {joined,events,close} = fixture();
  joined[0].notify?.('CHANNEL_ERROR');
  joined[0].notify?.('TIMED_OUT');
  await Promise.resolve();
  assert.deepEqual(joined.map(c=>c.name),['group','a','b','c']);
  events.length = 0;
  joined[0].changes[0]();
  joined[0].notify?.('SUBSCRIBED');
  joined[1].notify?.('SUBSCRIBED');
  joined[1].notify?.('SUBSCRIBED');
  joined[2].changes[0]();
  close();
  assert.deepEqual(events,['aSUBSCRIBED','refresh a','aSUBSCRIBED','b','close a','close b','close c']);
});

it('never mounts recovery handlers for a retired account', async () => {
  const {joined,events,close} = fixture();
  joined[0].notify?.('TIMED_OUT');
  close();
  await Promise.resolve();
  assert.equal(joined.length,1);
  assert.deepEqual(events.slice(-1),['close group']);
});

it('keeps individual topics and no extra refetch when grouping is off', () => {
  const {joined,events,close} = fixture(false);
  assert.deepEqual(joined.map(c=>c.name),['a','b','c']);
  joined[2].notify?.('SUBSCRIBED');
  joined[2].changes[0]();
  close();
  assert.deepEqual(events,['cSUBSCRIBED','c','close a','close b','close c']);
});
