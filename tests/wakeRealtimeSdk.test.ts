import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { createWakeHeartbeat } from '../lib/wakeHeartbeat';
import { offerWakeSubscriptions, wakeSubscriptionRecovery } from '../lib/wakeSubscriptions';

// Exercise the same Supabase and Phoenix versions as the APK. Only the
// transport is in memory. All topic prefixes, joins, references and heartbeat
// callbacks come from the installed SDK. Never connect to a real project.
it('keeps the active streams on a matching SDK heartbeat only', async () => {
  const pulse = createWakeHeartbeat();
  const events:string[] = [];
  let peer!: LocalSocket;
  class LocalSocket {
    readyState = 0;
    bufferedAmount = 0;
    onopen = () => {};
    onmessage = (_event: {data:string}) => {};
    onclose = (_event: {code:number;wasClean:boolean}) => {};
    constructor() {
      peer = this;
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(data:string) {
      const [join,ref,topic,event] = JSON.parse(data);
      if (event === 'phx_join') {
        queueMicrotask(() => this.reply(join,ref,topic));
      }
    }
    reply(join: string|null, ref:string, topic:string) {
      this.onmessage({data:JSON.stringify([join,ref,topic,'phx_reply',{status:'ok',response:{}}])});
    }
    close() {
      this.readyState = 3;
      this.onclose({code:1000,wasClean:true});
    }
  }
  const api = createClient('https://sdk.invalid', 'test-key', {
    auth: { autoRefreshToken:false, persistSession:false, detectSessionInUrl:false },
    global: { fetch: async () => { throw Error('unexpected network request'); } },
    realtime: {
      transport: LocalSocket as unknown as typeof WebSocket,
      heartbeatCallback: status => { events.push(status); pulse.heartbeat(status); },
    },
  });
  const rt = api.realtime;
  const owner = {id:'owner'};
  let reconnects = 0;
  const reconnect = () => { reconnects++; };
  const recover = wakeSubscriptionRecovery(reconnect);
  const topics = ['rq-reserves-v2-', 'rq-site-tables-v1-', 'rq-profiles-v2-',
    'messages-realtime-v2-', 'channels-realtime-v2-'];
  try {
    await Promise.all(topics.map(topic => new Promise<void>((resolve,reject) => {
      api.channel(topic+owner.id).subscribe(status => {
        if (status === 'SUBSCRIBED') resolve();
        else reject(Error(status));
      });
    })));
    assert.equal(rt.getChannels().length,5);
    assert.equal(rt.pendingHeartbeatRef,null);
    const resolve = offerWakeSubscriptions(owner,rt);
    recover.resume(owner);
    const healthy = pulse.check(rt,() => true,reconnect,resolve);
    const sent = rt.pendingHeartbeatRef;
    assert.ok(sent);
    peer.reply(null,'unrelated','phoenix');
    assert.equal(healthy(),false);
    assert.equal(rt.pendingHeartbeatRef,sent);
    peer.reply(null,sent,'phoenix');
    await new Promise(resolve => setTimeout(resolve,0));
    assert.deepEqual(events,['sent','ok']);
    assert.equal(rt.pendingHeartbeatRef,null);
    assert.equal(healthy(),true);
    assert.equal(reconnects,0);
  } finally {
    recover.cancel();
    pulse.cancel();
    await rt.disconnect();
  }
});
