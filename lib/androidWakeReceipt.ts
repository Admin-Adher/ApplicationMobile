import type { QueryClient, Query } from '@tanstack/react-query';

// A receipt is valid for one Android wake, one user object, one uninterrupted
// subscription and one committed server read. Never retain rows or timestamps.
// A React Query success alone is not proof: our offline fallbacks also resolve.
type Owner = object | undefined | null;
type Key = readonly unknown[];
type Receipt = { stream: object; revision: number };
type Pass = { reads: WeakMap<Query, Receipt>; messages?: object; latestMessageRead?: object };
const pending = new WeakMap<object, Pass>();
// Only the deferred first pass may consume these four mounted list reads.
// Never let a boot replace the independent reconnect pass (or vice versa).
const startup = new WeakMap<object, Pass>();
const streams = new WeakMap<object, Map<string, object>>();
const messages = ['recentMessages'] as const;

export function wakeSubscription(owner: object, key: Key) {
  let active = true;
  const name = JSON.stringify(key);
  const live = streams.get(owner) ?? new Map<string, object>();
  streams.set(owner, live);
  let stream: object | undefined;
  function status(state: string) {
    if (!active) return;
    if (stream && live.get(name) === stream) live.delete(name);
    stream = undefined;
    if (state === 'SUBSCRIBED') {
      stream = {};
      live.set(name, stream);
    }
  }
  function close() { status('CLOSED'); active = false; }
  return { status, close };
}

export function messageSubscription(owner: object) {
  return wakeSubscription(owner, messages);
}

function activeStream(owner: object, key: Key) {
  return streams.get(owner)?.get(JSON.stringify(key));
}

export function beginAndroidWake(owner: object) {
  return beginPass(owner, pending);
}

export function beginStartupLists(owner: object) {
  const { needsRead, close } = beginPass(owner, startup);
  return { needsRead, close };
}

function beginPass(owner: object, passes: WeakMap<object, Pass>) {
  const pass: Pass = { reads: new WeakMap() };
  passes.set(owner, pass);
  const current = () => passes.get(owner) === pass;
  function needsRead(query: Query) {
    const read = pass.reads.get(query);
    const state = query.state;
    return !current() || !read || !query.isActive() ||
      state.status !== 'success' || state.fetchStatus !== 'idle' || state.isInvalidated ||
      read.revision !== state.dataUpdateCount ||
      read.stream !== activeStream(owner, query.queryKey);
  }
  function needsMessages() {
    return !current() || !pass.messages || pass.messages !== activeStream(owner, messages);
  }
  function close() { if (current()) passes.delete(owner); }
  return { needsRead, needsMessages, close };
}

// Capture the active wake BEFORE sending a real Supabase query. A fetch
// started before reconnection cannot certify the missing interval.
export function wakeRead(client: QueryClient, owner: Owner, key: Key, signal?: AbortSignal) {
  return listRead(pending, client, owner, key, signal);
}

export function startupListRead(client: QueryClient, owner: Owner, key: Key, signal?: AbortSignal) {
  return listRead(startup, client, owner, key, signal);
}

function listRead(passes: WeakMap<object, Pass>, client: QueryClient, owner: Owner, key: Key, signal?: AbortSignal) {
  if (!owner) return;
  const pass = passes.get(owner);
  if (!pass) return;
  const query = client.getQueryCache().find({ queryKey: key, exact: true });
  if (!query) return;
  pass.reads.delete(query);
  const stream = activeStream(owner, key);
  if (!stream || query.state.fetchStatus !== 'fetching') return;
  // The secondary lists run after asynchronous hydration. An expired
  // request must not certify a replacement fetch with the same revision.
  const source = passes === startup ? query.promise : undefined;
  if (passes === startup && !source) return;
  const revision = query.state.dataUpdateCount + 1;
  return () => {
    if (signal?.aborted || passes.get(owner) !== pass || (source && query.promise !== source) ||
        activeStream(owner, key) !== stream || query.state.fetchStatus !== 'fetching' ||
        query.state.dataUpdateCount + 1 !== revision) return;
    pass.reads.set(query, { stream, revision });
  };
}

export function wakeMessages(owner: Owner) {
  if (!owner) return;
  const pass = pending.get(owner);
  if (!pass) return;
  pass.messages = undefined;
  const request = pass.latestMessageRead = {};
  const stream = activeStream(owner, messages);
  if (!stream) return;
  return () => {
    if (pending.get(owner) === pass && pass.latestMessageRead === request && activeStream(owner, messages) === stream) {
      pass.messages = stream;
    }
  };
}
