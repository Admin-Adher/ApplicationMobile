import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createStartupProfileRead, SupersededStartupRead } from '../lib/startupProfileRead';

const session = { user: { id: 'alice' }, access_token: 'one' };
const row = { id: 'alice', organization_id: 'a' };

function setup() {
  const start = createStartupProfileRead();
  let resolve!: (value: typeof row | null) => void;
  let reject!: (error: Error) => void;
  const result = new Promise<typeof row | null>((ok, fail) => { resolve = ok; reject = fail; });
  let calls = 0;
  const read = () => { calls++; return result; };
  const run = (source: 'getSession' | 'INITIAL_SESSION', auth: Parameters<typeof start.forSession>[1] = session) =>
    start.forSession(source, auth)?.(read) ?? read();
  return { start, run, resolve, reject, calls: () => calls };
}

it('shares exactly two ongoing startup reads in either order and keeps no settled result', async () => {
  for (const reverse of [false, true]) {
    const s = setup();
    const a = s.run(reverse ? 'INITIAL_SESSION' : 'getSession');
    const b = s.run(reverse ? 'getSession' : 'INITIAL_SESSION', { ...session });
    assert.equal(s.calls(), 1);
    const c = s.run('INITIAL_SESSION');
    assert.equal(s.calls(), 2);
    s.resolve(row);
    assert.deepEqual(await Promise.all([a, b, c]), [row, row, row]);
    assert.equal(s.start.forSession('getSession', session), undefined);
  }
});

it('does not share when identity, bearer, mount or source rules differ', async () => {
  for (const other of [{}, { ...session, access_token: '' }, { ...session, access_token: 'two' },
    { ...session, user: { id: 'bob' } }, { access_token: 'one' }]) {
    const s = setup();
    const a = s.run('getSession'), b = s.run('INITIAL_SESSION', other);
    s.resolve(row);
    await Promise.all([a, b]);
    assert.equal(s.calls(), 2);
  }
  const s = setup(), t = setup();
  const a = s.run('getSession'), b = s.run('getSession'), c = t.run('INITIAL_SESSION');
  s.resolve(row);
  t.resolve(row);
  await Promise.all([a, b, c]);
  assert.equal(s.calls(), 2);
  assert.equal(t.calls(), 1);
});

it('allows neither late joins nor reuse after an error or mutation', async () => {
  for (const outcome of ['success','failure','mutation']) {
    const s = setup();
    const a = s.run('getSession');
    if (outcome === 'mutation') s.start.close();
    else if (outcome === 'success') { s.resolve(row); await a; }
    else { s.reject(Error('offline')); await assert.rejects(a, /offline/); }
    assert.equal(s.start.forSession('INITIAL_SESSION', session), undefined);
    if (outcome === 'mutation') { s.resolve(row); await a; }
  }
});

it('superseded pairs cannot return stale data or turn into ordinary offline fallback', async () => {
  for (const outcome of ['success','failure','missing','other']) {
    const s = setup();
    const pair = [s.run('getSession'), s.run('INITIAL_SESSION')];
    if (outcome !== 'other') s.start.invalidate();
    if (outcome === 'failure') s.reject(Error('offline'));
    else s.resolve(outcome === 'missing' ? null : outcome === 'other' ? { ...row, id: 'bob' } : row);
    await Promise.all(pair.map(p => assert.rejects(p, SupersededStartupRead)));
  }
});

it('propagates ordinary failures and missing profiles to the original handlers', async () => {
  for (const missing of [true, false]) {
    const s = setup();
    const pair = [s.run('getSession'), s.run('INITIAL_SESSION')];
    if (missing) { s.resolve(null); assert.deepEqual(await Promise.all(pair), [null, null]); }
    else {
      s.reject(Error('offline'));
      await Promise.all(pair.map(p => assert.rejects(p, /offline/)));
    }
    assert.equal(s.start.forSession('getSession', session), undefined);
  }
});
