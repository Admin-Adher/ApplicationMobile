import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { createWakeHeartbeat } from '../lib/wakeHeartbeat';
import { offerWakeSubscriptions, wakeSubscriptionRecovery } from '../lib/wakeSubscriptions';

// A database "system" notification and a Phoenix channel failure travel
// over the same socket, but only the latter invalidates the channel join.
// Use the installed SDK, no server or device connection.
it('distinguishes a postgres system notice from a failed join on a shared wake', async () => {
  let peer!: LocalSocket;
  const joins:string[] = [];
  class LocalSocket {
    readyState = 0;
    bufferedAmount = 0;
    onopen = () => {};
    onmessage = (_event: {data:string}) => {};
    onclose = (_event: {code:number;wasClean:boolean}) => {};
    constructor() {
      peer = this;
      queueMicrotask(() => { this.readyState=1; this.onopen(); });
    }
    send(data:string) {
      const [join,ref,topic,event,body] = JSON.parse(data);
      if (event === 'phx_join') {
        joins.push(topic);
        const filters = body.config.postgres_changes.map((f:object,i:number)=>({...f,id:i+1}));
        queueMicrotask(()=>this.deliver(topic,'phx_reply',
          {status:'ok',response:{postgres_changes:filters}},ref,join));
      }
    }
    deliver(topic:string,event:string,payload:object,ref:string|null=null,join:string|null=null) {
      this.onmessage({data:JSON.stringify([join,ref,topic,event,payload])});
    }
    close() {
      this.readyState=3;
      this.onclose({code:1000,wasClean:true});
    }
  }
  const pulse=createWakeHeartbeat();
  const api=createClient('https://sdk.invalid','test-key',{
    auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},
    global:{fetch:async()=>{throw Error('unexpected network request');}},
    realtime:{
      transport:LocalSocket as unknown as typeof WebSocket,
      heartbeatCallback:status=>pulse.heartbeat(status),
    },
  });
  const owner={id:'owner'}, hits:string[]=[], statuses:string[]=[], notices:string[]=[];
  const project='rq-reserves-v2-', other='realtime-incidents-v2-';
  const core=wakeSubscriptionRecovery(()=>hits.push('core'),[project]);
  const aux=wakeSubscriptionRecovery(()=>hits.push('aux'),[other]);
  const rt=api.realtime;
  const start=(prefix:string,table:string)=>new Promise<void>((resolve,reject)=>{
    api.channel(prefix+owner.id)
      .on('postgres_changes',{event:'*',schema:'public',table},()=>{})
      .on('system',{},message=>{notices.push(message.status);})
      .subscribe(status=>{
        if(prefix===other) statuses.push(status);
        if(status==='SUBSCRIBED') resolve();
        else reject(Error(status));
      });
  });
  async function wake(event:string) {
    core.resume(owner);
    const resolve=offerWakeSubscriptions(owner,rt);
    aux.resume(owner);
    const ready=pulse.check(rt,()=>true,()=>hits.push('socket'),resolve);
    const ref=rt.pendingHeartbeatRef;
    assert.ok(ref);
    peer.deliver('realtime:'+other+owner.id,event,
      {extension:'postgres_changes',status:'error',message:'test'});
    peer.deliver('phoenix','phx_reply',{status:'ok',response:{}},ref);
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.ok(ready());
  }
  try {
    await Promise.all([start(project,'reserves'),start(other,'incidents')]);
    await wake('system');
    assert.deepEqual(notices,['error']);
    assert.deepEqual(statuses,['SUBSCRIBED']);
    assert.deepEqual(hits,[]);
    await wake('phx_error');
    assert.deepEqual(statuses,['SUBSCRIBED','CHANNEL_ERROR']);
    assert.deepEqual(hits,['aux']);
    assert.equal(joins.length,2);
  } finally {
    core.cancel();
    aux.cancel();
    pulse.cancel();
    await rt.disconnect();
  }
});
