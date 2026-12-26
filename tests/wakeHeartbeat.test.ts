import { offerWakeSubscriptions, wakeSubscriptionRecovery } from '../lib/wakeSubscriptions';
import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createWakeHeartbeat } from '../lib/wakeHeartbeat';

function setup(timeout=1000) {
  const pulse = createWakeHeartbeat(timeout);
  const hits:string[] = [];
  let active = true;
  let connected = true;
  const socket = {
    isConnected: () => connected,
    pendingHeartbeatRef: null as string | null,
    sendHeartbeat: async () => { hits.push('probe'); pulse.heartbeat('sent'); },
  };
  const check = () => pulse.check(socket, () => active, () => hits.push('restart'));
  return { ...pulse, socket, check, hits, checkSocket:pulse.check,
    leave: () => {active=false;}, disconnect: () => {connected=false;},
  };
}

it('keeps a short wake connected only after a new successful exchange', () => {
  const t=setup();
  t.heartbeat('ok');
  const ready=t.check();
  t.hits.push('http');
  assert.equal(ready(),false);
  t.heartbeat('ok');
  assert.deepEqual(t.hits,['probe','http']);
  assert.equal(ready(),true);
  t.leave();
  assert.equal(ready(),false);
});

it('recovers once on missed, duplicate or uncorrelated acknowledgements', async () => {
  for (const event of ['timeout','disconnected','error','sent','orphan','closed','throw','rejected']) {
    const t=setup();
    if (event==='orphan') t.socket.sendHeartbeat=async () => { t.heartbeat('ok'); };
    if (event==='throw') t.socket.sendHeartbeat=() => { throw Error('bridge'); };
    if (event==='rejected') t.socket.sendHeartbeat=async () => { throw Error('closed'); };
    const ready=t.check();
    await Promise.resolve();
    if (event==='closed') t.disconnect();
    t.heartbeat(event==='closed'?'ok':event);
    t.heartbeat('ok');
    assert.equal(ready(),false);
    assert.equal(t.hits.filter(x=>x==='restart').length,1);
  }
});

it('does not send a second heartbeat when one is already outstanding', () => {
  const t=setup();
  t.socket.pendingHeartbeatRef='previous';
  assert.equal(t.check()(),false);
  assert.deepEqual(t.hits,['restart']);
  const offline=setup();
  offline.disconnect();
  assert.equal(offline.check()(),false);
  assert.deepEqual(offline.hits,['restart']);
});

it('falls back on silence and ignores stale callbacks after background or logout', async () => {
  const unresponsive=setup(5),closed=setup(5),cancelled=setup(5);
  const ready=unresponsive.check();
  closed.check();closed.leave();
  cancelled.check();cancelled.cancel();
  await new Promise(resolve=>setTimeout(resolve,25));
  unresponsive.heartbeat('ok');
  assert.equal(ready(),false);
  assert.deepEqual(unresponsive.hits,['probe','restart']);
  assert.deepEqual(closed.hits,['probe']);
  assert.deepEqual(cancelled.hits,['probe']);
});


function feed() {
  const who = {id: 'owner'};
  const channels = ['rq-reserves-v2-', 'rq-site-tables-v1-', 'rq-profiles-v2-',
    'messages-realtime-v2-', 'channels-realtime-v2-'].map(prefix => ({
    topic:'realtime:' + prefix + who.id, state:'joined',
  }));
  const socket = { getChannels: () => channels };
  let rejoined = 0;
  const listen = () => wakeSubscriptionRecovery(() => { rejoined++; });
  return { who, listen, socket, channels, recovery: () => rejoined };
}
const turn = () => new Promise(resolve => setTimeout(resolve,0));

it('keeps the subscriptions only for the same wake, session, and five live topics', async () => {
  const { who, listen, socket, recovery } = feed();
  const t = setup();
  const tables = listen(), messages = listen(), channels = listen();
  tables.resume(who);
  const resolve = offerWakeSubscriptions(who,socket);
  messages.resume(who);
  channels.resume(who);
  listen().resume({ ...who });
  t.checkSocket(t.socket, () => true, () => assert.fail('unexpected restart'), resolve);
  t.heartbeat('ok');
  await turn();
  assert.equal(recovery(),1);
  tables.resume(who);
  await turn();
  assert.equal(recovery(),2);
});

it('rejoins on absent, changed, foreign or broken channels and ignores retired listeners', async () => {
  for (const reason of ['missing','other','unavailable','error','closing','replaced','missed','cancelled','slow']) {
    const { who, listen, socket, channels, recovery } = feed();
    if (reason==='missing') channels.pop();
    if (reason==='other') channels[1].topic+='other';
    if (reason==='unavailable') socket.getChannels=() => { throw Error('unavailable'); };
    if (reason==='error') channels[2].state='errored';
    const resolve=offerWakeSubscriptions(who,socket,reason==='slow'?1:500);
    const joined=listen();
    joined.resume(who);
    if (reason==='cancelled') joined.cancel();
    if (reason==='closing') channels[4].state='closing';
    if (reason==='replaced') channels[0]={...channels[0]};
    if (reason==='slow') await new Promise(resolve => setTimeout(resolve,12));
    resolve(reason!=='missed' && reason!=='cancelled');
    await turn();
    assert.equal(recovery(),reason==='cancelled'?0:1,reason);
  }
});
