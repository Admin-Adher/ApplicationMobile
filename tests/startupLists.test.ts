import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { beginAndroidWake, beginStartupLists, startupListRead, wakeRead,
  wakeSubscription } from '../lib/androidWakeReceipt';

function setup(name = 'photos') {
  const owner = {};
  const key = [name];
  const query = {
    queryKey:key, isActive:()=>true, promise:Promise.resolve(1),
    state:{fetchStatus:'fetching',status:'success',dataUpdateCount:0,isInvalidated:false},
  };
  const client = {getQueryCache:()=>({find:()=>query})};
  const stream = wakeSubscription(owner,key);
  const pass = beginStartupLists(owner);
  function start(signal?:AbortSignal) { return startupListRead(client as never, owner, key, signal); }
  function commit() {
    query.state.dataUpdateCount++;
    query.state.fetchStatus='idle';
  }
  const needs = () => pass.needsRead(query as never);
  return { owner, key, query, client, stream, pass, start, commit, needs };
}

for(const kind of ['photos','visites','lots','oprs']) {
  it('only counts a committed '+kind+' read underneath one uninterrupted live stream',()=>{
    const s = setup(kind);
    assert.equal(s.start(), undefined);
    s.stream.status('SUBSCRIBED');
    const confirm=s.start();
    assert.ok(confirm);
    assert.ok(s.needs());
    confirm();
    assert.ok(s.needs());
    s.commit();
    assert.equal(s.needs(),false);
    s.stream.status('CHANNEL_ERROR');
    s.stream.status('SUBSCRIBED');
    assert.ok(s.needs());
  });
}

it('does not count cache, local fallback, a pending write or an aborted request',()=>{
  for (const kind of ['cache','queued','aborted','superseded','other','unsubscribed']) {
    const s=setup();
    const c=new AbortController();
    s.stream.status('SUBSCRIBED');
    const confirm=s.start(c.signal);
    if(kind==='aborted') c.abort();
    if(kind==='superseded') s.query.promise=Promise.resolve(2);
    if(kind==='unsubscribed') s.stream.close();
    if(kind==='other') startupListRead(s.client as never,{},s.key)?.();
    else if(kind!=='cache' && kind!=='queued') confirm?.();
    s.commit();
    assert.ok(s.needs(),kind);
  }
});

it('refreshes changed queries, invalidations, errors and inactive lists',()=>{
  for(const kind of ['change','invalid','error','paused','inactive','missing','replaced']) {
    const s=setup();
    s.stream.status('SUBSCRIBED');
    s.start()?.();
    s.commit();
    assert.equal(s.needs(),false);
    if(kind==='change') s.query.state.dataUpdateCount++;
    if(kind==='invalid') s.query.state.isInvalidated=true;
    if(kind==='error') s.query.state.status='error';
    if(kind==='paused') s.query.state.fetchStatus='paused';
    if(kind==='inactive') s.query.isActive=()=>false;
    if(kind==='missing') s.pass.close();
    if(kind==='replaced') beginStartupLists(s.owner);
    assert.ok(s.needs(),kind);
  }
});

it('keeps startup and wake independent even for the same query and user',()=>{
  const s=setup();
  s.stream.status('SUBSCRIBED');
  const wake=beginAndroidWake(s.owner);
  const confirm=wakeRead(s.client as never,s.owner,s.key);
  s.start()?.();
  s.pass.close();
  confirm?.();
  s.commit();
  assert.ok(s.needs());
  assert.equal(wake.needsRead(s.query as never),false);
  wake.close();
  assert.equal(s.start(),undefined);
});

it('only skips one verified startup selection and never another user or query',()=>{
  const s=setup();
  s.stream.status('SUBSCRIBED');
  s.start()?.();
  s.commit();
  assert.equal(s.needs(),false);
  assert.ok(s.pass.needsRead({...s.query} as never));
  const other=beginStartupLists({});
  assert.ok(other.needsRead(s.query as never));
  const next=beginStartupLists(s.owner);
  s.pass.close();
  assert.ok(next.needsRead(s.query as never));
  assert.ok(s.needs());
});
