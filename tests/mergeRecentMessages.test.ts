import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { mergeRecentMessages } from '../lib/mergeRecentMessages';
import { beginAndroidWake, messageSubscription, wakeMessages } from '../lib/androidWakeReceipt';

type Row = {id:string; at:number; readBy?:string[]; reactions?:Record<string,string[]>; local?:boolean};
const ordered = (a: Row,b: Row) => a.at - b.at || a.id.localeCompare(b.id);
const one:Row = {id:'a',at:1,readBy:['me'],reactions:{seen:['me']},local:true};
const two:Row = {id:'b',at:2};
const same:Row = {id:'a',at:1,readBy:['me'],reactions:{seen:['me']}};

it('preserves local fields and the entire list only for unchanged, ordered data', () => {
  const before = [one,two];
  const trim = (items:Row[]) => items;
  assert.equal(mergeRecentMessages(before,[same],ordered,() => assert.fail('redundant trim'),true),before);
  assert.notEqual(mergeRecentMessages(before,[same],ordered,trim,false),before);
  assert.deepEqual(mergeRecentMessages([two,one],[same],ordered,trim,true),before);
  for (const edit of [{reactions:{seen:['them']}},{readBy:['us']},{at:5}]) {
    const result = mergeRecentMessages(before,[{...same,...edit}],ordered,trim,true);
    assert.deepEqual(result,[{...one,...edit},two].sort(ordered));
    assert.deepEqual(before,[one,two]);
  }
});

it('applies the same ordering and retention to new and changed data while keeping offline rows', () => {
  const local = {id:'c',at:3,local:true};
  const arrival = {id:'d',at:1};
  const trim = (items:Row[]) => items.slice(-3);
  const old = [two,local,one];
  const result = mergeRecentMessages(old,[arrival,same],ordered,trim,true);
  assert.deepEqual(result,[arrival,two,local]);
  assert.deepEqual(result,mergeRecentMessages(old,[arrival,same],ordered,trim,false));
});

it('requires a new subscription and server read when a validated profile replaces the local one', () => {
  const local = {id:'user'};
  const remote = {...local};
  const first = messageSubscription(local);
  first.status('SUBSCRIBED');
  const wake = beginAndroidWake(remote);
  assert.equal(wakeMessages(remote),undefined);
  first.close();
  const active = messageSubscription(remote);
  assert.equal(wakeMessages(remote),undefined);
  active.status('SUBSCRIBED');
  assert.equal(wake.needsMessages(),true);
  wakeMessages(remote)?.();
  assert.equal(wake.needsMessages(),false);
  active.close();
  assert.equal(wake.needsMessages(),true);
  wake.close();
});
