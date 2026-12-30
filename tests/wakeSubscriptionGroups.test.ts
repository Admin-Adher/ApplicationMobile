import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { offerWakeSubscriptions, wakeSubscriptionRecovery } from '../lib/wakeSubscriptions';

const owner = () => ({id:'user'});
const tables = ['rq-reserves-v2-', 'rq-site-tables-v1-'] as const;
const aux = ['rq-profiles-v2-', 'realtime-incidents-v2-', 'realtime-regulatory-docs-v2-', 'realtime-time-entries-v2-'];
const channel = (prefix:string) => ({state:'joined',topic:'realtime:'+prefix+'user'});
const turn = () => new Promise(resolve => setTimeout(resolve,0));

it('isolates missing, failed, removed or replaced auxiliary topics from all healthy groups', async () => {
  for (const prefix of aux) for (const change of ['missing','failed','removed','replaced','foreign']) {
    const who = owner(), bad = channel(prefix);
    const topics = [...tables,'messages-realtime-v2-','channels-realtime-v2-'].map(channel);
    if (change !== 'missing') topics.push(bad);
    if (change === 'failed') bad.state = 'errored';
    if (change === 'foreign') bad.topic += '-other';
    const hits:string[] = [];
    const scope = (p:readonly string[]) => wakeSubscriptionRecovery(() => hits.push(p[0]), p);
    scope(tables).resume(who);
    const finish = offerWakeSubscriptions(who,{getChannels:()=>topics});
    scope(['messages-realtime-v2-']).resume(who);
    scope([prefix]).resume(who);
    scope(['channels-realtime-v2-']).resume(who);
    if (change === 'removed') topics.pop();
    if (change === 'replaced') topics[topics.indexOf(bad)] = {...bad};
    if (change === 'failed') bad.state = 'joined';
    finish(true);
    await turn();
    assert.deepEqual(hits,[prefix],prefix+change);
  }
});

it('requires every channel in the requested group to match at both ends', async () => {
  for (const change of ['late','changed','closed','duplicate','lost','new','unreadable','owner']) {
    const who = owner();
    const topics = tables.map(channel);
    const socket = {getChannels:()=>topics};
    if (change === 'late') topics[1].state='joining';
    if (change === 'new') topics.pop();
    let hits=0;
    const finish = offerWakeSubscriptions(who,socket);
    wakeSubscriptionRecovery(()=>{hits++;},tables).resume(who);
    if (change === 'late') topics[1].state='joined';
    if (change === 'changed') topics[0].topic+='other';
    if (change === 'closed') topics[1].state='closed';
    if (change === 'duplicate') topics.push(channel(tables[1]));
    if (change === 'lost') topics.pop();
    if (change === 'new') topics.push(channel(tables[1]));
    if (change === 'unreadable') socket.getChannels=()=>{throw Error('offline');};
    if (change === 'owner') who.id='other';
    finish(true);
    await turn();
    assert.equal(hits,1,change);
  }
});

it('keeps strict whole-socket behavior and fails closed on empty or foreign groups', async () => {
  const who = owner();
  const topics = [...tables,'messages-realtime-v2-','channels-realtime-v2-','rq-profiles-v2-'].map(channel);
  const finish = offerWakeSubscriptions(who,{getChannels:()=>topics});
  const hits:string[]=[];
  wakeSubscriptionRecovery(()=>hits.push('all')).resume(who);
  wakeSubscriptionRecovery(()=>hits.push('empty'),[]).resume(who);
  wakeSubscriptionRecovery(()=>hits.push('wrong'),tables).resume({...who});
  wakeSubscriptionRecovery(()=>hits.push('tables'),tables).resume(who);
  topics.push(channel(aux[1]));
  finish(true);
  await turn();
  assert.deepEqual(hits.sort(),['all','empty','wrong']);
});

it('fails every live group on a missed or expired heartbeat and ignores cancelled callbacks', async () => {
  for (const mode of ['missed','expired','cancelled','absent','superseded']) {
    const who=owner();
    const topics=tables.map(channel);
    const hits:string[]=[];
    const first=wakeSubscriptionRecovery(()=>hits.push('first'),tables);
    const second=wakeSubscriptionRecovery(()=>hits.push('second'),[tables[0]]);
    const finish=mode==='absent'?undefined:offerWakeSubscriptions(who,{getChannels:()=>topics},3);
    first.resume(who);
    second.resume(who);
    if (mode==='cancelled') first.cancel();
    if (mode==='superseded') first.resume(null);
    if (mode==='expired') await new Promise(resolve=>setTimeout(resolve,20));
    finish?.(mode==='expired');
    await turn();
    assert.deepEqual(hits.sort(),mode==='cancelled'?['second']:['first','second'],mode);
  }
});
